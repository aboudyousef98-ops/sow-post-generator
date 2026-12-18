// Phase 3 — "save only what changed": the shared op model.
//
// Design: /workspace/sow/mobile_web_audit/phase3/plan.md §2.1–2.3.
//
// An edit becomes a small OP ("set these fields of this row") instead of a
// whole-store upload. The browser DIFFS its previous in-memory state against
// the next one (`diffStore`), queues the ops (`coalesceInto`), and the server
// applies each op to ITS current copy of the row and stamps ITS own time
// (`applyOps`, mode 'server'). The browser re-applies still-queued ops on top
// of every server snapshot it receives (`applyOps`, mode 'local') and patches
// the authoritative rows the server answers with (`applyTouched`).
//
// This file is imported by BOTH the browser bundle and the Netlify functions
// (precedent: netlify/functions/ahjs.mts imports src/lib/ahj). So it is pure
// and dependency-free: no DOM, no localStorage, no React, no zod — only
// type-only imports of the store shapes.
//
// Immutability contract: nothing here mutates its inputs. Ops may share
// object references with the state they were diffed from (and states built by
// applyOps may share references with op values), so callers must treat both
// ops and states as immutable — which the app already does.

import type { BoardState } from '../board/types';
import type { ExtraWorkState } from '../extrawork/types';
import type { Ahj, PostRecord } from '../types';

// ---- stores, collections, tombstones ------------------------------------------

/**
 * The four synced stores. A type-level duplicate of `SyncStore` in
 * src/lib/api.ts — NOT imported from there, because api.ts is browser code and
 * this module must stay importable by the Netlify functions.
 */
export type DeltaStore = 'board' | 'records' | 'ahjs' | 'extrawork';

export const DELTA_STORES: readonly DeltaStore[] = ['board', 'records', 'ahjs', 'extrawork'];

/** The id-keyed row collections of the board blob. */
export type BoardRowColl =
  | 'labels'
  | 'fields'
  | 'projects'
  | 'updates'
  | 'requests'
  | 'automations'
  | 'columnPerms'
  | 'rotationOverrides';

/**
 * Every top-level row collection, across stores. For `records` and `ahjs` the
 * store's state IS the array; for `extrawork` it is `state.entries`; for the
 * board it is `state[coll]`.
 */
export type RowColl = BoardRowColl | 'records' | 'entries' | 'ahjs';

/** The only child collection: AHJ requirement posts, `Ahj.posts`, keyed by id. */
export type ChildColl = 'posts';

/** The board's two single objects (merged as one object each, never by id). */
export type SingleKey = 'prefs' | 'rotation';

/** Row collections per store, in the order `diffStore` emits them. */
export const ROW_COLLECTIONS: { readonly [S in DeltaStore]: readonly RowColl[] } = {
  board: ['labels', 'fields', 'projects', 'updates', 'requests', 'automations', 'columnPerms', 'rotationOverrides'],
  records: ['records'],
  extrawork: ['entries'],
  ahjs: ['ahjs'],
};

/** The board's single objects, in the order `diffStore` emits them. */
export const SINGLE_KEYS: readonly SingleKey[] = ['prefs', 'rotation'];

/** Child collections: only AHJ posts (parent collection `ahjs`). */
export const CHILD_COLLECTIONS: { readonly ahjs: { readonly parentColl: 'ahjs'; readonly coll: ChildColl } } = {
  ahjs: { parentColl: 'ahjs', coll: 'posts' },
};

/**
 * The tombstone field of each collection, verified against the types and the
 * writers on 2026-12-18:
 *
 *   deletedAt (ISO string)    projects, automations, columnPerms, fields,
 *                             rotationOverrides, records, entries
 *   deleted ({at, by} object) updates, requests, ahjs, posts
 *   none                      labels — `archived: true` is an ARCHIVE flag, not
 *                             a tombstone (labels are never deleted)
 *
 * Archive flags (`archivedAt` on projects, `archived` on labels) are ordinary
 * fields here: a stale device may edit an archived row and it stays archived.
 * A tombstone is "set" when the field holds anything other than
 * undefined / null / false / ''.
 */
export const TOMBSTONE_FIELD: { readonly [C in RowColl | ChildColl]: 'deletedAt' | 'deleted' | null } = {
  projects: 'deletedAt',
  labels: null,
  updates: 'deleted',
  automations: 'deletedAt',
  requests: 'deleted',
  columnPerms: 'deletedAt',
  fields: 'deletedAt',
  rotationOverrides: 'deletedAt',
  records: 'deletedAt',
  entries: 'deletedAt',
  ahjs: 'deleted',
  posts: 'deleted',
};

/**
 * Same as ACTIVITY_CAP in src/lib/board.ts and
 * netlify/functions/lib/boardMerge.ts (a unit test pins all three together).
 */
export const ACTIVITY_CAP = 5000;

// ---- bounds (validateOp) -----------------------------------------------------

/** Max length of an op id, a row id or a parent id. */
export const MAX_ID_LEN = 200;
/** Max length of one path key. */
export const MAX_KEY_LEN = 100;
/** Max `set.length + unset.length` in one op. */
export const MAX_FIELDS_PER_OP = 500;
/** Max activity entries in one activity op. */
export const MAX_ACTIVITY_PER_OP = 1000;
/** Max approximate serialized size of one op, in UTF-8 bytes (opBytes). */
export const MAX_OP_BYTES = 2_000_000;
/** Max nesting depth of any value carried by an op. */
export const MAX_VALUE_DEPTH = 32;
/** Max length of an activity entry's `at`. */
export const MAX_AT_LEN = 64;

/** Keys that may never appear as a path key (any depth of the path). */
export const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];
/**
 * Keys that may never be the FIRST path key: `id` (identity is the op's
 * rowId) and `updatedAt` (the server stamps it). Plus the forbidden keys.
 */
export const FORBIDDEN_TOP_KEYS: readonly string[] = ['id', 'updatedAt', ...FORBIDDEN_KEYS];

// ---- op shapes ---------------------------------------------------------------

/** A field path: one key (a top-level field) or two (a sub-key of a plain-object field). */
export type FieldPath = [string] | [string, string];

/** One `[path, value]` pair of a set. `value` is JSON (never undefined). */
export type SetEntry = [FieldPath, unknown];

/** Any row: an object with a string id. The rest is the client's business. */
export type DeltaRow = { id: string } & Record<string, unknown>;

/** One board activity entry — append-only, unioned by id. */
export type ActivityEntry = { id: string; at: string } & Record<string, unknown>;

interface OpBase {
  /** Unique op id (newOpId()). The server's replay log is keyed on it. */
  id: string;
  /** Which store the op applies to — one queue array can serve all four. */
  store: DeltaStore;
}

/**
 * Insert a new row. Ignored (`exists`) when the id is already present — live
 * OR tombstoned: a create never overwrites and never resurrects. The row's
 * own `updatedAt` is replaced by the applier's stamp.
 */
export interface CreateOp extends OpBase {
  kind: 'create';
  coll: RowColl;
  row: DeltaRow;
}

/**
 * Field-level change of one existing row. Applied as: every `unset` path
 * removed, then every `set` pair written, in order. A 2-key path writes a
 * sub-key of a plain-object field (a field that is not a plain object is
 * treated as `{}` for a set and left alone for an unset). Values are written
 * whole; arrays are always replaced whole.
 */
