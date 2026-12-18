// Phase 3 — the client-side reconcile helpers App uses in delta mode (plan
// §2.4–2.5). Pure functions over the four stores, plus the per-store
// transition marker. No React here, so each rule is unit-tested on its own.

import type { BoardState } from '../board/types';
import type { ExtraWorkEntry, ExtraWorkState } from '../extrawork/types';
import type { Ahj, PostRecord } from '../types';
import { mergeAhjs } from './ahj';
import { emptyBoard, mergeBoard } from './board';
import {
  applyOps,
  applyTouched,
  diffStore,
  jsonEqual,
  ROW_COLLECTIONS,
  type DeltaRow,
  type DeltaStateMap,
  type DeltaStore,
  type FieldPath,
  type Op,
  type RowColl,
  type SetEntry,
  type Touched,
} from './deltaOps';
import { emptyExtraWork, mergeExtraWork } from './extraWork';
import { mergeRecords, safeWrite } from './storage';

// ---- snapshot normalisation --------------------------------------------------

/** What a server answer carries per store (the shapes the legacy applyServer* take). */
export interface SnapshotInput {
  board: Partial<BoardState>;
  records: PostRecord[];
  ahjs: Ahj[];
  extrawork: ExtraWorkEntry[];
}

/**
 * The normalisation the legacy merges did on the way in, WITHOUT the merge:
 * each legacy merge run against an EMPTY local side is exactly "normalise
 * only" — no local row can win because there is none:
 *  - board: mergeBoard(emptyBoard(), s) — legacy names renamed
 *    (renameLegacyNames), the built-in seed labels merged under the server's
 *    copies (a stored label always carries a newer stamp than the seed's epoch
 *    stamp), duplicates by id resolved, activity sorted newest first and capped;
 *  - records: mergeRecords([], s) — renames + migrateRecord (the guarded
 *    shapes the UI dereferences);
 *  - ahjs: mergeAhjs([], s) — `posts` guaranteed to be an array;
 *  - extrawork: mergeExtraWork(empty, s) — renames.
 * Nothing here generates ops: callers commit the result without the setters.
 */
export function normalizeSnapshot<S extends DeltaStore>(store: S, raw: SnapshotInput[S]): DeltaStateMap[S] {
  switch (store) {
    case 'board':
      return mergeBoard(emptyBoard(), (raw ?? {}) as Partial<BoardState>) as DeltaStateMap[S];
    case 'records':
      return mergeRecords([], (raw ?? []) as PostRecord[]).records as DeltaStateMap[S];
    case 'ahjs':
      return mergeAhjs([], (raw ?? []) as Ahj[]) as DeltaStateMap[S];
    default:
      return mergeExtraWork(emptyExtraWork(), { entries: (raw ?? []) as ExtraWorkEntry[] }) as ExtraWorkState as DeltaStateMap[S];
  }
}

// ---- rebase ---------------------------------------------------------------------

function rowsOfColl(store: DeltaStore, state: unknown, coll: RowColl): DeltaRow[] {
  const v =
    store === 'records' || store === 'ahjs'
      ? state
      : store === 'extrawork'
        ? (state as { entries?: unknown } | null)?.entries
        : (state as Record<string, unknown> | null)?.[coll];
  return Array.isArray(v) ? (v as DeltaRow[]) : [];
}

const withoutStamp = (r: unknown) =>
  r && typeof r === 'object' ? { ...(r as Record<string, unknown>), updatedAt: undefined } : r;

/** Equal apart from `updatedAt`. */
function sameButStamp(a: unknown, b: unknown): boolean {
  return a === b || jsonEqual(withoutStamp(a), withoutStamp(b));
}

/**
 * Server snapshot + this device's still-queued ops = what this device shows.
 * The server is authoritative; pending ops are re-applied on top (local mode),
 * device clocks decide nothing.
 *
 * Re-applying an op stamps the row with "now", which would give the row a new
 * identity on every poll while an op waits (and the board would re-render for
 * nothing). So a re-applied row that is equal — apart from its stamp — to the
 * row this device already holds keeps the held row, stamp and identity.
 */
