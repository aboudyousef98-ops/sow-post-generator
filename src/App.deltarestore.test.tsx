// @vitest-environment jsdom
// Phase 3 review fix 2 — restore / Undo flows with "save only what changed"
// ON, through each layout's REAL UI against the fake server
// (lib/__fixtures__/fakeSyncServer.ts).
//
// Every flow: make the change, let "another device" change UNRELATED rows of
// the same store (one deleted, one edited) and poll that in, then restore /
// Undo. Asserted each time: the op(s) the restore sent (only the restored row),
// the server's final state, and that the unrelated rows are neither
// resurrected nor reverted — on the server, in the cache and on screen.
//
// Where a flow does not exist on a layout it is not invented here:
//   - project "Delete permanently" has an Undo on the phone only (the web
//     offers none — its confirm modal is the safety);
//   - the requirements Trash (restore a deleted post) and Ctrl+Z are web only;
//   - a deleted board update (comment) has no Undo / restore on either layout.
//
// The last block pins switch-OFF behaviour of the three Undo handlers this
// review changed (web Extra Work, phone Hours, phone AHJ): the same
// whole-store PUT as before.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import type { ExtraWorkEntry, ExtraWorkState } from './extrawork/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import { todayIso } from './lib/dates';
import type { Op } from './lib/deltaOps';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { OP_QUEUE_KEY, resetClientIdForTests } from './lib/opQueue';
import { blankRecord } from './lib/record';
import { defaultSettings } from './lib/storage';
import type { Ahj, AhjPost, PostRecord, Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';
const GONE = '2026-12-18T10:00:00.000Z';

type Layout = 'web' | 'phone';
const LAYOUTS: Layout[] = ['web', 'phone'];

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function stubLayout(layout: Layout) {
  if (layout === 'phone') {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
  }
}

function switchOn() {
  localStorage.setItem('sowpost.deltaSync', 'on');
  localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
  resetDeltaSwitchForTests();
}

// ---- fixtures ------------------------------------------------------------------

function project(id: string, name: string, over: Partial<BoardProject> = {}): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id, ...over };
}
const board3 = (over: Partial<BoardProject> = {}): BoardState => ({
  ...emptyBoard(),
  projects: [project('p1', 'Martha Thompson', over), project('p2', 'Karan Staggers'), project('p3', 'Omar Site')],
});

function entry(id: string, description: string, hours: number): ExtraWorkEntry {
  return {
    id,
    username: 'aboudyousef',
    person: 'Aboud Yousef',
    dateIso: todayIso(),
    hours,
    description,
    dayTypeOverride: null,
    createdAt: T0,
    updatedAt: T0,
    schemaVersion: 1,
  };
}
const hours3 = (): ExtraWorkState => ({
  entries: [entry('x', 'Entry X work', 2), entry('y', 'Entry Y work', 3), entry('z', 'Entry Z work', 1)],
});

function post(id: string, text: string, over: Partial<AhjPost> = {}): AhjPost {
  return { id, text, by: 'Aboud Yousef', at: T0, history: [], pinned: false, updatedAt: T0, ...over };
}
const houston = (posts: AhjPost[]): Ahj =>
  ({ id: 'ahj-h', name: 'Houston', aliases: [], posts, createdAt: T0, updatedAt: T0, schemaVersion: 1 }) as unknown as Ahj;
const posts3 = (q1: Partial<AhjPost> = {}) => [
  post('q1', 'Rule one text', q1),
  post('q2', 'Rule two text'),
  post('q3', 'Rule three text'),
];

function draft(id: string, customerName: string): PostRecord {
  const r = blankRecord('Aboud Yousef', defaultSettings());
  return { ...r, id, sf: { ...r.sf, customerName }, createdAt: T0, updatedAt: T0 };
}

// ---- helpers ---------------------------------------------------------------------

const settle = async (ms = 30) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
const poll = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 30));
  });
};
const clickUndo = () => {
  const all = screen.getAllByRole('button', { name: 'Undo' });
  fireEvent.click(all[all.length - 1]);
};
const cached = <T,>(key: string, fallback: T): T => JSON.parse(localStorage.getItem(key) ?? JSON.stringify(fallback));

