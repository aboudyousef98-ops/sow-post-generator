// @vitest-environment jsdom
// Phase 3 second-pass review fixes, switch ON (bar the OFF pins), through the
// real UI against the fake server (lib/__fixtures__/fakeSyncServer.ts):
//   1. "Mark posted" follows the Compose rule — web Compose, web Drafts list
//      and the phone's Drafts review: a teammate's field survives, a draft
//      deleted elsewhere is not brought back, Mark posted and its Undo send
//      only the posting fields (+ the user's own Compose changes);
//   2. steady typing while an /ops answer is out of step does not cause one
//      whole-store download per answer;
//   3. Compose's base after crash recovery: restored by content, on the base
//      the live draft was typed on (only the keystrokes are sent);
//   4. two overlapping legacy pushes during the first ON boot: the store
//      flips to delta mode when the older one settles last.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import type { Op, SetEntry, SetOp } from './lib/deltaOps';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { COMPOSE_BASE_KEY, DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { resetClientIdForTests } from './lib/opQueue';
import { blankRecord } from './lib/record';
import { defaultSettings } from './lib/storage';
import type { PostRecord, Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';
const GONE = '2026-12-18T10:00:00.000Z';
const POSTING = ['status', 'postedAt', 'finalText', 'finalHtml'];

type Layout = 'web' | 'phone';

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let visibility: DocumentVisibilityState = 'visible';

function switchOn({ marker = true }: { marker?: boolean } = {}) {
  localStorage.setItem('sowpost.deltaSync', 'on');
  if (marker) {
    localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
  }
  resetDeltaSwitchForTests();
}

function stubLayout(layout: Layout) {
  if (layout === 'phone') {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
  }
}

/** A draft that is ready to post (customer, jurisdiction, site address). */
function draft(id: string, customerName: string, over: Partial<PostRecord> = {}): PostRecord {
  const r = blankRecord('Aboud Yousef', defaultSettings());
  return {
    ...r,
    id,
    sf: { ...r.sf, customerName, jurisdiction: 'City of Houston', siteAddress: '1 Main St' },
    notes: { ...r.notes, design: 'old design' },
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

function project(id: string, name: string): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id };
}
const boardWith = (...projects: BoardProject[]): BoardState => ({ ...emptyBoard(), projects });

const pill = () => document.querySelector('.status-pill .status-item') as HTMLElement;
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
const cachedRecord = (id: string): PostRecord | undefined =>
  (JSON.parse(localStorage.getItem('sowpost.records') ?? '[]') as PostRecord[]).find((r) => r.id === id);
const cachedBoardMarker = () => JSON.parse(localStorage.getItem(DELTA_BASE_KEY) ?? '{}') as Record<string, boolean>;
const setOps = (ops: Op[]) => ops.filter((o): o is SetOp => o.kind === 'set');
/** Every field path sent from request index `from` on, attribution left out. */
const pathsSince = (server: FakeSyncServer, from: number) =>
  setOps(server.opsRequests('records').slice(from).flatMap((r) => r.ops))
    .flatMap((o) => [...(o.set ?? []).map(([p]) => p.join('.')), ...(o.unset ?? []).map((p) => p.join('.'))])
    .filter((p) => p !== 'updatedBy');
const serverRec = (server: FakeSyncServer, id = 'r1') => server.records.find((r) => r.id === id)!;
const teammate = (server: FakeSyncServer, set: SetEntry[], id = 'r1') =>
  server.otherDevice('records', [{ id: `other-${Math.random()}`, store: 'records', kind: 'set', coll: 'records', rowId: id, set }]);

async function mount(layout: Layout, server: FakeSyncServer) {
  stubLayout(layout);
  server.install();
  const utils = render(<App session={ADMIN} />);
  if (layout === 'phone') await waitFor(() => expect(document.querySelector('.m-tabbar')).not.toBeNull());
  await waitFor(() => {
    const label =
      layout === 'web' ? pill()?.textContent : document.querySelector('.m-account-btn')?.getAttribute('aria-label');
    expect(label ?? '').toMatch(/Synced/);
  });
  // One poll so this tab holds every store's etag (the answers are in step).
  await poll();
  return utils;
}

async function openInCompose(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
  fireEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
  fireEvent.click(await screen.findByText(name));
  await waitFor(() => expect((screen.getByLabelText(/Customer name/) as HTMLInputElement).value).toBe(name));
}

/** The phone opens with Compose's record restored from disk (the bug's precondition there). */
function seedOpenOnDisk(rec: PostRecord) {
  localStorage.setItem('sowpost.records', JSON.stringify([rec]));
  localStorage.setItem('sowpost.currentId', rec.id);
}

async function phoneMarkPosted(name: string) {
  fireEvent.click(within(document.querySelector('.m-tabbar') as HTMLElement).getByRole('button', { name: /^Drafts/ }));
  fireEvent.click(await screen.findByText(name));
  fireEvent.click(await screen.findByRole('button', { name: 'Mark posted' }));
}

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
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

// ---- 1. Mark posted ------------------------------------------------------------------

describe('finding 1 — "Mark posted" follows the Compose rule', () => {
  it('web Compose: a teammate field of the open draft survives; only my change + the posting fields are sent', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await mount('web', server);
    await openInCompose('Rita Draft');

    teammate(server, [[['notes', 'homeowner'], 'teammate note']]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));
    await settle(800); // any autosave from opening has gone
    const from = server.opsRequests('records').length;

    // My own change, still inside the autosave window, then Mark as posted.
    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'my design' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as posted' }));
    await waitFor(() => expect(serverRec(server).status).toBe('posted'));
    await settle(800);

    const rec = serverRec(server);
    expect(rec.notes.homeowner).toBe('teammate note');
    expect(rec.notes.design).toBe('my design');
    expect(rec.postedAt).toBeTruthy();
    // The frozen text is Compose's preview — what the user copied and posted.
    expect(rec.finalText).toContain('my design');
    expect(rec.finalText).not.toContain('teammate note');
    const sent = pathsSince(server, from);
    expect(sent).not.toContain('notes.homeowner');
    expect(new Set(sent)).toEqual(new Set(['notes.design', ...POSTING]));
    expect(cachedRecord('r1')).toMatchObject({ status: 'posted', notes: { homeowner: 'teammate note', design: 'my design' } });
  });

  it('web Compose: a draft deleted on another device is not posted, not brought back, one toast, no op', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await mount('web', server);
    await openInCompose('Rita Draft');

    teammate(server, [[['deletedAt'], GONE]]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.deletedAt).toBe(GONE));
    await settle(800);
    const from = server.opsRequests('records').length;

    fireEvent.click(screen.getByRole('button', { name: 'Mark as posted' }));
    expect(screen.getAllByText('This draft was deleted on another device.')).toHaveLength(1);
    await settle(1500);

    expect(server.opsRequests('records').length).toBe(from);
    expect(serverRec(server).deletedAt).toBe(GONE);
    expect(serverRec(server).status).toBe('draft');
    expect(cachedRecord('r1')?.deletedAt).toBe(GONE);
    expect(cachedRecord('r1')?.status).toBe('draft');
  });

  it('web Compose: plain Mark posted and its Undo each send only the posting fields', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await mount('web', server);
    await openInCompose('Rita Draft');
    await settle(800);
    const from = server.opsRequests('records').length;

    fireEvent.click(screen.getByRole('button', { name: 'Mark as posted' }));
    await waitFor(() => expect(serverRec(server).status).toBe('posted'));
    await settle(800);
    const afterPost = server.opsRequests('records').length;
    expect(new Set(pathsSince(server, from))).toEqual(new Set(POSTING));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(serverRec(server).status).toBe('draft'));
    await settle(800);
    expect(new Set(pathsSince(server, afterPost))).toEqual(new Set(POSTING));
    expect(serverRec(server).postedAt).toBeUndefined();
    expect(serverRec(server).finalText).toBeUndefined();
    expect(serverRec(server).notes.design).toBe('old design');
    // Compose has the draft back.
    expect((screen.getByLabelText(/Customer name/) as HTMLInputElement).value).toBe('Rita Draft');
  });

  it('web Drafts list, the draft open in Compose: the teammate field survives', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await mount('web', server);
    await openInCompose('Rita Draft');

    teammate(server, [[['notes', 'homeowner'], 'teammate note']]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));
    await settle(800);
    const from = server.opsRequests('records').length;

    fireEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark as posted' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, mark as posted' }));
    await waitFor(() => expect(serverRec(server).status).toBe('posted'));
    await settle(800);

    expect(serverRec(server).notes.homeowner).toBe('teammate note');
    // The list shows memory's record, so the frozen text is built from it.
    expect(serverRec(server).finalText).toContain('teammate note');
    expect(new Set(pathsSince(server, from))).toEqual(new Set(POSTING));
  });

  it('phone Drafts: the draft Compose restored at boot is not what gets posted; Undo sends only the posting fields', async () => {
    const r1 = draft('r1', 'Rita Draft');
    seedOpenOnDisk(r1);
    const server = new FakeSyncServer({ records: [r1] });
    switchOn();
    await mount('phone', server);

    teammate(server, [[['notes', 'homeowner'], 'teammate note']]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));
    await settle(800);
    const from = server.opsRequests('records').length;

    await phoneMarkPosted('Rita Draft');
    await waitFor(() => expect(serverRec(server).status).toBe('posted'));
    await settle(800);
    expect(serverRec(server).notes.homeowner).toBe('teammate note');
    expect(serverRec(server).finalText).toContain('teammate note');
    const afterPost = server.opsRequests('records').length;
    expect(new Set(pathsSince(server, from))).toEqual(new Set(POSTING));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(serverRec(server).status).toBe('draft'));
    await settle(800);
    expect(new Set(pathsSince(server, afterPost))).toEqual(new Set(POSTING));
    expect(serverRec(server).notes.homeowner).toBe('teammate note');
  });

  it('phone Drafts: a draft deleted on another device (not polled in yet) stays deleted', async () => {
    const r1 = draft('r1', 'Rita Draft');
    seedOpenOnDisk(r1);
    const server = new FakeSyncServer({ records: [r1] });
    switchOn();
    await mount('phone', server);
    await settle(800);
    const from = server.opsRequests('records').length;

    teammate(server, [[['deletedAt'], GONE]]); // no poll: this phone does not know yet
    await phoneMarkPosted('Rita Draft');
    await waitFor(() => expect(server.opsAnswers.some((a) => a.results.some((r) => r.status === 'deleted'))).toBe(true));
    await settle(800);

    expect(serverRec(server).deletedAt).toBe(GONE);
    expect(serverRec(server).status).toBe('draft');
    expect(pathsSince(server, from)).not.toContain('deletedAt');
    expect(screen.getAllByText(/deleted on another device/)).toHaveLength(1);
  });
});