export function rebase<S extends DeltaStore>(
  store: S,
  snapshot: DeltaStateMap[S],
  queued: readonly Op[],
  held: DeltaStateMap[S] | null | undefined,
  now: string,
): DeltaStateMap[S] {
  if (!queued.length) return snapshot;
  const r = applyOps(store, snapshot, queued, { mode: 'local', now });
  if (!held) return r.state;
  const keep: Touched = { rows: [], children: [], singles: [], activity: [] };
  const heldIndex = new Map<RowColl, Map<string, DeltaRow>>();
  const heldRow = (coll: RowColl, id: string) => {
    let m = heldIndex.get(coll);
    if (!m) {
      m = new Map();
      for (const x of rowsOfColl(store, held, coll)) if (x && typeof x.id === 'string' && !m.has(x.id)) m.set(x.id, x);
      heldIndex.set(coll, m);
    }
    return m.get(id);
  };
  for (const t of r.touched.rows) {
    const h = heldRow(t.coll, t.row.id);
    if (h && h !== t.row && sameButStamp(h, t.row)) keep.rows.push({ coll: t.coll, row: h });
  }
  for (const t of r.touched.children) {
    const parent = heldRow('ahjs', t.parent);
    const posts = Array.isArray(parent?.posts) ? (parent!.posts as DeltaRow[]) : [];
    const h = posts.find((p) => p && p.id === t.row.id);
    if (h && h !== t.row && sameButStamp(h, t.row)) keep.children.push({ parent: t.parent, coll: 'posts', row: h });
  }
  for (const t of r.touched.singles) {
    const h = (held as unknown as Record<string, unknown>)[t.key];
    if (h && h !== t.value && sameButStamp(h, t.value)) keep.singles.push({ key: t.key, value: h as Record<string, unknown> });
  }
  if (!keep.rows.length && !keep.children.length && !keep.singles.length) return r.state;
  return applyTouched(store, r.state, keep);
}

// ---- acks that landed while a pull was out (second review, finding 2) -------------

/** One /ops answer, as a pull that was in flight when it landed needs it. */
export interface LandedAck {
  prevEtag?: string;
  etag?: string;
  touched: Partial<Touched>;
}

/** `cand` is a LATER server version than `cur` (server stamps only grow per row). */
function laterRow(cur: unknown, cand: unknown): boolean {
  const a = stampOf(cand);
  if (!a) return false;
  if (!cur) return true; // the server never removes a row: absent = created after the snapshot
  const b = stampOf(cur);
  return !b || a > b;
}

/**
 * A pull's snapshot + the /ops answers of this tab that landed while the
 * pull was out. Instead of dropping such a snapshot as stale (each drop costs
 * another whole-store download, and steady typing kept them coming), the
 * answers' rows are replayed on top of it — each row ONLY where it is a later
 * server version than the snapshot's row. Row stamps on the server only ever
 * grow (applyOps forces them monotonic; the legacy merge keeps the newest),
 * so this compares two server stamps of one row, never a device clock, and a
 * snapshot row newer than an answer (a teammate wrote after the op — first
 * review finding 4) is never overwritten. Activity is a union by id.
 */
