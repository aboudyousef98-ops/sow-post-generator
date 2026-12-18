// @vitest-environment jsdom
// Phase 3 — the persistent edit queue (lib/opQueue.ts, plan §2.4).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op } from './deltaOps';
import {
  BATCH_MAX_BYTES,
  BATCH_MAX_OPS,
  CLIENT_ID_KEY,
  getClientId,
  OP_QUEUE_KEY,
  OpQueue,
  resetClientIdForTests,
} from './opQueue';

let n = 0;
const id = () => `op-${++n}`;

function setOp(rowId: string, field: string, value: unknown, store: Op['store'] = 'board'): Op {
  const coll = store === 'board' ? 'projects' : store === 'records' ? 'records' : store === 'ahjs' ? 'ahjs' : 'entries';
  return { id: id(), store, kind: 'set', coll, rowId, set: [[[field], value]] } as Op;
}

function createOp(rowId: string, store: Op['store'] = 'records'): Op {
  const coll = store === 'board' ? 'projects' : store === 'records' ? 'records' : store === 'ahjs' ? 'ahjs' : 'entries';
  return { id: id(), store, kind: 'create', coll, row: { id: rowId, updatedAt: '2026-12-18T10:00:00.000Z' } } as Op;
}

function activityOp(entryId: string): Op {
  return { id: id(), store: 'board', kind: 'activity', entries: [{ id: entryId, at: '2026-12-18T10:00:00.000Z' }] } as Op;
}

/** An in-memory "disk" shared by queues (= tabs), with a switch to refuse writes. */
function memDisk() {
  const m = new Map<string, string>();
  const disk = {
    full: false,
    writes: 0,
    map: m,
    write: (k: string, v: string) => {
      disk.writes++;
      if (disk.full) return false;
      m.set(k, v);
      return true;
    },
    read: (k: string) => m.get(k) ?? null,
    remove: (k: string) => void m.delete(k),
  };
  return disk;
}

const queueOn = (disk: ReturnType<typeof memDisk>) => new OpQueue({ write: disk.write, read: disk.read, remove: disk.remove });
const onDisk = (disk: ReturnType<typeof memDisk>): { ops: Op[]; sent?: string[] } =>
  JSON.parse(disk.map.get(OP_QUEUE_KEY) ?? '{"ops":[]}');