// ---- 2. re-pull churn while typing ------------------------------------------------------

describe('finding 2 — steady typing after an out-of-step answer', () => {
  it('a bounded number of whole-store downloads; the pill comes back; memory ends equal to the server', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    await mount('web', server);
    await openInCompose('Rita Draft');
    await settle(800);

    // An answer that lands out of step: applied on the server, answer held,
    // a teammate writes, this tab polls that in, then the answer arrives.
    server.holdOpsAnswer = true;
    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'x0' } });
    await waitFor(() => expect(serverRec(server).notes.design).toBe('x0'), { timeout: 3000 });
    teammate(server, [[['notes', 'homeowner'], 'teammate note']]);
    await poll();
    await waitFor(() => expect(cachedRecord('r1')?.notes.homeowner).toBe('teammate note'));

    // From here on every pull is held until released, so answers keep
    // landing while a pull is out.
    server.holdPolls = true;
    const before = server.pollDownloads.records;
    await act(async () => {
      server.releaseOps();
      await new Promise((r) => setTimeout(r, 30));
    });

    for (let i = 1; i <= 5; i++) {
      fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: `x${i}` } });
      await waitFor(() => expect(serverRec(server).notes.design).toBe(`x${i}`), { timeout: 3000 });
      await settle(50); // its answer
      await act(async () => {
        server.releasePoll();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    // Everything typed so far has been acked: not "Saving…" for the whole session.
    await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
    expect(server.pollDownloads.records - before).toBeLessThanOrEqual(2);

    server.holdPolls = false;
    await act(async () => {
      server.releasePoll();
      await new Promise((r) => setTimeout(r, 30));
    });
    await poll();
    expect(server.pollDownloads.records - before).toBeLessThanOrEqual(2);
    expect(cachedRecord('r1')).toEqual(serverRec(server));
    expect(serverRec(server).notes).toMatchObject({ design: 'x5', homeowner: 'teammate note' });
  });
});

