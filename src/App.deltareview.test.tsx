// @vitest-environment jsdom
// Phase 3 review fixes, switch ON, through the real UI against the fake server
// (lib/__fixtures__/fakeSyncServer.ts). One block per review finding:
//   1. Compose writes back only what Compose changed (diff base → current);
//   2. (Undo toasts built from old copies — see App.deltarestore.test.tsx);
//   3. first ON boot: a legacy save that fails during the transition is
//      retried until it lands and is never wiped by a snapshot rebase;
//   4. an /ops answer arriving after a newer poll snapshot never patches in
//      older rows; the etag is forgotten and the store is pulled at once;
//   5. refused ops (invalid / missing): memory is re-based on the server
//      promptly, one toast, the pill is not green over the unsaved change;
//   6. the page-hide flush never re-sends ops already in flight with keepalive;
//   7. /ops answering 405 / 501 (an older deploy) → automatic fallback, and
//      the mode line says so on both layouts.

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
import { blankRecord } from './lib/record';
import { defaultSettings } from './lib/storage';
import type { PostRecord, Session } from './types';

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
const boardWith = (...projects: BoardProject[]): BoardState => ({ ...emptyBoard(), projects });

function draft(id: string, customerName: string, over: Partial<PostRecord> = {}): PostRecord {
  const r = blankRecord('Aboud Yousef', defaultSettings());
  return {
    ...r,
    id,
    sf: { ...r.sf, customerName },
    notes: { ...r.notes, design: 'old design' },
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

const pill = () => document.querySelector('.status-pill .status-item') as HTMLElement;
const rowOf = (name: string) => screen.getByText(name).closest('tr')! as HTMLElement;
const rate = (name: string, stars: number) =>
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: `${stars} star${stars === 1 ? '' : 's'}` }));
const poll = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 30));
  });
};
const settle = async (ms = 30) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
const cachedBoard = (): BoardState => JSON.parse(localStorage.getItem('sowpost.board') ?? '{"projects":[]}');
const cachedProject = (id: string) => cachedBoard().projects.find((p) => p.id === id);
const cachedRecord = (id: string): PostRecord | undefined =>
  (JSON.parse(localStorage.getItem('sowpost.records') ?? '[]') as PostRecord[]).find((r) => r.id === id);
const setOps = (ops: Op[]) => ops.filter((o): o is SetOp => o.kind === 'set');
const allPaths = (ops: Op[]) => setOps(ops).flatMap((o) => [...(o.set ?? []).map(([p]) => p.join('.')), ...(o.unset ?? []).map((p) => p.join('.'))]);
const pollsyncs = (server: FakeSyncServer) => server.requests.filter((r) => r.path === 'pollsync');

