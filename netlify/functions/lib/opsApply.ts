// POST /api/<token>/ops — the server half of Phase 3 "save only what changed"
// (design: /workspace/sow/mobile_web_audit/phase3/plan.md §2.3). ops.mts is a
// thin wrapper (guard, kill switch, method, body); everything that can be
// unit-tested lives here and takes a store-like object, as boardMerge.ts and
// teamSettings.ts do.
//
// One request = one store, a batch of ops (src/lib/deltaOps.ts). The ops are
// applied by the SHARED applier (`applyOps`, mode 'server') to the server's
// CURRENT copy of the blob, every changed row stamped with the SERVER clock —
// device clocks decide nothing. The write is the same read → apply →
// conditional write loop as the legacy PUTs (onlyIfMatch / onlyIfNew, pause
// after a refused attempt, 503 after MAX_WRITE_ATTEMPTS).
//
// Blob shapes are exactly what the legacy endpoints and SOW Bot read:
//   board → BoardBlob object, records → array, ahjs → array,
//   extrawork → { entries }.
// The legacy whole-store PUT schemas cap each collection; a batch that would
// push a collection past its cap is NOT written as-is (a legacy client echoing
// that blob back would 400 on every save — the 37-hour-outage shape). Instead
// the creates that overflow are answered per-op `invalid` with reason 'limit'
// (the latest ones in the batch first) and the rest of the batch applies.
//
// Replay protection: see the REPLAY LOG section below.

import {
  type DeltaRow,
  type DeltaStore,
  DELTA_STORES,
  MAX_ID_LEN,
  type Op,
  type OpResult,
  type OpStatus,
  type RowColl,
  type Touched,
  applyOps,
  isPlainObject,
  isTombstoned,
  validateOp,
} from '../../../src/lib/deltaOps';
import { type BoardBlob } from './boardMerge';
import { type EffectsStore, afterBoardWrite, withBotRequestActivity } from './boardEffects';
import { MAX_WRITE_ATTEMPTS, pauseAfterConflict } from './retry';

// ---- envelope ------------------------------------------------------------------

/** Max ops in one request (the client batches below this). */
export const MAX_OPS_PER_REQUEST = 500;
/** Max length of the envelope's clientId. */
export const MAX_CLIENT_ID_LEN = 100;

export interface OpsEnvelope {
  store: DeltaStore;
  clientId: string;
  ops: unknown[];
}

/**
 * The request envelope, or null for a broken one (→ 400 bad payload). Only
 * the ENVELOPE is checked here: an individually malformed op is answered
 * per-op `invalid` later and never fails the batch. Unknown extra envelope
 * keys are ignored (forward compatible).
 */
export function parseEnvelope(body: unknown): OpsEnvelope | null {
  if (!isPlainObject(body)) return null;
  const { store, clientId, ops } = body;
  if (typeof store !== 'string' || !(DELTA_STORES as readonly string[]).includes(store)) return null;
  if (typeof clientId !== 'string' || clientId.length < 1 || clientId.length > MAX_CLIENT_ID_LEN) return null;
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_OPS_PER_REQUEST) return null;
  return { store: store as DeltaStore, clientId, ops };
}

/**
 * Kill switch: env DELTA_SYNC_KILL = '1' or 'true' (any case, trimmed) makes
 * the endpoint answer 404 {error:'delta sync off'}; clients fall back to the
 * legacy whole-store save on their own. Read per request.
 */
