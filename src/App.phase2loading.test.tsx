// @vitest-environment jsdom
// Phase 2 review S1: on a cold start the phone shows SKELETONS (CLAUDE.md
// skeleton rule) — not "No AHJ boards yet" / "Nothing matches the filters" —
// while the board / the requirements store has not arrived. App computes it
// per store (empty + first sync not answered + online) and passes it through
// MobileApp to MobileBoard and MobileRequirements. A store that IS empty after
// its first answer shows the empty state; a failed / offline first sync never
// leaves a skeleton behind.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { installFakeViewport } from './lib/__fixtures__/fakeViewport';
import { resetTypingTrackerForTests } from './lib/layoutLatch';
import { resetClientIdForTests } from './lib/opQueue';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const PHONE = { width: 390, height: 844, coarse: true };

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** Install the server, but hold the whole-store GETs of `held` until release(). */
function installHolding(server: FakeSyncServer, held: string[]) {
  server.install();
  const inner = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
  const waiting: (() => void)[] = [];
  let open = false;
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const path = u.split('?')[0].split('/').pop() ?? '';
    const method = (init?.method ?? 'GET').toUpperCase();
    if (!open && method === 'GET' && held.includes(path)) await new Promise<void>((r) => waiting.push(r));
    return inner(u, init);
  });
  return {
    release() {
      open = true;
      waiting.splice(0).forEach((f) => f());
    },
  };
}

const reqsTab = () =>
  fireEvent.click(within(document.querySelector('.m-tabbar') as HTMLElement).getByRole('button', { name: /Reqs/ }));
const boardTab = () =>
  fireEvent.click(within(document.querySelector('.m-tabbar') as HTMLElement).getByRole('button', { name: /^Board/ }));

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  resetTypingTrackerForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  vi.stubGlobal('ResizeObserver', RO);
  installFakeViewport(PHONE);
});
afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (window.screen as unknown as Record<string, unknown>).width;
  delete (window.screen as unknown as Record<string, unknown>).height;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetDeltaSwitchForTests();
});

describe('phone cold start — skeletons until each store arrives (review S1)', () => {
  it('Board and Reqs show skeletons while their first sync is out, then the real content / empty state', async () => {
    const b = emptyBoard();
    b.projects = [{ ...newProject('Martha Thompson', 'Aboud Yousef', b.labels, '2026-12-01T09:00:00.000Z'), id: 'p1' }];
    const server = new FakeSyncServer({ board: b, ahjs: [] });
    server.holdPolls = true;
    const gate = installHolding(server, ['board', 'ahjs']);
    render(<App session={ADMIN} />);
    expect(document.querySelector('.m-tabbar')).not.toBeNull();

    // Board: a skeleton, not "Nothing matches the filters."
    expect(screen.getByText('Loading the board…')).toBeTruthy();
    expect(screen.queryByText('Nothing matches the filters.')).toBeNull();

    // Reqs: a skeleton, not "No AHJ boards yet — add them on desktop."
    reqsTab();
    expect(screen.getByText('Loading AHJs…')).toBeTruthy();
    expect(screen.queryByText('No AHJ boards yet — add them on desktop.')).toBeNull();

    await act(async () => {
      gate.release();
    });
    // The requirements store arrived EMPTY: the real empty state, no endless skeleton.
    await waitFor(() => expect(screen.getByText('No AHJ boards yet — add them on desktop.')).toBeTruthy());
    expect(screen.queryByText('Loading AHJs…')).toBeNull();
    boardTab();
    await waitFor(() => expect(screen.getByText('Martha Thompson')).toBeTruthy());
    expect(screen.queryByText('Loading the board…')).toBeNull();
    server.releasePoll();
  });

  it('a board that is genuinely empty after its first sync shows the empty state', async () => {
    const server = new FakeSyncServer();
    server.install();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(screen.getByText('Nothing matches the filters.')).toBeTruthy());
    expect(screen.queryByText('Loading the board…')).toBeNull();
  });

  it('a failed (offline) first sync does not leave a skeleton behind', async () => {
    const server = new FakeSyncServer();
    server.network = false;
    server.install();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(screen.getByText('Nothing matches the filters.')).toBeTruthy());
    reqsTab();
    expect(screen.getByText('No AHJ boards yet — add them on desktop.')).toBeTruthy();
    expect(screen.queryByText('Loading AHJs…')).toBeNull();
  });

  it('a cached store on this device shows at once — no skeleton even while the sync is out', async () => {
    const b = emptyBoard();
    b.projects = [{ ...newProject('Cached Customer', 'Aboud Yousef', b.labels, '2026-12-01T09:00:00.000Z'), id: 'p9' }];
    localStorage.setItem('sowpost.board', JSON.stringify(b));
    const server = new FakeSyncServer({ board: b });
    server.holdPolls = true;
    const gate = installHolding(server, ['board', 'ahjs']);
    render(<App session={ADMIN} />);
    expect(screen.getByText('Cached Customer')).toBeTruthy();
    expect(screen.queryByText('Loading the board…')).toBeNull();
    await act(async () => {
      gate.release();
    });
    server.releasePoll();
  });
});