export interface SetOp extends OpBase {
  kind: 'set';
  coll: RowColl;
  rowId: string;
  /** Omitted when empty. */
  set?: SetEntry[];
  /** Omitted when empty. */
  unset?: FieldPath[];
}

/** Insert a post into AHJ `parent`. Same rules as CreateOp, on the post. */
export interface ChildCreateOp extends OpBase {
  kind: 'childCreate';
  store: 'ahjs';
  coll: ChildColl;
  parent: string;
  row: DeltaRow;
}

/** Field-level change of post `rowId` of AHJ `parent`. Same rules as SetOp. */
export interface ChildSetOp extends OpBase {
  kind: 'childSet';
  store: 'ahjs';
  coll: ChildColl;
  parent: string;
  rowId: string;
  set?: SetEntry[];
  unset?: FieldPath[];
}

/**
 * Field-level change of a board single object (`prefs` / `rotation`). Creates
 * the object when absent. Same field rules and stamp as SetOp.
 */
export interface SingleOp extends OpBase {
  kind: 'single';
  store: 'board';
  key: SingleKey;
  set?: SetEntry[];
  unset?: FieldPath[];
}

/** Append board activity entries (union by id; an existing entry is never altered). */
export interface ActivityOp extends OpBase {
  kind: 'activity';
  store: 'board';
  entries: ActivityEntry[];
}

export type Op = CreateOp | SetOp | ChildCreateOp | ChildSetOp | SingleOp | ActivityOp;
export type OpKind = Op['kind'];

/**
 * Per-op outcome.
 *  - applied:   the state changed.
 *  - noop:      valid, but nothing would change (no stamp bump, identity kept).
 *  - exists:    create on an id that is already there (live or tombstoned).
 *  - deleted:   set on a tombstoned row (or a child op under a tombstoned AHJ)
 *               that does not itself restore it.
 *  - missing:   set on an id that does not exist (or a child op whose parent
 *               AHJ does not exist).
 *  - invalid:   failed validateOp (or the op's store is not the applied store).
 *  - duplicate: NEVER produced here — the server adds it from its replay log.
 */
export type OpStatus = 'applied' | 'noop' | 'exists' | 'deleted' | 'missing' | 'invalid' | 'duplicate';

export interface OpResult {
  id: string;
  status: OpStatus;
  /** For `invalid`: why (validateOp's reason). */
  reason?: string;
}

/**
 * The authoritative rows the ops changed or consulted, in a form the server
 * can return and the client can patch in with `applyTouched`. Each row appears
 * once, in its FINAL post-batch version (first-touch order). Included:
 * applied, noop, exists and deleted outcomes (for exists/deleted this is the
 * current row the client should adopt — e.g. the tombstone). A child op
 * answered `deleted` because its parent AHJ is tombstoned puts the PARENT in
 * `rows`. `missing` and `invalid` touch nothing.
 */
export interface Touched {
  rows: { coll: RowColl; row: DeltaRow }[];
  children: { parent: string; coll: ChildColl; row: DeltaRow }[];
  singles: { key: SingleKey; value: Record<string, unknown> }[];
  activity: ActivityEntry[];
}

/** The state shape of each store, as the client holds it. */
export interface DeltaStateMap {
  board: BoardState;
  records: PostRecord[];
  ahjs: Ahj[];
  extrawork: ExtraWorkState;
}

export interface ApplyOptions {
  /** ISO timestamp of "now" — the stamp base. Required. */
  now: string;
  /**
   * 'server': authoritative apply (the /ops endpoint).
   * 'local':  the client re-applying its still-queued ops on top of a server
   *           snapshot (optimistic view).
   * Same code path. The ONLY behavioural difference: in 'server' mode an
   * activity entry's `at` is clamped to at most `now` (a fast device clock
   * cannot post into the future); 'local' keeps the device's own `at`, since
   * the device clock is the reference for its own entries anyway. Both modes
   * never throw on any op (a malformed op is `invalid`) and tolerate a
   * malformed / null state (missing collections are treated as empty).
   */
  mode: 'server' | 'local';
  /**
   * Informational only — NOT written into any row. Attribution travels in the
   * op itself (`updatedBy`, `editedBy`, … are ordinary fields the client
   * sets), exactly as today. Accepted so callers can thread it through.
   */
  actor?: string;
}

export interface ApplyResult<S extends DeltaStore> {
  state: DeltaStateMap[S];
  results: OpResult[];
  touched: Touched;
}

// ---- small helpers -------------------------------------------------------------

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Own-property read: never sees inherited members (`toString`, `__proto__`). */
function own(o: unknown, k: string): unknown {
  return o !== null && typeof o === 'object' && hasOwn(o as object, k) ? (o as Record<string, unknown>)[k] : undefined;
}

/** A JSON object: not null, not an array, prototype Object.prototype or null. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/**
 * JSON-structural equality: what survives JSON.stringify is what counts.
 * `undefined` and a missing key are equal; inside arrays `undefined` reads as
 * null (as JSON writes it).
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false; // primitives already compared with ===
  const aa = Array.isArray(a);
  if (aa !== Array.isArray(b)) return false;
  if (aa) {
    const x = a as unknown[];
    const y = b as unknown[];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!jsonEqual(x[i] ?? null, y[i] ?? null)) return false;
    return true;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  let nx = 0;
  for (const k of Object.keys(x)) {
    if (x[k] === undefined) continue;
    nx++;
    if (!hasOwn(y, k) || !jsonEqual(x[k], y[k])) return false;
  }
  let ny = 0;
  for (const k of Object.keys(y)) if (y[k] !== undefined) ny++;
  return nx === ny;
}

/** A fresh unique op id; works in browsers and Node (crypto.randomUUID when present). */
export function newOpId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const r = () => Math.random().toString(36).slice(2, 10);
  return `op-${Date.now().toString(36)}-${r()}${r()}`;
}