export function deltaSyncKilled(env: Record<string, string | undefined>): boolean {
  const v = (env.DELTA_SYNC_KILL ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

// ---- legacy limits ----------------------------------------------------------------

/**
 * The collection caps of the legacy whole-store PUT schemas. MUST MIRROR:
 *   board     → PutSchema in lib/boardMerge.ts
 *   records   → PutSchema in records.mts
 *   ahjs      → PutSchema / AhjSchema in ahjs.mts (posts per AHJ below)
 *   extrawork → PutSchema in extrawork.mts
 * (lib/ops.test.ts pins every number against those sources.) `activity` has
 * no entry: the applier truncates it at ACTIVITY_CAP, which IS its cap.
 */
export const LEGACY_LIMITS: { readonly [S in DeltaStore]: Partial<Record<RowColl, number>> } = {
  board: {
    projects: 10000,
    labels: 1000,
    updates: 20000,
    automations: 500,
    requests: 5000,
    columnPerms: 200,
    fields: 200,
    rotationOverrides: 2000,
  },
  records: { records: 10000 },
  ahjs: { ahjs: 2000 },
  extrawork: { entries: 20000 },
};
export const LEGACY_POSTS_PER_AHJ = 2000;

/** The blob key of each store (same keys the legacy endpoints use). */
export const BLOB_KEY: { readonly [S in DeltaStore]: string } = {
  board: 'board',
  records: 'records',
  ahjs: 'ahjs',
  extrawork: 'extrawork',
};

function rowsIn(store: DeltaStore, state: unknown, coll: RowColl): unknown[] {
  const v = store === 'records' || store === 'ahjs' ? state : store === 'extrawork' ? (state as { entries?: unknown })?.entries : (state as Record<string, unknown> | null)?.[coll];
  return Array.isArray(v) ? v : [];
}

/**
 * A rule the shared applier allows but a LEGACY reader of the AHJ blob would
 * crash on: src/lib/ahj.ts mergePost spreads `win.history` and compares
 * `updatedAt` strings, so a post without a string `updatedAt` or without a
 * `history` array would make every later legacy ahjs PUT that touches it
 * throw. Answered per-op `invalid` (reason starting 'legacy shape').
 */
function legacyShapeProblem(op: Op): string | null {
  if (op.store !== 'ahjs') return null;
  const postProblem = (p: unknown, needStamp: boolean): string | null => {
    if (!isPlainObject(p)) return null; // validateOp already rejects
    if (needStamp && (typeof p.updatedAt !== 'string' || p.updatedAt.length === 0)) return 'legacy shape: post needs updatedAt';
    if (!Array.isArray(p.history)) return 'legacy shape: post history must be an array';
    return null;
  };
  if (op.kind === 'create' && op.coll === 'ahjs' && Array.isArray(op.row.posts)) {
    if (op.row.posts.length > LEGACY_POSTS_PER_AHJ) return 'limit';
    for (const p of op.row.posts) {
      const q = postProblem(p, true);
      if (q) return q;
    }
  }
  // The applier stamps a created post's own updatedAt, so only history matters.
  if (op.kind === 'childCreate') return postProblem(op.row, false);
  if (op.kind === 'childSet') {
    for (const p of op.unset ?? []) if (p[0] === 'history') return 'legacy shape: post history must be an array';
    for (const [p, v] of op.set ?? []) {
      if (p[0] === 'history' && (p.length !== 1 || !Array.isArray(v))) return 'legacy shape: post history must be an array';
    }
  }
  return null;
}

/**
 * Indices (into `ops`) of the applied creates that push a collection past its
 * legacy cap — the LATEST ones in the batch. Empty when within every cap. A
 * blob already over a cap before this batch (not produced by any legacy lane)
 * can only have its creates refused, never its existing rows removed.
 */
function overLimit(store: DeltaStore, state: unknown, ops: Op[], results: OpResult[]): number[] {
  const out: number[] = [];
  const applied = (i: number) => results[i]?.status === 'applied';
  for (const [coll, max] of Object.entries(LEGACY_LIMITS[store]) as [RowColl, number][]) {
    const excess = rowsIn(store, state, coll).length - max;
    if (excess <= 0) continue;
    const idx = ops.map((op, i) => (op.kind === 'create' && op.coll === coll && applied(i) ? i : -1)).filter((i) => i >= 0);
    out.push(...idx.slice(-excess));
  }
  if (store === 'ahjs') {
    for (const a of rowsIn(store, state, 'ahjs')) {
      const ahj = a as { id?: string; posts?: unknown[] };
      const excess = (Array.isArray(ahj.posts) ? ahj.posts.length : 0) - LEGACY_POSTS_PER_AHJ;
      if (excess <= 0) continue;
      const idx = ops.map((op, i) => (op.kind === 'childCreate' && op.parent === ahj.id && applied(i) ? i : -1)).filter((i) => i >= 0);
      out.push(...idx.slice(-excess));
    }
  }
  return out;
}

// ---- REPLAY LOG ----------------------------------------------------------------------
//
// One small blob per device, key `opsdone/<sanitised clientId>`, holding per
// store the ids of the last REPLAY_CAP ops this device sent that got a FINAL
// answer (applied / noop / exists / deleted / missing), most recent last. It
// is read ONCE per request, before the write loop; an op whose id is in it is
// answered `duplicate` and not applied again (its target's current server row
// still goes into `touched`, so the client converges). `invalid` is NOT
// recorded: re-sending an invalid op gets `invalid` + its reason again, which
// is more useful than `duplicate`, and a 'limit' refusal may succeed later.
// `noop` IS recorded: a noop re-applied after someone else changed the same
// field would revert their change.
//
// The log is written AFTER the store write (or, when nothing changed, after
// the decision not to write), as a separate compare-and-swap with a few
// retries. Best effort: if it fails, the request still succeeds (logged).
//
// Honest about the window: the store write and the log write are two blobs,
// not one transaction. If the log write fails or the function dies between
// the two, or two requests from the SAME clientId carrying the SAME op run
// concurrently (both read the log before either writes it), that op can be
// applied a second time. The applier keeps that mostly harmless — a re-applied
// set is a `noop` unless the field changed in between, a re-applied create is
// `exists`, activity is a union by id — the one real effect is that a
// re-applied set can overwrite a change another device made to the SAME field
// inside that window. Batches above REPLAY_CAP ops only protect their last
// REPLAY_CAP ids; the client keeps batches smaller.

export const REPLAY_CAP = 300;
const REPLAY_WRITE_ATTEMPTS = 3;

export function replayKey(clientId: string): string {
  return `opsdone/${clientId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, MAX_CLIENT_ID_LEN)}`;
}

export interface ReplayDoc {
  v: 1;
  stores: Partial<Record<DeltaStore, string[]>>;
}

function readReplayDoc(raw: unknown): ReplayDoc {
  const stores: ReplayDoc['stores'] = {};
  const s = isPlainObject(raw) && isPlainObject(raw.stores) ? raw.stores : {};
  for (const k of DELTA_STORES) {
    const list = s[k];
    if (Array.isArray(list)) stores[k] = list.filter((x): x is string => typeof x === 'string').slice(-REPLAY_CAP);
  }
  return { v: 1, stores };
}

const FINAL: ReadonlySet<OpStatus> = new Set(['applied', 'noop', 'exists', 'deleted', 'missing']);

// ---- store + deps ---------------------------------------------------------------------

/** What this module needs from a Netlify Blobs store (the side effects need more; see EffectsStore). */
export interface OpsStore {
  get(key: string, opts?: unknown): Promise<unknown>;
  getWithMetadata(key: string, opts?: unknown): Promise<unknown>;
  setJSON(key: string, value: unknown, opts?: unknown): Promise<unknown>;
}

type Got = { data: unknown; etag?: string } | null;

export interface OpsDeps {
  /** Server clock; ONE reading per attempt. */
  now?: () => Date;
  /** Pause after a refused conditional write (tests pass a no-op). */
  pause?: (attempt: number, max: number) => Promise<void>;
  /** The board side-effect pipeline (shared with board.mts); tests may wrap it. */
  boardEffects?: { before: typeof withBotRequestActivity; after: typeof afterBoardWrite };
  /** Structured log sink. Never receives row contents. */
  log?: (line: Record<string, unknown>) => void;
  /** Session username — for the log line only, never trusted for anything else. */
  user?: string;
}

export interface OpsAnswer {
  status: number;
  body: unknown;
}

// ---- touched helpers ----------------------------------------------------------------------

/** Add the CURRENT server copy of what `op` targets (for a `duplicate` answer). */
function touchTarget(touched: Touched, store: DeltaStore, state: unknown, op: Op): void {
  const findRow = (coll: RowColl, id: string) =>
    rowsIn(store, state, coll).find((r) => isPlainObject(r) && r.id === id) as DeltaRow | undefined;
  switch (op.kind) {
    case 'create':
    case 'set': {
      const id = op.kind === 'create' ? op.row.id : op.rowId;
      const row = findRow(op.coll, id);
      if (row && !touched.rows.some((t) => t.coll === op.coll && t.row.id === id)) touched.rows.push({ coll: op.coll, row });
      return;
    }
    case 'childCreate':
    case 'childSet': {
      const id = op.kind === 'childCreate' ? op.row.id : op.rowId;
      const parent = findRow('ahjs', op.parent);
      if (!parent) return;
      if (isTombstoned('ahjs', parent)) {
        if (!touched.rows.some((t) => t.coll === 'ahjs' && t.row.id === parent.id)) touched.rows.push({ coll: 'ahjs', row: parent });
        return;
      }
      const post = (Array.isArray(parent.posts) ? parent.posts : []).find((p) => isPlainObject(p) && p.id === id) as DeltaRow | undefined;
      if (post && !touched.children.some((t) => t.parent === op.parent && t.row.id === id)) {
        touched.children.push({ parent: op.parent, coll: 'posts', row: post });
      }
      return;
    }
    case 'single': {
      const v = (state as Record<string, unknown> | null)?.[op.key];
      if (isPlainObject(v) && !touched.singles.some((t) => t.key === op.key)) touched.singles.push({ key: op.key, value: v });
      return;
    }
    case 'activity': {
      const list = rowsIn('board', state, 'activity' as RowColl) as { id?: string; at?: string }[];
      const have = new Set(touched.activity.map((e) => e.id));
      const want = new Set(op.entries.map((e) => e.id));
      for (const e of list) {
        if (isPlainObject(e) && typeof e.id === 'string' && want.has(e.id) && !have.has(e.id)) {
          touched.activity.push(e as Touched['activity'][number]);
          have.add(e.id);
        }
      }
      return;
    }
  }
}

// ---- the request -----------------------------------------------------------------------------

type Slot =
  | { kind: 'invalid'; id: string; reason: string }
  | { kind: 'duplicate'; id: string; op: Op }
  | { kind: 'pending'; id: string; op: Op; p: number };

function usableId(raw: unknown, index: number): string {
  const id = isPlainObject(raw) ? raw.id : undefined;
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LEN ? id : `?${index}`;
}

/**
 * Apply one validated envelope. Returns the HTTP status and JSON body:
 *   200 { results, touched, prevEtag?, etag? }  |  503 { error: 'conflict, retry' }
 */
export async function runOps(store: OpsStore, env: OpsEnvelope, deps: OpsDeps = {}): Promise<OpsAnswer> {
  const clock = deps.now ?? (() => new Date());
  const pause = deps.pause ?? pauseAfterConflict;
  const effects = deps.boardEffects ?? { before: withBotRequestActivity, after: afterBoardWrite };
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  const key = BLOB_KEY[env.store];
  const rKey = replayKey(env.clientId);

  // The replay log, read ONCE. A read failure degrades to "no log" (the
  // applier keeps a re-applied op mostly harmless — see REPLAY LOG above).
  let replayGot: Got = null;
  try {
    replayGot = (await store.getWithMetadata(rKey, { type: 'json' })) as Got;
  } catch (e) {
    log({ at: clock().toISOString(), endpoint: 'ops', store: env.store, event: 'replay-read-failed', error: String(e) });
  }
  const done = new Set(readReplayDoc(replayGot?.data).stores[env.store] ?? []);

  // Classify every op once: invalid / duplicate / to apply.
  const slots: Slot[] = [];
  const pending: Op[] = [];
  const inBatch = new Set<string>();
  env.ops.forEach((raw, i) => {
    const id = usableId(raw, i);
    const reason = validateOp(raw, env.store) ?? legacyShapeProblem(raw as Op);
    if (reason) {
      slots.push({ kind: 'invalid', id, reason });
      return;
    }
    const op = raw as Op;
    if (done.has(op.id) || inBatch.has(op.id)) {
      slots.push({ kind: 'duplicate', id, op });
      return;
    }
    inBatch.add(op.id);
    slots.push({ kind: 'pending', id, op, p: pending.length });
    pending.push(op);
  });

  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const nowIso = clock().toISOString();
    const existing = (await store.getWithMetadata(key, { type: 'json' })) as Got;
    const base = existing?.data ?? null;

    // Apply; refuse the creates that would break a legacy cap, re-apply without them.
    const limited = new Set<number>();
    const applyActive = () => {
      const idx = pending.map((_, i) => i).filter((i) => !limited.has(i));
      const r = applyOps(env.store, base as never, idx.map((i) => pending[i]), { now: nowIso, mode: 'server' });
      const results: OpResult[] = [];
      idx.forEach((pi, k) => (results[pi] = r.results[k]));
      return { ...r, results };
    };
    let res = applyActive();
    for (let guard = 0; guard < pending.length; guard++) {
      const over = overLimit(env.store, res.state, pending, res.results).filter((i) => !limited.has(i));
      if (!over.length) break;
      for (const i of over) limited.add(i);
      res = applyActive();
    }

    const results: OpResult[] = slots.map((s) =>
      s.kind === 'invalid'
        ? { id: s.id, status: 'invalid', reason: s.reason }
        : s.kind === 'duplicate'
          ? { id: s.id, status: 'duplicate' }
          : limited.has(s.p)
            ? { id: s.id, status: 'invalid', reason: 'limit' }
            : { ...res.results[s.p], id: s.id },
    );
    const touched: Touched = res.touched;
    const finalIds = slots.filter((s) => s.kind === 'pending' && !limited.has(s.p) && FINAL.has(res.results[s.p].status)).map((s) => s.id);
    const count = (st: OpStatus) => results.filter((r) => r.status === st).length;
    const logLine = (wrote: boolean) => ({
      at: nowIso,
      endpoint: 'ops',
      store: env.store,
      ...(deps.user ? { user: deps.user } : {}),
      ops: results.length,
      applied: count('applied'),
      noop: count('noop'),
      duplicate: count('duplicate'),
      refused: count('exists') + count('deleted') + count('missing'),
      invalid: count('invalid'),
      wrote,
      attempt,
    });
    const answer = (state: unknown, prevEtag: string | undefined, etag: string | undefined): OpsAnswer => {
      for (const s of slots) if (s.kind === 'duplicate') touchTarget(touched, env.store, state, s.op);
      return {
        status: 200,
        body: { results, touched, ...(prevEtag ? { prevEtag } : {}), ...(etag ? { etag } : {}) },
      };
    };

    // Nothing changed → no write; etag = prevEtag = the current one.
    if (!res.results.some((r) => r?.status === 'applied')) {
      log(logLine(false));
      await appendReplay(store, rKey, env.store, finalIds, replayGot, log, nowIso);
      return answer(base, existing?.etag, existing?.etag);
    }

    let state = res.state as unknown;
    let bots: Awaited<ReturnType<typeof withBotRequestActivity>>['bots'] = [];
    let askedIds = new Set<string>();
    if (env.store === 'board') {
      // A fresh top-level object we own: the before-step sets `.activity` on it.
      const board = { ...(state as BoardBlob) };
      const r = await effects.before(store as EffectsStore, base as BoardBlob | null, board, nowIso);
      bots = r.bots;
      askedIds = new Set(r.asked.map((a) => a.id));
      for (const a of r.asked) if (!touched.activity.some((e) => e.id === a.id)) touched.activity.push(a);
      state = board;
    }

    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const w = (await store.setJSON(key, state, cond)) as { modified?: boolean; etag?: string } | undefined;
    if (w?.modified || (existing && !existing.etag)) {
      log(logLine(true));
      if (env.store === 'board') {
        // Same rule as board.mts: only activity entries NOT already on the
        // stored board (and not the bot-request entries this write logged).
        const before = base as BoardBlob | null;
        const had = new Set((before?.activity ?? []).map((a) => a.id));
        const after = state as BoardBlob;
        const newActivity = after.activity.filter((a) => !had.has(a.id) && !askedIds.has(a.id));
        await effects.after(store as EffectsStore, before, after, newActivity, bots);
      }
      await appendReplay(store, rKey, env.store, finalIds, replayGot, log, nowIso);
      return answer(state, existing?.etag, w?.etag);
    }
    // Refused write: give the competing writer a moment to commit, then
    // re-read and re-apply on THEIR copy (fresh server time).
    await pause(attempt, MAX_WRITE_ATTEMPTS);
  }
  log({ at: clock().toISOString(), endpoint: 'ops', store: env.store, ...(deps.user ? { user: deps.user } : {}), ops: env.ops.length, wrote: false, conflict: true });
  return { status: 503, body: { error: 'conflict, retry' } };
}

/** Best-effort append to the device's replay log (see REPLAY LOG). Never throws. */
async function appendReplay(
  store: OpsStore,
  rKey: string,
  storeName: DeltaStore,
  ids: string[],
  initial: Got,
  log: (line: Record<string, unknown>) => void,
  nowIso: string,
): Promise<void> {
  if (!ids.length) return;
  let cur = initial;
  try {
    for (let attempt = 0; attempt < REPLAY_WRITE_ATTEMPTS; attempt++) {
      const doc = readReplayDoc(cur?.data);
      const fresh = new Set(ids);
      const list = [...(doc.stores[storeName] ?? []).filter((x) => !fresh.has(x)), ...ids].slice(-REPLAY_CAP);
      const next: ReplayDoc = { v: 1, stores: { ...doc.stores, [storeName]: list } };
      const cond = cur ? (cur.etag ? { onlyIfMatch: cur.etag } : {}) : { onlyIfNew: true };
      const w = (await store.setJSON(rKey, next, cond)) as { modified?: boolean } | undefined;
      if (w?.modified || (cur && !cur.etag)) return;
      cur = (await store.getWithMetadata(rKey, { type: 'json' })) as Got;
    }
    log({ at: nowIso, endpoint: 'ops', store: storeName, event: 'replay-write-conflict' });
  } catch (e) {
    log({ at: nowIso, endpoint: 'ops', store: storeName, event: 'replay-write-failed', error: String(e) });
  }
}
