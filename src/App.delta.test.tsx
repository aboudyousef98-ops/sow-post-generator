// @vitest-environment jsdom
// Phase 3 — "save only what changed", switch ON (plan §2.1–2.6).
//
// Every test runs the real App against an in-memory fake server
// (lib/__fixtures__/fakeSyncServer.ts) whose /ops applies the REAL
// deltaOps.applyOps in server mode behind a replay log. "Another device" is
// the test mutating the fake server directly between polls.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import type { Op, SetOp } from './lib/deltaOps';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { OP_QUEUE_KEY, resetClientIdForTests } from './lib/opQueue';
import type { Ahj, Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let visibility: DocumentVisibilityState = 'visible';
let online = true;

function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  document.dispatchEvent(new Event('visibilitychange'));
}

function switchOn({ marker = true }: { marker?: boolean } = {}) {
  localStorage.setItem('sowpost.deltaSync', 'on');
  if (marker) {
    localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
  }
  resetDeltaSwitchForTests();
}

function project(id: string, name: string, over: Partial<BoardProject> = {}): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id, ...over };
}

function boardWith(...projects: BoardProject[]): BoardState {
  return { ...emptyBoard(), projects };
}

const pill = () => document.querySelector('.status-pill .status-item') as HTMLElement;
const rowOf = (name: string) => screen.getByText(name).closest('tr')! as HTMLElement;
const rate = (name: string, stars: number) =>
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: `${stars} star${stars === 1 ? '' : 's'}` }));
/** One poll now (focus pulls; the 10 s tick is too slow for a test). */
const poll = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 30));
  });
};
const cachedBoard = (): BoardState => JSON.parse(localStorage.getItem('sowpost.board') ?? '{"projects":[]}');
const cachedProject = (id: string) => cachedBoard().projects.find((p) => p.id === id);
const setOps = (ops: Op[]) => ops.filter((o): o is SetOp => o.kind === 'set');
const contentPaths = (op: SetOp) => (op.set ?? []).map(([p]) => p.join('.')).filter((p) => p !== 'updatedBy');
const storedQueue = (): Op[] => JSON.parse(localStorage.getItem(OP_QUEUE_KEY) ?? '{"ops":[]}').ops;

async function mountOn(server: FakeSyncServer, session: Session | undefined = ADMIN) {
  server.install();
  const utils = render(session ? <App session={session} /> : <App />);
  await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
  return utils;
}

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  visibility = 'visible';
  online = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  vi.stubGlobal('ResizeObserver', RO);
  // jsdom has no scrollIntoView (the Requirements tab scrolls to a new post).
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (navigator as unknown as Record<string, unknown>).onLine;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetDeltaSwitchForTests();
});

describe('switch ON: an edit is a small op, not a whole store', () => {
  it('sends ONE set op with only the changed field, no updatedAt, and never a whole-store PUT', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    // Mount: downloads, no uploads.
    expect(server.gets().map((r) => r.path).sort()).toEqual(['ahjs', 'board', 'extrawork', 'records']);
    expect(server.puts()).toHaveLength(0);

    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
    const { ops } = server.opsRequests('board')[0];
    const sets = setOps(ops);
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ coll: 'projects', rowId: 'p1' });
    expect(contentPaths(sets[0])).toEqual(['rating']);
    expect(JSON.stringify(ops)).not.toContain('updatedAt');
    // Anything else in the body is the activity entry for the edit.
    expect(ops.filter((o) => o.kind !== 'set').every((o) => o.kind === 'activity')).toBe(true);

    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(server.puts()).toHaveLength(0);
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
  });

  it('first ON boot: the one-time legacy upload of every store, the marker is written, then edits are ops', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn({ marker: false });
    await mountOn(server);

    expect(server.puts().map((r) => r.path).sort()).toEqual(['ahjs', 'board', 'extrawork', 'records']);
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(DELTA_BASE_KEY) ?? '{}')).toEqual({
        board: true,
        records: true,
        ahjs: true,
        extrawork: true,
      }),
    );
    const putsBefore = server.puts().length;

    rate('Martha Thompson', 2);
    await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
    await waitFor(() => expect(server.board.projects[0].rating).toBe(2));
    expect(server.puts()).toHaveLength(putsBefore);
  });
});