export function replayAcks<S extends DeltaStore>(store: S, snapshot: DeltaStateMap[S], acks: readonly LandedAck[]): DeltaStateMap[S] {
  let out = snapshot;
  for (const a of acks) {
    const t = a?.touched;
    if (!t) continue;
    const idx = new Map<RowColl, Map<string, DeltaRow>>();
    const find = (coll: RowColl, id: string) => {
      let m = idx.get(coll);
      if (!m) {
        m = indexRows(rowsOfColl(store, out, coll));
        idx.set(coll, m);
      }
      return m.get(id);
    };
    const rows = (Array.isArray(t.rows) ? t.rows : []).filter(
      (x) => x && x.row && typeof x.row.id === 'string' && laterRow(find(x.coll, x.row.id), x.row),
    );
    const children = (Array.isArray(t.children) ? t.children : []).filter((x) => {
      if (!x || !x.row || typeof x.row.id !== 'string' || typeof x.parent !== 'string') return false;
      const parent = find('ahjs' as RowColl, x.parent);
      const posts = Array.isArray(parent?.posts) ? (parent!.posts as DeltaRow[]) : [];
      return laterRow(
        posts.find((p) => p && p.id === x.row.id),
        x.row,
      );
    });
    const singles = (Array.isArray(t.singles) ? t.singles : []).filter(
      (x) => x && laterRow((out as unknown as Record<string, unknown>)[x.key], x.value),
    );
    const activity = Array.isArray(t.activity) ? t.activity : [];
    if (!rows.length && !children.length && !singles.length && !activity.length) continue;
    out = applyTouched(store, out, { rows, children, singles, activity });
  }
  return out;
}

/**
 * Which etag a snapshot taken at `snapEtag`, with `acks` replayed on top
 * (replayAcks), stands for. The answers form a chain prevEtag → etag; the
 * snapshot sits on it either before the first answer it lacks or right after
 * one it includes. Walking on from there while the chain is unbroken gives
 * the server version memory now holds exactly. Where the chain breaks (some
 * other writer in between) the walk stops: that older etag only makes the
 * next poll download the store again — never that a change is missed.
 */
export function chainEtag(snapEtag: string | undefined, acks: readonly LandedAck[]): string | undefined {
  if (!snapEtag) return undefined;
  let start = 0;
  for (let i = acks.length - 1; i >= 0; i--) {
    if (acks[i].etag === snapEtag) {
      start = i + 1;
      break;
    }
  }
  let cur = snapEtag;
  for (let i = start; i < acks.length; i++) {
    const a = acks[i];
    if (!a.prevEtag || a.prevEtag !== cur || !a.etag) break;
    cur = a.etag;
  }
  return cur;
}

// ---- stale copies: the stamps memory has held (review fix 1a) --------------------

/** How many earlier stamps are remembered per row. */
export const STAMP_HISTORY_DEPTH = 8;

const K = '\u0000';
const rowStampKey = (store: DeltaStore, coll: string, id: string) => `${store}${K}${coll}${K}${id}`;
const postStampKey = (parent: string, id: string) => `ahjs${K}posts${K}${parent}${K}${id}`;
const singleStampKey = (key: string) => `board${K}single${K}${key}`;

const stampOf = (r: unknown): string | undefined => {
  const s = r && typeof r === 'object' ? (r as { updatedAt?: unknown }).updatedAt : undefined;
  return typeof s === 'string' && s ? s : undefined;
};

/**
 * Per row (and per AHJ post, and per board single): the `updatedAt` stamps
 * this tab's MEMORY has held for it before the current one, newest last,
 * at most STAMP_HISTORY_DEPTH. Fed by App on every replacement of a store in
 * memory (a setter, a snapshot rebase, an ack) — never by what the UI
 * builds. It lets the setter path recognise a write built from an OLD COPY
 * of a row (an Undo toast's captured props, Compose re-committing a record
 * that sat idle while another device changed it): such a row carries a stamp
 * that memory already moved past. No clock is compared — only "has memory
 * held exactly this stamp before?" — so a device with a slow clock is not
 * affected: its genuine edit carries a freshly generated stamp memory has
 * never held.
 */
export class StampHistory {
  private readonly held = new Map<string, string[]>();

  /** Has memory held `stamp` for this key before (not counting the current one)? */
  private wasHeld(key: string, stamp: string): boolean {
    return this.held.get(key)?.includes(stamp) ?? false;
  }

