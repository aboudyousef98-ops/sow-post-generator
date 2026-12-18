// Phase 3 review fixes 1a / 1b — writes built from an OLD COPY of a row.
// Ported from the reviewer's scratch reproductions (compose / zombie) and
// extended: the setter path is guardStale → diffEdit, Compose is diffEdit
// against Compose's base (composeBaseState).

import { describe, expect, it } from 'vitest';
import type { Ahj, PostRecord } from '../types';
import type { ExtraWorkState } from '../extrawork/types';
import { applyOps, type DeltaStateMap, type DeltaStore, type SetOp } from './deltaOps';
import { composeBaseState, diffEdit, guardStale, StampHistory, STAMP_HISTORY_DEPTH } from './deltaSync';

const t = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`;

/** Memory replaced step by step, the way App's commit functions feed the history. */
function memoryOf<S extends DeltaStore>(store: S, ...steps: DeltaStateMap[S][]): { mem: DeltaStateMap[S]; hist: StampHistory } {
  const hist = new StampHistory();
  for (let i = 1; i < steps.length; i++) hist.note(store, steps[i - 1], steps[i]);
  return { mem: steps[steps.length - 1], hist };
}

/** The setter path in delta mode (App.deltaWrite), rendered = memory. */
function setterOps<S extends DeltaStore>(store: S, mem: DeltaStateMap[S], next: DeltaStateMap[S], hist: StampHistory) {
  const kept = guardStale(store, mem, next, hist);
  return { kept, ops: diffEdit(store, mem, mem, kept) };
}

describe('stale whole-state copy (an Undo toast built from the props of its time)', () => {
  const X = { id: 'x', person: 'a', hours: 2, updatedAt: t(0) };
  const Y = { id: 'y', person: 'b', hours: 3, updatedAt: t(0) };
  const Z = { id: 'z', person: 'c', hours: 1, updatedAt: t(0) };
  const deadX = { ...X, deletedAt: t(1), updatedAt: t(1) };
  const before = { entries: [X, Y, Z] } as unknown as ExtraWorkState;
  const afterDelete = { entries: [deadX, Y, Z] } as unknown as ExtraWorkState; // the toast captures this
  // A teammate deleted Y and edited Z; the poll brought it.
  const polled = {
    entries: [deadX, { ...Y, deletedAt: t(2), updatedAt: t(2) }, { ...Z, hours: 9, updatedAt: t(2) }],
  } as unknown as ExtraWorkState;

  it('Undo restores X and neither resurrects Y nor reverts Z (server and memory)', () => {
    const { mem, hist } = memoryOf('extrawork', before, afterDelete, polled);
    const restoredX = { ...deadX, deletedAt: undefined, updatedAt: t(3) };
    const next = { entries: [...afterDelete.entries.filter((e) => e.id !== 'x'), restoredX] } as unknown as ExtraWorkState;
    const { kept, ops } = setterOps('extrawork', mem, next, hist);

    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: 'set', coll: 'entries', rowId: 'x', unset: [['deletedAt']] });

    const server = applyOps('extrawork', mem, ops, { now: t(4), mode: 'server' });
    const row = (id: string) => server.state.entries.find((e) => e.id === id)!;
    expect(row('x').deletedAt).toBeUndefined();
    expect(row('y').deletedAt).toBe(t(2));
    expect(row('z').hours).toBe(9);
    // Memory keeps the newer rows too (screen + offline cache).
    expect(kept.entries.find((e) => e.id === 'y')).toBe(mem.entries[1]);
    expect(kept.entries.find((e) => e.id === 'z')).toBe(mem.entries[2]);
  });

  it('a row created elsewhere after the copy was taken is kept in memory (never dropped by the stale copy)', () => {
    const W = { id: 'w', person: 'd', hours: 4, updatedAt: t(2) };
    const withW = { entries: [...polled.entries, W] } as unknown as ExtraWorkState;
    const { mem, hist } = memoryOf('extrawork', before, afterDelete, withW);
    const next = { entries: [...afterDelete.entries.filter((e) => e.id !== 'x'), { ...deadX, deletedAt: undefined, updatedAt: t(3) }] } as unknown as ExtraWorkState;
    const { kept, ops } = setterOps('extrawork', mem, next, hist);
    expect(kept.entries.map((e) => e.id).sort()).toEqual(['w', 'x', 'y', 'z']);
    expect(ops.map((o) => (o as SetOp).rowId)).toEqual(['x']);
  });

  it('the old code path (no guard) would have sent the zombie and the revert — the reviewer reproduction', () => {
    const { mem } = memoryOf('extrawork', before, afterDelete, polled);
    const next = { entries: [...afterDelete.entries.filter((e) => e.id !== 'x'), { ...deadX, deletedAt: undefined, updatedAt: t(3) }] } as unknown as ExtraWorkState;
    const unguarded = diffEdit('extrawork', mem, mem, next);
    expect(unguarded.map((o) => (o as SetOp).rowId).sort()).toEqual(['x', 'y', 'z']);
  });
});

describe('what the guard must let through', () => {
  const P = { id: 'p1', name: 'A', rating: null, updatedAt: '2030-01-01T00:00:00.000Z' };

  it('a slow device clock: a genuine edit with a stamp OLDER than memory’s still goes', () => {
    const board0 = { projects: [{ ...P, updatedAt: t(0) }], labels: [], activity: [], updates: [] } as unknown as DeltaStateMap['board'];
    // The server stamped the row with ITS (later) clock.
    const board1 = { ...board0, projects: [P] } as unknown as DeltaStateMap['board'];
    const { mem, hist } = memoryOf('board', board0, board1);
    const edited = { ...P, rating: 3, updatedAt: '2026-12-18T09:00:00.000Z' }; // device clock is behind
    const next = { ...mem, projects: [edited] } as unknown as DeltaStateMap['board'];
    const { ops } = setterOps('board', mem, next, hist);
    expect(ops).toHaveLength(1);
    expect((ops[0] as SetOp).set).toContainEqual([['rating'], 3]);
  });

  it('an edit that keeps memory’s current stamp (no re-stamp) still goes', () => {
    const r0 = [{ id: 'r1', notes: 'a', updatedAt: t(0) }] as unknown as PostRecord[];
    const r1 = [{ id: 'r1', notes: 'b', updatedAt: t(1) }] as unknown as PostRecord[];
    const { mem, hist } = memoryOf('records', r0, r1);
    const next = [{ id: 'r1', notes: 'c', updatedAt: t(1) }] as unknown as PostRecord[];
    expect(setterOps('records', mem, next, hist).ops).toHaveLength(1);
  });

  it('the Requirements kind normalisation (same stamp, `kind` added) is still no op at all', () => {
    const a0 = [{ id: 'a1', name: 'Houston', aliases: [], posts: [], updatedAt: t(0) }] as unknown as Ahj[];
    const { mem, hist } = memoryOf('ahjs', a0);
    const next = mem.map((a) => ({ ...a, kind: 'ahj' as const }));
    const { kept, ops } = setterOps('ahjs', mem, next, hist);
    expect(ops).toEqual([]);
    expect(kept).toBe(next);
  });

  it('a post Undo inside an otherwise stale AHJ copy: the post is restored, the board’s newer fields kept', () => {
    const post = { id: 'q1', text: 'x', by: 'A', at: t(0), history: [], pinned: false, updatedAt: t(0) };
    const dead = { ...post, deleted: { at: t(1), by: 'A' }, updatedAt: t(1) };
    const a0 = [{ id: 'a1', name: 'Houston', aliases: [], posts: [post], updatedAt: t(0) }] as unknown as Ahj[];
    const a1 = [{ ...a0[0], posts: [dead] }] as unknown as Ahj[]; // the toast captures this
    const a2 = [{ ...a1[0], name: 'Houston TX', updatedAt: t(2) }] as unknown as Ahj[]; // teammate renamed
    const { mem, hist } = memoryOf('ahjs', a0, a1, a2);
    const next = a1.map((a) => ({ ...a, posts: a.posts.map((p) => ({ ...p, deleted: undefined, updatedAt: t(3) })) }));
    const { kept, ops } = setterOps('ahjs', mem, next as unknown as Ahj[], hist);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: 'childSet', parent: 'a1', rowId: 'q1', unset: [['deleted']] });
    expect(kept[0].name).toBe('Houston TX');
    const server = applyOps('ahjs', mem, ops, { now: t(4), mode: 'server' });
    expect(server.state[0]).toMatchObject({ name: 'Houston TX' });
    expect(server.state[0].posts[0].deleted).toBeUndefined();
  });

  it('a board single (prefs) from an old copy is not sent and memory keeps its current one', () => {
    const b0 = { projects: [], labels: [], activity: [], updates: [], prefs: { autoSort: false, updatedAt: t(0) } } as unknown as DeltaStateMap['board'];
    const b1 = { ...b0, prefs: { autoSort: true, updatedAt: t(1) } } as unknown as DeltaStateMap['board'];
    const { mem, hist } = memoryOf('board', b0, b1);
    const next = { ...mem, prefs: b0.prefs } as unknown as DeltaStateMap['board'];
    const { kept, ops } = setterOps('board', mem, next, hist);
    expect(ops).toEqual([]);
    expect(kept.prefs).toBe(mem.prefs);
    // A genuine change (fresh stamp) still goes.
    const fresh = { ...mem, prefs: { autoSort: false, updatedAt: '2026-12-18T09:00:00.000Z' } } as unknown as DeltaStateMap['board'];
    expect(setterOps('board', mem, fresh, hist).ops).toHaveLength(1);
  });

  it('a whole stale AHJ copy with no post change keeps memory’s row object (no op, no re-render)', () => {
    const a0 = [{ id: 'a1', name: 'Houston', aliases: [], posts: [], updatedAt: t(0) }] as unknown as Ahj[];
    const a1 = [{ ...a0[0], name: 'Houston TX', updatedAt: t(1) }] as unknown as Ahj[];
    const { mem, hist } = memoryOf('ahjs', a0, a1);
    const { kept, ops } = setterOps('ahjs', mem, a0, hist);
    expect(ops).toEqual([]);
    expect(kept[0]).toBe(mem[0]);
  });

  it('remembers at most STAMP_HISTORY_DEPTH stamps per row', () => {
    const steps = Array.from({ length: STAMP_HISTORY_DEPTH + 3 }, (_, i) => [{ id: 'r1', n: i, updatedAt: t(i) }] as unknown as PostRecord[]);
    const { mem, hist } = memoryOf('records', ...steps);
    const oldest = [{ id: 'r1', n: 99, updatedAt: t(0) }] as unknown as PostRecord[]; // forgotten → treated as an edit
    const recent = [{ id: 'r1', n: 99, updatedAt: t(STAMP_HISTORY_DEPTH + 1) }] as unknown as PostRecord[];
    expect(setterOps('records', mem, oldest, hist).ops).toHaveLength(1);
    expect(setterOps('records', mem, recent, hist).ops).toHaveLength(0);
  });
});

describe('Compose: ops are diff(base → current), never Compose’s whole record', () => {
  const open = { id: 'r1', status: 'draft', notes: 'old', sf: { customerName: 'A' }, updatedAt: t(0) } as unknown as PostRecord;

  it('idle Compose re-committing a draft deleted elsewhere sends nothing (the reviewer reproduction)', () => {
    const mem = [{ ...open, notes: 'teammate', deletedAt: t(5), updatedAt: t(5) }] as unknown as PostRecord[];
    const next = [...mem.filter((r) => r.id !== open.id), open];
    expect(diffEdit('records', mem, composeBaseState(mem, open.id, open), next)).toEqual([]);
    // Before the fix (diff against memory only): the zombie.
    const old = diffEdit('records', mem, mem, next);
    const s = applyOps('records', mem, old, { now: t(6), mode: 'server' });
    expect(s.state[0].deletedAt).toBeUndefined();
  });

  it('typing field A while another device changed field B: the server keeps both', () => {
    const mem = [{ ...open, notes: 'teammate', updatedAt: t(5) }] as unknown as PostRecord[];
    const current = { ...open, sf: { customerName: 'Martha' }, updatedAt: t(6) } as unknown as PostRecord;
    const next = [current];
    const ops = diffEdit('records', mem, composeBaseState(mem, open.id, open), next);
    expect(ops).toHaveLength(1);
    expect((ops[0] as SetOp).set?.map(([p]) => p.join('.'))).toEqual(['sf.customerName']);
    const s = applyOps('records', mem, ops, { now: t(7), mode: 'server' });
    expect(s.state[0]).toMatchObject({ notes: 'teammate', sf: { customerName: 'Martha' } });
  });

  it('then editing that same field B: the later write wins', () => {
    const mem = [{ ...open, notes: 'teammate', updatedAt: t(5) }] as unknown as PostRecord[];
    const current = { ...open, notes: 'mine', updatedAt: t(6) } as unknown as PostRecord;
    const ops = diffEdit('records', mem, composeBaseState(mem, open.id, open), [current]);
    const s = applyOps('records', mem, ops, { now: t(7), mode: 'server' });
    expect(s.state[0].notes).toBe('mine');
  });

  it('a brand-new draft (no base) is a create', () => {
    const rec = { ...open, id: 'new' } as unknown as PostRecord;
    const ops = diffEdit('records', [], composeBaseState([], rec.id, null), [rec]);
    expect(ops.map((o) => o.kind)).toEqual(['create']);
  });
});