describe('two devices, one project', () => {
  it('different fields: both survive, on the server and on this device', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    // Another device renames the project (field B) …
    server.otherDevice('board', [
      { id: 'other-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['coordinator'], 'Omar Rajab']] },
    ]);
    // … while this device, not having polled yet, rates it (field A).
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(server.board.projects[0].coordinator).toBe('Omar Rajab');

    await poll();
    await waitFor(() => expect(cachedProject('p1')).toMatchObject({ rating: 3, coordinator: 'Omar Rajab' }));
  });

  it('same field: the later arrival at the server wins, and this device converges to it', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    // The other device writes first, this device's op arrives later → this device wins.
    server.otherDevice('board', [
      { id: 'other-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['rating'], 1]] },
    ]);
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));

    // Now the other device writes after this one → it wins, and we follow.
    server.otherDevice('board', [
      { id: 'other-2', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['rating'], 2]] },
    ]);
    await poll();
    await waitFor(() => expect(cachedProject('p1')?.rating).toBe(2));
    expect(server.board.projects[0].rating).toBe(2);
  });

  it('delete stays deleted: a stale edit is refused, the row disappears here, one toast says so', async () => {
    const server = new FakeSyncServer({
      board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')),
    });
    switchOn();
    await mountOn(server);

    server.otherDevice('board', [
      { id: 'other-del', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['deletedAt'], '2026-12-18T10:00:00.000Z']] },
    ]);
    rate('Martha Thompson', 3); // this device still shows it

    await waitFor(() => expect(screen.getByText(/deleted on another device/)).toBeTruthy());
    await waitFor(() => expect(screen.queryByText('Martha Thompson')).toBeNull());
    const row = server.board.projects.find((p) => p.id === 'p1')!;
    expect(row.deletedAt).toBe('2026-12-18T10:00:00.000Z');
    expect(row.rating).toBeNull();
    expect(cachedProject('p1')?.deletedAt).toBe('2026-12-18T10:00:00.000Z');
  });

  it('archived stays archived: a stale edit applies, the row stays archived', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    server.otherDevice('board', [
      { id: 'other-arch', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['archivedAt'], '2026-12-18T10:00:00.000Z']] },
    ]);
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(server.board.projects[0].archivedAt).toBe('2026-12-18T10:00:00.000Z');
    expect(screen.queryByText(/deleted on another device/)).toBeNull();
  });
});

describe('offline queue', () => {
  it('piles up, is stored, survives a reload, coalesces one field, and is sent in order once back online', async () => {
    const server = new FakeSyncServer({
      board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')),
    });
    switchOn();
    await mountOn(server);

    online = false;
    server.network = false;
    window.dispatchEvent(new Event('offline'));
    rate('Martha Thompson', 2);
    rate('Martha Thompson', 3); // same field again → still one rating op
    rate('Karan Staggers', 2);
    await new Promise((r) => setTimeout(r, 700)); // debounce passes; nothing can be sent

    expect(server.opsRequests()).toHaveLength(0);
    const stored = storedQueue();
    const ratingOps = setOps(stored).filter((o) => o.rowId === 'p1');
    expect(ratingOps).toHaveLength(1);
    expect(ratingOps[0].set).toContainEqual([['rating'], 3]);
    expect(screen.getAllByText(/Offline · \d+ waiting/).length).toBeGreaterThan(0);

    // Reload while offline.
    cleanup();
    resetSyncEtags();
    resetDeltaSwitchForTests();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().textContent).toMatch(/Offline · \d+ waiting|Not saved/));
    expect(cachedProject('p1')?.rating).toBe(3);

    // Back online: everything goes, in the order it was made.
    online = true;
    server.network = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(3));
    const sent = server.opsRequests('board').flatMap((r) => r.ops.map((o) => o.id));
    expect(sent).toEqual(stored.filter((o) => o.store === 'board').map((o) => o.id));
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    // Nothing is sent twice after the ack.
    await poll();
    await poll();
    const again = server.opsRequests('board').flatMap((r) => r.ops.map((o) => o.id));
    expect(again).toEqual(sent);
  });

  it('a lost answer is replayed and answered duplicate: applied once, queue empty', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    // Every /ops request asks for keepalive, and a keepalive request that
    // fails with a network error is retried once at once without it
    // (lib/api bodyFetch) — so two answers are lost here.
    server.ackLostTimes = 2;
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.opsRequests('board')).toHaveLength(2));
    await waitFor(() => expect(pill().textContent).toMatch(/Not saved/));
    expect(server.board.projects[0].rating).toBe(3); // it DID land

    await poll(); // the tick retries
    await waitFor(() => expect(server.opsRequests('board')).toHaveLength(3));
    const [first, , second] = server.opsRequests('board');
    expect(second.ops.map((o) => o.id)).toEqual(first.ops.map((o) => o.id));
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
    for (const id of first.ops.map((o) => o.id)) expect(server.appliedCount.get(id)).toBe(1);
    await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
    expect(cachedProject('p1')?.rating).toBe(3);
  });
});