  private push(key: string, stamp: string | undefined): void {
    if (!stamp) return;
    const list = this.held.get(key) ?? [];
    const i = list.indexOf(stamp);
    if (i >= 0) list.splice(i, 1);
    list.push(stamp);
    if (list.length > STAMP_HISTORY_DEPTH) list.splice(0, list.length - STAMP_HISTORY_DEPTH);
    this.held.set(key, list);
  }

  /**
   * Memory of `store` is being replaced: `prev` → `next`. Every row that
   * changed its stamp leaves its outgoing stamp here. Reference-equality fast
   * paths keep this O(changed collections).
   */
  note<S extends DeltaStore>(store: S, prev: DeltaStateMap[S] | null | undefined, next: DeltaStateMap[S]): void {
    if (!prev || prev === next) return;
    for (const coll of ROW_COLLECTIONS[store]) {
      const pa = rowsOfColl(store, prev, coll);
      const na = rowsOfColl(store, next, coll);
      if (pa === na || !pa.length) continue;
      const pm = indexRows(pa);
      for (const n of na) {
        if (!n || typeof n.id !== 'string') continue;
        const p = pm.get(n.id);
        if (!p || p === n) continue;
        const ps = stampOf(p);
        if (ps && ps !== stampOf(n)) this.push(rowStampKey(store, coll, n.id), ps);
        if (store === 'ahjs' && p.posts !== n.posts) {
          const pp = indexRows(Array.isArray(p.posts) ? (p.posts as DeltaRow[]) : []);
          for (const q of Array.isArray(n.posts) ? (n.posts as DeltaRow[]) : []) {
            const o = q && pp.get(q.id);
            if (!o || o === q) continue;
            const os = stampOf(o);
            if (os && os !== stampOf(q)) this.push(postStampKey(n.id, q.id), os);
          }
        }
      }
    }
    if (store === 'board') {
      for (const key of ['prefs', 'rotation']) {
        const a = (prev as unknown as Record<string, unknown>)[key];
        const b = (next as unknown as Record<string, unknown>)[key];
        if (a === b) continue;
        const as = stampOf(a);
        if (as && as !== stampOf(b)) this.push(singleStampKey(key), as);
      }
    }
  }

  /** `cand` is an old copy: its stamp is not memory's current one but one memory held before. */
  staleRow(store: DeltaStore, coll: string, mem: unknown, cand: unknown): boolean {
    const s = stampOf(cand);
    return !!s && s !== stampOf(mem) && this.wasHeld(rowStampKey(store, coll, (cand as DeltaRow).id), s);
  }

  stalePost(parent: string, mem: unknown, cand: unknown): boolean {
    const s = stampOf(cand);
    return !!s && s !== stampOf(mem) && this.wasHeld(postStampKey(parent, (cand as DeltaRow).id), s);
  }

  staleSingle(key: string, mem: unknown, cand: unknown): boolean {
    const s = stampOf(cand);
    return !!s && s !== stampOf(mem) && this.wasHeld(singleStampKey(key), s);
  }
}

function indexRows(rows: DeltaRow[]): Map<string, DeltaRow> {
  const m = new Map<string, DeltaRow>();
  for (const r of rows) if (r && typeof r.id === 'string' && !m.has(r.id)) m.set(r.id, r);
  return m;
}

function withRows<S extends DeltaStore>(store: S, state: DeltaStateMap[S], coll: RowColl, rows: DeltaRow[]): DeltaStateMap[S] {
  if (store === 'records' || store === 'ahjs') return rows as unknown as DeltaStateMap[S];
  if (store === 'extrawork') return { ...(state as object), entries: rows } as unknown as DeltaStateMap[S];
  return { ...(state as object), [coll]: rows } as unknown as DeltaStateMap[S];
}