/** The ops of one store sent from request index `from` on (activity entries left out). */
function opsSince(server: FakeSyncServer, store: Parameters<FakeSyncServer['opsRequests']>[0], from: number): Op[] {
  return server
    .opsRequests(store)
    .slice(from)
    .flatMap((r) => r.ops)
    .filter((o) => o.kind !== 'activity');
}
/** "rowId: set paths / unset paths" — the readable shape of an op. */
function shape(op: Op): string {
  if (op.kind === 'set' || op.kind === 'childSet') {
    const set = (op.set ?? []).map(([p]) => p.join('.')).filter((p) => p !== 'updatedBy');
    const unset = (op.unset ?? []).map((p) => p.join('.'));
    return `${op.rowId}: ${[...set.map((p) => `+${p}`), ...unset.map((p) => `-${p}`)].join(' ')}`;
  }
  return op.kind;
}

async function mount(layout: Layout, server: FakeSyncServer) {
  stubLayout(layout);
  server.install();
  render(<App session={ADMIN} />);
  if (layout === 'phone') await waitFor(() => expect(document.querySelector('.m-tabbar')).not.toBeNull());
  else expect(document.querySelector('.m-tabbar')).toBeNull();
  await waitFor(() => {
    const label =
      layout === 'web'
        ? (document.querySelector('.status-pill .status-item') as HTMLElement | null)?.textContent
        : document.querySelector('.m-account-btn')?.getAttribute('aria-label');
    expect(label ?? '').toMatch(/Synced/);
  });
  // One poll so this tab holds every store's etag (the answers are in step).
  await poll();
}

/** Bottom-tab / top-tab navigation. */
function go(layout: Layout, where: 'hours' | 'ahj' | 'drafts') {
  if (layout === 'phone') {
    const label = where === 'hours' ? /^Hours/ : where === 'ahj' ? /^Reqs/ : /^Drafts/;
    const bar = document.querySelector('.m-tabbar') as HTMLElement;
    fireEvent.click(within(bar).getByRole('button', { name: label }));
    return;
  }
  if (where === 'hours') fireEvent.click(screen.getByRole('button', { name: 'Extra Work' }));
  else if (where === 'ahj') fireEvent.click(screen.getByRole('button', { name: 'Requirements' }));
  else {
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    fireEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
  }
}

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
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

// ---- hours -------------------------------------------------------------------------

function deleteHours(layout: Layout, description: string) {
  if (layout === 'web') {
    const log = screen.getByRole('table', { name: 'Hours log' });
    const row = within(log).getByText(description).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByTitle('Delete'));
  } else {
    const card = screen.getByText(description).closest('.m-hours-entry') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }));
  }
}

describe.each(LAYOUTS)('hours delete → Undo (%s)', (layout) => {
  it('restores only X; Y deleted and Z edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ extrawork: hours3() });
    switchOn();
    await mount(layout, server);
    go(layout, 'hours');
    await waitFor(() => expect(screen.getAllByText('Entry X work').length).toBeGreaterThan(0));

    deleteHours(layout, 'Entry X work');
    await waitFor(() => expect(server.extrawork.entries.find((e) => e.id === 'x')!.deletedAt).toBeTruthy());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    server.otherDevice('extrawork', [
      { id: 'o-y', store: 'extrawork', kind: 'set', coll: 'entries', rowId: 'y', set: [[['deletedAt'], GONE]] },
      { id: 'o-z', store: 'extrawork', kind: 'set', coll: 'entries', rowId: 'z', set: [[['hours'], 9]] },
    ]);
    await poll();
    await waitFor(() => expect(screen.queryAllByText('Entry Y work')).toHaveLength(0));

    const from = server.opsRequests('extrawork').length;
    clickUndo();
    await waitFor(() => expect(server.extrawork.entries.find((e) => e.id === 'x')!.deletedAt).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'extrawork', from).map(shape)).toEqual(['x: -deletedAt']);
    const row = (id: string) => server.extrawork.entries.find((e) => e.id === id)!;
    expect(row('y').deletedAt).toBe(GONE);
    expect(row('z').hours).toBe(9);
    const cache = cached<ExtraWorkState>('sowpost.extrawork', { entries: [] }).entries;
    expect(cache.find((e) => e.id === 'x')!.deletedAt).toBeUndefined();
    expect(cache.find((e) => e.id === 'y')!.deletedAt).toBe(GONE);
    expect(cache.find((e) => e.id === 'z')!.hours).toBe(9);
    expect(screen.getAllByText('Entry X work').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Entry Y work')).toHaveLength(0);
    expect(server.puts()).toHaveLength(0);
  });
});