/** Approximate serialized size of an op in UTF-8 bytes (JSON.stringify length, UTF-8 counted). */
export function opBytes(op: Op | unknown): number {
  let s: string;
  try {
    s = JSON.stringify(op) ?? '';
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** The store an op applies to. */
export function opStore(op: Op): DeltaStore {
  return op.store;
}

/** Is this row tombstoned in this collection? (See TOMBSTONE_FIELD.) */
export function isTombstoned(coll: RowColl | ChildColl, row: unknown): boolean {
  const f = TOMBSTONE_FIELD[coll];
  if (!f) return false;
  const v = own(row, f);
  return v !== undefined && v !== null && v !== false && v !== '';
}

/**
 * The stamp for a row that changes now: `now`, forced strictly after the row's
 * existing stamp (`existing + 1 ms` when `existing >= now`) so a legacy
 * client's "newer updatedAt wins" merge always accepts the result. Unparsable
 * `existing` → `now`. Unparsable `now` → `now` unchanged. When `existing` is
 * a non-canonical ISO string that still sorts after the result as a STRING
 * (e.g. '…T10:00:00Z' vs '…T10:00:00.500Z'), the result moves to the next
 * whole second so the string comparison the legacy merges use agrees too.
 */
export function nextStamp(existing: string | undefined | null, now: string): string {
  const n = Date.parse(now);
  if (Number.isNaN(n)) return now;
  const e = typeof existing === 'string' ? Date.parse(existing) : Number.NaN;
  if (Number.isNaN(e)) return now;
  let out = e >= n ? new Date(e + 1).toISOString() : now;
  if (typeof existing === 'string' && out <= existing) {
    out = new Date((Math.floor(Math.max(e, n) / 1000) + 1) * 1000).toISOString();
  }
  return out;
}

function collOfStore(store: DeltaStore, coll: unknown): coll is RowColl {
  return typeof coll === 'string' && (ROW_COLLECTIONS[store] as readonly string[]).includes(coll);
}

// ---- validation ---------------------------------------------------------------

function idProblem(v: unknown, what: string): string | null {
  if (typeof v !== 'string' || v.length === 0) return `${what} must be a non-empty string`;
  if (v.length > MAX_ID_LEN) return `${what} longer than ${MAX_ID_LEN}`;
  if (FORBIDDEN_KEYS.includes(v)) return `${what} is a forbidden key`;
  return null;
}

/** JSON-safe value check: finite numbers, plain objects, no `__proto__` keys, bounded depth. */
function valueProblem(v: unknown, depth = 0): string | null {
  if (depth > MAX_VALUE_DEPTH) return 'value nested too deeply';
  if (v === null) return null;
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return null;
    case 'number':
      return Number.isFinite(v) ? null : 'non-finite number';
    case 'object': {
      if (Array.isArray(v)) {
        for (const x of v) {
          if (x === undefined) continue; // JSON writes null
          const p = valueProblem(x, depth + 1);
          if (p) return p;
        }
        return null;
      }
      if (!isPlainObject(v)) return 'non-plain object value';
      for (const k of Object.keys(v)) {
        if (k === '__proto__') return 'forbidden key __proto__ in value';
        const x = (v as Record<string, unknown>)[k];
        if (x === undefined) continue;
        const p = valueProblem(x, depth + 1);
        if (p) return p;
      }
      return null;
    }
    default:
      return `unsupported value type ${typeof v}`;
  }
}

function pathProblem(p: unknown, coll: RowColl | ChildColl | SingleKey): string | null {
  if (!Array.isArray(p) || (p.length !== 1 && p.length !== 2)) return 'path must have 1 or 2 keys';
  for (let i = 0; i < p.length; i++) {
    const k = p[i];
    if (typeof k !== 'string' || k.length === 0) return 'path key must be a non-empty string';
    if (k.length > MAX_KEY_LEN) return `path key longer than ${MAX_KEY_LEN}`;
    if (FORBIDDEN_KEYS.includes(k)) return `forbidden path key ${k}`;
  }
  const top = p[0] as string;
  if (FORBIDDEN_TOP_KEYS.includes(top)) return `forbidden field ${top}`;
  if (coll === 'ahjs' && top === 'posts') return 'posts are written with child ops';
  return null;
}

function fieldsProblem(o: Record<string, unknown>, coll: RowColl | ChildColl | SingleKey): string | null {
  const set = o.set;
  const unset = o.unset;
  if (set !== undefined && !Array.isArray(set)) return 'set must be an array';
  if (unset !== undefined && !Array.isArray(unset)) return 'unset must be an array';
  const ns = (set as unknown[] | undefined)?.length ?? 0;
  const nu = (unset as unknown[] | undefined)?.length ?? 0;
  if (ns + nu > MAX_FIELDS_PER_OP) return `more than ${MAX_FIELDS_PER_OP} fields`;
  for (const e of (set as unknown[] | undefined) ?? []) {
    if (!Array.isArray(e) || e.length !== 2) return 'set entry must be [path, value]';
    const pp = pathProblem(e[0], coll);
    if (pp) return pp;
    if (e[1] === undefined) return 'set value is undefined (use unset)';
    const vp = valueProblem(e[1]);
    if (vp) return vp;
  }
  for (const p of (unset as unknown[] | undefined) ?? []) {
    const pp = pathProblem(p, coll);
    if (pp) return pp;
  }
  return null;
}

function rowProblem(row: unknown, coll: RowColl | ChildColl): string | null {
  if (!isPlainObject(row)) return 'row must be a plain object';
  const ip = idProblem(row.id, 'row.id');
  if (ip) return ip;
  const vp = valueProblem(row);
  if (vp) return vp;
  if (coll === 'ahjs' && row.posts !== undefined) {
    if (!Array.isArray(row.posts)) return 'ahj posts must be an array';
    for (const p of row.posts) {
      if (!isPlainObject(p)) return 'post must be a plain object';
      const pp = idProblem(p.id, 'post.id');
      if (pp) return pp;
    }
  }
  return null;
}

function activityEntryProblem(e: unknown): string | null {
  if (!isPlainObject(e)) return 'activity entry must be a plain object';
  const ip = idProblem(e.id, 'activity.id');
  if (ip) return ip;
  if (typeof e.at !== 'string' || e.at.length === 0 || e.at.length > MAX_AT_LEN) return 'activity.at must be a short string';
  return valueProblem(e);
}

/**
 * Validate one op. Returns `null` when valid, otherwise a short reason. Never
 * throws. When `store` is given, the op must belong to it. Hard bounds: path
 * depth 1–2, key length ≤ MAX_KEY_LEN, ids ≤ MAX_ID_LEN, no `__proto__` /
 * `constructor` / `prototype` path keys or ids, never `id` or `updatedAt` as
 * the first path key (the server stamps updatedAt), no `posts` path on an AHJ
 * (child ops write posts), JSON-safe values only (finite numbers, plain
 * objects, no `__proto__` key at any depth, depth ≤ MAX_VALUE_DEPTH), ≤
 * MAX_FIELDS_PER_OP fields, ≤ MAX_ACTIVITY_PER_OP entries, ≤ MAX_OP_BYTES.
 * Unknown extra properties on the op are ignored (forward compatible).
 */
export function validateOp(x: unknown, store?: DeltaStore): string | null {
  try {
    if (!isPlainObject(x)) return 'op must be a plain object';
    const ip = idProblem(x.id, 'op.id');
    if (ip) return ip;
    const st = x.store;
    if (typeof st !== 'string' || !(DELTA_STORES as readonly string[]).includes(st)) return 'unknown store';
    const s = st as DeltaStore;
    if (store !== undefined && s !== store) return `op is for store ${s}, not ${store}`;
    let p: string | null;
    switch (x.kind) {
      case 'create':
        if (!collOfStore(s, x.coll)) return 'unknown collection for store';
        p = rowProblem(x.row, x.coll);
        break;
      case 'set':
        if (!collOfStore(s, x.coll)) return 'unknown collection for store';
        p = idProblem(x.rowId, 'rowId') ?? fieldsProblem(x, x.coll);
        break;
      case 'childCreate':
        if (s !== 'ahjs' || x.coll !== 'posts') return 'child ops are AHJ posts only';
        p = idProblem(x.parent, 'parent') ?? rowProblem(x.row, 'posts');
        break;
      case 'childSet':
        if (s !== 'ahjs' || x.coll !== 'posts') return 'child ops are AHJ posts only';
        p = idProblem(x.parent, 'parent') ?? idProblem(x.rowId, 'rowId') ?? fieldsProblem(x, 'posts');
        break;
      case 'single':
        if (s !== 'board') return 'single ops are board only';
        if (x.key !== 'prefs' && x.key !== 'rotation') return 'unknown single key';
        p = fieldsProblem(x, x.key);
        break;
      case 'activity': {
        if (s !== 'board') return 'activity ops are board only';
        if (!Array.isArray(x.entries)) return 'entries must be an array';
        if (x.entries.length > MAX_ACTIVITY_PER_OP) return `more than ${MAX_ACTIVITY_PER_OP} activity entries`;
        p = null;
        for (const e of x.entries) {
          p = activityEntryProblem(e);
          if (p) break;
        }
        break;
      }
      default:
        return 'unknown op kind';
    }
    if (p) return p;
    if (opBytes(x) > MAX_OP_BYTES) return `op larger than ${MAX_OP_BYTES} bytes`;
    return null;
  } catch {
    return 'unreadable op';
  }
}

/** Type guard over validateOp. */
export function isValidOp(x: unknown, store?: DeltaStore): x is Op {
  return validateOp(x, store) === null;
}

// ---- field application (shared by apply and coalesce) ----------------------------

/**
 * Apply unsets then sets to `base`. Returns `base` itself when nothing changes
 * (JSON-structural comparison), otherwise a new object. Never mutates. Paths
 * with a forbidden key are skipped (defence in depth; validateOp rejects them).
 */
function applyFields(
  base: Record<string, unknown>,
  set: readonly SetEntry[] | undefined,
  unset: readonly FieldPath[] | undefined,
): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  const cur = () => out ?? base;
  const w = () => (out ??= { ...base });
  const bad = (p: readonly string[]) => p.some((k) => FORBIDDEN_KEYS.includes(k));
  for (const p of unset ?? []) {
    if (bad(p)) continue;
    const [k, s] = p;
    if (s === undefined) {
      if (own(cur(), k) !== undefined) delete w()[k];
    } else {
      const obj = own(cur(), k);
      if (isPlainObject(obj) && own(obj, s) !== undefined) {
        const o2 = { ...obj };
        delete o2[s];
        w()[k] = o2;
      }
    }
  }
  for (const [p, v] of set ?? []) {
    if (bad(p)) continue;
    const [k, s] = p;
    if (s === undefined) {
      if (!jsonEqual(own(cur(), k), v)) w()[k] = v;
    } else {
      const obj = own(cur(), k);
      if (isPlainObject(obj)) {
        if (!jsonEqual(own(obj, s), v)) w()[k] = { ...obj, [s]: v };
      } else {
        w()[k] = { [s]: v };
      }
    }
  }
  return out ?? base;
}

