// @vitest-environment jsdom
// Phase 2.5 — switching between the phone app and the web layout (a tablet
// rotated, a laptop window resized) must not lose work (CLAUDE.md "Phone vs
// web layout rule"). The layout latch holds a switch while typed, unsent text
// is on screen; Compose saves itself and does not hold it; a switch alone
// never re-uploads anything, with the delta switch OFF or ON.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { installFakeViewport } from './lib/__fixtures__/fakeViewport';
import { resetTypingTrackerForTests } from './lib/layoutLatch';
import { resetClientIdForTests } from './lib/opQueue';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function project(id: string, name: string): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id };
}
const boardWith = (...projects: BoardProject[]): BoardState => ({ ...emptyBoard(), projects });

const isPhone = () => document.querySelector('.m-tabbar') !== null;
const isWeb = () => document.querySelector('header.topbar') !== null;

/** The tablet of the owner's table: 820×1180 upright (phone), 1180×820 sideways (web). */
const TABLET_UPRIGHT = { width: 820, height: 1180, coarse: true };
const TABLET_SIDEWAYS = { width: 1180, height: 820, coarse: true };

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function switchOn() {
  localStorage.setItem('sowpost.deltaSync', 'on');
  localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
  resetDeltaSwitchForTests();
}

/** Mount and wait for the first sync (and, switch OFF, its whole-store upload) to finish. */
async function mount(server: FakeSyncServer) {
  server.install();
  render(<App session={ADMIN} />);
  await waitFor(() => expect(server.gets().length).toBeGreaterThanOrEqual(4));
  // Wait until the request log is quiet (mount PUTs with the switch OFF).
  let n = -1;
  while (n !== server.requests.length) {
    n = server.requests.length;
    await settle(250);
  }
}

const writes = (server: FakeSyncServer) =>
  server.requests.filter((r) => r.method === 'PUT' || /\/ops(\?|$)/.test(r.url)).length;

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  resetTypingTrackerForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  vi.stubGlobal('ResizeObserver', RO);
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

describe('a switch waits for typed, unsent text', () => {
  it('web → phone: a half-typed SOW note keeps the web layout until it is posted', async () => {
    const vp = installFakeViewport(TABLET_SIDEWAYS);
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    await mount(server);
    expect(isWeb()).toBe(true);
    expect(document.documentElement.dataset.layout).toBe('web');

    fireEvent.click(screen.getByRole('button', { name: 'SOW Notes' }));
    const box = screen.getByLabelText('New note') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Check the meter spec before Friday' } });

    // The tablet turns upright: the device now wants the phone app.
    act(() => vp.rotate());
    await settle(1200); // past a latch re-check
    expect(isWeb()).toBe(true);
    expect(isPhone()).toBe(false);
    expect((screen.getByLabelText('New note') as HTMLTextAreaElement).value).toBe('Check the meter spec before Friday');

    // Posting clears the box → the phone app appears.
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(isPhone()).toBe(true));
    expect(document.documentElement.dataset.layout).toBe('phone');
    // The note itself was saved, once.
    await waitFor(() =>
      expect(JSON.stringify(server.ahjs)).toContain('Check the meter spec before Friday'),
    );
  });

  it('web → phone: clearing the box by hand also releases it', async () => {
    const vp = installFakeViewport(TABLET_SIDEWAYS);
    await mount(new FakeSyncServer());
    fireEvent.click(screen.getByRole('button', { name: 'SOW Notes' }));
    fireEvent.change(screen.getByLabelText('New note'), { target: { value: 'x' } });
    act(() => vp.rotate());
    await settle(50);
    expect(isWeb()).toBe(true);
    fireEvent.change(screen.getByLabelText('New note'), { target: { value: '' } });
    await waitFor(() => expect(isPhone()).toBe(true));
  });

  it('phone → web: a name half-typed in a phone sheet keeps the phone app until it is added', async () => {
    const vp = installFakeViewport(TABLET_UPRIGHT);
    await mount(new FakeSyncServer());
    expect(isPhone()).toBe(true);

    fireEvent.click(within(document.querySelector('.m-tabbar') as HTMLElement).getByRole('button', { name: /Admin/ }));
    fireEvent.click(document.querySelector('.m-admin-row') as HTMLElement);
    const input = screen.getByPlaceholderText('Add a name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Layla Haddad' } });

    act(() => vp.rotate()); // sideways: the device wants the web layout
    await settle(1200);
    expect(isPhone()).toBe(true);
    expect((screen.getByPlaceholderText('Add a name') as HTMLInputElement).value).toBe('Layla Haddad');

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(isWeb()).toBe(true));
    expect(isPhone()).toBe(false);
    expect(document.documentElement.dataset.layout).toBe('web');
  });

  it('a search box never holds the switch', async () => {
    const vp = installFakeViewport(TABLET_UPRIGHT);
    await mount(new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) }));
    const search = document.querySelector('.m-app input[type="search"]') as HTMLInputElement;
    expect(search).not.toBeNull();
    fireEvent.change(search, { target: { value: 'mar' } });
    act(() => vp.rotate());
    await waitFor(() => expect(isWeb()).toBe(true));
  });

  it('a laptop window dragged across 480 px switches at once when nothing is typed', async () => {
    const vp = installFakeViewport({ width: 1280, height: 800, coarse: false });
    await mount(new FakeSyncServer());
    expect(isWeb()).toBe(true);
    act(() => vp.set({ width: 480 }));
    await waitFor(() => expect(isPhone()).toBe(true));
    act(() => vp.set({ width: 844, height: 390 })); // a short mouse window is web
    await waitFor(() => expect(isWeb()).toBe(true));
  });
});

