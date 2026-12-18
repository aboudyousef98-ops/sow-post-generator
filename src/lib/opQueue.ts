// Phase 3 — the persistent edit queue (plan §2.4). Framework-free.
//
// Holds the ops this device has not yet had answered, per store, in the order
// they were made. Ops are sent as a PREFIX of a store's queue (one request in
// flight per store), so the ops "ever sent" are always a prefix too: that
// prefix is frozen for coalescing (deltaOps.coalesceInto) because the server
// may already hold any of them — including ops whose request failed, and ops a
// previous page load (or another tab) may have sent before it closed: every
// op adopted from disk at boot is frozen, whatever sent mark was stored.
//
// Persistence: ONE localStorage key, written through storage.safeWrite (which
// evicts the board cache to make room and reports that through
// onBoardCacheEvicted, like every other cache write). A refused write never
// throws: the queue keeps working from memory, `persisted` turns false (App
// shows "No offline copy"), and the next change tries again. Nothing ever
// reads the disk copy to decide what to SEND — only boot adopts it.
//
// Multi-tab (kept deliberately simple — see the limits below):
//   - Boot adopts every valid op on disk (including ops another open tab
//     queued and has not sent yet).
//   - Every save is read-modify-write keyed by op id: disk ops this tab does
//     not hold are kept, unless THIS tab removed them (acked / dropped).
//   - Another tab re-sending an op this tab already sent gets `duplicate`
//     from the server's replay log; that is harmless.
// Limits: (1) a tab's in-memory queue holds only its own ops plus what it
// adopted at boot — another tab's NEW ops are sent by that tab, not this one;
// if that tab is closed before sending, they wait on disk for the next boot.
// (2) localStorage has no compare-and-swap: two tabs saving in the same
// instant can resurrect an op the other just acked; the next boot re-sends
// it and the server answers `duplicate` (unless its replay log — the last
// 300 ids per device — has already forgotten it, in which case the op is
// applied a second time: a stale re-write of the same fields).

import {
  coalesceInto,
  DELTA_STORES,
  opBytes,
  validateOp,
  type DeltaStore,
  type Op,
  type OpResult,
} from './deltaOps';
import { safeWrite } from './storage';

export const OP_QUEUE_KEY = 'sowpost.opQueue.v1';
export const CLIENT_ID_KEY = 'sowpost.clientId';

/** Request caps (the server accepts 1..500 ops). */
export const BATCH_MAX_OPS = 200;
export const BATCH_MAX_BYTES = 256 * 1024;

/** How many removed ids to remember for the multi-tab merge. */
const REMOVED_MEMORY = 2000;

interface DiskShape {
  v: 1;
  ops: Op[];
  /** Ids of queued ops that have been sent at least once (frozen). */
  sent?: string[];
}

export interface OpQueueOptions {
  key?: string;
  /** Injected for tests; default localStorage via safeWrite. */
  write?: (key: string, json: string) => boolean;
  read?: (key: string) => string | null;
  remove?: (key: string) => void;
}

type Listener = () => void;

const emptyPerStore = <T>(f: () => T): Record<DeltaStore, T> => ({
  board: f(),
  records: f(),
  ahjs: f(),
  extrawork: f(),
});

function defaultRead(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function defaultRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Parse + validate a disk copy. Corrupt or foreign data yields nothing, never throws. */
function parseDisk(raw: string | null): { ops: Op[]; sent: Set<string> } {
  const out = { ops: [] as Op[], sent: new Set<string>() };
  if (!raw) return out;
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!j || typeof j !== 'object') return out;
  const d = j as Partial<DiskShape>;
  const seen = new Set<string>();
  for (const op of Array.isArray(d.ops) ? d.ops : []) {
    if (validateOp(op) !== null) continue;
    if (seen.has(op.id)) continue;
    seen.add(op.id);
    out.ops.push(op);
  }
  for (const id of Array.isArray(d.sent) ? d.sent : []) if (typeof id === 'string') out.sent.add(id);
  return out;
}

export class OpQueue {
  private readonly key: string;
  private readonly write: (key: string, json: string) => boolean;
  private readonly read: (key: string) => string | null;
  private readonly remove: (key: string) => void;
  private ops: Record<DeltaStore, Op[]> = emptyPerStore(() => []);
  /** Every queued id (all stores) — O(1) membership. */
  private ids = new Set<string>();
  /** Ids sent at least once (still queued). */
  private sentIds = new Set<string>();
  /** Ids this tab removed (acked / dropped) — never resurrected from disk. */
  private removed = new Set<string>();
  private listeners = new Set<Listener>();
  /** False while the last write of the queue was refused by the browser. */
  persisted = true;

