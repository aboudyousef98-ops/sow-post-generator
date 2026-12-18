// @vitest-environment jsdom
// Phase 2 review S3: every new PHONE edit of Phase 2 saves through the shared
// save path with the Phase 3 delta switch ON (an `/ops` request carrying only
// the changed rows / fields, no whole-store PUT of that store) and OFF (a
// whole-store PUT, never `/ops`), and the fake server ends up with the change.
// App is mounted in the phone layout (390×844 touch) on the fake backend.
//
//   1. edit a requirement post on a Utility board
//   2. add a SOW note, then edit it
//   3. resolve Slack requests through the gate and land the status
//   4. as an SVT session: "Pick up" a free Pre-Design row, set the
//      Pre-Design status on a paired row
//   5. an admin rotation swap (the day editor in the rotation sheet)

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardLabel, BoardProject, BoardState, ProjectRequest } from './board/types';
import { resetSyncEtags } from './lib/api';
import { SOW_NOTES_ID } from './lib/ahj';
import { emptyBoard, newProject } from './lib/board';
import type { Op } from './lib/deltaOps';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer, type LoggedRequest } from './lib/__fixtures__/fakeSyncServer';
import { installFakeViewport } from './lib/__fixtures__/fakeViewport';
import { resetTypingTrackerForTests } from './lib/layoutLatch';
import { resetClientIdForTests } from './lib/opQueue';
import type { Ahj, AhjPost, Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const SARA: Session = { username: 'snajjar', displayName: 'Sara Al Najjar', role: 'member', team: 'svt' };
const T0 = '2026-12-01T09:00:00.000Z';

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// ---- fixtures ---------------------------------------------------------------

const post = (id: string, text: string): AhjPost => ({ id, text, by: 'Anas', at: T0, history: [], pinned: false, updatedAt: T0 });
const req = (id: string, kind: Ahj['kind'], name: string, posts: AhjPost[]): Ahj => ({
  id,
  name,
  aliases: [],
  kind,
  posts,
  updatedAt: T0,
  schemaVersion: 1,
});
const AHJS = (): Ahj[] => [
  req('a1', 'ahj', 'Harris County', [post('pa1', 'Wet stamp required')]),
  req('u1', 'utility', 'CenterPoint', [post('pu1', 'Net metering form NM-4'), post('pu2', 'Disconnect must be lockable')]),
  req('u2', 'utility', 'Reliant', [post('pr1', 'Meter base by utility')]),
  req('f1', 'funding', 'Solrite', [post('pf1', 'Needs signed W-9')]),
];

const READY: BoardLabel = {
  id: 's-ready',
  columnKey: 'status',
  name: 'Ready to submit',
  color: '#037F4C',
  sortOrder: 60,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: T0,
};
const request = (id: string, text: string): ProjectRequest => ({
  id,
  projectId: 'p1',
  text,
  addedBy: 'Omar Rajab',
  addedAt: T0,
  updatedAt: T0,
});

function row(id: string, name: string, over: Partial<BoardProject>, labels: BoardLabel[]): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', labels, T0), id, coordinator: 'Aboud Yousef', ...over };
}

function BOARD(): BoardState {
  const base = emptyBoard();
  const labels = [...base.labels, READY];
  return {
    ...base,
    labels,
    projects: [
      row('p1', 'Patrick Lingwall', { statusId: 'status-working', position: 9 }, labels),
      row('p2', 'Martha Ruiz', { statusId: 'status-working', position: 8 }, labels),
      row('free', 'Free Customer', { statusId: 'status-predesign', preDesignStatusId: 'predesign-working', svtPartner: '', position: 7 }, labels),
      row('mine', 'Sara Customer', { statusId: 'status-predesign', preDesignStatusId: 'predesign-working', svtPartner: SARA.displayName, position: 6 }, labels),
    ],
    requests: [request('q1', 'order the Cu SER wire for the BOS'), request('q2', 'call the utility about the meter')],
    rotation: {
      order: ['Aboud Yousef', 'Omar Rajab'],
      startDate: '2026-11-30',
      hour: '10:00',
      updatedAt: T0,
      updatedBy: 'Aboud Yousef',
    },
  };
}