// ---- diff ---------------------------------------------------------------------

/** Fields never diffed: identity and the server stamp. */
const NEVER_DIFF = new Set(['id', 'updatedAt']);
/** Pure attribution: a change in ONLY these fields is not a change. */
const ATTRIBUTION_ONLY = new Set(['updatedBy']);

const pathKeyOk = (k: string) => k.length > 0 && k.length <= MAX_KEY_LEN && !FORBIDDEN_KEYS.includes(k);

function keysOf(o: Record<string, unknown>): string[] {
  return Object.keys(o);
}

/** Changed fields of one row, as set/unset lists. Excludes id, updatedAt and `exclude`. */
function diffFields(
  p: Record<string, unknown>,
  n: Record<string, unknown>,
  exclude?: string,
): { set: SetEntry[]; unset: FieldPath[] } {
  const set: SetEntry[] = [];
  const unset: FieldPath[] = [];
  const keys = keysOf(n);
  for (const k of keysOf(p)) if (!hasOwn(n, k)) keys.push(k);
  for (const k of keys) {
    if (NEVER_DIFF.has(k) || k === exclude || !pathKeyOk(k)) continue;
    const a = own(p, k);
    const b = own(n, k);
    if (a === b) continue;
    if (b === undefined) {
      if (a !== undefined) unset.push([k]);
      continue;
    }
    if (a === undefined) {
      set.push([[k], b]);
      continue;
    }
    if (jsonEqual(a, b)) continue;
    if (isPlainObject(a) && isPlainObject(b)) {
      const subKeys = keysOf(b);
      for (const s of keysOf(a)) if (!hasOwn(b, s)) subKeys.push(s);
      if (subKeys.every(pathKeyOk)) {
        for (const s of subKeys) {
          const sa = own(a, s);
          const sb = own(b, s);
          if (sb === undefined) {
            if (sa !== undefined) unset.push([k, s]);
          } else if (!jsonEqual(sa, sb)) set.push([[k, s], sb]);
        }
        continue;
      }
    }
    set.push([[k], b]);
  }
  return { set, unset };
}

function onlyAttribution(d: { set: SetEntry[]; unset: FieldPath[] }): boolean {
  return d.set.every(([p]) => ATTRIBUTION_ONLY.has(p[0])) && d.unset.every((p) => ATTRIBUTION_ONLY.has(p[0]));
}

/**
 * A real content change always carries the row's current `updatedBy` (when it
 * has one), even if this device's previous copy already showed the same name:
 * another device may have taken the attribution on the server meanwhile, and
 * "last updated by" must name whoever made the latest change.
 */
function withAttribution(d: { set: SetEntry[]; unset: FieldPath[] }, n: Record<string, unknown>) {
  const by = own(n, 'updatedBy');
  if (by === undefined || d.set.some(([p]) => p[0] === 'updatedBy')) return d;
  return { set: [...d.set, [['updatedBy'], by] as SetEntry], unset: d.unset };
}

function withFields<T extends object>(base: T, d: { set: SetEntry[]; unset: FieldPath[] }): T {
  const o = { ...base } as T & { set?: SetEntry[]; unset?: FieldPath[] };
  if (d.set.length) o.set = d.set;
  if (d.unset.length) o.unset = d.unset;
  return o;
}

function rowsOf(v: unknown): DeltaRow[] {
  return Array.isArray(v) ? (v as DeltaRow[]) : [];
}

function validRow(r: unknown): r is DeltaRow {
  return isPlainObject(r) && typeof r.id === 'string' && r.id.length > 0;
}

function byId(rows: DeltaRow[]): Map<string, DeltaRow> {
  const m = new Map<string, DeltaRow>();
  for (const r of rows) if (validRow(r) && !m.has(r.id)) m.set(r.id, r);
  return m;
}

export interface DiffOptions {
  /** Op id factory (tests inject a deterministic one). Default newOpId. */
  newId?: () => string;
}

/**
 * The ops that turn `prev` into `next` (both full client states of `store`).
 *
 * - Reference-equality fast path per collection and per row (the app updates
 *   immutably); then per-field JSON-structural comparison (undefined ≡ missing).
 * - A new id → `create` with the full row. A changed row → ONE `set` with only
 *   the changed top-level fields; when the old and new values of a field are
 *   both plain objects, it recurses ONE level and emits 2-key paths for the
 *   changed / removed sub-keys. Arrays are replaced whole. Removed fields →
 *   `unset`.
 * - `updatedAt` is never emitted (the applier stamps it). Attribution fields
 *   (`editedBy`, `editedAt`, …) are emitted when they change, and a set with a
 *   real content change ALWAYS carries the row's `updatedBy` (when the row has
 *   one) even if unchanged locally — another device may hold the attribution
 *   on the server. A row whose only difference is `updatedAt` and/or
 *   `updatedBy` emits NOTHING — a re-stamp with no content change would bump
 *   the server stamp and claim attribution for an edit that changed nothing.
 * - A row present in `prev` and absent from `next` emits nothing (the app never
 *   hard-deletes; deletion is a tombstone field set).
 * - AHJ `posts` are diffed as child rows (childCreate / childSet), never as an
 *   array replace. A brand-new AHJ carries its posts inside its create.
 * - Board activity: entries whose id is not in `prev` → activity op(s) (split
 *   at MAX_ACTIVITY_PER_OP). prefs / rotation → `single` ops; a single absent
 *   from `prev` is a set of all its fields; one removed in `next` emits nothing.
 * - Deterministic order: collections in ROW_COLLECTIONS order, then singles,
 *   then activity; within a collection creates (in `next` order) before sets
 *   (in `next` order). For AHJs: AHJ creates, AHJ sets, post creates, post
 *   sets — except an AHJ set that newly TOMBSTONES the AHJ, which goes after
 *   its own post ops so they are not refused as `deleted`.
 * - `prev` null/undefined diffs against an empty store (everything is created).
 */
