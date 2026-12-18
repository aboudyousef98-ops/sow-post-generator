// @vitest-environment jsdom
// Page-hide push + return-to-visible pull (2026-12-18, audit item 0.6).
//
// An edit used to wait out its debounce (1 s board, 1.5 s the rest) before
// being uploaded. Lock the phone or swipe the app away inside that window and
// the edit lived only in the cache — and with a full disk, nowhere. Now a
// hidden page pushes every store with an unsent edit at once. And iPhone
// Safari does not reliably fire `focus` when you come back, so returning to
// visible pulls immediately instead of waiting for the 10 s tick.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardState } from './board/types';
import { KEEPALIVE_MAX_BYTES, keepaliveBytesInUse, putSharedBoard, putSharedRecords, resetSyncEtags } from './lib/api';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const EMPTY_BOARD = { projects: [], labels: [], activity: [], updates: [] };

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function mockFetch() {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u.includes('/pollsync')) {
      return new Response(
        JSON.stringify({ stores: { records: { etag: 'r' }, ahjs: { etag: 'a' }, board: { etag: 'b' }, extrawork: { etag: 'e' } } }),
        { status: 200 },
      );
    }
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

const calls = (fetchMock: ReturnType<typeof vi.fn>, match: (url: string, init?: RequestInit) => boolean) =>
  fetchMock.mock.calls.filter(([url, init]) => match(String(url), init as RequestInit | undefined));
const putsTo = (fetchMock: ReturnType<typeof vi.fn>, store: string) =>
  calls(fetchMock, (u, init) => u.includes(`/${store}`) && init?.method === 'PUT');
const polls = (fetchMock: ReturnType<typeof vi.fn>) => calls(fetchMock, (u) => u.includes('/pollsync'));

// jsdom's document is always "visible"; the app reads visibilityState.
let visibility: DocumentVisibilityState = 'visible';
function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  document.dispatchEvent(new Event('visibilitychange'));
}

function addProject(name: string) {
  const input = screen.getByLabelText('Add project');
  fireEvent.change(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

const pillTitle = () => (document.querySelector('.status-pill .status-item') as HTMLElement).title;

describe('the page going hidden pushes unsent edits at once', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    // Drop the own-property override; Document.prototype's getter is back.
    delete (document as unknown as Record<string, unknown>).visibilityState;
    vi.unstubAllGlobals();
  });

  it('a board edit followed immediately by hidden is PUT without waiting for the debounce', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const before = putsTo(fetchMock, 'board').length;

    addProject('Locked the phone right after');
    setVisibility('hidden');

    // Synchronously — no timers advanced, no waitFor: the debounce was skipped.
    const after = putsTo(fetchMock, 'board');
    expect(after.length).toBe(before + 1);
    const init = after[after.length - 1][1] as RequestInit;
    expect(String(init.body)).toContain('Locked the phone right after');
    // Small body → keepalive, so the request can outlive the page.
    expect(init.keepalive).toBe(true);

    // And the cancelled debounce does not send it a second time.
    await new Promise((r) => setTimeout(r, 600));
    expect(putsTo(fetchMock, 'board').length).toBe(before + 1);
  });

  it('pagehide does the same', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const before = putsTo(fetchMock, 'board').length;

    addProject('Swiped away');
    window.dispatchEvent(new Event('pagehide'));
    expect(putsTo(fetchMock, 'board').length).toBe(before + 1);
  });

  it('a Compose draft typed inside the autosave window is flushed into the records push', async () => {
    const fetchMock = mockFetch();
    render(<App />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const before = putsTo(fetchMock, 'records').length;

    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'typed then locked' } });
    setVisibility('hidden'); // well inside the 500 ms autosave + 600 ms debounce

    const after = putsTo(fetchMock, 'records');
    expect(after.length).toBe(before + 1);
    expect(String((after[after.length - 1][1] as RequestInit).body)).toContain('typed then locked');
  });

  it('no PUT fires on hidden when nothing is pending', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const before = calls(fetchMock, (_u, init) => init?.method === 'PUT').length;

    setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));

    expect(calls(fetchMock, (_u, init) => init?.method === 'PUT').length).toBe(before);
  });

  it('returning to visible pulls at once — and focus arriving with it does not pull twice', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const before = polls(fetchMock).length;

    setVisibility('hidden');
    expect(polls(fetchMock).length).toBe(before); // never pulls while hidden

    // iPhone Safari: visibilitychange alone, no focus — it must pull by itself.
    setVisibility('visible');
    expect(polls(fetchMock).length).toBe(before + 1);
    // Desktop browsers send focus as well; that one is absorbed by the guard.
    window.dispatchEvent(new Event('focus'));
    expect(polls(fetchMock).length).toBe(before + 1);

    // Once that pull has answered, the next focus pulls again.
    await new Promise((r) => setTimeout(r, 20));
    window.dispatchEvent(new Event('focus'));
    expect(polls(fetchMock).length).toBe(before + 2);
  });
});