beforeEach(() => {
  localStorage.clear();
  resetClientIdForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('enqueue + coalesce', () => {
  it('keeps the four stores apart, each in the order made', () => {
    const q = queueOn(memDisk());
    const a = setOp('p1', 'rating', 3);
    const b = createOp('r1', 'records');
    const c = setOp('p2', 'rating', 1);
    const d = setOp('e1', 'hours', 2, 'extrawork');
    const e = setOp('a1', 'name', 'Houston', 'ahjs');
    q.enqueue([a, b, c, d, e]);
    expect(q.idsFor('board')).toEqual([a.id, c.id]);
    expect(q.idsFor('records')).toEqual([b.id]);
    expect(q.idsFor('extrawork')).toEqual([d.id]);
    expect(q.idsFor('ahjs')).toEqual([e.id]);
    expect(q.pendingCount()).toBe(5);
    expect(q.pendingCount('board')).toBe(2);
  });

  it('an unsent set on the same row absorbs a later one (same field: later value wins)', () => {
    const q = queueOn(memDisk());
    q.enqueue([setOp('p1', 'rating', 2)]);
    q.enqueue([setOp('p1', 'rating', 3)]);
    q.enqueue([setOp('p1', 'notes', 'hello')]);
    const ops = q.opsFor('board');
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: 'set', rowId: 'p1' });
    expect((ops[0] as { set: unknown[] }).set).toEqual(
      expect.arrayContaining([
        [['rating'], 3],
        [['notes'], 'hello'],
      ]),
    );
  });

  it('frozen watermark: an op ever sent is never merged into, even after its request failed', () => {
    const q = queueOn(memDisk());
    const first = setOp('p1', 'rating', 2);
    q.enqueue([first]);
    q.markSent(q.batchFor('board'));
    expect(q.frozenCount('board')).toBe(1);
    q.enqueue([setOp('p1', 'rating', 3)]); // request "failed": nothing acked
    const ops = q.opsFor('board');
    expect(ops).toHaveLength(2);
    expect(ops[0]).toBe(first); // untouched, same id
    // Later edits merge into the unsent second op, not the frozen first.
    q.enqueue([setOp('p1', 'rating', 4)]);
    expect(q.opsFor('board')).toHaveLength(2);
    expect(q.opsFor('board')[0]).toBe(first);
  });

  it('the sent marks survive a reload: the old prefix stays frozen', () => {
    const disk = memDisk();
    const q1 = queueOn(disk);
    q1.enqueue([setOp('p1', 'rating', 2)]);
    q1.markSent(q1.batchFor('board'));
    const q2 = queueOn(disk);
    expect(q2.frozenCount('board')).toBe(1);
    q2.enqueue([setOp('p1', 'rating', 3)]);
    expect(q2.opsFor('board')).toHaveLength(2);
  });

  // Review fix 6: the sent mark rides on a queue write, which can be refused.
  it('an op adopted from disk is frozen even when its sent mark never reached the disk', () => {
    const disk = memDisk();
    const q1 = queueOn(disk);
    q1.enqueue([setOp('p1', 'rating', 2)]); // stored
    disk.full = true;
    q1.markSent(q1.batchFor('board')); // the mark is refused …
    expect(onDisk(disk).sent ?? []).toHaveLength(0);
    // … this tab still treats it as sent (the watermark is in memory) …
    expect(q1.frozenCount('board')).toBe(1);
    q1.enqueue([setOp('p1', 'rating', 3)]);
    expect(q1.opsFor('board')).toHaveLength(2);
    // … and a reload adopting it from disk freezes it anyway.
    disk.full = false;
    const raw = JSON.parse(disk.map.get(OP_QUEUE_KEY)!) as { ops: Op[]; sent?: string[] };
    disk.map.set(OP_QUEUE_KEY, JSON.stringify({ v: 1, ops: raw.ops.slice(0, 1) })); // no sent marks at all
    const q2 = queueOn(disk);
    expect(q2.frozenCount('board')).toBe(1);
    const adopted = q2.opsFor('board')[0];
    q2.enqueue([setOp('p1', 'rating', 4)]);
    expect(q2.opsFor('board')).toHaveLength(2);
    expect(q2.opsFor('board')[0]).toBe(adopted);
  });

  it('a 200-op batch: markSent / frozenCount / ack stay fast (no quadratic scans)', () => {
    const q = queueOn(memDisk());
    q.enqueue(Array.from({ length: 1000 }, (_, i) => setOp(`p${i}`, 'rating', i % 5)));
    const t0 = performance.now();
    for (let r = 0; r < 5; r++) {
      const batch = q.batchFor('board', { maxOps: 200 });
      q.markSent(batch);
      expect(q.frozenCount('board')).toBe(200);
      q.ack('board', batch.map((o) => ({ id: o.id })));
    }
    expect(q.pendingCount('board')).toBe(0);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it('a create is never merged into, and a set after it is queued separately', () => {
    const q = queueOn(memDisk());
    q.enqueue([createOp('r1')]);
    q.enqueue([setOp('r1', 'customer', 'Martha', 'records')]);
    q.enqueue([setOp('r1', 'customer', 'Martha T.', 'records')]);
    expect(q.opsFor('records').map((o) => o.kind)).toEqual(['create', 'set']);
  });

  it('changeCount counts edits, not the activity entries riding along', () => {
    const q = queueOn(memDisk());
    expect(q.changeCount()).toBe(0);
    q.enqueue([activityOp('a1')]);
    expect(q.changeCount()).toBe(1);
    q.enqueue([setOp('p1', 'rating', 3), activityOp('a2')]);
    expect(q.changeCount()).toBe(1);
    q.enqueue([setOp('p2', 'rating', 1)]);
    expect(q.changeCount()).toBe(2);
  });
});

describe('persistence', () => {
  it('is stored under sowpost.opQueue.v1 and survives a reload', () => {
    const q1 = new OpQueue();
    const a = setOp('p1', 'rating', 3);
    const b = createOp('r1');
    q1.enqueue([a, b]);
    const raw = JSON.parse(localStorage.getItem(OP_QUEUE_KEY)!);
    expect(raw.v).toBe(1);
    expect(raw.ops.map((o: Op) => o.id).sort()).toEqual([a.id, b.id].sort());
    const q2 = new OpQueue();
    expect(q2.idsFor('board')).toEqual([a.id]);
    expect(q2.idsFor('records')).toEqual([b.id]);
  });

  it('a merged-away op is not resurrected from disk by the next save', () => {
    const disk = memDisk();
    const q = queueOn(disk);
    q.enqueue([setOp('p1', 'rating', 2)]);
    q.enqueue([setOp('p1', 'rating', 3)]);
    q.enqueue([setOp('p2', 'rating', 1)]);
    const ids = onDisk(disk).ops.map((o) => o.id);
    expect(ids).toEqual(q.idsFor('board'));
    expect(ids).toHaveLength(2);
  });

  it('an empty queue removes the key', () => {
    const q = new OpQueue();
    const a = setOp('p1', 'rating', 3);
    q.enqueue([a]);
    expect(localStorage.getItem(OP_QUEUE_KEY)).not.toBeNull();
    q.ack('board', [{ id: a.id }]);
    expect(localStorage.getItem(OP_QUEUE_KEY)).toBeNull();
  });

  it('a refused write keeps the queue in memory, reports persisted=false, and recovers on the next write', () => {
    const disk = memDisk();
    const q = queueOn(disk);
    const seen: boolean[] = [];
    q.subscribe(() => seen.push(q.persisted));
    disk.full = true;
    const a = setOp('p1', 'rating', 3);
    q.enqueue([a]);
    expect(q.persisted).toBe(false);
    expect(q.idsFor('board')).toEqual([a.id]); // still there, in memory
    expect(q.batchFor('board').map((o) => o.id)).toEqual([a.id]); // and sendable
    expect(seen).toEqual([false]);
    disk.full = false;
    q.enqueue([setOp('p2', 'rating', 1)]);
    expect(q.persisted).toBe(true);
    expect(onDisk(disk).ops).toHaveLength(2);
  });

  it('a write that throws is treated as refused, never thrown', () => {
    const q = new OpQueue({
      write: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    expect(() => q.enqueue([setOp('p1', 'rating', 3)])).not.toThrow();
    expect(q.persisted).toBe(false);
    expect(q.pendingCount()).toBe(1);
  });

  it('the real localStorage refusing: memory + persisted=false', () => {
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    vi.spyOn(proto, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const q = new OpQueue();
    q.enqueue([setOp('p1', 'rating', 3)]);
    expect(q.persisted).toBe(false);
    expect(q.pendingCount()).toBe(1);
  });

  it('corrupt or foreign disk data never throws; invalid ops are dropped, valid ones kept', () => {
    const good = setOp('p1', 'rating', 3);
    for (const raw of ['{not json', 'null', '42', '"str"', '[]', '{"v":1,"ops":"nope"}', '{"v":1}']) {
      localStorage.setItem(OP_QUEUE_KEY, raw);
      expect(() => new OpQueue()).not.toThrow();
      expect(new OpQueue().pendingCount()).toBe(0);
    }
    localStorage.setItem(
      OP_QUEUE_KEY,
      JSON.stringify({
        v: 1,
        ops: [
          good,
          { id: 'x1', store: 'board', kind: 'set', coll: 'projects', rowId: 'p1', set: [[['__proto__'], 1]] },
          { id: 'x2', store: 'nowhere', kind: 'set' },
          { id: 'x3', store: 'board', kind: 'explode' },
          null,
          'string',
          good, // a duplicate id
        ],
        sent: [good.id, 42, 'unknown-id'],
      }),
    );
    const q = new OpQueue();
    expect(q.idsFor('board')).toEqual([good.id]);
    expect(q.pendingCount()).toBe(1);
    expect(q.frozenCount('board')).toBe(1);
  });
});

describe('multi-tab: read-modify-write by op id', () => {
  it("a save keeps another tab's ops it does not hold", () => {
    const disk = memDisk();
    const tabA = queueOn(disk);
    const tabB = queueOn(disk);
    const a = setOp('p1', 'rating', 3);
    const b = setOp('p2', 'rating', 1);
    tabA.enqueue([a]);
    tabB.enqueue([b]);
    expect(onDisk(disk).ops.map((o) => o.id).sort()).toEqual([a.id, b.id].sort());
    // B only holds its own op in memory (A sends A's).
    expect(tabB.idsFor('board')).toEqual([b.id]);
  });

  it("acking removes this tab's op and never resurrects it; the other tab's op stays", () => {
    const disk = memDisk();
    const tabA = queueOn(disk);
    const tabB = queueOn(disk);
    const a = setOp('p1', 'rating', 3);
    const b = setOp('p2', 'rating', 1);
    tabA.enqueue([a]);
    tabB.enqueue([b]);
    tabA.ack('board', [{ id: a.id }]);
    expect(onDisk(disk).ops.map((o) => o.id)).toEqual([b.id]);
    tabB.enqueue([setOp('p3', 'rating', 5)]);
    expect(onDisk(disk).ops.map((o) => o.id)).not.toContain(a.id);
  });

  it('a new tab adopts every valid op on disk at boot', () => {
    const disk = memDisk();
    const tabA = queueOn(disk);
    const a = setOp('p1', 'rating', 3);
    tabA.enqueue([a]);
    const tabC = queueOn(disk);
    expect(tabC.idsFor('board')).toEqual([a.id]);
  });

  it("another tab's sent marks are kept on disk", () => {
    const disk = memDisk();
    const tabA = queueOn(disk);
    const a = setOp('p1', 'rating', 3);
    tabA.enqueue([a]);
    tabA.markSent([a]);
    const tabB = queueOn(disk);
    tabB.dropIds('board', [a.id]); // B adopted and then dropped it …
    const tabC = queueOn(disk);
    expect(tabC.pendingCount()).toBe(0); // … so it is gone for good
    tabA.enqueue([setOp('p9', 'rating', 1)]); // A still holds `a`: it writes it back, still marked sent
    expect(onDisk(disk).sent).toContain(a.id);
  });
});

describe('ack, drop, clear', () => {
  it('every answered op leaves the queue, whatever its status; unanswered ops stay', () => {
    const q = queueOn(memDisk());
    const ops = [setOp('p1', 'rating', 3), setOp('p2', 'rating', 1), setOp('p3', 'rating', 2)];
    q.enqueue(ops);
    q.markSent(ops.slice(0, 2));
    const gone = q.ack('board', [{ id: ops[0].id }, { id: ops[1].id }]);
    expect(gone.map((o) => o.id)).toEqual([ops[0].id, ops[1].id]);
    expect(q.idsFor('board')).toEqual([ops[2].id]);
    expect(q.frozenCount('board')).toBe(0);
  });

  it('ack ignores malformed results and other stores', () => {
    const q = queueOn(memDisk());
    const a = setOp('p1', 'rating', 3);
    q.enqueue([a]);
    q.ack('records', [{ id: a.id }]);
    q.ack('board', [null as unknown as { id: string }, { id: 42 as unknown as string }]);
    expect(q.idsFor('board')).toEqual([a.id]);
  });

  it('dropStore empties one store only; clear empties all and removes the key', () => {
    const disk = memDisk();
    const q = queueOn(disk);
    q.enqueue([setOp('p1', 'rating', 3), createOp('r1'), setOp('e1', 'hours', 2, 'extrawork')]);
    q.dropStore('board');
    expect(q.pendingCount('board')).toBe(0);
    expect(q.pendingCount()).toBe(2);
    q.clear();
    expect(q.pendingCount()).toBe(0);
    expect(disk.map.has(OP_QUEUE_KEY)).toBe(false);
  });
});

describe('batches', () => {
  it('a prefix of at most 200 ops', () => {
    expect(BATCH_MAX_OPS).toBe(200);
    const q = queueOn(memDisk());
    for (let i = 0; i < 450; i++) q.enqueue([setOp(`p${i}`, 'rating', 1)]);
    const b = q.batchFor('board');
    expect(b).toHaveLength(200);
    expect(b.map((o) => o.id)).toEqual(q.idsFor('board').slice(0, 200));
    expect(q.batchFor('board', { maxOps: 7 })).toHaveLength(7);
  });

  it('about 256 KB at most, but always at least one op', () => {
    expect(BATCH_MAX_BYTES).toBe(256 * 1024);
    const q = queueOn(memDisk());
    const big = 'x'.repeat(100 * 1024);
    for (let i = 0; i < 5; i++) q.enqueue([setOp(`p${i}`, 'notes', big)]);
    const b = q.batchFor('board');
    expect(b).toHaveLength(2);
    expect(JSON.stringify(b).length).toBeLessThanOrEqual(BATCH_MAX_BYTES);
    const huge = queueOn(memDisk());
    huge.enqueue([setOp('p1', 'notes', 'y'.repeat(400 * 1024))]);
    expect(huge.batchFor('board')).toHaveLength(1);
  });
});

describe('clientId', () => {
  it('is created once, stored, and stable across calls and reloads', () => {
    const a = getClientId();
    expect(a.length).toBeGreaterThan(0);
    expect(a.length).toBeLessThanOrEqual(100);
    expect(localStorage.getItem(CLIENT_ID_KEY)).toBe(a);
    resetClientIdForTests();
    expect(getClientId()).toBe(a);
  });

  it('storage refusing: an in-memory id, stable for this page load', () => {
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    vi.spyOn(proto, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const a = getClientId();
    expect(a.length).toBeGreaterThan(0);
    expect(getClientId()).toBe(a);
    expect(localStorage.getItem(CLIENT_ID_KEY)).toBeNull();
  });
});