export function diffStore<S extends DeltaStore>(
  store: S,
  prev: DeltaStateMap[S] | null | undefined,
  next: DeltaStateMap[S],
  opts: DiffOptions = {},
): Op[] {
  const mk = opts.newId ?? newOpId;
  const out: Op[] = [];
  if (prev === next) return out;
  const P = prev as unknown;
  const N = next as unknown;

  const diffColl = (coll: RowColl, pa: DeltaRow[], na: DeltaRow[]) => {
    if (pa === na) return;
    const pm = byId(pa);
    const creates: Op[] = [];
    const sets: Op[] = [];
    const childCreates: Op[] = [];
    const childSets: Op[] = [];
    const lateSets: Op[] = [];
    const seen = new Set<string>();
    for (const n of na) {
      if (!validRow(n) || seen.has(n.id)) continue;
      seen.add(n.id);
      const p = pm.get(n.id);
      if (!p) {
        creates.push({ id: mk(), store, kind: 'create', coll, row: n } as CreateOp);
        continue;
      }
      if (p === n) continue;
      const d = diffFields(p, n, coll === 'ahjs' ? 'posts' : undefined);
      const hasRowChange = (d.set.length || d.unset.length) && !onlyAttribution(d);
      if (hasRowChange) {
        const op = withFields({ id: mk(), store, kind: 'set', coll, rowId: n.id } as SetOp, withAttribution(d, n));
        const killing = !isTombstoned(coll, p) && isTombstoned(coll, n);
        (coll === 'ahjs' && killing ? lateSets : sets).push(op);
      }
      if (coll === 'ahjs') {
        const pp = rowsOf(p.posts);
        const np = rowsOf(n.posts);
        if (pp === np) continue;
        const ppm = byId(pp);
        const seenPost = new Set<string>();
        for (const q of np) {
          if (!validRow(q) || seenPost.has(q.id)) continue;
          seenPost.add(q.id);
          const old = ppm.get(q.id);
          if (!old) {
            childCreates.push({ id: mk(), store: 'ahjs', kind: 'childCreate', coll: 'posts', parent: n.id, row: q });
            continue;
          }
          if (old === q) continue;
          const pd = diffFields(old, q);
          if ((pd.set.length || pd.unset.length) && !onlyAttribution(pd)) {
            childSets.push(
              withFields(
                { id: mk(), store: 'ahjs', kind: 'childSet', coll: 'posts', parent: n.id, rowId: q.id } as ChildSetOp,
                withAttribution(pd, q),
              ),
            );
          }
        }
      }
    }
    out.push(...creates, ...sets, ...childCreates, ...childSets, ...lateSets);
  };

  if (store === 'records' || store === 'ahjs') {
    diffColl(ROW_COLLECTIONS[store][0], rowsOf(P), rowsOf(N));
    return out;
  }
  if (store === 'extrawork') {
    diffColl('entries', rowsOf(own(P, 'entries')), rowsOf(own(N, 'entries')));
    return out;
  }
  // board
  for (const coll of ROW_COLLECTIONS.board) diffColl(coll, rowsOf(own(P, coll)), rowsOf(own(N, coll)));
  for (const key of SINGLE_KEYS) {
    const a = own(P, key);
    const b = own(N, key);
    if (a === b || !isPlainObject(b)) continue;
    const had = isPlainObject(a);
    const d = diffFields(had ? a : {}, b);
    if (!d.set.length && !d.unset.length) continue;
    if (had && onlyAttribution(d)) continue;
    out.push(withFields({ id: mk(), store: 'board', kind: 'single', key } as SingleOp, withAttribution(d, b)));
  }
  const pa = own(P, 'activity');
  const na = own(N, 'activity');
  if (pa !== na && Array.isArray(na)) {
    const known = new Set(rowsOf(pa).map((e) => e?.id));
    const fresh: ActivityEntry[] = [];
    const seen = new Set<string>();
    for (const e of na as ActivityEntry[]) {
      if (!isPlainObject(e) || typeof e.id !== 'string' || typeof e.at !== 'string') continue;
      if (known.has(e.id) || seen.has(e.id)) continue;
      seen.add(e.id);
      fresh.push(e);
    }
    for (let i = 0; i < fresh.length; i += MAX_ACTIVITY_PER_OP) {
      out.push({ id: mk(), store: 'board', kind: 'activity', entries: fresh.slice(i, i + MAX_ACTIVITY_PER_OP) });
    }
  }
  return out;
}

// ---- apply ----------------------------------------------------------------------

interface CollWork {
  arr: DeltaRow[];
  copied: boolean;
  index: Map<string, number> | null;
}

/** Mutable-inside, immutable-outside working copy of one store state. */
class Work {
  readonly colls = new Map<RowColl, CollWork>();
  readonly singles = new Map<SingleKey, Record<string, unknown>>();
  activity: ActivityEntry[] | null = null;
  activityIds: Set<string> | null = null;

  constructor(
    readonly store: DeltaStore,
    readonly base: unknown,
  ) {}

  private rawColl(coll: RowColl): DeltaRow[] {
    if (this.store === 'records' || this.store === 'ahjs') return rowsOf(this.base);
    if (this.store === 'extrawork') return rowsOf(own(this.base, 'entries'));
    return rowsOf(own(this.base, coll));
  }

  coll(coll: RowColl): CollWork {
    let c = this.colls.get(coll);
    if (!c) {
      c = { arr: this.rawColl(coll), copied: false, index: null };
      this.colls.set(coll, c);
    }
    return c;
  }

  private idx(c: CollWork): Map<string, number> {
    if (!c.index) {
      c.index = new Map();
      c.arr.forEach((r, i) => {
        if (validRow(r) && !c.index!.has(r.id)) c.index!.set(r.id, i);
      });
    }
    return c.index;
  }

  find(coll: RowColl, id: string): DeltaRow | undefined {
    const c = this.coll(coll);
    const i = this.idx(c).get(id);
    return i === undefined ? undefined : c.arr[i];
  }

  /** Replace the row with the same id, or append it. */
  put(coll: RowColl, row: DeltaRow): void {
    const c = this.coll(coll);
    const ix = this.idx(c);
    if (!c.copied) {
      c.arr = c.arr.slice();
      c.copied = true;
    }
    const i = ix.get(row.id);
    if (i === undefined) {
      ix.set(row.id, c.arr.length);
      c.arr.push(row);
    } else c.arr[i] = row;
  }

  single(key: SingleKey): Record<string, unknown> | undefined {
    if (this.singles.has(key)) return this.singles.get(key);
    const v = own(this.base, key);
    return isPlainObject(v) ? v : undefined;
  }

  activityList(): ActivityEntry[] {
    return this.activity ?? (rowsOf(own(this.base, 'activity')) as ActivityEntry[]);
  }