describe.each(LAYOUTS)('hours delete → leave the screen → Undo from the toast (%s)', (layout) => {
  // The Hours screen is gone when Undo is clicked, so its "latest entries"
  // ref is frozen at the moment it unmounted: the write IS built from an old
  // copy. Only the setter-path guard (lib/deltaSync.guardStale) stands
  // between it and the server here.
  it('restores only X; Y deleted and Z edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ extrawork: hours3() });
    switchOn();
    await mount(layout, server);
    go(layout, 'hours');
    await waitFor(() => expect(screen.getAllByText('Entry X work').length).toBeGreaterThan(0));

    deleteHours(layout, 'Entry X work');
    await waitFor(() => expect(server.extrawork.entries.find((e) => e.id === 'x')!.deletedAt).toBeTruthy());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());
    // Leave the Hours screen.
    if (layout === 'web') fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    else fireEvent.click(within(document.querySelector('.m-tabbar') as HTMLElement).getByRole('button', { name: /^Board/ }));
    await waitFor(() => expect(screen.queryAllByText('Entry Z work')).toHaveLength(0));

    server.otherDevice('extrawork', [
      { id: 'o-y', store: 'extrawork', kind: 'set', coll: 'entries', rowId: 'y', set: [[['deletedAt'], GONE]] },
      { id: 'o-z', store: 'extrawork', kind: 'set', coll: 'entries', rowId: 'z', set: [[['hours'], 9]] },
    ]);
    await poll();
    await waitFor(() =>
      expect(cached<ExtraWorkState>('sowpost.extrawork', { entries: [] }).entries.find((e) => e.id === 'z')!.hours).toBe(9),
    );

    const from = server.opsRequests('extrawork').length;
    clickUndo();
    await waitFor(() => expect(server.extrawork.entries.find((e) => e.id === 'x')!.deletedAt).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'extrawork', from).map(shape)).toEqual(['x: -deletedAt']);
    const row = (id: string) => server.extrawork.entries.find((e) => e.id === id)!;
    expect(row('y').deletedAt).toBe(GONE);
    expect(row('z').hours).toBe(9);
    const cache = cached<ExtraWorkState>('sowpost.extrawork', { entries: [] }).entries;
    expect(cache.find((e) => e.id === 'y')!.deletedAt).toBe(GONE);
    expect(cache.find((e) => e.id === 'z')!.hours).toBe(9);
  });
});

// ---- requirements (AHJ posts) ----------------------------------------------------------

async function openHouston(layout: Layout) {
  go(layout, 'ahj');
  if (layout === 'web') fireEvent.click(await screen.findByText('Houston'));
  else fireEvent.click((await screen.findByText('Houston')).closest('button') as HTMLElement);
  await screen.findByText('Rule one text');
}

function deletePostUi(layout: Layout, text: string) {
  const card = screen.getByText(text).closest(layout === 'web' ? 'article' : '.m-post') as HTMLElement;
  fireEvent.click(within(card).getByRole('button', { name: 'Delete' }));
}