/**
 * The setter-path guard (review fix 1a). `next` is what a screen built;
 * `memory` is what this tab holds now. Every row of `next` that is an OLD
 * COPY (StampHistory.staleRow) is replaced by memory's current row, so it
 * produces no op AND the screen / offline cache keep the newer values. For
 * AHJs the board's own fields and each post are judged separately (an Undo
 * of one post inside an otherwise stale board copy is still a real edit).
 * Rows memory holds that `next` lacks are kept too: the app never removes a
 * row (deletion is a tombstone), the diff never sends a removal, and the
 * server keeps the row — so its absence can only be a stale copy.
 * A row whose stamp EQUALS memory's (an edit that does not re-stamp, e.g. the
 * Requirements `kind` normalisation) passes through untouched.
 * Returns `next` itself when nothing was stale.
 */
export function guardStale<S extends DeltaStore>(
  store: S,
  memory: DeltaStateMap[S],
  next: DeltaStateMap[S],
  hist: StampHistory,
): DeltaStateMap[S] {
  if (!memory || memory === next) return next;
  let out = next;
  for (const coll of ROW_COLLECTIONS[store]) {
    const ma = rowsOfColl(store, memory, coll);
    const na = rowsOfColl(store, next, coll);
    if (ma === na) continue;
    const mm = indexRows(ma);
    let changed = false;
    const seen = new Set<string>();
    const rows = na.map((n) => {
      if (!n || typeof n.id !== 'string') return n;
      seen.add(n.id);
      const m = mm.get(n.id);
      if (!m || m === n) return n;
      const staleRow = hist.staleRow(store, coll, m, n);
      if (store !== 'ahjs') {
        if (!staleRow) return n;
        changed = true;
        return m;
      }
      const posts = guardPosts(n.id, m.posts, n.posts, hist);
      if (!staleRow && posts === n.posts) return n;
      changed = true;
      if (staleRow) return posts === m.posts || jsonEqual(posts, m.posts) ? m : { ...m, posts };
      return { ...n, posts };
    });
    for (const m of ma) {
      if (m && typeof m.id === 'string' && !seen.has(m.id)) {
        rows.push(m);
        seen.add(m.id);
        changed = true;
      }
    }
    if (changed) out = withRows(store, out, coll, rows);
  }
  if (store === 'board') {
    for (const key of ['prefs', 'rotation']) {
      const a = (memory as unknown as Record<string, unknown>)[key];
      const b = (out as unknown as Record<string, unknown>)[key];
      if (a && b && a !== b && hist.staleSingle(key, a, b)) out = { ...(out as object), [key]: a } as unknown as DeltaStateMap[S];
    }
  }
  return out;
}

function guardPosts(parent: string, memPosts: unknown, nextPosts: unknown, hist: StampHistory): unknown {
  if (memPosts === nextPosts || !Array.isArray(memPosts) || !Array.isArray(nextPosts)) return nextPosts;
  const mm = indexRows(memPosts as DeltaRow[]);
  let changed = false;
  const seen = new Set<string>();
  const out = (nextPosts as DeltaRow[]).map((q) => {
    if (!q || typeof q.id !== 'string') return q;
    seen.add(q.id);
    const m = mm.get(q.id);
    if (!m || m === q || !hist.stalePost(parent, m, q)) return q;
    changed = true;
    return m;
  });
  for (const m of memPosts as DeltaRow[]) {
    if (m && typeof m.id === 'string' && !seen.has(m.id)) {
      out.push(m);
      seen.add(m.id);
      changed = true;
    }
  }
  return changed ? out : nextPosts;
}

// ---- the edit diff ---------------------------------------------------------------

