// @vitest-environment jsdom
// Return-to-app refresh gate (audit 4.4 "stale phone", Phase 1.2, 2026-12-18).
//
// A phone back from a pocket shows an old board; a tap before the first
// refresh lands stamps the old row with a new time and overwrites a newer
// change. So after a real absence (> 5 s hidden, a back/forward-cache restore,
// or the network coming back) input is held until the refresh settles — but
// never longer than the cap, never when offline, never for a short hide, and
// without destroying focus or typed text.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { resetSyncEtags } from './lib/api';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const EMPTY_BOARD = { projects: [], labels: [], activity: [], updates: [] };

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type PollMode = 'ok' | 'hang' | 'fail';
let pollMode: PollMode = 'ok';
let releasePoll: () => void = () => {};

function mockFetch() {
  const okPoll = () =>
    new Response(JSON.stringify({ stores: { records: { etag: 'r' }, ahjs: { etag: 'a' }, board: { etag: 'b' }, extrawork: { etag: 'e' } } }), {
      status: 200,
    });
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u.includes('/pollsync')) {
      if (pollMode === 'fail') return new Response('{}', { status: 500 });
      if (pollMode === 'hang') {
        await new Promise<void>((r) => (releasePoll = r));
      }
      return okPoll();
    }
    if (u.includes('/settings')) return new Response(JSON.stringify({ settings: null }), { status: 200 });
    if (u.includes('/board')) {
      if (init?.method === 'PUT') return new Response(JSON.stringify({ board: body, etag: 'b' }), { status: 200 });
      return new Response(JSON.stringify({ board: EMPTY_BOARD }), { status: 200 });
    }
    if (u.includes('/records')) {
      return new Response(JSON.stringify({ records: init?.method === 'PUT' ? body.records : [], etag: 'r' }), { status: 200 });
    }
    if (u.includes('/ahjs')) return new Response(JSON.stringify({ ahjs: [], etag: 'a' }), { status: 200 });
    if (u.includes('/extrawork')) return new Response(JSON.stringify({ entries: [], etag: 'e' }), { status: 200 });
    if (u.includes('/users')) return new Response(JSON.stringify({ users: [] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, hasKey: false }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

let visibility: DocumentVisibilityState = 'visible';
let online = true;
let skew = 0;
const realNow = Date.now.bind(Date);

/** Hide the page, let `ms` pass on the app's clock, come back. */
async function awayFor(ms: number) {
  await act(async () => {
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    skew += ms;
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const gateEl = () => screen.queryByTestId('refresh-gate');
const pillTitle = () => (document.querySelector('.status-pill .status-item') as HTMLElement).title;
const navActive = (name: string) => screen.getByRole('button', { name }).classList.contains('active');

describe('return-to-app gate', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    pollMode = 'ok';
    visibility = 'visible';
    online = true;
    skew = 0;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    releasePoll();
    cleanup();
    delete (document as unknown as Record<string, unknown>).visibilityState;
    delete (navigator as unknown as Record<string, unknown>).onLine;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function start() {
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
  }

  it('hidden 10 s → visible: input is held until the refresh answers, then released', async () => {
    await start();
    pollMode = 'hang';
    await awayFor(10_000);

    expect(gateEl()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(navActive('Board')).toBe(true); // the click was swallowed
    // Quiet at first; the indicator only appears if the wait outlasts 300 ms.
    expect(screen.queryByText('Refreshing…')).toBeNull();
    const pill = await screen.findByText('Refreshing…', {}, { timeout: 1000 });
    expect(pill.getAttribute('role')).toBe('status');

    await act(async () => releasePoll());
    await waitFor(() => expect(gateEl()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(navActive('Compose')).toBe(true);
  });

  // Review fix 2026-12-18: a /pollsync still in flight when the page was
  // hidden (a locked phone freezes it mid-air) carries the server's state
  // from BEFORE the time away. The gate used to join it and release input on
  // that stale answer; coming back must start a request of its own.
  it('does not join a refresh that was already in flight before the page was hidden', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const polls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('/pollsync')).length;

    // A tick's request goes out and hangs…
    pollMode = 'hang';
    const before = polls();
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(polls()).toBe(before + 1));
    const releaseOld = releasePoll;

    // …the page is hidden with it in flight, and comes back 10 s later.
    await awayFor(10_000);
    expect(gateEl()).not.toBeNull();
    await waitFor(() => expect(polls()).toBe(before + 2)); // a NEW request, not the old one

    // The old request answering does not release input…
    await act(async () => releaseOld());
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(gateEl()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(navActive('Board')).toBe(true);

    // …the one sent after coming back does.
    await act(async () => releasePoll());
    await waitFor(() => expect(gateEl()).toBeNull());
  });

  it('a refresh that fails releases input at once', async () => {
    await start();
    pollMode = 'fail';
    await awayFor(10_000);
    await waitFor(() => expect(gateEl()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(navActive('Compose')).toBe(true);
  });

  it('a refresh that hangs releases input at the cap (~4 s)', async () => {
    await start();
    pollMode = 'hang';
    await awayFor(10_000);
    expect(gateEl()).not.toBeNull();
    await new Promise((r) => setTimeout(r, 3500));
    expect(gateEl()).not.toBeNull();
    await waitFor(() => expect(gateEl()).toBeNull(), { timeout: 1500 });
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(navActive('Compose')).toBe(true);
  }, 10_000);

  it('a short hide (1 s) does not engage it', async () => {
    await start();
    pollMode = 'hang';
    await awayFor(1_000);
    expect(gateEl()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(navActive('Compose')).toBe(true);
  });

  it('offline: never engaged; going offline mid-wait releases at once', async () => {
    await start();
    pollMode = 'hang';
    online = false;
    await awayFor(10_000);
    expect(gateEl()).toBeNull();

    // Let the pull started by that return settle before the next absence.
    await act(async () => releasePoll());
    online = true;
    await awayFor(10_000);
    expect(gateEl()).not.toBeNull();
    await act(async () => {
      online = false;
      window.dispatchEvent(new Event('offline'));
    });
    expect(gateEl()).toBeNull();
  });

  it('the network coming back engages it; a back/forward-cache restore does too', async () => {
    await start();
    pollMode = 'hang';
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    expect(gateEl()).not.toBeNull();
    await act(async () => releasePoll());
    await waitFor(() => expect(gateEl()).toBeNull());

    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    await act(async () => void window.dispatchEvent(restored));
    expect(gateEl()).not.toBeNull();
    await act(async () => releasePoll());
    await waitFor(() => expect(gateEl()).toBeNull());
  });

  it('not on first load, and focus + typed text in Compose survive the gate', async () => {
    await start();
    expect(gateEl()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    const field = screen.getByLabelText(/Design Feedback/i) as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: 'half a sentence' } });

    pollMode = 'hang';
    await awayFor(60_000);
    expect(gateEl()).not.toBeNull();
    expect(document.activeElement).toBe(field);
    await act(async () => releasePoll());
    await waitFor(() => expect(gateEl()).toBeNull());
    expect(document.activeElement).toBe(field);
    expect((screen.getByLabelText(/Design Feedback/i) as HTMLTextAreaElement).value).toBe('half a sentence');
  });
});

describe('return-to-app gate on the phone layout', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    pollMode = 'ok';
    visibility = 'visible';
    online = true;
    skew = 0;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.stubGlobal('ResizeObserver', RO);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
  });
  afterEach(() => {
    releasePoll();
    cleanup();
    delete (document as unknown as Record<string, unknown>).visibilityState;
    delete (navigator as unknown as Record<string, unknown>).onLine;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('holds taps on the phone tab bar until the refresh answers', async () => {
    mockFetch();
    render(<App session={ADMIN} />);
    const tabbar = await waitFor(() => document.querySelector('.m-tabbar') as HTMLElement);
    expect(tabbar).not.toBeNull();
    const drafts = () => Array.from(tabbar.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Drafts'))!;
    // Let the mount sync settle first.
    await act(async () => new Promise((r) => setTimeout(r, 50)));

    pollMode = 'hang';
    await awayFor(10_000);
    expect(gateEl()).not.toBeNull();
    fireEvent.click(drafts());
    expect(drafts().classList.contains('on')).toBe(false);

    await act(async () => releasePoll());
    await waitFor(() => expect(gateEl()).toBeNull());
    fireEvent.click(drafts());
    expect(drafts().classList.contains('on')).toBe(true);
  });
});