  hasActivity(id: string): boolean {
    if (!this.activityIds) this.activityIds = new Set(this.activityList().map((e) => e?.id));
    return this.activityIds.has(id);
  }

  addActivity(entries: ActivityEntry[]): void {
    const list = [...this.activityList(), ...entries];
    list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    this.activity = list.slice(0, ACTIVITY_CAP);
    this.activityIds = new Set(this.activity.map((e) => e.id));
  }

  finish(): unknown {
    const changed = [...this.colls.entries()].filter(([, c]) => c.copied);
    if (!changed.length && !this.singles.size && !this.activity) {
      return this.base ?? emptyState(this.store);
    }
    if (this.store === 'records' || this.store === 'ahjs') return changed[0][1].arr;
    if (this.store === 'extrawork') {
      const b = isPlainObject(this.base) ? this.base : {};
      return { ...b, entries: changed[0][1].arr };
    }
    const b = isPlainObject(this.base) ? this.base : (emptyState('board') as unknown as Record<string, unknown>);
    const o: Record<string, unknown> = { ...b };
    for (const [coll, c] of changed) o[coll] = c.arr;
    for (const [k, v] of this.singles) o[k] = v;
    if (this.activity) o.activity = this.activity;
    return o;
  }
}

/** The empty state of a store (what a missing server blob means). */
export function emptyState<S extends DeltaStore>(store: S): DeltaStateMap[S] {
  const e: Record<DeltaStore, unknown> = {
    board: { projects: [], labels: [], activity: [], updates: [] },
    records: [],
    ahjs: [],
    extrawork: { entries: [] },
  };
  return e[store] as DeltaStateMap[S];
}

class TouchLog {
  private rows = new Map<string, { coll: RowColl; row: DeltaRow }>();
  private children = new Map<string, { parent: string; coll: ChildColl; row: DeltaRow }>();
  private singles = new Map<SingleKey, Record<string, unknown>>();
  private activity = new Map<string, ActivityEntry>();
  row(coll: RowColl, row: DeltaRow) {
    // Map.set on an existing key keeps its position: first-touch order, final version.
    this.rows.set(`${coll}\u0000${row.id}`, { coll, row });
  }
  child(parent: string, row: DeltaRow) {
    this.children.set(`${parent}\u0000${row.id}`, { parent, coll: 'posts', row });
  }
  single(key: SingleKey, value: Record<string, unknown>) {
    this.singles.set(key, value);
  }
  entry(e: ActivityEntry) {
    if (!this.activity.has(e.id)) this.activity.set(e.id, e);
  }
  out(): Touched {
    return {
      rows: [...this.rows.values()],
      children: [...this.children.values()],
      singles: [...this.singles.entries()].map(([key, value]) => ({ key, value })),
      activity: [...this.activity.values()],
    };
  }
}

/**
 * Apply ops to a store state. Never mutates; structural sharing keeps every
 * untouched row (and the state itself, when nothing changed) by reference.
 *
 * Rules (identical in both modes unless noted — see ApplyOptions.mode):
 * - Every op is validated first (validateOp with this store) → `invalid`.
 *   One bad op never affects the others. Never throws.
 * - Any real row change stamps `updatedAt = nextStamp(row.updatedAt, now)`.
 * - create: id present (live or tombstoned) → `exists`, state untouched; else
 *   the row is appended with `updatedAt = now` (an AHJ without a posts array
 *   gets `posts: []`; nested posts keep their own stamps).
 * - set: missing row → `missing`; nothing changes → `noop` (checked first, so
 *   a replay is harmless); tombstoned row → `deleted` UNLESS the result is no
 *   longer tombstoned (explicit restore: unset / null / '' / false the
 *   tombstone field), in which case the whole op applies. Archive flags are
 *   not tombstones.
 * - childCreate / childSet: parent AHJ missing → `missing`; parent tombstoned
 *   → `deleted` (the parent goes into touched.rows); then the same rules on
 *   the post. A post change stamps the POST's updatedAt only — the parent
 *   AHJ's updatedAt does not move (it is the meta merge key, "bumped on
 *   name/aliases/deleted changes only" — src/types.ts; the legacy mergeAhjs
 *   merges posts individually, and ahjLastActivity reads the posts).
 * - single: field-level set on prefs/rotation, same stamp rule; created when
 *   absent (an op that would create an empty object is a `noop`).
 * - activity: union by id (an existing entry is never altered), newest first
 *   by `at`, capped at ACTIVITY_CAP; 'server' mode clamps `at` to ≤ now.
 *   No new id → `noop`.
 */
export function applyOps<S extends DeltaStore>(
  store: S,
  state: DeltaStateMap[S] | null | undefined,
  ops: readonly unknown[],
  opts: ApplyOptions,
): ApplyResult<S> {
  const work = new Work(store, state);
  const touched = new TouchLog();
  const results: OpResult[] = [];
  const now = opts.now;
  for (const raw of Array.isArray(ops) ? ops : []) {
    const id = typeof own(raw, 'id') === 'string' ? (own(raw, 'id') as string) : '';
    const reason = validateOp(raw, store);
    if (reason) {
      results.push({ id, status: 'invalid', reason });
      continue;
    }
    try {
      results.push({ id, status: applyOne(work, touched, raw as Op, now, opts.mode) });
    } catch {
      results.push({ id, status: 'invalid', reason: 'apply failed' });
    }
  }
  return { state: work.finish() as DeltaStateMap[S], results, touched: touched.out() };
}

function applyRowSet(
  coll: RowColl | ChildColl,
  row: DeltaRow,
  op: SetOp | ChildSetOp,
  now: string,
): { status: OpStatus; row: DeltaRow } {
  const cand = applyFields(row, op.set, op.unset) as DeltaRow;
  if (cand === row) return { status: 'noop', row };
  if (isTombstoned(coll, row) && isTombstoned(coll, cand)) return { status: 'deleted', row };
  const u = own(row, 'updatedAt');
  return { status: 'applied', row: { ...cand, updatedAt: nextStamp(typeof u === 'string' ? u : undefined, now) } };
}