/**
 * The ops for one local write — ONE rule for every writer:
 *
 *   a field is sent only if `next` differs from what memory holds AND from
 *   the version the writer started from.
 *
 * "The version the writer started from" (`rendered`) is:
 *  - for the four setters: what the screen showed (App's last render). A
 *    snapshot that landed between the render and the click is in memory but
 *    not in `next`; a teammate's field differs from exactly one of the two
 *    bases and is never sent;
 *  - for Compose (commitDraft, its 500 ms autosave, the leave-flush): memory
 *    with the Compose record replaced by Compose's BASE — the version of that
 *    record Compose last committed or opened (absent for a brand-new draft,
 *    which is then a create). So a field another device changed while the
 *    draft was open survives, and an idle Compose sends nothing. If the user
 *    then edits that same field, their later write wins (by design).
 *
 * The comparison is the INTERSECTION of the two diffs, at field (path) level.
 * When both bases are the same object this is a single diffStore call.
 * Old whole-row copies are dealt with before this (guardStale).
 */
export function diffEdit<S extends DeltaStore>(
  store: S,
  memory: DeltaStateMap[S],
  rendered: DeltaStateMap[S] | null | undefined,
  next: DeltaStateMap[S],
): Op[] {
  const norm = (s: DeltaStateMap[S]): DeltaStateMap[S] =>
    store === 'ahjs' ? (withAhjKind(s as Ahj[]) as DeltaStateMap[S]) : s;
  const mem = norm(memory);
  const nxt = norm(next);
  const a = diffStore(store, mem, nxt);
  if (!a.length || rendered == null || rendered === memory) return a;
  const b = diffStore(store, norm(rendered), nxt);
  return intersectOps(a, b);
}

// A requirement board with no `kind` IS an 'ahj' board (lib/ahj.kindOf — every
// board made before 2026-10-08). The Requirements tab writes through
// replaceKind, which stamps `kind` on EVERY board of the kind it shows, so a
// plain diff would turn one post into a `kind: 'ahj'` set on each old board —
// a no-op in meaning that still re-stamps those rows on the server. The diff
// therefore sees absent as 'ahj' on both sides. Memoised per row and per array
// so unchanged rows keep their identity (diffStore's fast path).
const ahjKindRow = new WeakMap<object, Ahj>();
const ahjKindList = new WeakMap<object, Ahj[]>();
/**
 * Compose's `rendered` base for diffEdit: memory with the open record
 * replaced by `base` (the version Compose last committed / opened). `null`
 * (a brand-new draft, never committed) → memory itself, so a record memory
 * does not hold yet is a create.
 */
export function composeBaseState(memory: PostRecord[], id: string, base: PostRecord | null): PostRecord[] {
  if (!base) return memory;
  const has = memory.some((r) => r && r.id === id);
  return has ? memory.map((r) => (r && r.id === id ? base : r)) : [...memory, base];
}

function withAhjKind(list: Ahj[]): Ahj[] {
  if (!Array.isArray(list) || list.every((a) => !a || typeof a !== 'object' || a.kind !== undefined)) return list;
  const hit = ahjKindList.get(list);
  if (hit) return hit;
  const out = list.map((a) => {
    if (!a || typeof a !== 'object' || a.kind !== undefined) return a;
    let r = ahjKindRow.get(a);
    if (!r) {
      r = { ...a, kind: 'ahj' };
      ahjKindRow.set(a, r);
    }
    return r;
  });
  ahjKindList.set(list, out);
  return out;
}

const SEP = '\u0000';

function rowKey(op: Op): string | null {
  switch (op.kind) {
    case 'create':
      return `c${SEP}${op.coll}${SEP}${op.row.id}`;
    case 'childCreate':
      return `cc${SEP}${op.parent}${SEP}${op.row.id}`;
    case 'set':
      return `s${SEP}${op.coll}${SEP}${op.rowId}`;
    case 'childSet':
      return `cs${SEP}${op.parent}${SEP}${op.rowId}`;
    case 'single':
      return `g${SEP}${op.key}`;
    default:
      return null;
  }
}

interface PathSets {
  set: Set<string>;
  setTop: Set<string>;
  unset: Set<string>;
  unsetTop: Set<string>;
}

const pk = (p: FieldPath) => p.join(SEP);