const otherDevicePosts = (server: FakeSyncServer) =>
  server.otherDevice('ahjs', [
    { id: 'o-q2', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj-h', rowId: 'q2', set: [[['deleted'], { at: GONE, by: 'Omar Rajab' }]] },
    { id: 'o-q3', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj-h', rowId: 'q3', set: [[['text'], 'Rule three EDITED']] },
    { id: 'o-name', store: 'ahjs', kind: 'set', coll: 'ahjs', rowId: 'ahj-h', set: [[['aliases'], ['HOU']]] },
  ]);

function expectPostsAfterRestore(server: FakeSyncServer) {
  const a = server.ahjs.find((x) => x.id === 'ahj-h')!;
  const p = (id: string) => a.posts.find((x) => x.id === id)!;
  expect(p('q1').deleted).toBeUndefined();
  expect(p('q2').deleted).toMatchObject({ at: GONE });
  expect(p('q3').text).toBe('Rule three EDITED');
  expect(a.aliases).toEqual(['HOU']);
  const c = cached<Ahj[]>('sowpost.ahjs', []).find((x) => x.id === 'ahj-h')!;
  expect(c.posts.find((x) => x.id === 'q1')!.deleted).toBeUndefined();
  expect(c.posts.find((x) => x.id === 'q2')!.deleted).toMatchObject({ at: GONE });
  expect(c.posts.find((x) => x.id === 'q3')!.text).toBe('Rule three EDITED');
  expect(c.aliases).toEqual(['HOU']);
  expect(screen.getByText('Rule one text')).toBeTruthy();
  expect(screen.queryByText('Rule two text')).toBeNull();
  expect(screen.getByText('Rule three EDITED')).toBeTruthy();
}

describe.each(LAYOUTS)('AHJ post delete → Undo (%s)', (layout) => {
  it('restores only q1; q2 deleted and q3 / the board edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ ahjs: [houston(posts3())] });
    switchOn();
    await mount(layout, server);
    await openHouston(layout);

    deletePostUi(layout, 'Rule one text');
    await waitFor(() => expect(server.ahjs[0].posts.find((p) => p.id === 'q1')!.deleted).toBeTruthy());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    otherDevicePosts(server);
    await poll();
    await waitFor(() => expect(screen.queryByText('Rule two text')).toBeNull());

    const from = server.opsRequests('ahjs').length;
    clickUndo();
    await waitFor(() => expect(server.ahjs[0].posts.find((p) => p.id === 'q1')!.deleted).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'ahjs', from).map(shape)).toEqual(['q1: -deleted']);
    expectPostsAfterRestore(server);
    expect(server.puts()).toHaveLength(0);
  });
});

describe('AHJ Trash → Restore a post (web only — the phone has no Trash)', () => {
  it('restores only q1; q2 deleted and q3 / the board edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ ahjs: [houston(posts3({ deleted: { at: T0, by: 'Aboud Yousef' } }))] });
    switchOn();
    await mount('web', server);
    go('web', 'ahj');
    fireEvent.click(await screen.findByText('Houston'));
    await screen.findByText('Rule two text');

    otherDevicePosts(server);
    await poll();
    await waitFor(() => expect(screen.queryByText('Rule two text')).toBeNull());

    const from = server.opsRequests('ahjs').length;
    fireEvent.click(screen.getByText('Trash'));
    const row = screen.getByText(/Rule one text/).closest('.trash-row') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(server.ahjs[0].posts.find((p) => p.id === 'q1')!.deleted).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'ahjs', from).map(shape)).toEqual(['q1: -deleted']);
    expectPostsAfterRestore(server);
  });
});

// ---- board: archive / restore / delete / Ctrl+Z --------------------------------------------

const otherDeviceBoard = (server: FakeSyncServer) =>
  server.otherDevice('board', [
    { id: 'o-p2', store: 'board', kind: 'set', coll: 'projects', rowId: 'p2', set: [[['deletedAt'], GONE]] },
    { id: 'o-p3', store: 'board', kind: 'set', coll: 'projects', rowId: 'p3', set: [[['coordinator'], 'Sara Ali']] },
  ]);

function expectBoardUnrelatedKept(server: FakeSyncServer) {
  const p = (id: string) => server.board.projects.find((x) => x.id === id)!;
  expect(p('p2').deletedAt).toBe(GONE);
  expect(p('p3').coordinator).toBe('Sara Ali');
  const c = cached<BoardState>('sowpost.board', emptyBoard()).projects;
  expect(c.find((x) => x.id === 'p2')!.deletedAt).toBe(GONE);
  expect(c.find((x) => x.id === 'p3')!.coordinator).toBe('Sara Ali');
  expect(screen.queryByText('Karan Staggers')).toBeNull();
}

/** Open a project's row menu / sheet. */
function rowAction(layout: Layout, name: string, item: 'Archive' | 'Delete permanently' | 'Restore') {
  if (layout === 'web') {
    const row = screen.getByText(name).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Row actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
    return;
  }
  fireEvent.click(screen.getByText(name));
  const sheet = screen.getByRole('dialog', { name });
  fireEvent.click(within(sheet).getByText(item));
}