function applyOne(work: Work, touched: TouchLog, op: Op, now: string, mode: 'server' | 'local'): OpStatus {
  switch (op.kind) {
    case 'create': {
      const cur = work.find(op.coll, op.row.id);
      if (cur) {
        touched.row(op.coll, cur);
        return 'exists';
      }
      const row: DeltaRow = { ...op.row, updatedAt: nextStamp(undefined, now) };
      if (op.coll === 'ahjs' && !Array.isArray(row.posts)) row.posts = [];
      work.put(op.coll, row);
      touched.row(op.coll, row);
      return 'applied';
    }
    case 'set': {
      const cur = work.find(op.coll, op.rowId);
      if (!cur) return 'missing';
      const r = applyRowSet(op.coll, cur, op, now);
      if (r.status === 'applied') work.put(op.coll, r.row);
      touched.row(op.coll, r.row);
      return r.status;
    }
    case 'childCreate':
    case 'childSet': {
      const parent = work.find('ahjs', op.parent);
      if (!parent) return 'missing';
      if (isTombstoned('ahjs', parent)) {
        touched.row('ahjs', parent);
        return 'deleted';
      }
      const posts = rowsOf(parent.posts);
      const postId = op.kind === 'childCreate' ? op.row.id : op.rowId;
      const i = posts.findIndex((p) => validRow(p) && p.id === postId);
      let nextPost: DeltaRow;
      let status: OpStatus;
      if (op.kind === 'childCreate') {
        if (i >= 0) {
          touched.child(op.parent, posts[i]);
          return 'exists';
        }
        nextPost = { ...op.row, updatedAt: nextStamp(undefined, now) };
        status = 'applied';
      } else {
        if (i < 0) return 'missing';
        const r = applyRowSet('posts', posts[i], op, now);
        nextPost = r.row;
        status = r.status;
      }
      if (status === 'applied') {
        const np = posts.slice();
        if (i >= 0) np[i] = nextPost;
        else np.push(nextPost);
        work.put('ahjs', { ...parent, posts: np });
      }
      touched.child(op.parent, nextPost);
      return status;
    }
    case 'single': {
      const cur = work.single(op.key);
      const base = cur ?? {};
      const cand = applyFields(base, op.set, op.unset);
      if (cand === base || (!cur && Object.keys(cand).length === 0)) {
        if (cur) touched.single(op.key, cur);
        return 'noop';
      }
      const u = own(cur, 'updatedAt');
      const next = { ...cand, updatedAt: nextStamp(typeof u === 'string' ? u : undefined, now) };
      work.singles.set(op.key, next);
      touched.single(op.key, next);
      return 'applied';
    }
    case 'activity': {
      const add: ActivityEntry[] = [];
      const seen = new Set<string>();
      const nowMs = Date.parse(now);
      for (const e of op.entries) {
        if (work.hasActivity(e.id)) {
          const existing = work.activityList().find((x) => x?.id === e.id);
          if (existing) touched.entry(existing);
          continue;
        }
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        let entry = e;
        if (mode === 'server' && !Number.isNaN(nowMs)) {
          const at = Date.parse(e.at);
          if (!(at <= nowMs)) entry = { ...e, at: now };
        }
        add.push(entry);
      }
      if (!add.length) return 'noop';
      work.addActivity(add);
      for (const e of add) touched.entry(e);
      return 'applied';
    }
  }
}

// ---- applyTouched -------------------------------------------------------------------

/**
 * Patch the authoritative rows of a server answer into a client state:
 * replace by id (insert when absent), structural sharing. A row that is
 * JSON-equal to the one already held keeps the held reference (no re-render).
 * Children whose parent AHJ is not in the state are skipped (the next
 * snapshot brings the parent). Activity entries replace by id, then the list
 * is re-sorted newest first and capped. Rows whose collection does not belong
 * to `store` are ignored. Never mutates; returns `state` itself when nothing
 * changed. Tolerates a malformed `touched`.
 */
export function applyTouched<S extends DeltaStore>(
  store: S,
  state: DeltaStateMap[S],
  touched: Partial<Touched> | null | undefined,
): DeltaStateMap[S] {
  if (!touched) return state;
  const work = new Work(store, state);
  for (const t of Array.isArray(touched.rows) ? touched.rows : []) {
    if (!t || !collOfStore(store, t.coll) || !validRow(t.row)) continue;
    const cur = work.find(t.coll, t.row.id);
    if (cur && (cur === t.row || jsonEqual(cur, t.row))) continue;
    work.put(t.coll, t.row);
  }
  if (store === 'ahjs') {
    for (const t of Array.isArray(touched.children) ? touched.children : []) {
      if (!t || typeof t.parent !== 'string' || !validRow(t.row)) continue;
      const parent = work.find('ahjs', t.parent);
      if (!parent) continue;
      const posts = rowsOf(parent.posts);
      const i = posts.findIndex((p) => validRow(p) && p.id === t.row.id);
      if (i >= 0 && (posts[i] === t.row || jsonEqual(posts[i], t.row))) continue;
      const np = posts.slice();
      if (i >= 0) np[i] = t.row;
      else np.push(t.row);
      work.put('ahjs', { ...parent, posts: np });
    }
  }
  if (store === 'board') {
    for (const t of Array.isArray(touched.singles) ? touched.singles : []) {
      if (!t || (t.key !== 'prefs' && t.key !== 'rotation') || !isPlainObject(t.value)) continue;
      const cur = work.single(t.key);
      if (cur && jsonEqual(cur, t.value)) continue;
      work.singles.set(t.key, t.value);
    }
    const entries = (Array.isArray(touched.activity) ? touched.activity : []).filter(
      (e) => isPlainObject(e) && typeof e.id === 'string' && typeof e.at === 'string',
    );
    if (entries.length) {
      const list = work.activityList();
      const byKey = new Map(entries.map((e) => [e.id, e]));
      let changed = false;
      const merged = list.map((e) => {
        const t = e && byKey.get(e.id);
        if (!t) return e;
        byKey.delete(e.id);
        if (jsonEqual(e, t)) return e;
        changed = true;
        return t;
      });
      if (byKey.size) changed = true;
      if (changed) {
        const all = [...merged, ...byKey.values()];
        all.sort((a, b) => String(b.at).localeCompare(String(a.at)));
        work.activity = all.slice(0, ACTIVITY_CAP);
      }
    }
  }
  return work.finish() as DeltaStateMap[S];
}

// ---- coalesce ---------------------------------------------------------------------

type FieldOp = SetOp | ChildSetOp | SingleOp;
type Entry = { path: FieldPath; set: boolean; value?: unknown };

/**
 * Fold one later single-path write into a normalized entry list (later wins).
 * Returns null for the one composition that set/unset cannot express exactly:
 * unsetting a sub-key that an earlier entry SET as a sub-key — sequentially
 * that leaves `{}` behind when the field was absent before, which no single
 * op can reproduce without knowing the current row.
 */
function foldEntry(list: Entry[], e: Entry): Entry[] | null {
  const [k, s] = e.path;
  if (s === undefined) {
    return [...list.filter((x) => x.path[0] !== k), e];
  }
  const wi = list.findIndex((x) => x.path[0] === k && x.path.length === 1);
  if (wi >= 0) {
    const w = list[wi];
    let repl: Entry;
    if (w.set) {
      const v = w.value;
      if (isPlainObject(v)) {
        if (e.set) repl = { path: [k], set: true, value: { ...v, [s]: e.value } };
        else {
          const o = { ...v };
          delete o[s];
          repl = { path: [k], set: true, value: o };
        }
      } else {
        repl = e.set ? { path: [k], set: true, value: { [s]: e.value } } : w;
      }
    } else {
      repl = e.set ? { path: [k], set: true, value: { [s]: e.value } } : w;
    }
    const out = list.slice();
    out[wi] = repl;
    return out;
  }
  const same = list.findIndex((x) => x.path[0] === k && x.path[1] === s);
  if (same >= 0 && !e.set && list[same].set) return null;
  return [...list.filter((_, i) => i !== same), e];
}

function entriesOf(op: FieldOp): Entry[] {
  // The in-op apply order: unsets first, then sets.
  return [
    ...(op.unset ?? []).map((p): Entry => ({ path: p, set: false })),
    ...(op.set ?? []).map(([p, v]): Entry => ({ path: p, set: true, value: v })),
  ];
}