/** Is path `p` (from one diff) also a change in the other diff? Tolerates 1-vs-2-key granularity. */
function inOther(p: FieldPath, exact: Set<string>, top: Set<string>, otherExactAll: Set<string>): boolean {
  if (exact.has(pk(p))) return true;
  if (p.length === 1) return top.has(p[0]);
  return otherExactAll.has(p[0]);
}

/** Field-level intersection of two diffs of the same `next` (see diffEdit). Exported for tests. */
export function intersectOps(a: readonly Op[], b: readonly Op[]): Op[] {
  const creates = new Set<string>();
  const fields = new Map<string, PathSets>();
  const activity = new Set<string>();
  for (const op of b) {
    if (op.kind === 'activity') {
      for (const e of op.entries) activity.add(e.id);
      continue;
    }
    const k = rowKey(op);
    if (!k) continue;
    if (op.kind === 'create' || op.kind === 'childCreate') {
      creates.add(k);
      continue;
    }
    const ps: PathSets = fields.get(k) ?? { set: new Set(), setTop: new Set(), unset: new Set(), unsetTop: new Set() };
    for (const [p] of op.set ?? []) {
      ps.set.add(pk(p));
      ps.setTop.add(p[0]);
    }
    for (const p of op.unset ?? []) {
      ps.unset.add(pk(p));
      ps.unsetTop.add(p[0]);
    }
    fields.set(k, ps);
  }
  const out: Op[] = [];
  for (const op of a) {
    if (op.kind === 'activity') {
      const entries = op.entries.filter((e) => activity.has(e.id));
      if (entries.length) out.push(entries.length === op.entries.length ? op : { ...op, entries });
      continue;
    }
    const k = rowKey(op);
    if (!k) continue;
    if (op.kind === 'create' || op.kind === 'childCreate') {
      if (creates.has(k)) out.push(op);
      continue;
    }
    const ps = fields.get(k);
    if (!ps) continue;
    // A sub-key in one diff and the whole field in the other both count.
    const allSetTop = new Set([...ps.set].filter((x) => !x.includes(SEP)));
    const allUnsetTop = new Set([...ps.unset].filter((x) => !x.includes(SEP)));
    const set: SetEntry[] = (op.set ?? []).filter(([p]) => inOther(p, ps.set, ps.setTop, allSetTop) || inOther(p, ps.unset, ps.unsetTop, allUnsetTop));
    const unset: FieldPath[] = (op.unset ?? []).filter((p) => inOther(p, ps.unset, ps.unsetTop, allUnsetTop) || inOther(p, ps.set, ps.setTop, allSetTop));
    // Attribution alone is not an edit (diffStore's own rule).
    const real = set.some(([p]) => p[0] !== 'updatedBy') || unset.some((p) => p[0] !== 'updatedBy');
    if (!real) continue;
    const { set: _s, unset: _u, ...rest } = op;
    void _s;
    void _u;
    const o = { ...rest } as typeof op;
    if (set.length) o.set = set;
    if (unset.length) o.unset = unset;
    out.push(o);
  }
  return out;
}

// ---- Compose's base across a crash (second review, finding 3) ---------------------

/**
 * Compose's BASE (see App's composeBase), kept on disk next to the live draft
 * (storage.saveLiveDraft) while records save in delta mode: the version of
 * the open record that the live draft was typed on top of. After a crash the
 * live draft minus this base is exactly the user's uncommitted keystrokes.
 */
export const COMPOSE_BASE_KEY = 'sowpost.composeBase.v1';

export interface StoredComposeBase {
  id: string;
  /** null = a brand-new draft never committed (its first save is a create). */
  rec: PostRecord | null;
}

/** Plain write (never evicts the board cache to make room); a refusal only loses crash recovery's precision. */
export function saveComposeBase(v: StoredComposeBase): void {
  try {
    localStorage.setItem(COMPOSE_BASE_KEY, JSON.stringify(v));
  } catch {
    /* quota / private mode: boot falls back to the stamp rule */
  }
}