  constructor(opts: OpQueueOptions = {}) {
    this.key = opts.key ?? OP_QUEUE_KEY;
    this.write = opts.write ?? safeWrite;
    this.read = opts.read ?? defaultRead;
    this.remove = opts.remove ?? defaultRemove;
    const disk = parseDisk(this.read(this.key));
    // Every op adopted from disk is FROZEN for coalescing, whatever its sent
    // mark says: a previous page load (or another tab) may have sent it in a
    // request whose answer never came, and its sent mark may never have been
    // stored (the mark rides on a queue write, which can be refused). Merging
    // a later edit into such an op would give the merged op a fresh id the
    // server's replay log does not know — the old one could then be applied
    // AND the merged one. Adopted ops are the head of each store's queue, so
    // the frozen set stays a prefix.
    for (const op of disk.ops) {
      this.ops[op.store].push(op);
      this.ids.add(op.id);
      this.sentIds.add(op.id);
    }
  }

  private has(id: string): boolean {
    return this.ids.has(id);
  }

  // ---- reads -----------------------------------------------------------------

  /** The queued ops of one store, oldest first. Do not mutate. */
  opsFor(store: DeltaStore): readonly Op[] {
    return this.ops[store];
  }

  idsFor(store: DeltaStore): string[] {
    return this.ops[store].map((o) => o.id);
  }

  pendingCount(store?: DeltaStore): number {
    if (store) return this.ops[store].length;
    return DELTA_STORES.reduce((n, s) => n + this.ops[s].length, 0);
  }

  /**
   * What the indicator calls "N waiting": the queued changes a person would
   * count. An activity entry rides along with the edit it logs, so activity
   * ops are not counted on their own — unless they are all that is left, which
   * still counts as one.
   */
  changeCount(): number {
    let n = 0;
    let any = false;
    for (const s of DELTA_STORES) {
      for (const o of this.ops[s]) {
        any = true;
        if (o.kind !== 'activity') n++;
      }
    }
    return any ? Math.max(1, n) : 0;
  }

  /** Was this queued op ever sent (or adopted from disk)? */
  isSent(id: string): boolean {
    return this.sentIds.has(id);
  }

  /** How many ops at the head of the store's queue are frozen (sent at least once). O(n). */
  frozenCount(store: DeltaStore): number {
    const q = this.ops[store];
    if (!this.sentIds.size) return 0;
    for (let i = q.length - 1; i >= 0; i--) if (this.sentIds.has(q[i].id)) return i + 1;
    return 0;
  }

  /**
   * The next request body for `store`: a prefix of its queue, at most
   * `maxOps` ops and about `maxBytes` (always at least one op, so a single
   * large op still goes — the server answers 413 if it is too large).
   */
  batchFor(store: DeltaStore, limits: { maxOps?: number; maxBytes?: number } = {}): Op[] {
    const maxOps = Math.max(1, limits.maxOps ?? BATCH_MAX_OPS);
    const maxBytes = limits.maxBytes ?? BATCH_MAX_BYTES;
    const q = this.ops[store];
    const out: Op[] = [];
    let bytes = 2;
    for (const op of q) {
      if (out.length >= maxOps) break;
      const b = opBytes(op) + 1;
      if (out.length && bytes + b > maxBytes) break;
      out.push(op);
      bytes += b;
    }
    return out;
  }

  // ---- writes ----------------------------------------------------------------

  /** Queue ops (coalescing into unsent ops of the same row where provably equivalent). */
  enqueue(ops: readonly Op[]): void {
    if (!ops.length) return;
    // Coalescing only rewrites ops AFTER the frozen prefix, so the prefix
    // length is computed once per store per call (not once per op).
    const frozen: Partial<Record<DeltaStore, number>> = {};
    for (const op of ops) {
      const s = op.store;
      const before = this.ops[s];
      const after = coalesceInto(before, op, (frozen[s] ??= this.frozenCount(s)));
      // A merge replaces the absorbing op with one under a FRESH id. The old
      // id must count as removed by this tab, or the read-modify-write save
      // would find it on disk, take it for another tab's op, and put it back
      // (the change would then be sent twice, the second time stale).
      if (after.length > before.length) this.ids.add(op.id);
      else {
        // Exactly one op was replaced by its merge.
        for (let i = 0; i < after.length; i++) {
          if (after[i] === before[i]) continue;
          this.forget(before[i].id);
          this.ids.add(after[i].id);
          break;
        }
      }
      this.ops[s] = after;
    }
    this.changed();
  }