// ---- harness ----------------------------------------------------------------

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

async function quiet(server: FakeSyncServer) {
  let n = -1;
  while (n !== server.requests.length) {
    n = server.requests.length;
    await settle(300);
  }
}

/** Mount in the phone layout and wait for the first sync (and, OFF, its uploads) to finish. */
async function mount(server: FakeSyncServer, session: Session = ADMIN) {
  server.install();
  render(<App session={session} />);
  await waitFor(() => expect(server.gets().length).toBeGreaterThanOrEqual(4));
  await quiet(server);
  expect(document.querySelector('.m-tabbar')).not.toBeNull();
  return server.requests.length;
}

type Store = 'ahjs' | 'board';

/**
 * The requests after `from`: ON → at least one /ops for `store`, no whole-store
 * PUT of it, and the ops returned; OFF → at least one whole-store PUT of it and
 * no /ops at all.
 */
function savedVia(mode: 'ON' | 'OFF', server: FakeSyncServer, from: number, store: Store): Op[] {
  const reqs: LoggedRequest[] = server.requests.slice(from);
  const ops = reqs.filter((r) => r.path === 'ops');
  const puts = reqs.filter((r) => r.method === 'PUT' && r.path === store);
  if (mode === 'ON') {
    const mine = ops.filter((r) => (r.body as { store: string }).store === store);
    expect(mine.length).toBeGreaterThan(0);
    expect(puts).toHaveLength(0);
    return mine.flatMap((r) => (r.body as { ops: Op[] }).ops);
  }
  expect(puts.length).toBeGreaterThan(0);
  expect(ops).toHaveLength(0);
  return [];
}

const tab = (name: RegExp) =>
  fireEvent.click(within(document.querySelector('.m-tabbar') as HTMLElement).getByRole('button', { name }));
const serverPost = (server: FakeSyncServer, ahjId: string, postId: string) =>
  server.ahjs.find((a) => a.id === ahjId)?.posts.find((p) => p.id === postId);
const serverRow = (server: FakeSyncServer, id: string) => server.board.projects.find((p) => p.id === id)!;
/** Every row id an op touches (its own id, a create's row id, a child's parent). */
const touchedIds = (ops: Op[]) =>
  ops.flatMap((o) => {
    const ids: string[] = [];
    if ('rowId' in o) ids.push(o.rowId);
    if ('parent' in o) ids.push(o.parent);
    if (o.kind === 'create' || o.kind === 'childCreate') ids.push(String(o.row.id));
    return ids;
  });

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  resetTypingTrackerForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  vi.stubGlobal('ResizeObserver', RO);
  installFakeViewport({ width: 390, height: 844, coarse: true });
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