describe('stale snapshot guard', () => {
  it('a poll that started before the ack does not flicker the edit away', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);
    // Something new on the server so the held poll carries a board snapshot.
    server.otherDevice('board', [
      { id: 'other-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['coordinator'], 'Omar Rajab']] },
    ]);

    server.holdNextPoll = true;
    window.dispatchEvent(new Event('focus')); // poll starts: the answer predates the edit
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull()); // acked

    const writes: string[] = [];
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    const original = proto.setItem;
    vi.spyOn(proto, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'sowpost.board') writes.push(v);
      original.call(this, k, v);
    });
    await act(async () => {
      server.releasePoll();
      await new Promise((r) => setTimeout(r, 30));
    });
    // The pre-ack snapshot (rating null) was dropped, never committed.
    for (const w of writes) expect((JSON.parse(w) as BoardState).projects.find((p) => p.id === 'p1')?.rating).toBe(3);
    expect(cachedProject('p1')?.rating).toBe(3);

    // The next tick re-asks and brings the real state (both fields).
    await poll();
    await waitFor(() => expect(cachedProject('p1')).toMatchObject({ rating: 3, coordinator: 'Omar Rajab' }));
  });
});

describe('page hide', () => {
  it('pending ops go at once with keepalive, once across beforeunload → pagehide → hidden', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    rate('Martha Thompson', 3);
    window.dispatchEvent(new Event('beforeunload'));
    window.dispatchEvent(new Event('pagehide'));
    setVisibility('hidden');

    const sent = server.opsRequests('board');
    expect(sent).toHaveLength(1); // synchronously, no debounce
    expect(sent[0].keepalive).toBe(true);
    await new Promise((r) => setTimeout(r, 700));
    expect(server.opsRequests('board')).toHaveLength(1); // the cancelled debounce does not resend
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
  });
});

describe('unsupported server → automatic fallback to the whole-store save', () => {
  for (const mode of ['404', 'html'] as const) {
    it(`/ops answering ${mode === '404' ? '404' : '200 with index.html'}: the edit still reaches the team by PUT, queue cleared`, async () => {
      const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
      server.opsMode = mode;
      switchOn();
      await mountOn(server);

      rate('Martha Thompson', 3);
      await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
      await waitFor(() => expect(server.puts('board').length).toBeGreaterThan(0));
      await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
      await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
      // The persisted switch is untouched (the next load tries delta again).
      expect(localStorage.getItem('sowpost.deltaSync')).toBe('on');

      // The rest of the session is legacy: the next edit is a PUT, not an op.
      rate('Martha Thompson', 2);
      await waitFor(() => expect(server.board.projects[0].rating).toBe(2));
      expect(server.opsRequests('board')).toHaveLength(1);
      // The mode line says the whole-store save is in use (review fix 6).
      expect(pill().title).toBe('Team synced\nSync mode: whole store (this server does not support changed fields yet)');
    });
  }
});