export function loadComposeBase(): StoredComposeBase | null {
  try {
    const raw = localStorage.getItem(COMPOSE_BASE_KEY);
    const j = raw ? (JSON.parse(raw) as unknown) : null;
    if (!j || typeof j !== 'object' || typeof (j as StoredComposeBase).id !== 'string') return null;
    const rec = (j as StoredComposeBase).rec;
    if (rec !== null && (!rec || typeof rec !== 'object' || (rec as PostRecord).id !== (j as StoredComposeBase).id)) return null;
    return { id: (j as StoredComposeBase).id, rec: rec ? mergeRecords([], [rec]).records[0] ?? null : null };
  } catch {
    return null;
  }
}

export function clearComposeBase(): void {
  try {
    localStorage.removeItem(COMPOSE_BASE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Boot, records in delta mode: is the live draft (the user's last keystrokes,
 * storage.loadLiveDraft) to be restored into Compose, and on which base?
 *
 * Decided by CONTENT, never by comparing stamps (in delta mode the disk row
 * carries the server's clock and the live draft this device's):
 *  - the stored base belongs to the live draft's record → the live draft holds
 *    uncommitted keystrokes exactly when it differs from that base; restored
 *    on that base, the first save sends only those keystrokes (a teammate's
 *    field on disk is neither reverted nor resurrected-over);
 *  - a live draft identical to its base was committed already → not restored
 *    (Compose opens the synced disk row, which may be newer);
 *  - a stored base for ANOTHER record → Compose moved on (opening it
 *    committed the live draft first) → not restored;
 *  - the record was deleted (on disk) → not restored;
 *  - no stored base at all (the first delta boot, or the write was refused)
 *    → 'legacy': the caller keeps the pre-Phase-3 stamp rule.
 */
export function composeRecovery(
  live: PostRecord,
  onDisk: PostRecord | undefined,
  saved: StoredComposeBase | null,
): { restore: true; base: PostRecord | null } | { restore: false } | 'legacy' {
  if (!saved) return 'legacy';
  if (saved.id !== live.id || onDisk?.deletedAt) return { restore: false };
  // A never-committed draft: a create. (Null base but a disk row means the
  // commit's base write was refused — no reliable base: the stamp rule.)
  if (!saved.rec) return onDisk ? 'legacy' : { restore: true, base: null };
  return diffStore('records', [saved.rec], [live]).length ? { restore: true, base: saved.rec } : { restore: false };
}

// ---- the per-store transition marker (plan §2.5) ----------------------------------

/** Stores that have done their one-time legacy upload since the switch went on. */
export const DELTA_BASE_KEY = 'sowpost.deltaBase.v1';

export type DeltaBase = Record<DeltaStore, boolean>;

export function loadDeltaBase(): DeltaBase {
  const out: DeltaBase = { board: false, records: false, ahjs: false, extrawork: false };
  try {
    const raw = localStorage.getItem(DELTA_BASE_KEY);
    const j = raw ? (JSON.parse(raw) as unknown) : null;
    if (j && typeof j === 'object') {
      for (const s of Object.keys(ROW_COLLECTIONS) as DeltaStore[]) out[s] = (j as Record<string, unknown>)[s] === true;
    }
  } catch {
    /* corrupt / refused — no marker: the transition runs again, which is harmless */
  }
  return out;
}

/** Persist the markers. False = refused (the caller keeps them in memory for the session). */
export function saveDeltaBase(base: DeltaBase): boolean {
  const on = (Object.keys(base) as DeltaStore[]).filter((s) => base[s]);
  if (!on.length) {
    try {
      localStorage.removeItem(DELTA_BASE_KEY);
    } catch {
      /* ignore */
    }
    return true;
  }
  return safeWrite(DELTA_BASE_KEY, JSON.stringify(Object.fromEntries(on.map((s) => [s, true]))));
}
