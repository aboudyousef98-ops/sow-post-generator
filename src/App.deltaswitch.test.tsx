// @vitest-environment jsdom
// Phase 3 — the switch, end to end (plan §2.5). OFF is the default and must
// be the pre-Phase-3 save: whole-store PUTs, never a request to /ops. A queue
// left on disk by an ON session is handed to that legacy save and cleared.
// `?deltaSync=on|off` in the address bar flips it (stored on the device).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import type { Op } from './lib/deltaOps';
import { DELTA_SWITCH_KEY, resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { CLIENT_ID_KEY, OP_QUEUE_KEY, resetClientIdForTests } from './lib/opQueue';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';
const ALL_STORES = ['ahjs', 'board', 'extrawork', 'records'];

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let visibility: DocumentVisibilityState = 'visible';

function project(id: string, name: string, over: Partial<BoardProject> = {}): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id, ...over };
}
const boardWith = (...projects: BoardProject[]): BoardState => ({ ...emptyBoard(), projects });

const pill = () => document.querySelector('.status-pill .status-item') as HTMLElement;
const rowOf = (name: string) => screen.getByText(name).closest('tr')! as HTMLElement;
const rate = (name: string, stars: number) =>
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: `${stars} star${stars === 1 ? '' : 's'}` }));
const anyOps = (server: FakeSyncServer) => server.requests.filter((r) => /\/ops(\?|$)/.test(r.url));

async function mountOn(server: FakeSyncServer) {
  server.install();
  const utils = render(<App session={ADMIN} />);
  await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
  return utils;
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.stubGlobal('ResizeObserver', RO);
});
afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetDeltaSwitchForTests();
  window.history.replaceState(null, '', '/');
});

describe('switch OFF (the default: nothing stored, no URL parameter)', () => {
  it('mount uploads whole stores; an edit is a whole-board PUT; /ops is never called', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    await mountOn(server);

    // The pre-Phase-3 mount sync: GET + PUT of every store.
    expect(server.gets().map((r) => r.path).sort()).toEqual(ALL_STORES);
    await waitFor(() => expect(server.puts().map((r) => r.path).sort()).toEqual(ALL_STORES));

    const before = server.puts('board').length;
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.puts('board').length).toBe(before + 1));
    const body = server.puts('board').at(-1)!.body as BoardState;
    // The whole board, as today: every project (not a field), with the edit in it.
    expect(Array.isArray(body.projects)).toBe(true);
    expect(body.projects.find((p) => p.id === 'p1')).toMatchObject({ id: 'p1', name: 'Martha Thompson', rating: 3 });
    expect(Array.isArray(body.labels)).toBe(true);
    expect(server.board.projects[0].rating).toBe(3);

    // A poll and a page hide later: still nothing but the legacy endpoints.
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 30));
    });
    rate('Martha Thompson', 2);
    window.dispatchEvent(new Event('pagehide'));
    await waitFor(() => expect(server.board.projects[0].rating).toBe(2));

    expect(anyOps(server)).toHaveLength(0);
    // The delta machinery left no trace on the device.
    expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull();
    expect(localStorage.getItem(DELTA_BASE_KEY)).toBeNull();
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBeNull();
    expect(localStorage.getItem(CLIENT_ID_KEY)).toBeNull();
    expect(pill().title).toBe('Team synced');
  });

  it('a queue left by an ON session is applied, uploaded by the legacy save, then cleared with the marker', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    const leftover: Op[] = [
      { id: 'left-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['rating'], 4]] },
      {
        id: 'left-2',
        store: 'records',
        kind: 'create',
        coll: 'records',
        row: {
          id: 'r-left',
          status: 'draft',
          customer: 'Leftover Draft',
          notes: { design: 'typed while on' },
          createdAt: T0,
          updatedAt: T0,
        },
      },
    ];
    localStorage.setItem(OP_QUEUE_KEY, JSON.stringify({ v: 1, ops: leftover, sent: ['left-1'] }));
    localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));

    await mountOn(server);

    // Carried by the whole-store PUTs, not /ops.
    await waitFor(() => expect(server.board.projects[0].rating).toBe(4));
    await waitFor(() => expect(server.records.some((r) => r.id === 'r-left')).toBe(true));
    const boardPut = server.puts('board').at(-1)!.body as BoardState;
    expect(boardPut.projects.find((p) => p.id === 'p1')?.rating).toBe(4);
    expect(anyOps(server)).toHaveLength(0);
    // Cleared only after the uploads landed.
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
    await waitFor(() => expect(localStorage.getItem(DELTA_BASE_KEY)).toBeNull());
  });

  it('a leftover queue whose legacy upload fails stays on disk until an upload lands', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    localStorage.setItem(
      OP_QUEUE_KEY,
      JSON.stringify({ v: 1, ops: [{ id: 'left-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['rating'], 4]] }] }),
    );
    server.install();
    const realHandle = server.handle.bind(server);
    let failPuts = true;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        failPuts && init?.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch')) : realHandle(String(url), init),
      ),
    );
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().textContent).toMatch(/Not saved/));
    expect(localStorage.getItem(OP_QUEUE_KEY)).toContain('left-1');

    failPuts = false;
    await act(async () => {
      window.dispatchEvent(new Event('focus')); // the tick retries the failed push
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() => expect(server.board.projects[0].rating).toBe(4));
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
    expect(anyOps(server)).toHaveLength(0);
  });
});

describe('the address bar flips it', () => {
  it('?deltaSync=on: stored, stripped, and the same edit goes to /ops only', async () => {
    window.history.replaceState(null, '', '/?deltaSync=on');
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    await mountOn(server);

    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBe('on');
    expect(window.location.search).toBe('');
    // First ON boot: the one-time legacy upload of every store, then the marker.
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(DELTA_BASE_KEY) ?? '{}')).toEqual({
        board: true,
        records: true,
        ahjs: true,
        extrawork: true,
      }),
    );
    const putsBefore = server.puts().length;

    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    const ops = server.opsRequests('board');
    expect(ops).toHaveLength(1);
    expect(ops[0].ops.find((o) => o.kind === 'set')).toMatchObject({ coll: 'projects', rowId: 'p1' });
    expect(server.puts()).toHaveLength(putsBefore);
  });

  it('?deltaSync=off turns a stored ON back off: stored, edits are whole-store PUTs, the marker is cleared', async () => {
    localStorage.setItem(DELTA_SWITCH_KEY, 'on');
    localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
    window.history.replaceState(null, '', '/?deltaSync=off');
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    await mountOn(server);

    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBe('off');
    expect(window.location.search).toBe('');
    await waitFor(() => expect(server.puts().map((r) => r.path).sort()).toEqual(ALL_STORES));
    await waitFor(() => expect(localStorage.getItem(DELTA_BASE_KEY)).toBeNull());

    const before = server.puts('board').length;
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.puts('board').length).toBe(before + 1));
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(anyOps(server)).toHaveLength(0);
  });

  it('the build default VITE_DELTA_SYNC_DEFAULT=on turns it on without anything stored', async () => {
    vi.stubEnv('VITE_DELTA_SYNC_DEFAULT', 'on');
    localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    await mountOn(server);
    expect(server.puts()).toHaveLength(0);
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(server.puts()).toHaveLength(0);
  });
});