describe('storage full', () => {
  const BIG = ['sowpost.board', 'sowpost.records', 'sowpost.ahjs', 'sowpost.extrawork', OP_QUEUE_KEY];
  function fillDisk() {
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    const original = proto.setItem;
    vi.spyOn(proto, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (BIG.includes(k)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      original.call(this, k, v);
    });
  }

  it('the op is sent from memory; the pill says "No offline copy"', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);
    fillDisk();

    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull();
    await waitFor(() => expect(pill().textContent).toBe('No offline copy'));
    expect(pill().className).toContain('warn');
  });

  it('ops that cannot be stored AND cannot be sent: the pill says closing the page would lose them', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);
    fillDisk();
    server.opsStatusQueue = [503, 503, 503];

    rate('Martha Thompson', 3);
    await waitFor(() => expect(pill().textContent).toMatch(/Not saved · \d+ waiting/));
    expect(pill().title).toMatch(/only on this open page/);
    // Nothing lost while the page stays open: the next tick delivers it.
    server.opsStatusQueue = [];
    await poll();
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
  });
});

describe('drafts, hours and requirements are ops too', () => {
  it('a Compose draft: create, then a field set — never a records PUT', async () => {
    const server = new FakeSyncServer();
    switchOn();
    // (Passing `undefined` would hit mountOn's default session and open the
    // Board, so go to Compose explicitly.)
    await mountOn(server);
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));

    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'AC disconnect 200A' } });
    await waitFor(() => expect(server.records).toHaveLength(1));
    expect(server.opsRequests('records')[0].ops[0].kind).toBe('create');

    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'AC disconnect 200A, Square D' } });
    await waitFor(() => expect(server.records[0].notes.design).toBe('AC disconnect 200A, Square D'));
    const last = server.opsRequests('records').at(-1)!.ops;
    expect(setOps(last).flatMap(contentPaths)).toContain('notes.design');
    expect(server.puts()).toHaveLength(0);
  });

  it('hours: logging an entry is a create op on extrawork', async () => {
    const server = new FakeSyncServer();
    switchOn();
    await mountOn(server);

    fireEvent.click(screen.getByRole('button', { name: 'Extra Work' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Log hours' }));
    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: '2026-12-14' } });
    fireEvent.change(screen.getByLabelText(/Extra hours/), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText(/Description of work/), { target: { value: 'BOS tool' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(server.extrawork.entries).toHaveLength(1));
    expect(server.extrawork.entries[0]).toMatchObject({ hours: 3, description: 'BOS tool', username: 'aboudyousef' });
    expect(server.opsRequests('extrawork')[0].ops.map((o) => o.kind)).toEqual(['create']);
    expect(server.puts()).toHaveLength(0);
  });

  it('requirements: a post add is a childCreate, a post edit a childSet', async () => {
    const houston: Ahj = {
      id: 'ahj-h',
      name: 'Houston',
      aliases: [],
      posts: [],
      createdAt: T0,
      createdBy: 'Aboud Yousef',
      updatedAt: T0,
    } as unknown as Ahj;
    const server = new FakeSyncServer({ ahjs: [houston] });
    switchOn();
    await mountOn(server);

    fireEvent.click(screen.getByRole('button', { name: 'Requirements' }));
    fireEvent.click(await screen.findByText('Houston'));
    fireEvent.change(screen.getByPlaceholderText(/Post a new requirement/), { target: { value: 'Original text.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post' }));
    await waitFor(() => expect(server.ahjs[0].posts).toHaveLength(1));
    expect(server.opsRequests('ahjs')[0].ops.map((o) => o.kind)).toEqual(['childCreate']);

    fireEvent.click(screen.getByText('Edit'));
    const editBox = screen.getAllByRole('textbox').find((b) => (b as HTMLTextAreaElement).value === 'Original text.')!;
    fireEvent.change(editBox, { target: { value: 'New text.' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(server.ahjs[0].posts[0].text).toBe('New text.'));
    const kinds = server.opsRequests('ahjs').flatMap((r) => r.ops.map((o) => o.kind));
    expect(kinds).toContain('childSet');
    expect(server.puts()).toHaveLength(0);
  });
});