  /** Freeze these ops: they are about to be sent (and may reach the server). */
  markSent(ops: readonly Op[]): void {
    let any = false;
    for (const op of ops) {
      if (!this.sentIds.has(op.id) && this.has(op.id)) {
        this.sentIds.add(op.id);
        any = true;
      }
    }
    if (any) this.changed();
  }

  /** Every result status is final: each op answered leaves the queue. Returns the removed ops. */
  ack(store: DeltaStore, results: readonly Pick<OpResult, 'id'>[]): Op[] {
    const ids = new Set(results.map((r) => r?.id).filter((x): x is string => typeof x === 'string'));
    return this.dropWhere(store, (o) => ids.has(o.id));
  }

  /** Drop specific ops (413 single op too large, legacy hand-over). */
  dropIds(store: DeltaStore, ids: readonly string[]): Op[] {
    const set = new Set(ids);
    return this.dropWhere(store, (o) => set.has(o.id));
  }

  /** Drop every op of one store (legacy hand-over after a successful whole-store upload). */
  dropStore(store: DeltaStore): Op[] {
    return this.dropWhere(store, () => true);
  }

  clear(): void {
    let any = false;
    for (const s of DELTA_STORES) if (this.dropWhere(s, () => true, false).length) any = true;
    if (any) this.changed();
  }

  private dropWhere(store: DeltaStore, pred: (o: Op) => boolean, notify = true): Op[] {
    const gone: Op[] = [];
    const keep: Op[] = [];
    for (const o of this.ops[store]) (pred(o) ? gone : keep).push(o);
    if (!gone.length) return gone;
    this.ops[store] = keep;
    for (const o of gone) this.forget(o.id);
    if (notify) this.changed();
    return gone;
  }

  /** This tab is done with `id` (acked, dropped or merged away): never resurrect it from disk. */
  private forget(id: string): void {
    this.ids.delete(id);
    this.sentIds.delete(id);
    this.removed.add(id);
    if (this.removed.size > REMOVED_MEMORY) {
      const extra = this.removed.size - REMOVED_MEMORY;
      let i = 0;
      for (const old of this.removed) {
        if (i++ >= extra) break;
        this.removed.delete(old);
      }
    }
  }

  // ---- persistence + notification ----------------------------------------------

  /** Another tab wrote the queue key: nothing changes in this tab's memory (see limits). */
  externalChange(): void {
    this.notify();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  private changed(): void {
    this.save();
    this.notify();
  }

  /** Read-modify-write by op id. Never throws. */
  save(): boolean {
    let foreign: Op[] = [];
    let foreignSent: string[] = [];
    try {
      const disk = parseDisk(this.read(this.key));
      const mine = new Set<string>();
      for (const s of DELTA_STORES) for (const o of this.ops[s]) mine.add(o.id);
      foreign = disk.ops.filter((o) => !mine.has(o.id) && !this.removed.has(o.id));
      foreignSent = foreign.filter((o) => disk.sent.has(o.id)).map((o) => o.id);
    } catch {
      foreign = [];
    }
    const all: Op[] = [];
    for (const s of DELTA_STORES) {
      for (const o of foreign) if (o.store === s) all.push(o);
      all.push(...this.ops[s]);
    }
    if (!all.length) {
      this.remove(this.key);
      this.persisted = true;
      return true;
    }
    const body: DiskShape = { v: 1, ops: all, sent: [...foreignSent, ...this.sentIds] };
    let ok = false;
    try {
      ok = this.write(this.key, JSON.stringify(body));
    } catch {
      ok = false;
    }
    this.persisted = ok;
    return ok;
  }
}

// ---- the device id the server's replay log is keyed on --------------------------

let memoryClientId: string | undefined;

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * A stable random id for this device (1..100 chars). Stored under
 * `sowpost.clientId`; if storage refuses, kept in memory for this page load.
 * Created lazily — only the delta path ever asks for it.
 */
export function getClientId(): string {
  try {
    const v = localStorage.getItem(CLIENT_ID_KEY);
    if (v && v.length <= 100) return v;
  } catch {
    /* fall through */
  }
  if (memoryClientId) return memoryClientId;
  const id = randomId().slice(0, 100);
  memoryClientId = id;
  try {
    localStorage.setItem(CLIENT_ID_KEY, id);
  } catch {
    /* memory only */
  }
  return id;
}

/** Test-only. */
export function resetClientIdForTests(): void {
  memoryClientId = undefined;
}