// The desktop close sequence (review finding, 2026-12-18). Browsers fire
// beforeunload → pagehide → visibilitychange(hidden). beforeunload merged the
// Compose record into memory without pushing; pagehide then saw it as "not
// newer" and, with no debounce timer pending yet (autosave had not fired),
// pushed nothing — the last keystrokes never left the tab.
describe('closing a desktop tab', () => {
  const BIG = ['sowpost.board', 'sowpost.records', 'sowpost.ahjs', 'sowpost.extrawork'];
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    delete (document as unknown as Record<string, unknown>).visibilityState;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const closeTab = () => {
    window.dispatchEvent(new Event('beforeunload'));
    window.dispatchEvent(new Event('pagehide'));
    setVisibility('hidden');
  };

  for (const full of [false, true]) {
    it(`pushes Compose keystrokes typed inside the autosave window — ${full ? 'disk full' : 'disk fine'}`, async () => {
      const fetchMock = mockFetch();
      render(<App />);
      await waitFor(() => expect(pillTitle()).toBe('Team synced'));
      if (full) {
        const proto = Object.getPrototypeOf(localStorage) as Storage;
        const original = proto.setItem;
        vi.spyOn(proto, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
          if (BIG.includes(k)) throw new DOMException('full', 'QuotaExceededError');
          original.call(this, k, v);
        });
      }
      const before = putsTo(fetchMock, 'records').length;

      fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'typed then closed' } });
      closeTab();

      const after = putsTo(fetchMock, 'records');
      expect(after.length).toBe(before + 1); // once, not once per event
      expect(String((after[after.length - 1][1] as RequestInit).body)).toContain('typed then closed');
      if (full) expect(localStorage.getItem('sowpost.records') ?? '').not.toContain('typed then closed');
    });
  }

  it('sends each dirty store exactly once across the three events', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    const boardBefore = putsTo(fetchMock, 'board').length;
    const recordsBefore = putsTo(fetchMock, 'records').length;

    addProject('Edited just before closing');
    closeTab();

    expect(putsTo(fetchMock, 'board').length).toBe(boardBefore + 1);
    expect(putsTo(fetchMock, 'records').length).toBe(recordsBefore); // nothing to send
    // The cancelled debounce does not fire a second board PUT afterwards.
    await new Promise((r) => setTimeout(r, 600));
    expect(putsTo(fetchMock, 'board').length).toBe(boardBefore + 1);
  });
});

describe('keepalive is only asked for when the body fits the browser cap', () => {
  afterEach(() => vi.unstubAllGlobals());

  it(`a board body over ${KEEPALIVE_MAX_BYTES} bytes goes as a normal fetch`, async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ board: EMPTY_BOARD }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const big = {
      ...EMPTY_BOARD,
      projects: Array.from({ length: 1500 }, (_, i) => ({ id: `p${i}`, name: `Project number ${i} with a long name` })),
    } as unknown as BoardState;
    const small = EMPTY_BOARD as unknown as BoardState;

    await putSharedBoard(big, { keepalive: true });
    await putSharedBoard(small, { keepalive: true });
    await putSharedBoard(small);

    const inits = fetchMock.mock.calls.map((c) => (c as unknown as [string, RequestInit])[1]);
    expect(String(inits[0].body).length).toBeGreaterThan(KEEPALIVE_MAX_BYTES);
    expect(inits[0].keepalive).toBeUndefined();
    expect(inits[1].keepalive).toBe(true);
    expect(inits[2].keepalive).toBeUndefined();
  });
});

// The 64 KiB keepalive cap is shared by every in-flight keepalive request
// (review finding, 2026-12-18): two 40 KB bodies used to both ask for
// keepalive, and the browser rejected the second outright.
describe('keepalive shares one budget', () => {
  afterEach(() => vi.unstubAllGlobals());

  const recordsOfSize = (bytes: number) => [{ id: 'r1', note: 'x'.repeat(bytes) }] as never;

  it('a second body that would overflow the budget goes as a normal fetch; the budget is returned on settle', async () => {
    const releases: (() => void)[] = [];
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      () =>
        new Promise<Response>((resolve) => {
          releases.push(() => resolve(new Response(JSON.stringify({ records: [] }), { status: 200 })));
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const a = putSharedRecords(recordsOfSize(40_000), { keepalive: true });
    const b = putSharedRecords(recordsOfSize(40_000), { keepalive: true });
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    expect(fetchMock.mock.calls[1][1].keepalive).toBeUndefined();
    expect(keepaliveBytesInUse()).toBeGreaterThan(40_000);

    releases.forEach((r) => r());
    await Promise.all([a, b]);
    expect(keepaliveBytesInUse()).toBe(0);

    // With the budget free again, the next one may use keepalive.
    const c = putSharedRecords(recordsOfSize(40_000), { keepalive: true });
    expect(fetchMock.mock.calls[2][1].keepalive).toBe(true);
    releases[2]();
    await c;
  });

  it('a keepalive fetch rejected with TypeError is retried once without keepalive', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.keepalive) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ records: [{ id: 'r1' }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(putSharedRecords(recordsOfSize(10), { keepalive: true })).resolves.toEqual([{ id: 'r1' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].keepalive).toBeUndefined();
    expect(keepaliveBytesInUse()).toBe(0);
  });

  it('a TypeError from a normal fetch is not retried', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('offline');
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(putSharedRecords(recordsOfSize(10))).rejects.toBeInstanceOf(TypeError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