describe.each(LAYOUTS)('project archive → Undo (%s)', (layout) => {
  it('un-archives only p1; p2 deleted and p3 edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ board: board3() });
    switchOn();
    await mount(layout, server);
    await screen.findByText('Martha Thompson');

    rowAction(layout, 'Martha Thompson', 'Archive');
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.archivedAt).toBeTruthy());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    otherDeviceBoard(server);
    await poll();
    await waitFor(() => expect(screen.queryByText('Karan Staggers')).toBeNull());

    const from = server.opsRequests('board').length;
    clickUndo();
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.archivedAt).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'board', from).map(shape)).toEqual(['p1: -archivedAt']);
    expectBoardUnrelatedKept(server);
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
    expect(server.puts()).toHaveLength(0);
  });
});

describe.each(LAYOUTS)('project Restore from the archived view (%s)', (layout) => {
  it('un-archives only p1; p2 deleted and p3 edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ board: board3({ archivedAt: T0 }) });
    switchOn();
    await mount(layout, server);
    await screen.findByText('Karan Staggers');

    otherDeviceBoard(server);
    await poll();
    await waitFor(() => expect(screen.queryByText('Karan Staggers')).toBeNull());

    const from = server.opsRequests('board').length;
    if (layout === 'web') {
      const btn = document.querySelector('.board-filter-btn') as HTMLElement;
      if (btn.getAttribute('aria-expanded') !== 'true') fireEvent.click(btn);
      fireEvent.click(screen.getByRole('button', { name: 'Show archived' }));
      rowAction('web', 'Martha Thompson', 'Restore');
    } else {
      const toggle = Array.from(document.querySelectorAll('.m-done-toggle')).find((b) => b.textContent?.includes('Archived'))!;
      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole('button', { name: 'Restore Martha Thompson' }));
    }
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.archivedAt).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'board', from).map(shape)).toEqual(['p1: -archivedAt']);
    expectBoardUnrelatedKept(server);
  });
});

describe('project Delete permanently → Undo (phone only — the web offers no Undo)', () => {
  it('un-deletes only p1; p2 deleted and p3 edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ board: board3() });
    switchOn();
    await mount('phone', server);
    await screen.findByText('Martha Thompson');

    rowAction('phone', 'Martha Thompson', 'Delete permanently');
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.deletedAt).toBeTruthy());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    otherDeviceBoard(server);
    await poll();
    await waitFor(() => expect(screen.queryByText('Karan Staggers')).toBeNull());

    const from = server.opsRequests('board').length;
    clickUndo();
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.deletedAt).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'board', from).map(shape)).toEqual(['p1: -deletedAt']);
    expectBoardUnrelatedKept(server);
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
  });
});

describe('board Ctrl+Z (lib/boardUndo — web only)', () => {
  it('puts back only p1’s rating; p2 deleted and p3 edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({ board: board3() });
    switchOn();
    await mount('web', server);
    const row = (await screen.findByText('Martha Thompson')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: '2 stars' }));
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(2));
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    otherDeviceBoard(server);
    await poll();
    await waitFor(() => expect(screen.queryByText('Karan Staggers')).toBeNull());

    const from = server.opsRequests('board').length;
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating ?? null).toBeNull());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    const shapes = opsSince(server, 'board', from).map(shape);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]).toMatch(/^p1: [+-]rating$/);
    expectBoardUnrelatedKept(server);
  });
});

// ---- drafts ----------------------------------------------------------------------------------