// ---- 3. Compose's base after crash recovery ---------------------------------------------

describe('finding 3 — crash recovery restores by content, on the base the live draft was typed on', () => {
  const base = draft('r1', 'Rita Draft');
  const SERVER_STAMP = '2026-12-18T10:00:00.000Z';
  const onServer = { ...base, notes: { ...base.notes, homeowner: 'teammate note' }, updatedAt: SERVER_STAMP };

  function seedCrash(liveStamp: string, liveNotes: Partial<PostRecord['notes']>) {
    switchOn();
    localStorage.setItem('sowpost.records', JSON.stringify([onServer]));
    localStorage.setItem('sowpost.currentId', 'r1');
    localStorage.setItem('sowpost.live', JSON.stringify({ ...base, notes: { ...base.notes, ...liveNotes }, updatedAt: liveStamp }));
    localStorage.setItem(COMPOSE_BASE_KEY, JSON.stringify({ id: 'r1', rec: base }));
  }

  for (const [clock, liveStamp] of [
    ['behind', '2026-12-10T08:00:00.000Z'],
    ['ahead', '2027-01-05T08:00:00.000Z'],
  ] as const) {
    it(`device clock ${clock}: my keystrokes come back and only they are sent; the teammate field stays`, async () => {
      seedCrash(liveStamp, { design: 'typed before the crash' });
      const server = new FakeSyncServer({ records: [onServer] });
      await mount('web', server);
      fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
      expect((screen.getByLabelText(/Design Feedback/i) as HTMLTextAreaElement).value).toBe('typed before the crash');

      await waitFor(() => expect(serverRec(server).notes.design).toBe('typed before the crash'), { timeout: 3000 });
      await settle(300);
      expect(serverRec(server).notes.homeowner).toBe('teammate note');
      expect(pathsSince(server, 0)).toEqual(['notes.design']);
    });
  }

  it('a live draft with nothing uncommitted (equal to its base) is not restored over the newer synced record', async () => {
    // Device clock ahead: the old stamp rule would have picked it.
    seedCrash('2027-01-05T08:00:00.000Z', {});
    const server = new FakeSyncServer({ records: [onServer] });
    await mount('web', server);
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect((screen.getByLabelText(/Homeowner Feedback/i) as HTMLTextAreaElement).value).toBe('teammate note');
    await settle(1500);
    expect(server.opsRequests('records')).toHaveLength(0);
    expect(serverRec(server).notes.homeowner).toBe('teammate note');
  });

  it('end to end: typed, crashed inside the autosave window, a teammate wrote meanwhile → only my keystrokes are sent', async () => {
    const server = new FakeSyncServer({ records: [draft('r1', 'Rita Draft')] });
    switchOn();
    const { unmount } = await mount('web', server);
    await openInCompose('Rita Draft');
    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'committed' } });
    await waitFor(() => expect(serverRec(server).notes.design).toBe('committed'), { timeout: 3000 });
    await settle(100);
    expect(JSON.parse(localStorage.getItem(COMPOSE_BASE_KEY) ?? 'null')?.rec?.notes?.design).toBe('committed');

    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'committed + crash' } });
    unmount(); // the power cut: no flush
    teammate(server, [[['notes', 'homeowner'], 'teammate note']]);
    const from = server.opsRequests('records').length;

    resetSyncEtags();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(serverRec(server).notes.design).toBe('committed + crash'), { timeout: 3000 });
    await settle(300);
    expect(serverRec(server).notes.homeowner).toBe('teammate note');
    expect(pathsSince(server, from)).toEqual(['notes.design']);
  });

  it('switch OFF: boot keeps the stamp rule and drops a Compose base left from a delta session', () => {
    localStorage.setItem('sowpost.records', JSON.stringify([onServer]));
    localStorage.setItem('sowpost.currentId', 'r1');
    // Older than the disk row → not restored (the pre-Phase-3 rule).
    localStorage.setItem('sowpost.live', JSON.stringify({ ...base, notes: { ...base.notes, design: 'old live' }, updatedAt: T0 }));
    localStorage.setItem(COMPOSE_BASE_KEY, JSON.stringify({ id: 'r1', rec: base }));
    new FakeSyncServer({ records: [onServer] }).install();
    render(<App session={ADMIN} />);
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect((screen.getByLabelText(/Design Feedback/i) as HTMLTextAreaElement).value).toBe('old design');
    expect(localStorage.getItem(COMPOSE_BASE_KEY)).toBeNull();
  });
});