function mergeFieldOps<T extends FieldOp>(a: T, b: FieldOp): T | null {
  let list: Entry[] | null = [];
  for (const e of [...entriesOf(a), ...entriesOf(b)]) {
    list = foldEntry(list, e);
    if (!list) return null;
  }
  const set: SetEntry[] = list.filter((e) => e.set).map((e) => [e.path, e.value]);
  // A single op with sets can CREATE prefs/rotation; if the merged op has no
  // set left, it could not, while the original first op could have.
  if (a.kind === 'single' && (a.set?.length ?? 0) > 0 && set.length === 0) return null;
  const unset: FieldPath[] = list.filter((e) => !e.set).map((e) => e.path);
  const { set: _s, unset: _u, ...rest } = a;
  void _s;
  void _u;
  return withFields({ ...rest, id: newOpId() } as T, { set, unset });
}

function touchesTombstone(coll: RowColl | ChildColl, op: FieldOp): boolean {
  const f = TOMBSTONE_FIELD[coll];
  if (!f) return false;
  return (op.set ?? []).some(([p]) => p[0] === f) || (op.unset ?? []).some((p) => p[0] === f);
}

function rowKeyOf(op: Op): string | undefined {
  if (op.kind === 'create' || op.kind === 'childCreate') return op.row?.id;
  if (op.kind === 'set' || op.kind === 'childSet') return op.rowId;
  return undefined;
}

/** Does `q` act on the same thing as `op` (or on its parent / children)? */
function related(q: Op, op: Op): boolean {
  if (q.store !== op.store) return false;
  switch (op.kind) {
    case 'activity':
      return q.kind === 'activity';
    case 'single':
      return q.kind === 'single' && q.key === op.key;
    case 'set':
      if ((q.kind === 'create' || q.kind === 'set') && q.coll === op.coll && rowKeyOf(q) === op.rowId) return true;
      return op.coll === 'ahjs' && (q.kind === 'childCreate' || q.kind === 'childSet') && q.parent === op.rowId;
    case 'childSet':
      if ((q.kind === 'childCreate' || q.kind === 'childSet') && q.parent === op.parent && rowKeyOf(q) === op.rowId)
        return true;
      return (q.kind === 'create' || q.kind === 'set') && q.coll === 'ahjs' && rowKeyOf(q) === op.parent;
    default:
      return false;
  }
}

function withinBounds(op: Op): boolean {
  if (op.kind === 'activity') return op.entries.length <= MAX_ACTIVITY_PER_OP && opBytes(op) <= MAX_OP_BYTES;
  if (op.kind === 'create' || op.kind === 'childCreate') return opBytes(op) <= MAX_OP_BYTES;
  return (op.set?.length ?? 0) + (op.unset?.length ?? 0) <= MAX_FIELDS_PER_OP && opBytes(op) <= MAX_OP_BYTES;
}

function tryMerge(q: Op, op: Op, foldIntoCreate: boolean): Op | null {
  if (op.kind === 'activity' && q.kind === 'activity') {
    const ids = new Set(q.entries.map((e) => e.id));
    const extra = op.entries.filter((e) => !ids.has(e.id) && (ids.add(e.id), true));
    return { ...q, id: newOpId(), entries: [...q.entries, ...extra] };
  }
  if (op.kind === 'single' && q.kind === 'single') return mergeFieldOps(q, op);
  if (op.kind === 'set' && q.kind === 'set') {
    if (touchesTombstone(op.coll, q) || touchesTombstone(op.coll, op)) return null;
    return mergeFieldOps(q, op);
  }
  if (op.kind === 'childSet' && q.kind === 'childSet') {
    if (touchesTombstone('posts', q) || touchesTombstone('posts', op)) return null;
    return mergeFieldOps(q, op);
  }
  if (foldIntoCreate && op.kind === 'set' && q.kind === 'create') {
    if (touchesTombstone(op.coll, op) || isTombstoned(op.coll, q.row)) return null;
    return { ...q, id: newOpId(), row: applyFields(q.row, op.set, op.unset) as DeltaRow };
  }
  if (foldIntoCreate && op.kind === 'childSet' && q.kind === 'childCreate') {
    if (touchesTombstone('posts', op) || isTombstoned('posts', q.row)) return null;
    return { ...q, id: newOpId(), row: applyFields(q.row, op.set, op.unset) as DeltaRow };
  }
  return null;
}

export interface CoalesceOptions {
  /**
   * Also fold a `set` into a still-unsent `create` of the same row (the value
   * is written into the create's row). OFF by default, because it is only
   * equivalent when that create really inserts: if the create had already
   * reached the server once (a lost response, or another tab sharing the
   * persisted queue sent it), the retried create answers `exists` and the
   * folded edit would be lost. With it off, the first set after a create is
   * queued separately and every later set merges into THAT set, so a queue
   * still stays at two ops per new row.
   */
  foldIntoCreate?: boolean;
}

/**
 * Queue-side merge: append `op` to `queue`, or merge it into the latest
 * related op when that is provably equivalent. Returns a new array (the input
 * is never mutated; untouched ops keep their identity).
 *
 * - `queue[0 .. frozenCount-1]` are in flight and are never modified. The
 *   caller MUST count as frozen every op that may already have reached the
 *   server (sent at least once, even if the request failed), because the
 *   server's replay log answers `duplicate` to a re-sent op id.
 * - The latest op in the queue that acts on the same row (same store +
 *   collection + row id; for posts the same parent + post id; an AHJ row and
 *   the posts under it count as related to each other) decides: if it is
 *   unfrozen and mergeable, `op` merges into it; otherwise `op` is appended.
 *   Ops on other rows sit between freely (they commute).
 * - set/childSet + set/childSet: later value wins per path; a set after an
 *   unset of the same path cancels the unset and vice versa; 1- and 2-key
 *   paths compose exactly (a sub-key write after a whole-field write is folded
 *   into the whole value). NOT merged when either op touches the
 *   collection's tombstone field (delete / restore), because a tombstone in
 *   between changes which writes take effect.
 * - single + single (same key): same field merge.
 * - activity + activity: entries unioned by id (first wins).
 * - create / childCreate are never merged into anything; sets fold into them
 *   only with `opts.foldIntoCreate` (see CoalesceOptions).
 * - A merge that would exceed MAX_FIELDS_PER_OP / MAX_ACTIVITY_PER_OP /
 *   MAX_OP_BYTES is not done (the op is appended).
 * - A merged op gets a FRESH id, so it can never be mistaken by the server's
 *   replay log for the pre-merge op (defends the multi-tab case where another
 *   tab may already have sent the original).
 *
 * Guarantee (property-tested): applyOps(s, coalesced) equals applyOps(s,
 * uncoalesced) for any state s, ignoring updatedAt stamps (fewer ops ⇒ fewer
 * +1 ms bumps). Statuses may differ (e.g. two applied sets that cancel out
 * merge into one noop). One theoretical exception for activity: an entry the
 * ACTIVITY_CAP truncated away between two merged activity ops.
 */
export function coalesceInto(queue: readonly Op[], op: Op, frozenCount: number, opts: CoalesceOptions = {}): Op[] {
  const frozen = Math.max(0, Math.min(queue.length, Math.floor(frozenCount) || 0));
  const append = () => [...queue, op];
  if (op.kind === 'create' || op.kind === 'childCreate') return append();
  if (validateOp(op) !== null) return append();
  for (let i = queue.length - 1; i >= 0; i--) {
    const q = queue[i];
    if (!related(q, op)) continue;
    if (i < frozen || validateOp(q) !== null) return append();
    const m = tryMerge(q, op, !!opts.foldIntoCreate);
    if (!m || !withinBounds(m)) return append();
    const out = queue.slice();
    out[i] = m;
    return out;
  }
  return append();
}