describe.each(LAYOUTS)('draft delete → Undo (%s)', (layout) => {
  it('un-deletes only r1; r2 deleted and r3 edited elsewhere stay so', async () => {
    const server = new FakeSyncServer({
      records: [draft('r1', 'Rita Draft'), draft('r2', 'Second Draft'), draft('r3', 'Third Draft')],
    });
    switchOn();
    await mount(layout, server);
    go(layout, 'drafts');
    await screen.findByText('Rita Draft');

    if (layout === 'web') {
      const row = screen.getByText('Rita Draft').closest('tr') as HTMLElement;
      fireEvent.click(within(row).getByTitle('Duplicate · Delete'));
      fireEvent.click(within(row).getByRole('menuitem', { name: 'Delete' }));
    } else {
      fireEvent.click(screen.getByText('Rita Draft'));
      fireEvent.click(screen.getByRole('button', { name: '···' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete draft' }));
    }
    await waitFor(() => expect(server.records.find((r) => r.id === 'r1')!.deletedAt).toBeTruthy());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    server.otherDevice('records', [
      { id: 'o-r2', store: 'records', kind: 'set', coll: 'records', rowId: 'r2', set: [[['deletedAt'], GONE]] },
      { id: 'o-r3', store: 'records', kind: 'set', coll: 'records', rowId: 'r3', set: [[['notes', 'design'], 'teammate design']] },
    ]);
    await poll();
    await waitFor(() => expect(screen.queryByText('Second Draft')).toBeNull());

    const from = server.opsRequests('records').length;
    clickUndo();
    await waitFor(() => expect(server.records.find((r) => r.id === 'r1')!.deletedAt).toBeUndefined());
    await waitFor(() => expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull());

    expect(opsSince(server, 'records', from).map(shape)).toEqual(['r1: -deletedAt']);
    const r = (id: string) => server.records.find((x) => x.id === id)!;
    expect(r('r2').deletedAt).toBe(GONE);
    expect(r('r3').notes.design).toBe('teammate design');
    const c = cached<PostRecord[]>('sowpost.records', []);
    expect(c.find((x) => x.id === 'r2')!.deletedAt).toBe(GONE);
    expect(c.find((x) => x.id === 'r3')!.notes.design).toBe('teammate design');
    expect(screen.getByText('Rita Draft')).toBeTruthy();
    expect(screen.queryByText('Second Draft')).toBeNull();
  });
});

// ---- switch OFF: the changed Undo handlers send the same PUT as before ---------------------

describe('switch OFF: the Undo handlers changed by this review send the same whole-store PUT', () => {
  const pick = (entries: ExtraWorkEntry[]) =>
    entries.map((e) => ({ id: e.id, hours: e.hours, deleted: !!e.deletedAt })).sort((a, b) => a.id.localeCompare(b.id));

  it.each(LAYOUTS)('hours delete → Undo (%s)', async (layout) => {
    const server = new FakeSyncServer({ extrawork: hours3() });
    resetDeltaSwitchForTests();
    await mount(layout, server);
    go(layout, 'hours');
    await waitFor(() => expect(screen.getAllByText('Entry X work').length).toBeGreaterThan(0));

    deleteHours(layout, 'Entry X work');
    await waitFor(() => expect(server.extrawork.entries.find((e) => e.id === 'x')!.deletedAt).toBeTruthy());
    const from = server.puts('extrawork').length;
    clickUndo();
    await waitFor(() => expect(server.puts('extrawork').length).toBeGreaterThan(from));
    await settle(50);
    const bodies = server.puts('extrawork').slice(from).map((r) => (r.body as { entries: ExtraWorkEntry[] }).entries);
    expect(bodies).toHaveLength(1);
    expect(pick(bodies[0])).toEqual([
      { id: 'x', hours: 2, deleted: false },
      { id: 'y', hours: 3, deleted: false },
      { id: 'z', hours: 1, deleted: false },
    ]);
    expect(server.opsRequests()).toHaveLength(0);
  });

  it.each(LAYOUTS)('AHJ post delete → Undo (%s)', async (layout) => {
    const server = new FakeSyncServer({ ahjs: [houston(posts3())] });
    resetDeltaSwitchForTests();
    await mount(layout, server);
    await openHouston(layout);

    deletePostUi(layout, 'Rule one text');
    await waitFor(() => expect(server.ahjs[0].posts.find((p) => p.id === 'q1')!.deleted).toBeTruthy());
    const from = server.puts('ahjs').length;
    clickUndo();
    await waitFor(() => expect(server.puts('ahjs').length).toBeGreaterThan(from));
    await settle(50);
    const bodies = server.puts('ahjs').slice(from).map((r) => (r.body as { ahjs: Ahj[] }).ahjs);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toHaveLength(1);
    expect(bodies[0][0].posts.map((p) => ({ id: p.id, text: p.text, deleted: !!p.deleted }))).toEqual([
      { id: 'q1', text: 'Rule one text', deleted: false },
      { id: 'q2', text: 'Rule two text', deleted: false },
      { id: 'q3', text: 'Rule three text', deleted: false },
    ]);
    expect(server.opsRequests()).toHaveLength(0);
  });
});