// ---- 4. first ON boot, overlapping legacy pushes -----------------------------------------

describe('finding 4 — two overlapping legacy pushes, the newer settles first', () => {
  it('the store flips to delta mode when the older one settles; the next edit is an op', async () => {
    const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')) });
    switchOn({ marker: false });
    server.holdPuts = true; // the four transition uploads wait
    server.install();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(server.puts()).toHaveLength(4));
    await waitFor(() => expect(screen.getByText('Martha Thompson')).toBeTruthy());
    const rowOf = (name: string) => screen.getByText(name).closest('tr')! as HTMLElement;
    const rate = (name: string, stars: number) =>
      fireEvent.click(within(rowOf(name)).getByRole('button', { name: `${stars} star${stars === 1 ? '' : 's'}` }));

    rate('Martha Thompson', 3);
    await settle(600); // board debounce → legacy push A (held)
    rate('Karan Staggers', 2);
    await settle(600); // legacy push B (held)
    expect(server.puts('board')).toHaveLength(3);
    expect(server.heldPutCount).toBe(6);

    // The four transition uploads land while A and B are out …
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        server.releasePut(0);
        await new Promise((r) => setTimeout(r, 20));
      });
    }
    // … then B (the newer) settles while A is still out: no flip yet …
    await act(async () => {
      server.releasePut(-1);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(cachedBoardMarker().board).not.toBe(true);
    // … then A, superseded, settles last: the flip is due now.
    await act(async () => {
      server.releasePuts();
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() => expect(cachedBoardMarker().board).toBe(true));
    expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(3);
    expect(server.board.projects.find((p) => p.id === 'p2')!.rating).toBe(2);

    const putsBefore = server.puts('board').length;
    rate('Martha Thompson', 1); // (4 and 5 stars open the gate modal)
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(1));
    expect(server.opsRequests('board').length).toBeGreaterThan(0);
    expect(server.puts('board')).toHaveLength(putsBefore);
  });
});