async function mountOn(server: FakeSyncServer, session: Session = ADMIN) {
  server.install();
  const utils = render(<App session={session} />);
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

// ---- 1. Compose ------------------------------------------------------------

describe('finding 1 — Compose sends diff(base → current), never its whole old record', () => {
  async function openDraftInCompose(server: FakeSyncServer, name: string) {
    await mountOn(server);
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    fireEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
    fireEvent.click(await screen.findByText(name));
    await waitFor(() => expect((screen.getByLabelText(/Customer name/) as HTMLInputElement).value).toBe(name));
  }

  it('idle draft, another device edits another field, "New post": that field survives on the server', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await openDraftInCompose(server, 'Rita Draft');

    server.otherDevice('records', [
      { id: 'other-1', store: 'records', kind: 'set', coll: 'records', rowId: 'r1', set: [[['notes', 'homeowner'], 'teammate note']] },
    ]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));

    fireEvent.click(screen.getByText(/New post/));
    await settle(800); // past the records debounce

    expect(allPaths(server.opsRequests('records').flatMap((r) => r.ops))).not.toContain('notes.homeowner');
    expect(server.records[0].notes.homeowner).toBe('teammate note');
    expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note');
    expect(server.puts()).toHaveLength(0);
  });

  it('idle draft deleted on another device, "New post": the draft is NOT brought back', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await openDraftInCompose(server, 'Rita Draft');

    const gone = '2026-12-18T10:00:00.000Z';
    server.otherDevice('records', [
      { id: 'other-del', store: 'records', kind: 'set', coll: 'records', rowId: 'r1', set: [[['deletedAt'], gone]] },
    ]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.deletedAt).toBe(gone));

    fireEvent.click(screen.getByText(/New post/));
    await settle(800);

    expect(server.records[0].deletedAt).toBe(gone);
    expect(allPaths(server.opsRequests('records').flatMap((r) => r.ops))).not.toContain('deletedAt');
    expect(cachedRecord('r1')?.deletedAt).toBe(gone);
  });

  it('typing field A while another device changed field B keeps both; then typing B: the later write wins', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await openDraftInCompose(server, 'Rita Draft');

    server.otherDevice('records', [
      { id: 'other-1', store: 'records', kind: 'set', coll: 'records', rowId: 'r1', set: [[['notes', 'homeowner'], 'teammate note']] },
    ]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));

    // Field A (the 500 ms autosave sends it).
    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'new design' } });
    await waitFor(() => expect(server.records[0].notes.design).toBe('new design'));
    expect(server.records[0].notes.homeowner).toBe('teammate note');
    expect(allPaths(server.opsRequests('records').flatMap((r) => r.ops))).not.toContain('notes.homeowner');
    await waitFor(() => expect(cachedRecord('r1')?.notes).toMatchObject({ design: 'new design', homeowner: 'teammate note' }));

    // Field B, typed later on this device: this write wins.
    fireEvent.change(screen.getByLabelText(/Homeowner Feedback/i), { target: { value: 'my note' } });
    await waitFor(() => expect(server.records[0].notes.homeowner).toBe('my note'));
    expect(server.records[0].notes.design).toBe('new design');
  });

  it('the leave-flush (page hide inside the autosave window) sends only the typed field', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await openDraftInCompose(server, 'Rita Draft');

    server.otherDevice('records', [
      { id: 'other-1', store: 'records', kind: 'set', coll: 'records', rowId: 'r1', set: [[['notes', 'homeowner'], 'teammate note']] },
    ]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));

    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'typed then hid' } });
    setVisibility('hidden'); // inside the 500 ms window
    await waitFor(() => expect(server.records[0].notes.design).toBe('typed then hid'));
    expect(server.records[0].notes.homeowner).toBe('teammate note');
    const req = server.opsRequests('records');
    expect(req.length).toBeGreaterThan(0);
    expect(req[0].keepalive).toBe(true);
    expect(allPaths(req.flatMap((r) => r.ops))).not.toContain('notes.homeowner');
    setVisibility('visible');
  });

  it('a brand-new draft is a create', async () => {
    const server = new FakeSyncServer();
    switchOn();
    await mountOn(server);
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    fireEvent.change(screen.getByLabelText(/Customer name/), { target: { value: 'Brand New' } });
    fireEvent.click(screen.getByText(/New post/));
    await waitFor(() => expect(server.records).toHaveLength(1));
    expect(server.opsRequests('records')[0].ops.map((o) => o.kind)).toEqual(['create']);
    expect(server.records[0].sf.customerName).toBe('Brand New');
  });
});

// ---- 3. first ON boot ----------------------------------------------------------

describe('finding 3 — first ON boot: an edit whose legacy save fails during the transition', () => {
  it('is retried until it lands, the store flips only then, and no snapshot rebase wipes it', async () => {
    const server = new FakeSyncServer({
      board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')),
    });
    switchOn({ marker: false });
    server.holdPuts = true; // the one-time transition uploads wait
    server.install();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(server.puts()).toHaveLength(4));
    await waitFor(() => expect(screen.getByText('Martha Thompson')).toBeTruthy());

    // The edit, made while the board's transition upload is still on its way.
    rate('Martha Thompson', 3);
    await act(async () => {
      server.releasePuts();
      await new Promise((r) => setTimeout(r, 30));
    });
    // Its own legacy save fails.
    server.putStatusQueue = [500];
    await settle(600); // the board debounce (400 ms) → the failing PUT
    await waitFor(() => expect(server.puts('board').length).toBe(2));
    expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBeNull();
    // Still on the legacy save: the marker waits for the last legacy save.
    expect(JSON.parse(localStorage.getItem(DELTA_BASE_KEY) ?? '{}').board).not.toBe(true);
    expect(cachedProject('p1')?.rating).toBe(3);

    // Something new on the server, so the next poll carries a board snapshot;
    // the tick also retries the failed save.
    server.otherDevice('board', [
      { id: 'other-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p2', set: [[['coordinator'], 'Omar Rajab']] },
    ]);
    await poll();
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(3));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(DELTA_BASE_KEY) ?? '{}').board).toBe(true));

    // Now in delta mode: snapshots (with nothing queued for p1) never wipe it …
    server.otherDevice('board', [
      { id: 'other-2', store: 'board', kind: 'set', coll: 'projects', rowId: 'p2', set: [[['coordinator'], 'Sara Ali']] },
    ]);
    await poll();
    await poll();
    await waitFor(() => expect(cachedProject('p2')?.coordinator).toBe('Sara Ali'));
    expect(cachedProject('p1')?.rating).toBe(3);
    // … and the next edit is an op.
    const putsBefore = server.puts('board').length;
    rate('Martha Thompson', 2);
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(2));
    expect(server.opsRequests('board').length).toBeGreaterThan(0);
    expect(server.puts('board')).toHaveLength(putsBefore);
  });
});