for (const mode of ['OFF', 'ON'] as const) {
  describe(`phone Phase 2 edits save — delta switch ${mode}`, () => {
    beforeEach(() => {
      if (mode === 'ON') switchOn();
    });

    it('1. edit a requirement post on a Utility board', async () => {
      const server = new FakeSyncServer({ ahjs: AHJS(), board: BOARD() });
      const from = await mount(server);
      tab(/Reqs/);
      fireEvent.click(screen.getByRole('button', { name: 'Utility' }));
      fireEvent.click(screen.getByText('CenterPoint'));
      fireEvent.click(within(screen.getByText('Net metering form NM-4').closest('article')!).getByRole('button', { name: 'Edit' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: 'Net metering form NM-5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(serverPost(server, 'u1', 'pu1')?.text).toBe('Net metering form NM-5'), { timeout: 5000 });
      await quiet(server);
      expect(serverPost(server, 'u1', 'pu1')!.history.map((h) => h.text)).toEqual(['Net metering form NM-4']);
      // Nothing else on the server moved.
      expect(serverPost(server, 'u1', 'pu2')!.text).toBe('Disconnect must be lockable');
      expect(server.ahjs.map((a) => a.id).sort()).toEqual(['a1', 'f1', 'u1', 'u2']);

      const ops = savedVia(mode, server, from, 'ahjs');
      if (mode === 'ON') {
        // Only that post of that board: no other board, no other kind, no other post.
        expect(ops.every((o) => o.kind === 'childSet' && o.parent === 'u1' && o.rowId === 'pu1')).toBe(true);
        expect(touchedIds(ops)).not.toEqual(expect.arrayContaining(['a1']));
        for (const id of ['a1', 'u2', 'f1', 'pu2']) expect(touchedIds(ops)).not.toContain(id);
        expect(server.opsRequests('board')).toHaveLength(0);
      }
    });

    it('2. add a SOW note, then edit it', async () => {
      const server = new FakeSyncServer({ ahjs: AHJS(), board: BOARD() });
      const from = await mount(server);
      tab(/Reqs/);
      fireEvent.click(screen.getByRole('button', { name: 'SOW Notes' }));
      fireEvent.change(screen.getByLabelText('New note'), { target: { value: 'Check the meter spec before Friday' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
      const notes = () => server.ahjs.find((a) => a.id === SOW_NOTES_ID);
      await waitFor(() => expect(notes()?.posts.map((p) => p.text)).toEqual(['Check the meter spec before Friday']), { timeout: 5000 });
      await quiet(server);
      const afterAdd = server.requests.length;
      const addOps = savedVia(mode, server, from, 'ahjs');

      fireEvent.click(within(screen.getByText('Check the meter spec before Friday').closest('article')!).getByRole('button', { name: 'Edit' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Edit note' }), { target: { value: 'Check the meter spec before Thursday' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(notes()?.posts[0].text).toBe('Check the meter spec before Thursday'), { timeout: 5000 });
      await quiet(server);
      expect(notes()!.posts[0].history.map((h) => h.text)).toEqual(['Check the meter spec before Friday']);
      expect(notes()!.kind).toBe('general');
      const editOps = savedVia(mode, server, afterAdd, 'ahjs');

      if (mode === 'ON') {
        for (const id of ['a1', 'u1', 'u2', 'f1']) {
          expect(touchedIds(addOps)).not.toContain(id);
          expect(touchedIds(editOps)).not.toContain(id);
        }
        expect(touchedIds(addOps)).toContain(SOW_NOTES_ID);
        const noteId = notes()!.posts[0].id;
        expect(editOps.every((o) => o.kind === 'childSet' && o.parent === SOW_NOTES_ID && o.rowId === noteId)).toBe(true);
      }
    });

    it('3. resolve the Slack requests through the gate, then the status lands', async () => {
      const server = new FakeSyncServer({ ahjs: AHJS(), board: BOARD() });
      const from = await mount(server);
      const r = screen.getByText('Patrick Lingwall').closest('tr')!;
      fireEvent.click(within(r).getAllByRole('cell')[2]);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name: 'Ready to submit' }));
      const gate = screen.getByRole('dialog', { name: 'Open Slack requests' });
      for (const t of within(gate).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
      fireEvent.click(within(gate).getByRole('button', { name: 'Resolve all and set “Ready to submit”' }));

      await waitFor(() => expect(serverRow(server, 'p1').statusId).toBe('s-ready'), { timeout: 5000 });
      await quiet(server);
      for (const id of ['q1', 'q2']) {
        expect(server.board.requests!.find((q) => q.id === id)).toMatchObject({ resolvedBy: ADMIN.displayName });
      }
      expect(serverRow(server, 'p2').statusId).toBe('status-working');

      const ops = savedVia(mode, server, from, 'board');
      if (mode === 'ON') {
        const sets = ops.filter((o): o is Extract<Op, { kind: 'set' }> => o.kind === 'set');
        expect(sets.filter((o) => o.coll === 'requests').map((o) => o.rowId).sort()).toEqual(['q1', 'q2']);
        expect(sets.filter((o) => o.coll === 'projects').map((o) => o.rowId)).toEqual(['p1']);
        // No other project, no labels / rotation / fields in the payload.
        for (const id of ['p2', 'free', 'mine']) expect(touchedIds(ops)).not.toContain(id);
        expect(ops.some((o) => 'coll' in o && ['labels', 'fields', 'rotationOverrides', 'columnPerms'].includes(o.coll))).toBe(false);
        expect(ops.some((o) => o.kind === 'single')).toBe(false);
      }
    });

    it('4. SVT: "Pick up" a free Pre-Design row, then set the Pre-Design status on a paired row', async () => {
      const server = new FakeSyncServer({ ahjs: AHJS(), board: BOARD() });
      const from = await mount(server, SARA);
      const card = document.querySelector('.m-predesign') as HTMLElement;
      if (!card.querySelector('.m-done-list')) fireEvent.click(within(card).getAllByRole('button')[0]);
      fireEvent.click(within(card).getByRole('button', { name: 'Pick up Free Customer' }));
      await waitFor(() => expect(serverRow(server, 'free').svtPartner).toBe(SARA.displayName), { timeout: 5000 });
      await quiet(server);
      const afterPick = server.requests.length;
      const pickOps = savedVia(mode, server, from, 'board');

      fireEvent.click(within(card).getByRole('button', { name: 'Sara Customer' }));
      const detail = screen.getByRole('dialog', { name: 'Project details' });
      const pdRow = [...detail.querySelectorAll('.m-detail-row')].find(
        (e) => e.querySelector('.m-detail-label')?.textContent === 'Pre-Design status',
      ) as HTMLElement;
      fireEvent.click(pdRow);
      fireEvent.click(within(screen.getByRole('listbox', { name: 'Pre-Design status' })).getByRole('option', { name: 'Done' }));
      await waitFor(() => expect(serverRow(server, 'mine').preDesignStatusId).toBe('predesign-done'), { timeout: 5000 });
      await quiet(server);
      const pdOps = savedVia(mode, server, afterPick, 'board');

      // Nothing else changed on the server.
      expect(serverRow(server, 'free').preDesignStatusId).toBe('predesign-working');
      expect(serverRow(server, 'p1').statusId).toBe('status-working');
      if (mode === 'ON') {
        const keys = (o: Extract<Op, { kind: 'set' }>) => (o.set ?? []).map(([k]) => (Array.isArray(k) ? k.join('.') : String(k)));
        const projSets = (ops: Op[]) =>
          ops.filter((o): o is Extract<Op, { kind: 'set' }> => o.kind === 'set' && o.coll === 'projects');
        expect(projSets(pickOps).map((o) => o.rowId)).toEqual(['free']);
        expect(keys(projSets(pickOps)[0])).toEqual(expect.arrayContaining(['svtPartner']));
        expect(keys(projSets(pickOps)[0])).not.toContain('statusId');
        expect(projSets(pdOps).map((o) => o.rowId)).toEqual(['mine']);
        expect(keys(projSets(pdOps)[0])).toEqual(expect.arrayContaining(['preDesignStatusId']));
        expect(keys(projSets(pdOps)[0])).not.toContain('svtPartner');
        for (const id of ['p1', 'p2', 'q1', 'q2']) {
          expect(touchedIds(pickOps)).not.toContain(id);
          expect(touchedIds(pdOps)).not.toContain(id);
        }
      }
    });

    it('5. an admin rotation swap from the phone sheet', async () => {
      const server = new FakeSyncServer({ ahjs: AHJS(), board: BOARD() });
      const from = await mount(server);
      fireEvent.click(screen.getByTestId('m-rot-strip'));
      fireEvent.click(screen.getAllByRole('button', { name: /^Edit / })[0]);
      const ed = screen.getByTestId('m-rot-editor');
      fireEvent.change(within(ed).getByLabelText('Covered by'), { target: { value: '' } }); // No duty
      fireEvent.change(within(ed).getByLabelText('Why (optional)'), { target: { value: 'Team offsite' } });
      fireEvent.click(within(ed).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(server.board.rotationOverrides ?? []).toHaveLength(1), { timeout: 5000 });
      await quiet(server);
      expect(server.board.rotationOverrides![0]).toMatchObject({ person: '', note: 'Team offsite', updatedBy: ADMIN.displayName });
      expect(server.board.rotation).toMatchObject({ order: ['Aboud Yousef', 'Omar Rajab'] });

      const ops = savedVia(mode, server, from, 'board');
      if (mode === 'ON') {
        expect(ops.every((o) => 'coll' in o && o.coll === 'rotationOverrides')).toBe(true);
        expect(ops.some((o) => o.kind === 'single')).toBe(false);
      }
    });
  });
}