describe('Compose saves itself across a switch', () => {
  for (const mode of ['OFF', 'ON'] as const) {
    it(`a draft typed < 0.5 s before the switch is saved (delta switch ${mode})`, async () => {
      if (mode === 'ON') switchOn();
      const vp = installFakeViewport({ width: 1280, height: 800, coarse: false });
      const server = new FakeSyncServer();
      await mount(server);
      fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
      fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'AC disconnect 200A' } });

      // Inside the 500 ms autosave window: not saved yet.
      expect(server.records).toHaveLength(0);
      act(() => vp.set({ width: 400 }));
      // Compose is App state (autosaved) — it does not hold the switch.
      expect(isPhone()).toBe(true);

      await waitFor(() => expect(server.records.map((r) => r.notes.design)).toEqual(['AC disconnect 200A']));
      // And it is a draft on this device too.
      const stored = JSON.parse(localStorage.getItem('sowpost.records') ?? '[]') as { notes?: { design?: string } }[];
      expect(stored.some((r) => r.notes?.design === 'AC disconnect 200A')).toBe(true);
      if (mode === 'ON') expect(server.puts('records')).toHaveLength(0);
    });
  }
});

describe('a switch never saves anything twice', () => {
  for (const mode of ['OFF', 'ON'] as const) {
    it(`a board edit made just before a switch is saved once (delta switch ${mode})`, async () => {
      if (mode === 'ON') switchOn();
      const vp = installFakeViewport(TABLET_SIDEWAYS);
      const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
      await mount(server);
      const putsBefore = server.puts().length;
      const boardPutsBefore = server.puts('board').length;
      const opsBefore = server.opsRequests().length;

      const row = screen.getByText('Martha Thompson').closest('tr')! as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: '3 stars' }));
      act(() => vp.rotate()); // inside the push debounce
      await waitFor(() => expect(isPhone()).toBe(true));
      await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
      await settle(1500); // past every debounce: anything else would have gone by now

      if (mode === 'OFF') {
        expect(server.puts('board').length).toBe(boardPutsBefore + 1);
        expect(server.puts().length).toBe(putsBefore + 1);
        expect(server.opsRequests()).toHaveLength(0);
      } else {
        expect(server.opsRequests().length).toBe(opsBefore + 1);
        expect(server.puts()).toHaveLength(0);
      }
    });

    it(`switching back and forth with nothing typed sends nothing (delta switch ${mode})`, async () => {
      if (mode === 'ON') switchOn();
      const vp = installFakeViewport(TABLET_SIDEWAYS);
      const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
      await mount(server);
      const before = writes(server);
      for (let i = 0; i < 4; i++) {
        act(() => vp.rotate());
        await settle(50);
      }
      expect(isWeb()).toBe(true);
      await settle(1500);
      expect(writes(server)).toBe(before);
    });
  }
});

describe('compact sideways-phone header: <html data-phone-short> (review M3)', () => {
  const short = () => document.documentElement.hasAttribute('data-phone-short');

  it('a phone held sideways gets it; upright with the keyboard open does NOT (the old max-height query did)', async () => {
    const vp = installFakeViewport({ width: 390, height: 844, coarse: true });
    await mount(new FakeSyncServer());
    expect(isPhone()).toBe(true);
    expect(short()).toBe(false);

    // The keyboard opens: viewport 390×400, the screen is still 390×844.
    act(() => vp.set({ height: 400 }));
    await settle();
    expect(isPhone()).toBe(true);
    expect(short()).toBe(false);

    act(() => vp.set({ height: 844 }));
    act(() => vp.rotate());
    await waitFor(() => expect(short()).toBe(true));
    expect(isPhone()).toBe(true);
  });

  it('the web layout never carries it, and it goes away when the shell does', async () => {
    const vp = installFakeViewport({ width: 844, height: 390, coarse: true });
    await mount(new FakeSyncServer());
    expect(short()).toBe(true);
    // A mouse plugged in: web layout at 844 wide.
    act(() => vp.set({ coarse: false }));
    await waitFor(() => expect(isWeb()).toBe(true));
    expect(short()).toBe(false);
  });
});