// ---- 4. ack after a newer snapshot ---------------------------------------------

describe('finding 4 — an /ops answer that arrives after a newer poll snapshot', () => {
  it('does not patch in the older row (a teammate field stays), forgets the etag and pulls at once', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    switchOn();
    await mountOn(server);

    server.holdOpsAnswer = true; // applied at once, the answer waits
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    // A teammate changes the same row AFTER the write; this tab polls it in.
    server.otherDevice('board', [
      { id: 'other-1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['coordinator'], 'Omar Rajab']] },
    ]);
    await poll();
    await waitFor(() => expect(cachedProject('p1')).toMatchObject({ rating: 3, coordinator: 'Omar Rajab' }));

    // The late answer: its touched row is OLDER than what the poll brought.
    const before = pollsyncs(server).length;
    server.holdNextPoll = true;
    await act(async () => {
      server.releaseOps();
      await new Promise((r) => setTimeout(r, 30));
    });
    // Pulled at once (no focus, no tick) …
    await waitFor(() => expect(pollsyncs(server).length).toBeGreaterThan(before));
    // … asking for the board afresh (its etag forgotten) …
    const lastAsk = pollsyncs(server).at(-1)!.body as { etags?: Record<string, string> };
    expect(lastAsk.etags?.board).toBeUndefined();
    // … and meanwhile memory was not patched with the older row.
    expect(cachedProject('p1')).toMatchObject({ rating: 3, coordinator: 'Omar Rajab' });
    expect(screen.getByText('Omar Rajab', { exact: false })).toBeTruthy();
    await act(async () => {
      server.releasePoll();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(cachedProject('p1')).toMatchObject({ rating: 3, coordinator: 'Omar Rajab' });
    await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
  });

  it('a row deleted elsewhere after the write does not reappear when the late answer lands', async () => {
    const server = new FakeSyncServer({
      board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')),
    });
    switchOn();
    await mountOn(server);

    server.holdOpsAnswer = true;
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(3));
    const gone = '2026-12-18T10:00:00.000Z';
    server.otherDevice('board', [
      { id: 'other-del', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['deletedAt'], gone]] },
    ]);
    await poll();
    await waitFor(() => expect(screen.queryByText('Martha Thompson')).toBeNull());

    await act(async () => {
      server.releaseOps();
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(cachedProject('p1')?.deletedAt).toBe(gone);
    await poll();
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(server.board.projects.find((p) => p.id === 'p1')!.deletedAt).toBe(gone);
  });
});

// ---- 5. refused ops ------------------------------------------------------------

describe('finding 5 — refused ops (invalid / missing)', () => {
  for (const status of ['invalid', 'missing'] as const) {
    it(`${status}: one toast, the pill is not green while the change is on screen, memory re-based promptly`, async () => {
      const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
      switchOn();
      await mountOn(server);
      // One poll first, so this tab holds the board's etag and the refusing
      // answer is IN STEP: the re-pull below is caused by the refusal alone.
      await poll();
      expect(pollsyncs(server).at(-1)).toBeTruthy();

      server.refuseOp = (op) => (op.kind === 'set' ? status : undefined);
      server.holdNextPoll = true; // hold the re-pull the answer asks for
      const before = pollsyncs(server).length;
      rate('Martha Thompson', 3);
      await waitFor(() => expect(server.opsAnswers.length).toBe(1));
      expect(server.opsAnswers[0].results.some((r) => r.status === status)).toBe(true);

      // Pulled at once, store asked afresh.
      await waitFor(() => expect(pollsyncs(server).length).toBeGreaterThan(before));
      expect((pollsyncs(server).at(-1)!.body as { etags?: Record<string, string> }).etags?.board).toBeUndefined();
      // While the re-pull is out, the unsaved rating may still be on screen:
      // the pill must not say synced.
      await settle(30);
      expect(pill().title).not.toMatch(/^Team synced/);
      expect(pill().textContent).not.toBe('Synced');

      await act(async () => {
        server.releasePoll();
        await new Promise((r) => setTimeout(r, 30));
      });
      // Memory = the server's copy: the refused rating is gone.
      await waitFor(() => expect(cachedProject('p1')?.rating).toBeNull());
      await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
      expect(server.board.projects[0].rating).toBeNull();
      // Exactly one toast for the answer.
      const text = status === 'invalid' ? 'One change could not be saved.' : /no longer on the team copy/;
      expect(screen.getAllByText(text)).toHaveLength(1);
      expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull();
    });
  }
});

// ---- 6. page hide with a request already in flight ------------------------------

describe('finding 6 — page hide while an /ops request is in flight with keepalive', () => {
  it('the in-flight ops are not sent a second time; a later unsent op still goes', async () => {
    const server = new FakeSyncServer({
      board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')),
    });
    switchOn();
    await mountOn(server);

    server.holdOps = true;
    rate('Martha Thompson', 3);
    await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
    expect(server.opsRequests('board')[0].keepalive).toBe(true);
    const inFlight = new Set(server.opsRequests('board')[0].ops.map((o) => o.id));

    rate('Karan Staggers', 2); // queued, on its debounce
    window.dispatchEvent(new Event('pagehide'));
    setVisibility('hidden');

    const all = server.opsRequests('board');
    expect(all).toHaveLength(2);
    const second = all[1];
    expect(second.keepalive).toBe(true);
    expect(second.ops.some((o) => inFlight.has(o.id))).toBe(false);
    expect(setOps(second.ops).map((o) => o.rowId)).toEqual(['p2']);

    await act(async () => {
      server.releaseOps();
      await new Promise((r) => setTimeout(r, 30));
    });
    setVisibility('visible');
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
    for (const id of inFlight) expect(server.appliedCount.get(id)).toBe(1);
    const sentIds = server.opsRequests('board').flatMap((r) => r.ops.map((o) => o.id));
    expect(new Set(sentIds).size).toBe(sentIds.length);
  });
});

// ---- 7. an older deploy answering 405 / 501 --------------------------------------

describe('finding 7 — /ops answering 405 / 501 → automatic fallback', () => {
  for (const mode of ['405', '501'] as const) {
    it(`${mode} on the web: the edit reaches the team by PUT and the mode line says whole store`, async () => {
      const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
      server.opsMode = mode;
      switchOn();
      await mountOn(server);

      rate('Martha Thompson', 3);
      await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
      await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
      expect(server.puts('board').length).toBeGreaterThan(0);
      await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
      await waitFor(() => expect(pill().title).toMatch(/Sync mode: whole store \(this server does not support/));
    });
  }

  it('405 on the phone: the account sheet carries the same mode line', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson')) });
    server.opsMode = '405';
    switchOn();
    server.install();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(document.querySelector('.m-tabbar')).not.toBeNull());

    const row = (await screen.findByText('Martha Thompson')).closest('tr')! as HTMLElement;
    fireEvent.click(row.querySelector('.m-cell-stars')!);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Rating' })).getByRole('button', { name: '3 stars' }));
    await waitFor(() => expect(server.board.projects[0].rating).toBe(3));
    expect(server.opsRequests('board')).toHaveLength(1);
    expect(server.puts('board').length).toBeGreaterThan(0);

    await waitFor(() => expect(document.querySelector('.m-account-btn')!.getAttribute('aria-label')).toMatch(/Synced/));
    fireEvent.click(document.querySelector('.m-account-btn')!);
    const detail = document.querySelector('.m-account-status .m-account-detail')!.textContent ?? '';
    expect(detail).toMatch(/Sync mode: whole store \(this server does not support changed fields yet\)/);
  });
});
