// /api/bot/v1/* — the SOW Bot API (Aboud 2026-11-23, items 15–18).
//
// A BEARER lane, separate from the browser's Origin+path-token guard: a machine
// client has no Origin and no session, so it sends `Authorization: Bearer
// sow_live_…`. The token is resolved to a LIVE identity every request
// (lib/botAuth) — demote or archive the user and the token stops working. Every
// write is attributed server-side to the token's user (updatedBy / activity
// actor), the first attribution in this app a client cannot forge.
//
// All endpoints are thin wrappers over the SAME merge layer the board uses
// (lib/boardMerge) — no storage rewrite. Bulk/write calls return a `batchId`;
// POST /changes/:batchId/revert reverses it, conflict-safe.

import { createHash } from 'node:crypto';
import { jsonResponse, readJsonBody } from './lib/guard';
import { type BoardBlob, mergeBoard } from './lib/boardMerge';
import { botOfUser } from './lib/bots';
import { currentRequests, loadBots, loadRequests, syncBotRequests } from './lib/mentions';
import { emitNotifications } from './lib/notify';
import { pushAfterWrite } from './lib/push';
import { getSowpostStore, getSowpostStoreStrong } from './lib/store';
import { authenticate, parseBearer, touchTokenUsed, type BotIdentity, type TokenRecord } from './lib/botAuth';
import { sendWebhook } from './lib/webhook';
import {
  type Activity,
  type Label,
  type Project,
  type RedesignHistoryEntry,
  REDESIGN_DRIVERS,
  REDESIGN_HCO_SIGNED,
  REDESIGN_TYPES,
  REDESIGN_WAITING_ON,
  type RowWriteVerdict,
  type UpdateLike,
  type ActivityIndex,
  type NoteLike,
  botNameSet,
  botRemovable,
  buildActivityIndex,
  coordinatorLoads,
  daysSince,
  findSimilar,
  installFeedbackOf,
  isIsoDate,
  labelName,
  labelRequiresReason,
  linkFromRecords,
  parseSfAddress,
  parseSourceUrl,
  planAddressWrite,
  type AddressPlan,
  type AddressResult,
  resolveLabelName,
  reverseFromActivity,
  rowWriteGuard,
  sectionOf,
  serializeRow,
} from './lib/botBoard';
import { type RosterUser, resolveRosterName, rosterNames, unknownRosterName } from './lib/botRoster';
import { type AhjLike, type RecordLike as MatchRecord, matchReport } from './lib/botMatch';
import { flagReasonsSummary, parseFlagReasons, sameFlagReasons } from './lib/botFlagReasons';
import { type ProjectAhj, ahjEqual, ahjSummary, parseAhj } from './lib/botAhj';
import { type SfNotes, type SfNotesFill, fillEmptySfNotes, parseSfNotes, sfNotesSummary } from './lib/botSfNotes';
import {
  type SowBotEvent,
  appendSowBotEvents,
  parseSowBotEvents,
  parseSowBotHeadline,
  sameSowBotEvents,
} from './lib/botEvents';

type Store = ReturnType<typeof getSowpostStore>;

const uuid = () => crypto.randomUUID();

// ---- X-Bot-Run-Id (item 7, 2026-12-09) --------------------------------------
//
// One id the bot picks per run and sends on every write of that run. Stored as
// `runId` on each activity entry, so a whole run can be listed
// (`GET /changes?runId=`) and undone (`POST /changes/runs/:runId/revert`)
// without the bot keeping its own list of batch ids.
const RUN_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const RUN_ID_RULE = (what: string) => `${what} must be 1 to 80 characters of letters, digits, ".", "_", ":" or "-"`;
const runTag = (who: BotIdentity): { runId?: string } => (who.runId ? { runId: who.runId } : {});

// Every field a redesign-touching PATCH can set — drives both the
// redesignUpdatedAt stamp and the redesignHistory append (2026-11-30).
const REDESIGN_FIELD_KEYS = [
  'redesign',
  'redesignTypes',
  'redesignDriver',
  'redesignNote',
  'redesignSource',
  'redesignWaitingOn',
  'redesignHcoSigned',
  'redesignConflict',
];
// Per-project audit trail cap — an append-only array on a board blob that
// is itself size-bounded; same reasoning as columnPerms' 200-entry cap.
const REDESIGN_HISTORY_CAP = 50;

// One consistent JSON error shape on every 4xx/5xx (SOW Bot, Slack
// 2026-11-27): `code` is stable and branch-on-able, `error` is the
// human-readable detail (status/message text may still change; `code`
// should not, without a version bump or a heads-up — see botdocs.mts).
const STATUS_CODE: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'unprocessable',
  500: 'internal_error',
  503: 'unavailable',
};
const err = (status: number, error: string, code?: string) =>
  jsonResponse(status, { error, code: code ?? STATUS_CODE[status] ?? 'error' });

/**
 * The response for a refused rowWriteGuard verdict (lib/botBoard): 404 for a
 * permanently-deleted row, 409 `row_locked` for an archived or Done one.
 * `rowState` says WHICH lock, so a client need not parse the message. The same
 * answer is given to a `dryRun` — a rehearsal that passed on a row the real
 * call would refuse would be worse than no rehearsal.
 */
function rowRefusal(verdict: Exclude<RowWriteVerdict, { ok: true }>): Response {
  if (verdict.status === 404) return err(404, verdict.error);
  return jsonResponse(409, { error: verdict.error, code: verdict.code, rowState: verdict.rowState }, undefined);
}

// ---- board read / write (CAS merge, mirrors board.mts) ----------------------

async function readBoard(store: Store): Promise<BoardBlob> {
  return (
    ((await store.get('board', { type: 'json' })) as BoardBlob | null) ?? {
      projects: [],
      labels: [],
      activity: [],
      updates: [],
    }
  );
}

/** Upsert the given rows into the board. Returns the merged board or null on conflict. */
async function applyToBoard(store: Store, incoming: Partial<BoardBlob>): Promise<BoardBlob | null> {
  const full: BoardBlob = {
    projects: incoming.projects ?? [],
    labels: incoming.labels ?? [],
    activity: incoming.activity ?? [],
    updates: incoming.updates ?? [],
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('board', { type: 'json' })) as
      | { data: BoardBlob | null; etag?: string }
      | null;
    const merged = mergeBoard(existing?.data ?? null, full);
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('board', merged, cond);
    if (res.modified || (existing && !existing.etag)) {
      await syncBotRequests(store, existing?.data ?? null, merged);
      await pushAfterWrite(await emitNotifications(store, existing?.data ?? null, merged));
      return merged;
    }
  }
  return null;
}

// ---- permissions (member scoping; admins always pass) -----------------------

function canEdit(board: BoardBlob, columnKey: string, username: string, isAdmin: boolean): boolean {
  if (isAdmin) return true;
  const rule = (board.columnPerms as { columnKey: string; editors?: string[]; deletedAt?: string }[] | undefined)?.find(
    (c) => c.columnKey === columnKey && !c.deletedAt,
  );
  if (!rule || !rule.editors || rule.editors.length === 0) return true;
  return rule.editors.includes(username);
}

// MUST mirror PATCH_COLUMN in src/board/BoardTab.tsx — a field the browser
// scopes but this map omits is a field a MEMBER token can write past a
// restriction a human in the same role is held to. `designedDate` added
// 2026-12-01 alongside its new PATCH support, for exactly that reason.
// `phaseId` added 2026-12-04 for the same reason: PATCH_COLUMN maps
// `phaseId -> 'phase'`, so a member token patching a phase answers to the same
// columnPerms rule the board holds a human member to.
const FIELD_COLUMN: Record<string, string> = {
  statusId: 'status',
  phaseId: 'phase',
  preDesignStatusId: 'predesignStatus',
  coordinator: 'coordinator',
  // Reviewer (2026-12-20) — a MANAGEABLE_COLUMNS key and a PATCH_COLUMN entry
  // since 2026-11, so a member token answers to the same rule a human does.
  reviewer: 'reviewer',
  designedDate: 'designedDate',
  rating: 'rating',
  // Added 2026-12-08, the same change that gave the Pre-Design section its
  // "SVT partner" and "Flag reasons" columns — which is precisely the
  // follow-through the note below used to ask for. Both are now in
  // MANAGEABLE_COLUMNS (src/lib/columnPerms) and PATCH_COLUMN
  // (src/board/BoardTab.tsx), so an admin can restrict either, and a MEMBER
  // token answers to the same rule a human member does.
  svtPartner: 'svtPartner',
  flagReasons: 'flagReasons',
};
// (SVT members' OWN narrower rule — pair-scoped, pre-design-only — lives in
// src/lib/teamPerms and is enforced in the browser. It is not a columnPerms
// rule and cannot be expressed in this map; a bot token is not an SVT member.)
// `redesign`/`redesignNote`/`redesignSource` (Aboud 2026-11-29) have no entry
// here either, but for the opposite reason to `installFeedback` below: there
// is no board UI column for them to restrict in the first place — the field
// is bot-written only, with no human editor to scope against. `sfNotes`
// (2026-12-04) is absent for that same reason — it is a Compose banner, not a
// board column, so there is no columnPerms rule that could name it; what
// protects it instead is that this API may only FILL AN EMPTY SECTION and can
// neither overwrite nor clear one (see lib/botSfNotes).
// `installFeedback` is deliberately NOT a board-project field and has no
// entry here, no PATCH route, and no body handling anywhere in this file
// (2026-11-27, SOW Bot's own request: block the bot specifically, not just
// rely on columnPerms). It lives on the Compose record, is read-only via
// `GET /board` (outcome only) and `GET /projects/:id` (full object), and is
// written exclusively through Compose's own browser-lane save path, which
// this bearer-token API has no access to at all. Do not add a write path
// for it here without revisiting that decision explicitly.

// ---- idempotency (retry-safe writes) ----------------------------------------

//
// An `Idempotency-Key` is remembered for 24 hours together with WHAT it was
// used for (2026-12-09): the method + path, and a hash of the body. Replaying
// the same key on the same request returns the original result. The same key
// on a DIFFERENT route or with a DIFFERENT body is a caller bug — until now it
// was answered `200 {idempotent:true}` and the new write was silently skipped;
// it is now `422 idempotency_key_reused`.
//
// Entries written before that date carry no scope. They are LEGACY and keep
// the old behaviour for the 24 hours they have left: on the three project
// routes a legacy hit still replays by key alone; on the two note routes,
// which ignored keys entirely until now, a legacy hit is ignored.

interface IdemEntry {
  key: string;
  /** Project routes — the batch the original write was logged under. */
  batchId?: string;
  /** Note routes — the update the original call created or edited. */
  updateId?: string;
  at: string;
  /** `METHOD /path`. Absent on a legacy entry. */
  scope?: string;
  /** sha256 of the canonical JSON body. Absent on a legacy entry. */
  bodyHash?: string;
}
const IDEM_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_REUSED = 'idempotency_key_reused';

/** One keyed request: the key plus everything it is scoped to. */
interface IdemRequest {
  key: string;
  scope: string;
  bodyHash: string;
}

/** JSON with object keys sorted, so `{a,b}` and `{b,a}` hash the same. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** The keyed-request descriptor, or null when no `Idempotency-Key` was sent. */
function idemRequest(req: Request, body: unknown): IdemRequest | null {
  const key = req.headers.get('idempotency-key')?.trim();
  if (!key) return null;
  const path = new URL(req.url).pathname.replace(/\/$/, '');
  return { key, scope: `${req.method.toUpperCase()} ${path}`, bodyHash: sha256(canonicalJson(body)) };
}

/**
 * A stable id derived from a keyed request, so two COPIES of it racing each
 * other (both pass the lookup below before either records) write the SAME row
 * and merge into one instead of creating two. Used for the two routes that
 * create something. The UTC date is mixed in so this never stretches the
 * 24-hour contract: the same key + body tomorrow, after the entry has expired,
 * is a new request with new ids.
 */
function idemId(r: IdemRequest, part: string, day: string): string {
  const h = sha256(`${r.key}\n${r.scope}\n${r.bodyHash}\n${day}\n${part}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

type IdemLookup = { kind: 'new' } | { kind: 'replay'; entry: IdemEntry } | { kind: 'reused' };

/**
 * `notes: true` = the two note routes, where a LEGACY (unscoped) entry is
 * ignored because those routes never honoured keys before.
 */
async function idempotencyLookup(store: Store, r: IdemRequest | null, opts: { notes?: boolean } = {}): Promise<IdemLookup> {
  if (!r) return { kind: 'new' };
  const list = ((await store.get('idempotency', { type: 'json' })) as IdemEntry[] | null) ?? [];
  const nowMs = Date.now();
  const hit = list.find((e) => e.key === r.key && nowMs - Date.parse(e.at) < IDEM_TTL_MS);
  if (!hit) return { kind: 'new' };
  if (!hit.scope || !hit.bodyHash) return opts.notes ? { kind: 'new' } : { kind: 'replay', entry: hit };
  return hit.scope === r.scope && hit.bodyHash === r.bodyHash ? { kind: 'replay', entry: hit } : { kind: 'reused' };
}

function idempotencyKeyReused(): Response {
  return err(
    422,
    'this Idempotency-Key was already used for a different request (another route, or a different body) in the last 24 hours — use a new key for a new request',
    IDEMPOTENCY_KEY_REUSED,
  );
}

async function recordIdempotency(
  store: Store,
  r: IdemRequest | null,
  result: { batchId?: string; updateId?: string },
  nowMs: number,
): Promise<void> {
  if (!r) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('idempotency', { type: 'json' })) as
      | { data: IdemEntry[] | null; etag?: string }
      | null;
    const kept = (existing?.data ?? []).filter((e) => nowMs - Date.parse(e.at) < IDEM_TTL_MS && e.key !== r.key);
    const next: IdemEntry[] = [...kept, { key: r.key, ...result, at: new Date(nowMs).toISOString(), scope: r.scope, bodyHash: r.bodyHash }];
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('idempotency', next, cond);
    if (res.modified || (existing && !existing.etag)) return;
  }
}

// ---- display helpers --------------------------------------------------------

function displayValue(key: string, value: unknown, labels: Label[]): string {
  if (key === 'redesignTypes') return Array.isArray(value) && value.length ? value.join(', ') : '—';
  // flagReasons is stored as IDS and logged in WORDS — the same labels the
  // board's own edit of this field writes (src/lib/board.displayValue), so the
  // activity bell shows one vocabulary whichever lane wrote the change.
  if (key === 'flagReasons') return flagReasonsSummary(Array.isArray(value) ? (value as string[]) : []);
  // sfNotes is an OBJECT — `String(value)` below would log "[object Object]".
  // The log carries the section LABELS and never the text, exactly as the
  // browser's own xlsx-import path logs it (src/lib/board.activityForPatch),
  // because both lanes feed the same activity bell (2026-12-04).
  if (key === 'sfNotes') return sfNotesSummary(value as SfNotes | undefined);
  // ahj is an OBJECT — one line, "Harris County (COUNTY) · flood pending".
  if (key === 'ahj') return ahjSummary(value as ProjectAhj | undefined);
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'statusId' || key === 'phaseId' || key === 'preDesignStatusId') return labelName(labels, value as string) ?? '—';
  if (key === 'rating') return `${value} star${value === 1 ? '' : 's'}`;
  return String(value);
}

function changesFor(before: Project, patch: Record<string, unknown>, labels: Label[]): Record<string, { old: string; new: string }> {
  const changes: Record<string, { old: string; new: string }> = {};
  for (const key of Object.keys(patch)) {
    // flagReasons is an ARRAY: the `===` below compares references, so without
    // a SET compare every re-assertion of the same reasons would log a fresh
    // change forever — the exact fix src/lib/board.activityForPatch needed for
    // the browser lane. Absent and [] are not a change; they mean the same.
    if (key === 'flagReasons') {
      if (sameFlagReasons(before.flagReasons, patch.flagReasons as string[] | undefined)) continue;
      changes[key] = { old: displayValue(key, before[key], labels), new: displayValue(key, patch[key], labels) };
      continue;
    }
    // ahj is an OBJECT: compare DEEPLY, so re-asserting the identical AHJ (a
    // fresh object every call) is not a change. Absent and null are the same.
    if (key === 'ahj') {
      if (ahjEqual(before.ahj, patch.ahj as ProjectAhj | undefined)) continue;
      changes[key] = { old: displayValue(key, before.ahj, labels), new: displayValue(key, patch.ahj, labels) };
      continue;
    }
    // sourceUrl: absent and '' are the same "no link" (the browser clears it by
    // dropping the key), so clearing a row that has none is not a change.
    if ((key === 'sourceUrl' || key === 'sfAddress' || key === 'address' || key === 'waitingOn' || key === 'reviewer') && (before[key] ?? '') === (patch[key] ?? '')) continue;
    // Rides along with the status change that set or cleared it — not its own
    // event, same as the browser's activityForPatch. `addressOverwriteAt`
    // rides along with the `address` it stamps (2026-12-20).
    if (key === 'waitingSince' || key === 'addressOverwriteAt') continue;
    // phaseId: absent and null are the same "not placed" — clearing a row that
    // has no phase is not a change.
    if (key === 'phaseId' && (before[key] ?? null) === (patch[key] ?? null)) continue;
    if (before[key] === patch[key]) continue;
    changes[key] = { old: displayValue(key, before[key], labels), new: displayValue(key, patch[key], labels) };
  }
  return changes;
}

/**
 * The `project.archived` payload. ONE builder, deliberately: two senders
 * drifting apart on a shared event is exactly the bug that made
 * `project.status_changed` unusable for SOW Bot until 2026-11-30. Same light
 * shape as that event — the id/name/status of the row that went away, not a
 * full data dump; SOW Bot refetches with `GET /projects/:id` if it cares.
 *
 * There is no matching `project.restored`. A restore puts the row back into
 * `GET /board`, which SOW Bot already polls, so it self-heals; an archive is
 * the one direction where the row VANISHES from the board and a stale id can
 * be retried forever (Aboud 2026-12-01).
 */
function archivedPayload(p: Project, labels: Label[], actor: string, archivedAt: string) {
  return { project: { id: p.id, name: p.name, status: labelName(labels, p.statusId) }, archivedAt, actor };
}

// Roster resolution (coordinator, svtPartner) lives in lib/botRoster — pure,
// so the same check can be run against any list of names. Re-exported here
// because this file was its first home.
export { type RosterUser, resolveRosterName };

function defaultStatusId(labels: Label[]): string | null {
  const status = labels.filter((l) => l.columnKey === 'status' && !l.archived);
  return (status.find((l) => l.isDefault) ?? status[0])?.id ?? null;
}

function defaultPredesignId(labels: Label[]): string | null {
  const pd = labels.filter((l) => l.columnKey === 'predesign' && !l.archived);
  return (pd.find((l) => l.isDefault) ?? pd[0])?.id ?? null;
}

// ---- the handler ------------------------------------------------------------

export default async (req: Request): Promise<Response> => {
  const store = getSowpostStoreStrong();

  // Authenticate against the LIVE users + tokens blobs.
  const [tokens, users] = await Promise.all([
    store.get('tokens', { type: 'json' }) as Promise<TokenRecord[] | null>,
    store.get('users', { type: 'json' }) as Promise<RosterUser[] | null>,
  ]);
  const roster = users ?? [];
  const who = authenticate(parseBearer(req.headers.get('authorization')), tokens ?? [], users ?? []);
  if (!who) return err(401, 'invalid or revoked token');

  // Best-effort lastUsedAt touch — never blocks or fails the request.
  void touchLastUsed(store, who.token).catch(() => {});

  // X-Bot-Run-Id (item 7): optional; when sent it must be well-formed, and it
  // is then stamped as `runId` on every activity entry this request writes.
  const runHeader = req.headers.get('x-bot-run-id');
  if (runHeader !== null) {
    if (!RUN_ID.test(runHeader)) return err(400, RUN_ID_RULE('X-Bot-Run-Id'));
    who.runId = runHeader;
  }

  // Who is "the bot" for lastHumanActivity* — owners of a live token.
  const bots = botNameSet(tokens ?? [], roster);

  const url = new URL(req.url);
  const rest = url.pathname.replace(/^\/api\/bot\/v1\/?/, '').replace(/\/$/, '');
  const seg = rest ? rest.split('/') : [];
  const method = req.method;

  try {
    // GET /board
    if ((seg.length === 0 || (seg.length === 1 && seg[0] === 'board')) && method === 'GET') {
      return await getBoard(store, url, bots);
    }
    // GET /requirements
    if (seg.length === 1 && seg[0] === 'requirements' && method === 'GET') {
      const ahjs = (await store.get('ahjs', { type: 'json' })) ?? [];
      return jsonResponse(200, { requirements: ahjs }, undefined);
    }
    // GET /match-report
    if (seg.length === 1 && seg[0] === 'match-report' && method === 'GET') {
      return await getMatchReport(store);
    }
    // GET /changes
    if (seg.length === 1 && seg[0] === 'changes' && method === 'GET') {
      return await getChanges(store, url);
    }
    // GET /mentions — the @bot request feed
    if (seg.length === 1 && seg[0] === 'mentions' && method === 'GET') {
      return await getMentions(store, url, who);
    }
    // POST /mentions/:updateId/answer
    if (seg.length === 3 && seg[0] === 'mentions' && seg[2] === 'answer' && method === 'POST') {
      return await answerMention(store, req, seg[1], who);
    }
    // POST /changes/runs/:runId/revert
    if (seg.length === 4 && seg[0] === 'changes' && seg[1] === 'runs' && seg[3] === 'revert' && method === 'POST') {
      return await revertRun(store, req, seg[2], who);
    }
    // POST /changes/:batchId/revert
    if (seg.length === 3 && seg[0] === 'changes' && seg[2] === 'revert' && method === 'POST') {
      return await revertBatch(store, seg[1], who);
    }
    // POST /projects
    if (seg.length === 1 && seg[0] === 'projects' && method === 'POST') {
      return await createProject(store, req, who, roster, bots);
    }
    // GET /projects?ids=a,b,c — the batch read. Distinct from GET /board,
    // which returns light rows for everything.
    if (seg.length === 1 && seg[0] === 'projects' && method === 'GET') {
      return await getProjects(store, url, bots);
    }
    // PATCH /projects/:id
    if (seg.length === 2 && seg[0] === 'projects' && method === 'PATCH') {
      return await patchProject(store, req, seg[1], who, roster, bots);
    }
    // GET /projects/:id
    if (seg.length === 2 && seg[0] === 'projects' && method === 'GET') {
      return await getProject(store, seg[1], bots);
    }
    // DELETE /projects/:id
    if (seg.length === 2 && seg[0] === 'projects' && method === 'DELETE') {
      return await removeProject(store, req, seg[1], who);
    }
    // POST /projects/:id/updates
    if (seg.length === 3 && seg[0] === 'projects' && seg[2] === 'updates' && method === 'POST') {
      return await addUpdate(store, req, seg[1], who);
    }
    // PATCH /projects/:id/updates/:updateId
    if (seg.length === 4 && seg[0] === 'projects' && seg[2] === 'updates' && method === 'PATCH') {
      return await editUpdate(store, req, seg[1], seg[3], who);
    }
  } catch (e) {
    console.log(JSON.stringify({ at: new Date().toISOString(), endpoint: 'bot', error: String(e) }));
    return err(500, 'internal error');
  }

  return err(404, 'no such endpoint');
};

async function touchLastUsed(store: Store, token: TokenRecord): Promise<void> {
  const now = new Date().toISOString();
  const existing = (await store.getWithMetadata('tokens', { type: 'json' })) as { data: TokenRecord[] | null; etag?: string } | null;
  // Compare-and-swap or nothing. This used to fall back to an UNCONDITIONAL
  // write when the read carried no etag, which could put back a token list
  // read before a concurrent revoke — un-revoking the token. A missed
  // last-used stamp costs nothing; an undone revoke is a live credential.
  if (!existing?.etag) return;
  const next = touchTokenUsed(existing.data ?? [], token.id, now);
  if (!next) return; // revoked (or gone) since this request authenticated
  await store.setJSON('tokens', next, { onlyIfMatch: existing.etag });
}

// ---- GET /board -------------------------------------------------------------

type BotNames = ReadonlySet<string>;

/** The activity log + Updates thread, indexed ONCE for a whole response. */
function indexBoard(board: BoardBlob, bots: BotNames): ActivityIndex {
  return buildActivityIndex(board.activity as unknown as Activity[], (board.updates ?? []) as unknown as NoteLike[], bots);
}

async function getBoard(store: Store, url: URL, bots: BotNames): Promise<Response> {
  const section = url.searchParams.get('section');
  const status = url.searchParams.get('status');
  const coordinator = url.searchParams.get('coordinator');
  const reviewer = url.searchParams.get('reviewer');
  const redesign = url.searchParams.get('redesign');
  const preDesignStatus = url.searchParams.get('preDesignStatus');
  // `?humanIdleDays=N` — rows no person has touched for N+ whole days, plus
  // rows with no human touch on record at all (they are the idlest there are).
  const idleRaw = url.searchParams.get('humanIdleDays');
  const idleDays = idleRaw === null ? null : Number(idleRaw);
  if (idleDays !== null && (!/^\d+$/.test(idleRaw!.trim()) || !Number.isSafeInteger(idleDays))) {
    return err(400, 'humanIdleDays must be a whole number of days, 0 or more');
  }

  const board = await readBoard(store);
  const records = ((await store.get('records', { type: 'json' })) as Parameters<typeof linkFromRecords>[0] | null) ?? [];
  const labels = board.labels as unknown as Label[];
  const activity = indexBoard(board, bots);
  const now = new Date().toISOString();

  // Always computed from the WHOLE board (never the filtered rows below), so
  // a `?status=`/`?coordinator=` query never skews someone else's load number.
  const loads = coordinatorLoads(board.projects as unknown as Project[], labels);

  const rows = (board.projects as unknown as Project[])
    .filter((p) => !p.deletedAt && !p.archivedAt)
    .map((p) => serializeRow(p, labels, activity, linkFromRecords(records, p.id, p), now, loads.get((p.coordinator ?? '').trim())))
    .filter((r) => (section ? r.section === section : true))
    .filter((r) => (status ? (r.status ?? '').toLowerCase() === status.toLowerCase() : true))
    .filter((r) => (coordinator ? r.coordinator.toLowerCase() === coordinator.toLowerCase() : true))
    .filter((r) => (reviewer ? r.reviewer.toLowerCase() === reviewer.trim().toLowerCase() : true))
    .filter((r) => (redesign ? r.redesign === redesign.toLowerCase() : true))
    .filter((r) => (preDesignStatus ? (r.preDesignStatus ?? '').toLowerCase() === preDesignStatus.trim().toLowerCase() : true))
    .filter((r) =>
      idleDays === null ? true : r.lastHumanActivityAt === null || daysSince(r.lastHumanActivityAt, now) >= idleDays,
    );

  return jsonResponse(200, { projects: rows }, undefined);
}

// ---- GET /projects/:id and GET /projects?ids= -------------------------------

type Records = Parameters<typeof linkFromRecords>[0];

/**
 * The full per-project payload. ONE builder, shared by the single-project
 * route and the batch route below, so the two can never answer differently
 * for the same project — the batch endpoint exists purely to save round
 * trips, not to be a second, subtly different view.
 */
function projectPayload(
  p: Project,
  board: BoardBlob,
  records: Records,
  labels: Label[],
  activity: Activity[],
  index: ActivityIndex,
  loads: ReturnType<typeof coordinatorLoads>,
  now: string,
) {
  return {
    project: serializeRow(p, labels, index, linkFromRecords(records, p.id, p), now, loads.get((p.coordinator ?? '').trim())),
    // Full object, the per-project routes only — read-only, never part of any
    // PATCH surface (SOW Bot's own request; humans write this exclusively
    // through Compose).
    installFeedback: installFeedbackOf(records, p.id),
    // Full array, the per-project routes only — same "light row, full object
    // on request" rule as installFeedback above.
    redesignHistory: p.redesignHistory ?? [],
    // The five Salesforce note bodies, the per-project routes ONLY — same
    // rule again (2026-12-04). Five free-text fields on every row would
    // multiply `GET /board`, which the app itself polls every 10 seconds; the
    // light row carries `sfNotesAt` alone so a run can tell which rows still
    // need notes without fetching any of this. `sfNotesAt` is repeated here
    // so this payload is self-contained.
    sfNotes: p.sfNotes ?? null,
    sfNotesAt: p.sfNotesAt ?? null,
    updates: (board.updates ?? []).filter((u) => (u as { projectId?: string }).projectId === p.id),
    activity: activity.filter((a) => a.projectId === p.id),
  };
}

async function getProject(store: Store, id: string, bots: BotNames): Promise<Response> {
  const board = await readBoard(store);
  const p = (board.projects as unknown as Project[]).find((x) => x.id === id);
  // A `deletedAt` tombstone reads as GONE on every read route, not just the
  // write ones (2026-12-01). It used to be returned here, so an admin's
  // "Delete permanently" left the row fetchable through the API while being
  // hidden from every human in the app — the one place the two lanes
  // disagreed about whether a project exists. An ARCHIVED row is still
  // returned: it is filed, not gone, and the bot has to be able to read one
  // to decide whether to restore it.
  if (!p || p.deletedAt) return err(404, 'no such project');
  const records = ((await store.get('records', { type: 'json' })) as Records | null) ?? [];
  const labels = board.labels as unknown as Label[];
  const activity = board.activity as unknown as Activity[];
  const now = new Date().toISOString();
  const loads = coordinatorLoads(board.projects as unknown as Project[], labels);
  return jsonResponse(200, projectPayload(p, board, records, labels, activity, indexBoard(board, bots), loads, now), undefined);
}

// How many projects one batch read may ask for (SOW Bot's real figure is 61).
// A cap, not a page size: over it is a 400, never a silent truncation that
// reads as "those projects don't exist".
const MAX_BATCH_IDS = 100;

/**
 * GET /projects?ids=a,b,c (SOW Bot, 2026-12-01) — the same payload as
 * `GET /projects/:id`, for many projects, reading the board and records blobs
 * ONCE instead of once per project. That single read is the whole win; 61
 * sequential calls re-read a 1.2 MB board 61 times.
 *
 * Not a replacement for `GET /board`: that already returns every light row in
 * one call. Reach for this only when the per-project extras (updates,
 * activity, install feedback, redesign history) are actually needed.
 */
async function getProjects(store: Store, url: URL, bots: BotNames): Promise<Response> {
  const raw = url.searchParams.get('ids');
  if (!raw || !raw.trim()) return err(400, 'ids required — a comma-separated list of project ids');
  // De-duped, because asking for the same id twice should not bill twice or
  // return it twice.
  const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return err(400, 'ids required — a comma-separated list of project ids');
  if (ids.length > MAX_BATCH_IDS) {
    return err(400, `too many ids (${ids.length}) — the cap is ${MAX_BATCH_IDS} per call, split the request`);
  }

  const board = await readBoard(store);
  const records = ((await store.get('records', { type: 'json' })) as Records | null) ?? [];
  const labels = board.labels as unknown as Label[];
  const activity = board.activity as unknown as Activity[];
  const projects = board.projects as unknown as Project[];
  const now = new Date().toISOString();
  const loads = coordinatorLoads(projects, labels);
  const index = indexBoard(board, bots);

  const byId = new Map(projects.map((p) => [p.id, p]));
  const found: ReturnType<typeof projectPayload>[] = [];
  const notFound: string[] = [];
  // Caller order is preserved, so a client can zip the results back against
  // the list it sent without matching on id.
  for (const id of ids) {
    const p = byId.get(id);
    // Same rule as the single route above — a permanently-deleted project is
    // indistinguishable from one that never existed.
    if (!p || p.deletedAt) {
      notFound.push(id);
      continue;
    }
    found.push(projectPayload(p, board, records, labels, activity, index, loads, now));
  }
  // An unknown id is reported, never a 404 for the whole call — one dead id
  // out of 61 must not cost the other 60.
  return jsonResponse(200, { projects: found, notFound }, undefined);
}

// ---- GET /match-report ------------------------------------------------------

async function getMatchReport(store: Store): Promise<Response> {
  // Full scoring (Aboud 2026-11-23): which jurisdictions/utilities in the
  // Compose drafts match NO requirements board — the gaps where a job gets no
  // requirements at all. Server port of src/lib/requirementsExport.matchReport.
  const ahjs = ((await store.get('ahjs', { type: 'json' })) as AhjLike[] | null) ?? [];
  const records = ((await store.get('records', { type: 'json' })) as MatchRecord[] | null) ?? [];
  return jsonResponse(200, { report: matchReport(records, ahjs) }, undefined);
}

// ---- GET /changes -----------------------------------------------------------

async function getChanges(store: Store, url: URL): Promise<Response> {
  const board = await readBoard(store);
  const projectId = url.searchParams.get('projectId');
  const batchId = url.searchParams.get('batchId');
  const since = url.searchParams.get('since');
  // `runId` (item 7): every entry written under one `X-Bot-Run-Id`. Exact match.
  const runId = url.searchParams.get('runId');
  // `actor` and `action` added 2026-12-01 (SOW Bot): without them, finding
  // "every project I created since the run started" meant pulling the whole
  // capped 5,000-entry log and filtering client-side. `action` takes a
  // comma-separated list so one call can ask for several kinds at once.
  const actor = url.searchParams.get('actor');
  const actions = (url.searchParams.get('action') ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const changes = (board.activity as unknown as Activity[])
    .filter((a) => (projectId ? a.projectId === projectId : true))
    .filter((a) => (batchId ? a.batchId === batchId : true))
    .filter((a) => (since ? a.at >= since : true))
    .filter((a) => (runId ? a.runId === runId : true))
    // Case-insensitive exact match, same rule as `?status=`/`?coordinator=`
    // on GET /board — actors are display names ("SOW Bot - Aboud"), which
    // nobody wants to case-match by hand.
    .filter((a) => (actor ? (a.actor ?? '').toLowerCase() === actor.trim().toLowerCase() : true))
    .filter((a) => (actions.length ? actions.includes((a.action ?? '').toLowerCase()) : true));
  return jsonResponse(200, { changes }, undefined);
}

// ---- POST /projects ---------------------------------------------------------

async function createProject(store: Store, req: Request, who: BotIdentity, roster: RosterUser[], bots: BotNames): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body || typeof body.name !== 'string' || !body.name.trim()) return err(400, 'name required');

  /**
   * `dryRun: true` — validate, run the duplicate check, compute the row this
   * body WOULD create, write NOTHING (Aboud 2026-12-07). The exact precedent
   * from `PATCH /projects/:id` below, for the same reason SOW Bot asked for it
   * there ("I never test against production data") and because a rehearsal on
   * CREATE is the one that matters most: a bad PATCH can be reverted, whereas
   * a bad create leaves a row on the team's board — which is how November
   * ended with 321 stray archived rows.
   *
   * Same discipline as PATCH: the SAME code path, with only the four side
   * effects skipped (applyToBoard, recordIdempotency, sendWebhook, and the
   * Idempotency-Key consumption). A dry run that validates differently from
   * the real write is worse than no dry run at all.
   */
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return err(400, 'dryRun must be a boolean');
  }
  const dryRun = body.dryRun === true;

  // A dry run neither consumes nor records an Idempotency-Key — it did not
  // write, so the key must still be spendable on the real call afterwards.
  const idem = dryRun ? null : idemRequest(req, body);
  const prior = await idempotencyLookup(store, idem);
  if (prior.kind === 'reused') return idempotencyKeyReused();
  if (prior.kind === 'replay') return jsonResponse(200, { idempotent: true, batchId: prior.entry.batchId }, undefined);

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const projects = board.projects as unknown as Project[];
  const name = body.name.trim().replace(/\s+/g, ' ');

  // Keyed create: the row's id is derived from the key (see idemId), so a
  // racing copy of this same request lands on the same row. If that row is
  // already on the board, the key WAS spent — its entry just has not been
  // recorded yet (the race), or recording it failed — so this is a replay.
  const idemDay = new Date().toISOString().slice(0, 10);
  if (idem) {
    const madeId = idemId(idem, 'project', idemDay);
    if (projects.some((p) => p.id === madeId)) {
      return jsonResponse(200, { idempotent: true, batchId: idemId(idem, 'batch', idemDay) }, undefined);
    }
  }

  // sourceUrl (validated 2026-12-09) — https:// only, the same rule a timeline
  // event's url follows, because the board renders it as a link. Until now
  // this route stored whatever string it was sent. Validated BEFORE the
  // duplicate check, which reads it.
  let sourceUrl = '';
  if (body.sourceUrl !== undefined) {
    const parsed = parseSourceUrl(body.sourceUrl);
    if (!parsed.ok) return err(400, parsed.error);
    sourceUrl = parsed.url;
  }

  // sfAddress (item 8) — the address as Salesforce has it. Bot-owned; never
  // touches the Compose record's own address.
  let sfAddress = '';
  if (body.sfAddress !== undefined) {
    const parsed = parseSfAddress(body.sfAddress);
    if (!parsed.ok) return err(400, parsed.error);
    sfAddress = parsed.address;
  }

  if (body.force !== true) {
    // The site address is on the Compose record, not the board row — read only
    // if there is something to report, so a clean create costs no extra read.
    let dups = findSimilar(projects, name, undefined, { sourceUrl });
    if (dups.length) {
      const records = ((await store.get('records', { type: 'json' })) as Parameters<typeof linkFromRecords>[0] | null) ?? [];
      dups = dups.map((d) => ({ ...d, address: linkFromRecords(records, d.id, projects.find((p) => p.id === d.id)).address }));
      // `certain` = at least one live row came from the very same source link:
      // not a fuzzy guess, the same message parsed twice. `code` stays
      // `conflict` either way; `matchedOn` on each entry says which kind it is.
      const certain = dups.some((d) => d.matchedOn === 'sourceUrl');
      return jsonResponse(
        409,
        { error: certain ? 'duplicate — a project with this sourceUrl already exists' : 'possible duplicate', code: 'conflict', certain, duplicates: dups },
        undefined,
      );
    }
  }

  // coordinator: null means "skip auto-assign" (unassigned); a string sets it;
  // absent also means unassigned (the API never guesses, unlike the browser).
  // ROSTER-VALIDATED since 2026-12-09 (Aboud): a name nobody live answers to
  // is a 400, and the roster's own spelling is what gets stored.
  let coordinator = '';
  if (typeof body.coordinator === 'string') {
    const resolved = resolveRosterName(roster, body.coordinator);
    if (resolved === null) return err(400, unknownRosterName('coordinator', body.coordinator, roster));
    coordinator = resolved;
  } else if (body.coordinator !== undefined && body.coordinator !== null) {
    return err(400, 'coordinator must be a string (a roster display name), or null to leave it unassigned');
  }

  // svtPartner (Aboud 2026-12-07) — the SVT member paired on a pre-design row.
  // Same shape as `coordinator` (a roster display name, '' = nobody) but
  // ROSTER-VALIDATED; see resolveRosterName for why the two differ. `null`,
  // `''` and absent all mean unpaired, so a create never has to name anyone.
  let svtPartner = '';
  if (typeof body.svtPartner === 'string') {
    const resolved = resolveRosterName(roster, body.svtPartner);
    if (resolved === null) {
      return err(400, `unknown svtPartner "${body.svtPartner}" — it must be a live team member's display name: ${rosterNames(roster)}`);
    }
    svtPartner = resolved;
  } else if (body.svtPartner !== undefined && body.svtPartner !== null) {
    return err(400, 'svtPartner must be a string (a roster display name), or null to leave it unpaired');
  }

  // reviewer (2026-12-20) — who reviews the installation. The coordinator's
  // rule exactly: roster-validated against the same live roster the board's
  // Reviewer picker offers, stored in the roster's spelling; `null`, `''` and
  // absent all mean unassigned.
  let reviewer = '';
  if (typeof body.reviewer === 'string') {
    const resolved = resolveRosterName(roster, body.reviewer);
    if (resolved === null) return err(400, unknownRosterName('reviewer', body.reviewer, roster));
    reviewer = resolved;
  } else if (body.reviewer !== undefined && body.reviewer !== null) {
    return err(400, 'reviewer must be a string (a roster display name), or null to leave it unassigned');
  }

  // address (2026-12-20) — the card's main address, the one a Compose draft
  // started from this row shows as its Site address (src/lib/botAddress). A
  // new row has no Compose record yet, so there is nothing to protect and
  // `overwriteAddress` has nothing to do here; it is validated all the same,
  // so a body valid on PATCH is valid on create.
  const addressGiven = body.address !== undefined;
  let address = '';
  if (addressGiven) {
    const parsed = parseSfAddress(body.address, 'address');
    if (!parsed.ok) return err(400, parsed.error);
    address = parsed.address;
  }
  if (body.overwriteAddress !== undefined && typeof body.overwriteAddress !== 'boolean') {
    return err(400, 'overwriteAddress must be a boolean');
  }

  // flagReasons (Aboud 2026-12-07) — why this project needs pre-design
  // analysis at all, so the row can be created already flagged instead of
  // waiting for a second call. A closed list; see lib/botFlagReasons.
  let flagReasons: string[] = [];
  if (body.flagReasons !== undefined) {
    const parsed = parseFlagReasons(body.flagReasons);
    if (!parsed.ok) return err(400, parsed.error);
    flagReasons = parsed.reasons;
  }
  let statusId = defaultStatusId(labels);
  if (typeof body.status === 'string' && body.status.trim()) {
    const resolved = resolveLabelName(labels, 'status', body.status);
    if (!resolved) return err(400, `unknown status "${body.status}"`);
    statusId = resolved;
  }
  let preDesignStatusId: string | null = null;
  if (typeof body.preDesignStatus === 'string' && body.preDesignStatus.trim()) {
    const resolved = resolveLabelName(labels, 'predesign', body.preDesignStatus);
    if (!resolved) return err(400, `unknown pre-design status "${body.preDesignStatus}"`);
    preDesignStatusId = resolved;
  } else if (sectionOf(labels, statusId) === 'predesign') {
    preDesignStatusId = defaultPredesignId(labels); // mirror withPredesignDefault
  }

  // Phase (SOW Bot request, 2026-12-04) — by NAME, resolved like `status`.
  // Absent stays `null`, which is what this route has always written: there is
  // no default phase to mirror (unlike `status`, which has `isDefault`), and
  // no clearing to handle on a row that does not exist yet.
  let phaseId: string | null = null;
  if (typeof body.phase === 'string' && body.phase.trim()) {
    const resolved = resolveLabelName(labels, 'phase', body.phase);
    if (!resolved) return err(400, `unknown phase "${body.phase}"`);
    phaseId = resolved;
  }

  // Design completion date (SOW Bot, 2026-12-01). Strict `YYYY-MM-DD` — the
  // board stores nothing else in this field, and a loose value would poison
  // its date-range filter and its sort-as-text ordering.
  let designedDate: string | null = null;
  if (typeof body.designedDate === 'string' && body.designedDate.trim()) {
    if (!isIsoDate(body.designedDate.trim())) return err(400, 'designedDate must be a calendar date in YYYY-MM-DD form');
    designedDate = body.designedDate.trim();
  }

  // Salesforce notes (SOW Bot request, 2026-12-04). On CREATE there is no
  // existing text to protect, so every non-blank section is simply written —
  // the fill-only-empty rule only has anything to say on PATCH. Reported back
  // as `sfNotesFilled` so the bot's run log can show what actually landed
  // rather than what it sent.
  const sfNotesGiven = body.sfNotes !== undefined;
  let sfNotesFill: SfNotesFill = { merged: {}, filled: [], skipped: [] };
  if (sfNotesGiven) {
    const parsed = parseSfNotes(body.sfNotes);
    if (!parsed.ok) return err(400, parsed.error);
    // Through the same merge helper as PATCH, against an empty row — one
    // definition of "which sections got written", in canonical order.
    sfNotesFill = fillEmptySfNotes(undefined, parsed.notes);
  }

  // Structured AHJ (2026-12-09) — same strict validation as PATCH. `null` and
  // absent both mean "none" on a row that does not exist yet.
  let ahj: ProjectAhj | null = null;
  if (body.ahj !== undefined) {
    const parsed = parseAhj(body.ahj);
    if (!parsed.ok) return err(400, parsed.error);
    ahj = parsed.ahj;
  }

  const now = new Date().toISOString();
  const batchId = idem ? idemId(idem, 'batch', idemDay) : uuid();
  const project: Project = {
    id: idem ? idemId(idem, 'project', idemDay) : uuid(),
    name,
    coordinator,
    statusId,
    phaseId,
    preDesignStatusId,
    designedDate,
    rating: null,
    position: Date.parse(now),
    // Only when there is something to say, so the stored shape of a row
    // created without either field is byte-identical to every row created
    // before today — the same rule the note `headline`/`events` follow. A row
    // with no key and a row with `''`/`[]` read the same way anyway: both
    // serialize as `svtPartner: ''` and `flagReasons: []`.
    ...(reviewer ? { reviewer } : {}),
    ...(svtPartner ? { svtPartner } : {}),
    ...(flagReasons.length ? { flagReasons } : {}),
    ...(address ? { address } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(sfAddress ? { sfAddress } : {}),
    ...(typeof body.requestedBy === 'string' ? { requestedBy: body.requestedBy } : {}),
    // Only when at least one section survived the trim — an all-blank
    // `sfNotes` must not leave an `sfNotesAt` stamp claiming notes were
    // mirrored, which is what the Compose banner's "as of" line reads.
    ...(sfNotesFill.filled.length ? { sfNotes: sfNotesFill.merged, sfNotesAt: now } : {}),
    ...(ahj ? { ahj } : {}),
    createdAt: now,
    createdBy: who.displayName,
    updatedAt: now,
    updatedBy: who.displayName,
    schemaVersion: 1,
  };
  // The create entry logs the NAME only, unchanged by sfNotes support: a
  // creation is one event ("the bot added this row"), not a diff of every
  // field it was born with, and `botRemovable` reads this entry's shape.
  const activity: Activity = {
    id: idem ? idemId(idem, 'activity', idemDay) : uuid(),
    projectId: project.id,
    actor: who.displayName,
    action: 'create',
    changes: { name: { old: '—', new: name } },
    batchId,
    source: 'api',
    ...runTag(who),
    at: now,
  };

  // --- dryRun: everything above ran, nothing below runs -----------------------
  //
  // The row EXACTLY as the real 201 would have returned it, computed by the
  // same serializer from the same project object — including the fuzzy-
  // duplicate 409 and every 400 above, which is the whole point of rehearsing
  // a create. `batchId` is deliberately absent: nothing was written, so there
  // is no batch to revert, and handing back an id that `POST
  // /changes/:batchId/revert` would 404 on is worse than omitting it (same
  // choice the dryRun on PATCH makes). The `id` is a throwaway — the real
  // create mints its own.
  // `addressResult` only when `address` was in the body — the sfNotesFilled
  // convention. On a brand-new row it can only be `filled` or `unchanged`.
  const createAddressReport = addressGiven ? { addressResult: (address ? 'filled' : 'unchanged') as AddressResult } : {};
  if (dryRun) {
    const dryLoads = coordinatorLoads(projects, labels);
    const dryRow = serializeRow(
      project,
      labels,
      buildActivityIndex([activity], [], bots),
      linkFromRecords([], project.id, project),
      now,
      dryLoads.get((project.coordinator ?? '').trim()),
    );
    return jsonResponse(
      200,
      { dryRun: true, project: dryRow, ...(sfNotesGiven ? { sfNotesFilled: sfNotesFill.filled } : {}), ...createAddressReport },
      undefined,
    );
  }

  const merged = await applyToBoard(store, { projects: [project as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idem, { batchId }, Date.parse(now));
  const loads = coordinatorLoads(merged.projects as unknown as Project[], labels);
  const row = serializeRow(project, labels, buildActivityIndex([activity], [], bots), linkFromRecords([], project.id, project), now, loads.get((project.coordinator ?? '').trim()));
  await sendWebhook(store, 'project.created', row);
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'create', by: who.username, batchId: batchId.slice(0, 8) }));
  // `sfNotesFilled` only when `sfNotes` was in the body — absent means "you
  // did not ask", `[]` means "you asked and every section was blank". A
  // caller that always sees the key cannot tell those apart.
  return jsonResponse(201, { project: row, batchId, ...(sfNotesGiven ? { sfNotesFilled: sfNotesFill.filled } : {}), ...createAddressReport }, undefined);
}

// ---- PATCH /projects/:id ----------------------------------------------------

async function patchProject(store: Store, req: Request, id: string, who: BotIdentity, roster: RosterUser[], bots: BotNames): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body) return err(400, 'bad payload');

  /**
   * `dryRun: true` — validate and compute the whole result, write NOTHING
   * (SOW Bot request, 2026-12-04: "I never test against production data").
   * Before this, the only way to find out whether a PATCH body was accepted
   * was to send it at a real row on the live board and then clean up, which
   * is exactly the loop that created the 321 stray archived rows in November.
   *
   * It must be the SAME code path, not a parallel validator: a dry run that
   * validates differently from the real write is worse than no dry run at
   * all. So everything below runs normally and only the three side effects
   * (applyToBoard, recordIdempotency, sendWebhook) are skipped.
   */
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return err(400, 'dryRun must be a boolean');
  }
  const dryRun = body.dryRun === true;

  // A dry run neither consumes nor records an Idempotency-Key — it did not
  // write, so the key must still be spendable on the real call afterwards.
  const idem = dryRun ? null : idemRequest(req, body);
  const prior = await idempotencyLookup(store, idem);
  if (prior.kind === 'reused') return idempotencyKeyReused();
  if (prior.kind === 'replay') return jsonResponse(200, { idempotent: true, batchId: prior.entry.batchId }, undefined);

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const found = (board.projects as unknown as Project[]).find((p) => p.id === id);
  // Row-state lock, on the row as it is NOW (so a PATCH that moves a card INTO
  // Done is allowed; the next one is not). Before any body validation, and for
  // a dryRun too: "this row is closed" is the answer whatever the body says.
  const lock = rowWriteGuard(found, labels, 'field');
  if (!lock.ok) return rowRefusal(lock);
  const before = found as Project;

  const patch: Record<string, unknown> = {};
  if (typeof body.status === 'string') {
    const r = resolveLabelName(labels, 'status', body.status);
    if (!r) return err(400, `unknown status "${body.status}"`);
    patch.statusId = r;
  }
  if (typeof body.preDesignStatus === 'string') {
    const r = resolveLabelName(labels, 'predesign', body.preDesignStatus);
    if (!r) return err(400, `unknown pre-design status "${body.preDesignStatus}"`);
    patch.preDesignStatusId = r;
  }
  /**
   * Phase (SOW Bot request, 2026-12-04) — by NAME, like `status`, and in BOTH
   * directions: Design → Schedule and Schedule → Design.
   *
   * That is deliberately NOT the rule the import reconciler follows.
   * `src/lib/sfImport.ts` holds "Schedule beats Design, per row — a Design
   * paste only fills in a row that has no phase at all, so it can never pull a
   * scheduled job backwards" (Aboud, 2026-10-19). That rule exists because a
   * blunt REPORT PASTE is an argument from silence: one .xlsx of design rows
   * says nothing about the scheduled jobs it happens not to list, so demoting
   * them would be inferring a fact nobody stated. It is unchanged.
   *
   * This lane is the opposite shape. SOW Bot reads Salesforce's own per-row
   * Project Status each morning and patches ONE named project at a time, so
   * "this job went back to Design" is something it was explicitly told, not a
   * gap it guessed — and a real job does move backwards (a redesign, a failed
   * HCO). Both directions approved by Aboud, 2026-12-04.
   *
   * Sets `phaseId` and nothing else: no Pre-Design sub-status seeding (that is
   * keyed on `statusId` below), no redesign stamping, and no webhook —
   * `project.status_changed` stays statusId-only.
   */
  if (typeof body.phase === 'string') {
    const r = resolveLabelName(labels, 'phase', body.phase);
    if (!r) return err(400, `unknown phase "${body.phase}"`);
    patch.phaseId = r;
  }
  // `phase: null` CLEARS the phase (Aboud 2026-12-09, reversing the 2026-12-04
  // "no clearing" rule): the row goes back to "nobody has placed this yet".
  // Logged and revertable like any other field, and the row lock above applies.
  if (body.phase === null) patch.phaseId = null;
  else if (body.phase !== undefined && typeof body.phase !== 'string') {
    return err(400, 'phase must be "Design", "Schedule", or null to clear it');
  }
  // coordinator — ROSTER-VALIDATED since 2026-12-09 (Aboud), same rule as
  // svtPartner below: a live display name (any casing, stored in the roster's
  // spelling), `null`/`''` to unassign, anything else a 400.
  if (typeof body.coordinator === 'string') {
    const resolved = resolveRosterName(roster, body.coordinator);
    if (resolved === null) return err(400, unknownRosterName('coordinator', body.coordinator, roster));
    patch.coordinator = resolved;
  } else if (body.coordinator === null) {
    patch.coordinator = '';
  } else if (body.coordinator !== undefined) {
    return err(400, 'coordinator must be a string (a roster display name), or null to unassign');
  }
  // reviewer (2026-12-20) — the coordinator's rule exactly, and the board's
  // Reviewer picker's two moves: a live display name, or `null`/`''` to
  // unassign (the picker's "Unassigned"). Logged and revertable; the row lock
  // and the `reviewer` column permission apply like any other field.
  if (typeof body.reviewer === 'string') {
    const resolved = resolveRosterName(roster, body.reviewer);
    if (resolved === null) return err(400, unknownRosterName('reviewer', body.reviewer, roster));
    patch.reviewer = resolved;
  } else if (body.reviewer === null) {
    patch.reviewer = '';
  } else if (body.reviewer !== undefined) {
    return err(400, 'reviewer must be a string (a roster display name), or null to unassign');
  }
  /**
   * svtPartner (Aboud 2026-12-07) — pair or unpair the SVT member on a
   * pre-design row. `coordinator`'s clearing convention exactly: `null` (and
   * `''`) write the empty string, which is this app's real value for "nobody",
   * never `undefined` — the field is a people field, not an optional flag, and
   * the board reads it with `?? ''`.
   *
   * Unlike `coordinator` it is checked against the LIVE roster, because the
   * pairing is what grants the SVT side its edit on the row — see
   * resolveRosterName for the whole argument.
   */
  if (typeof body.svtPartner === 'string') {
    const resolved = resolveRosterName(roster, body.svtPartner);
    if (resolved === null) {
      return err(400, `unknown svtPartner "${body.svtPartner}" — it must be a live team member's display name: ${rosterNames(roster)}`);
    }
    patch.svtPartner = resolved;
  } else if (body.svtPartner === null) {
    patch.svtPartner = '';
  } else if (body.svtPartner !== undefined) {
    return err(400, 'svtPartner must be a string (a roster display name), or null to unpair');
  }
  /**
   * flagReasons (Aboud 2026-12-07) — why this project needs pre-design
   * analysis. A CLOSED list of six ids (lib/botFlagReasons), so an id nobody
   * agreed to is a 400 naming all six rather than a stored value that renders
   * as itself on somebody's board.
   *
   * `null` and `[]` both CLEAR, unlike `sfNotes`: there is no human prose to
   * lose, and a reason that stopped being true has to be removable. Stored as
   * `[]` rather than dropped, so the field a board edit writes and the field
   * this API writes have one shape.
   */
  if (body.flagReasons !== undefined) {
    const parsed = parseFlagReasons(body.flagReasons);
    if (!parsed.ok) return err(400, parsed.error);
    patch.flagReasons = parsed.reasons;
  }
  /**
   * sourceUrl (2026-12-09) — settable after the fact, so a row created by hand
   * or before the bot knew its source can be linked (and then recognised by
   * the create route's duplicate check). https:// only; `null` or `''` clears
   * it by DROPPING the key, exactly as the board's own panel input does.
   * Logged in `changes` and reversible like any other field. No columnPerms
   * entry: it is a panel field, not a board column, so nothing can restrict it.
   */
  if (body.sourceUrl !== undefined) {
    const parsed = parseSourceUrl(body.sourceUrl);
    if (!parsed.ok) return err(400, parsed.error);
    patch.sourceUrl = parsed.url || undefined;
  }
  // sfAddress (item 8) — same clearing convention as sourceUrl: `null`/`''`
  // drops the key. Logged, reversible, and (like sourceUrl) not a board
  // column, so no columnPerms rule can name it.
  if (body.sfAddress !== undefined) {
    const parsed = parseSfAddress(body.sfAddress);
    if (!parsed.ok) return err(400, parsed.error);
    patch.sfAddress = parsed.address || undefined;
  }
  // address (2026-12-20) — validated here, decided below once the Compose
  // records are read (planAddressWrite). Kept OUT of `patch` like sfNotes: the
  // logged `old` is the address the card SHOWED (possibly a person's Compose
  // value), not the row field's previous value.
  const addressGiven = body.address !== undefined;
  let addressValue = '';
  if (addressGiven) {
    const parsed = parseSfAddress(body.address, 'address');
    if (!parsed.ok) return err(400, parsed.error);
    addressValue = parsed.address;
  }
  if (body.overwriteAddress !== undefined && typeof body.overwriteAddress !== 'boolean') {
    return err(400, 'overwriteAddress must be a boolean');
  }
  if (body.overwriteAddress === true && !addressGiven) return err(400, 'overwriteAddress needs an address to write');
  if (typeof body.stars === 'number') {
    if (body.stars < 1 || body.stars > 5) return err(400, 'stars must be 1–5');
    patch.rating = body.stars;
  }
  if (body.stars === null) patch.rating = null;
  if (typeof body.designedDate === 'string') {
    if (!isIsoDate(body.designedDate.trim())) return err(400, 'designedDate must be a calendar date in YYYY-MM-DD form');
    patch.designedDate = body.designedDate.trim();
  }
  // null CLEARS it — and `null`, not `undefined`, because the board's own
  // type is `string | null` and its date picker writes null to clear.
  if (body.designedDate === null) patch.designedDate = null;
  if (typeof body.redesign === 'string') {
    if (body.redesign !== 'confirmed' && body.redesign !== 'possible') {
      return err(400, 'redesign must be "confirmed" or "possible"');
    }
    patch.redesign = body.redesign;
  }
  if (body.redesign === null) patch.redesign = undefined; // clears it — absent means "none"
  if (Array.isArray(body.redesignTypes)) {
    const bad = body.redesignTypes.find((t) => typeof t !== 'string' || !REDESIGN_TYPES.includes(t as never));
    if (bad !== undefined) return err(400, `unknown redesign type "${String(bad)}"`);
    patch.redesignTypes = [...new Set(body.redesignTypes as string[])];
  }
  if (body.redesignTypes === null) patch.redesignTypes = undefined;
  if (typeof body.redesignDriver === 'string') {
    if (!REDESIGN_DRIVERS.includes(body.redesignDriver as never)) {
      return err(400, `redesignDriver must be one of: ${REDESIGN_DRIVERS.join(', ')}`);
    }
    patch.redesignDriver = body.redesignDriver;
  }
  if (body.redesignDriver === null) patch.redesignDriver = undefined;
  if (typeof body.redesignNote === 'string') patch.redesignNote = body.redesignNote.trim();
  if (body.redesignNote === null) patch.redesignNote = undefined;
  if (typeof body.redesignSource === 'string') patch.redesignSource = body.redesignSource.trim();
  if (body.redesignSource === null) patch.redesignSource = undefined;
  if (typeof body.redesignWaitingOn === 'string') {
    if (!REDESIGN_WAITING_ON.includes(body.redesignWaitingOn as never)) {
      return err(400, `redesignWaitingOn must be one of: ${REDESIGN_WAITING_ON.join(', ')}`);
    }
    patch.redesignWaitingOn = body.redesignWaitingOn;
  }
  if (body.redesignWaitingOn === null) patch.redesignWaitingOn = undefined;
  if (typeof body.redesignHcoSigned === 'string') {
    if (!REDESIGN_HCO_SIGNED.includes(body.redesignHcoSigned as never)) {
      return err(400, `redesignHcoSigned must be one of: ${REDESIGN_HCO_SIGNED.join(', ')}`);
    }
    patch.redesignHcoSigned = body.redesignHcoSigned;
  }
  if (body.redesignHcoSigned === null) patch.redesignHcoSigned = undefined;
  // SOW Bot's own "saw conflicting info, did not overwrite" note — set
  // instead of the fields above, never validated against them; the chip
  // shows a warning icon rather than silently losing one side.
  if (typeof body.redesignConflict === 'string') patch.redesignConflict = body.redesignConflict.trim();
  if (body.redesignConflict === null) patch.redesignConflict = undefined;

  /**
   * ahj (2026-12-09) — the structured AHJ the Compose banner prefers over the
   * SOW Bot note's bullet. A new object REPLACES the stored one whole (no
   * key-by-key merge: a lookup that no longer knows the flood zone must be
   * able to say so by omitting it); `null` clears it by DROPPING the key,
   * like sourceUrl. No columnPerms entry, mirroring sfNotes: it is a Compose
   * banner, not a board column, so no rule could name it.
   */
  if (body.ahj !== undefined) {
    const parsed = parseAhj(body.ahj);
    if (!parsed.ok) return err(400, parsed.error);
    patch.ahj = parsed.ahj ?? undefined;
  }

  // Salesforce notes (SOW Bot request, 2026-12-04) — FILL-ONLY-EMPTY, per
  // section. Deliberately NOT routed through `patch`: it is an object, so
  // `changesFor`'s `before[key] === patch[key]` identity test would call every
  // write a change, and the "did this actually change anything" question is
  // per-section here, not per-field. There is no null-to-clear either — the
  // Salesforce .xlsx import stays the only writer allowed to overwrite or
  // clear notes.
  const sfNotesGiven = body.sfNotes !== undefined;
  let sfNotesFill: SfNotesFill | null = null;
  if (sfNotesGiven) {
    const parsed = parseSfNotes(body.sfNotes);
    if (!parsed.ok) return err(400, parsed.error);
    sfNotesFill = fillEmptySfNotes(before.sfNotes, parsed.notes);
  }

  // Offering notes COUNTS as asking for something, even when every section
  // ends up skipped — that case answers 200 with the skipped list below, not
  // a 400 that reads as "you sent me an empty body". `sfNotes: {}` (or five
  // blank strings) offers nothing at all, so it does not count.
  const sfNotesOffered = !!sfNotesFill && sfNotesFill.filled.length + sfNotesFill.skipped.length > 0;
  if (Object.keys(patch).length === 0 && !sfNotesOffered && !addressGiven) return err(400, 'nothing to change');

  // Permission check — members are scoped by columnPerms, admins pass.
  for (const field of Object.keys(patch)) {
    const col = FIELD_COLUMN[field];
    if (col && !canEdit(board, col, who.username, who.role === 'admin')) {
      return err(403, `the ${col} column is restricted`);
    }
  }

  // Entering Pre-Design seeds the sub-status default (mirror withPredesignDefault).
  if ('statusId' in patch && sectionOf(labels, patch.statusId as string) === 'predesign' && !before.preDesignStatusId) {
    patch.preDesignStatusId = defaultPredesignId(labels);
  }

  // Leaving the waiting statuses clears the wait (mirror of
  // src/lib/updates.withWaitingCleared, 2026-12-09): a status that does not
  // require a reason has nothing to be waiting on. Logged as `waitingOn` in
  // the same `update` entry; `waitingSince` rides along unlogged.
  if (
    'statusId' in patch &&
    (before.waitingOn || before.waitingSince) &&
    !labelRequiresReason(labels.find((l) => l.id === patch.statusId))
  ) {
    patch.waitingOn = undefined;
    patch.waitingSince = undefined;
  }

  const now = new Date().toISOString();
  const batchId = uuid();
  const changes = changesFor(before, patch, labels);

  // The Compose records — read once, for the address decision and the rows
  // this route answers with.
  const records = ((await store.get('records', { type: 'json' })) as Parameters<typeof linkFromRecords>[0] | null) ?? [];
  let addressPlan: AddressPlan | null = null;
  if (addressGiven) {
    const planned = planAddressWrite(before, records, addressValue, body.overwriteAddress === true, now);
    if (!planned.ok) return jsonResponse(409, { error: planned.error, code: planned.code }, undefined);
    addressPlan = planned;
    if (planned.change) changes.address = planned.change;
  }
  const addressReport = addressPlan ? { addressResult: addressPlan.result } : {};
  // The two report fields, present on every response ONLY when `sfNotes` was
  // in the body — absent means "you did not ask", `[]` means "you asked and
  // nothing qualified". Same reasoning as `sfNotesFilled` on create.
  const sfNotesReport = sfNotesFill
    ? { sfNotesFilled: sfNotesFill.filled, sfNotesSkipped: sfNotesFill.skipped }
    : {};
  // One logged change for the whole object, carrying the section-label
  // summaries on both sides — the exact pair the browser's xlsx import writes
  // (src/lib/board.activityForPatch), so the activity bell cannot tell the two
  // lanes apart. `sfNotesAt` rides along and is never its own event.
  if (sfNotesFill && sfNotesFill.filled.length) {
    changes.sfNotes = { old: sfNotesSummary(before.sfNotes), new: sfNotesSummary(sfNotesFill.merged) };
  }

  // Server-stamped, never client-supplied — same "don't trust the caller's
  // clock" rule as `updatedAt` itself. Kept OUT of `patch`/`changes` so the
  // /changes log shows only the real redesign fields, not a timestamp diff.
  const touchesRedesign = REDESIGN_FIELD_KEYS.some((k) => k in changes);
  let redesignExtra: { redesignUpdatedAt: string; redesignHistory: RedesignHistoryEntry[] } | Record<string, never> = {};
  if (touchesRedesign) {
    // Snapshot AFTER this patch lands — item 6's shape is value/note/source
    // only, not every new field, per the ask.
    const afterRedesign = 'redesign' in patch ? (patch.redesign as 'confirmed' | 'possible' | undefined) : before.redesign;
    const afterNote = 'redesignNote' in patch ? (patch.redesignNote as string | undefined) : before.redesignNote;
    const afterSource = 'redesignSource' in patch ? (patch.redesignSource as string | undefined) : before.redesignSource;
    const entry: RedesignHistoryEntry = {
      value: afterRedesign ?? null,
      note: afterNote ?? null,
      source: afterSource ?? null,
      at: now,
      by: who.displayName,
    };
    redesignExtra = {
      redesignUpdatedAt: now,
      redesignHistory: [...(before.redesignHistory ?? []), entry].slice(-REDESIGN_HISTORY_CAP),
    };
  }
  // Notes are stamped only when a section was actually FILLED — a call where
  // every section was skipped leaves both `sfNotes` and `sfNotesAt` exactly as
  // they were, so the Compose banner's "as of" date keeps telling the truth
  // about when the text in it arrived.
  const sfNotesExtra =
    sfNotesFill && sfNotesFill.filled.length ? { sfNotes: sfNotesFill.merged, sfNotesAt: now } : {};
  const after: Project = {
    ...before,
    ...patch,
    updatedAt: now,
    updatedBy: who.displayName,
    ...redesignExtra,
    ...sfNotesExtra,
    ...(addressPlan?.patch ?? {}),
  };
  const activity: Activity = { id: uuid(), projectId: id, actor: who.displayName, action: 'update', changes, batchId, source: 'api', ...runTag(who), at: now };

  const loads = coordinatorLoads(board.projects as unknown as Project[], labels);

  // --- dryRun: everything above ran, nothing below runs -----------------------
  //
  // Returned BEFORE the noop check, so a dry run always answers in the dryRun
  // shape: `wouldChange: {}` is the honest answer to "would this change
  // anything?", and a caller testing a body should not have to handle two
  // different response shapes depending on the row's current values.
  // `coordinatorLoad` on the projected row is the CURRENT board's number — a
  // dry run does not re-simulate everyone else's workload.
  if (dryRun) {
    const dryRow = serializeRow(
      after,
      labels,
      indexBoard(board, bots),
      linkFromRecords(records, id, after),
      now,
      loads.get((after.coordinator ?? '').trim()),
    );
    return jsonResponse(200, { dryRun: true, project: dryRow, wouldChange: changes, ...sfNotesReport, ...addressReport }, undefined);
  }

  if (Object.keys(changes).length === 0) {
    const noopRow = serializeRow(
      before,
      labels,
      indexBoard(board, bots),
      linkFromRecords(records, id, before),
      now,
      loads.get((before.coordinator ?? '').trim()),
    );
    return jsonResponse(200, { project: noopRow, batchId, noop: true, ...sfNotesReport, ...addressReport }, undefined);
  }

  const merged = await applyToBoard(store, { projects: [after as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idem, { batchId }, Date.parse(now));
  // Recomputed from the MERGED board — this row's own write can change a
  // coordinator's load, which the pre-write `loads` above (used by the dryRun
  // and noop paths, where nothing was written) cannot see.
  const mergedLoads = coordinatorLoads(merged.projects as unknown as Project[], labels);
  const row = serializeRow(after, labels, indexBoard(merged, bots), linkFromRecords(records, id, after), now, mergedLoads.get((after.coordinator ?? '').trim()));
  // Light, consistent shape — SAME as board.mts's human-edit path (SOW Bot,
  // 2026-11-30): {id, name, status} only, not the full row. SOW Bot fetches
  // full project details itself via GET /projects/:id if it decides to act;
  // the event's job is just "this one project's status changed," not a
  // full data dump.
  if ('statusId' in patch) {
    await sendWebhook(store, 'project.status_changed', {
      project: { id: after.id, name: after.name, status: row.status },
      from: labelName(labels, before.statusId),
      to: row.status,
      actor: who.displayName,
    });
  }
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'patch', id: id.slice(0, 8), by: who.username, batchId: batchId.slice(0, 8) }));
  return jsonResponse(200, { project: row, batchId, ...sfNotesReport, ...addressReport }, undefined);
}

// ---- DELETE /projects/:id ---------------------------------------------------
//
// The bot's sanctioned way to take back a project IT created (Aboud
// 2026-11-30) — the alternative was SOW Bot asking a human to clean up after
// every mis-parsed Slack message, which in practice means the row just sits
// there.
//
// It ARCHIVES. It does not write the `deletedAt` tombstone, and it must not:
// `deletedAt` is the admin "Delete permanently" state — hidden everywhere,
// wins merges, no route back. `archivedAt` is this app's reversible lifecycle
// state: the row stays on the board under "Show archived", the activity bell
// already renders `archive`/`restore` with no client change, a human can
// restore it by hand, and `POST /changes/:batchId/revert` below can undo it.
// That is what makes "log it so it can be reverted" true rather than
// aspirational.
//
// Narrow by design — see botRemovable in lib/botBoard for the full rule. A bot
// may not retract a row the team has started working on, so anything it did
// not create through this API, or that anyone else has touched since, is 403.
async function removeProject(store: Store, req: Request, id: string, who: BotIdentity): Promise<Response> {
  // DELETE carries no body, so the key is scoped to the method + path alone.
  const idem = idemRequest(req, null);
  const prior = await idempotencyLookup(store, idem);
  if (prior.kind === 'reused') return idempotencyKeyReused();
  if (prior.kind === 'replay') return jsonResponse(200, { idempotent: true, batchId: prior.entry.batchId }, undefined);

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const found = (board.projects as unknown as Project[]).find((p) => p.id === id);
  // A `deletedAt` tombstone reads as gone everywhere else in this app (and in
  // editUpdate above, for a deleted update) — so it reads as gone here too,
  // rather than as "already archived, nothing to do".
  //
  // Archived or Done → 409 `row_locked` (2026-12-09), checked BEFORE the
  // ownership rule below. That replaces the old "already archived by this bot
  // → 200 noop": a retry WITH the same Idempotency-Key is still answered from
  // the key above; a bare retry now gets 409 with `rowState: "archived"`,
  // which says the same thing ("it is already filed away") without making an
  // archived row writable through any route.
  const lock = rowWriteGuard(found, labels, 'field');
  if (!lock.ok) return rowRefusal(lock);
  const before = found as Project;

  const verdict = botRemovable(
    before,
    board.activity as unknown as Activity[],
    (board.updates ?? []) as unknown as UpdateLike[],
    who.displayName,
  );
  if (!verdict.ok) {
    // `code` stays the standard `forbidden` so existing error handling keeps
    // working; `reason` is the extra, equally stable discriminator for a
    // client that wants to tell "not mine" from "someone else touched it".
    return jsonResponse(403, { error: `cannot remove this project: ${verdict.detail}`, code: 'forbidden', reason: verdict.reason }, undefined);
  }

  const now = new Date().toISOString();
  const batchId = uuid();
  const after: Project = { ...before, archivedAt: now, updatedAt: now, updatedBy: who.displayName };
  // `archive` is its OWN action with no `changes` map — exactly how the
  // browser board logs a human archive (activityForPatch in src/lib/board.ts
  // skips archivedAt/deletedAt: "logged as their own actions"). So
  // reverseFromActivity, which only understands a `changes` diff, cannot
  // reverse it — revertBatch handles the lifecycle actions explicitly instead.
  const activity: Activity = { id: uuid(), projectId: id, actor: who.displayName, action: 'archive', batchId, source: 'api', ...runTag(who), at: now };

  const merged = await applyToBoard(store, { projects: [after as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idem, { batchId }, Date.parse(now));
  // Only ever after the write landed — a 403, a 404 or the noop path above
  // must not tell SOW Bot a row went away when it did not.
  await sendWebhook(store, 'project.archived', archivedPayload(after, labels, who.displayName, now));
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'archive', id: id.slice(0, 8), by: who.username, batchId: batchId.slice(0, 8) }));
  // Light shape on purpose: an archived row is no longer a `GET /board` row,
  // so returning a full serialized row would describe something the board
  // does not show.
  return jsonResponse(200, { project: { id: after.id, name: after.name }, archived: true, archivedAt: now, batchId }, undefined);
}

// ---- POST /projects/:id/updates ---------------------------------------------

async function addUpdate(store: Store, req: Request, id: string, who: BotIdentity): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body || typeof body.text !== 'string' || !body.text.trim()) return err(400, 'text required');

  // `headline` + `events[]` (Aboud 2026-12-04, timeline approval on the
  // _PROPOSAL mockup). Both OPTIONAL and both additive: a post without them
  // writes the exact same seven-key object this route has always written, and
  // the card renders the exact same parsed-from-text card it always has. See
  // lib/botEvents for the whole validation surface.
  //
  // `text` stays REQUIRED here. The timeline replaces the card's body, not the
  // post: the raw note still renders in the thread below with its Edit/Delete,
  // it is what "Copy note" copies, and it is what update search indexes. What
  // SOW Bot is asked to do instead is shorten it to a stub (see botdocs) —
  // not to stop sending one.
  let headline: string | null = null;
  if (body.headline !== undefined) {
    const parsed = parseSowBotHeadline(body.headline, false);
    if (!parsed.ok) return err(400, parsed.error);
    headline = parsed.headline;
  }
  let events: SowBotEvent[] = [];
  if (body.events !== undefined) {
    const parsed = parseSowBotEvents(body.events, 'events');
    if (!parsed.ok) return err(400, parsed.error);
    events = parsed.events;
  }
  /**
   * `upsert: true` (2026-12-09) — "my note on this project", not "another
   * note". If the token's own user already has a live note here, that note is
   * edited in place; only if there is none is one created. This is what stops
   * a daily bot run from stacking a new card on a project every morning (or
   * two cards, when it lost track of the id it wrote yesterday).
   *
   * `dryRun: true` — new on this route with the same meaning as everywhere
   * else: full validation and the note as it WOULD be, nothing written, no
   * Idempotency-Key consumed.
   */
  if (body.upsert !== undefined && typeof body.upsert !== 'boolean') return err(400, 'upsert must be a boolean');
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return err(400, 'dryRun must be a boolean');
  const upsert = body.upsert === true;
  const dryRun = body.dryRun === true;

  // `appendEvents` only means something when there may be a note to append
  // to, i.e. in upsert mode. On a plain create it stays a loud 400 rather than
  // a silently dropped key, which would read as "my events were stored".
  let appendIncoming: SowBotEvent[] | null = null;
  if (body.appendEvents !== undefined) {
    if (!upsert) {
      return err(400, 'appendEvents is for PATCH (or POST with upsert: true) — on a plain create, send the events list as "events"');
    }
    if (body.events !== undefined) {
      return err(400, 'send either events (a full replace) or appendEvents (an append), never both');
    }
    const parsed = parseSowBotEvents(body.appendEvents, 'appendEvents');
    if (!parsed.ok) return err(400, parsed.error);
    appendIncoming = parsed.events;
  }

  if (body.answers !== undefined && !upsert) {
    return err(400, 'answers is for PATCH or POST with upsert: true — an answer goes in your one note');
  }

  // Idempotency-Key (honoured here from 2026-12-09 — it used to be ignored, so
  // a retried post after a timeout left two copies of the same note). A replay
  // answers `200 {idempotent: true, update}` with the note the FIRST call
  // created, and is checked before the row lock: a retry of a post that did
  // land must say so even if the project was archived in between.
  const idem = dryRun ? null : idemRequest(req, body);
  const prior = await idempotencyLookup(store, idem, { notes: true });
  if (prior.kind === 'reused') return idempotencyKeyReused();

  const board = await readBoard(store);
  const idemDay = new Date().toISOString().slice(0, 10);
  // The note's id is derived from the key (see idemId): finding it on the
  // board means a racing copy of this request already wrote it.
  const replayId = prior.kind === 'replay' ? prior.entry.updateId : idem ? idemId(idem, 'update', idemDay) : undefined;
  if (replayId) {
    const original = ((board.updates ?? []) as unknown as ApiUpdate[]).find((u) => u.id === replayId);
    if (original || prior.kind === 'replay') {
      return jsonResponse(200, { idempotent: true, update: original ?? null }, undefined);
    }
  }

  // Notes stay OPEN on a Done row and are refused on an archived one; a
  // permanently-deleted row is a 404 (it used to accept notes nobody could see).
  const lock = rowWriteGuard(
    (board.projects as unknown as Project[]).find((p) => p.id === id),
    board.labels as unknown as Label[],
    'note',
  );
  if (!lock.ok) return rowRefusal(lock);
  const now = new Date().toISOString();
  const answers = await planAnswers(store, board, id, body.answers, who, now);
  if ('error' in answers) return err(answers.status ?? 400, answers.error);
  const answerReport = body.answers === undefined ? {} : { answeredIds: answers.answeredIds, skippedAnswers: answers.skippedAnswers };

  // --- upsert: edit my existing note instead of adding another ---------------
  if (upsert) {
    // "Mine" = live notes this token's user wrote on this project, newest
    // first. Deleted notes do not count (a deleted note is gone; the next
    // upsert starts a fresh one), and neither does anybody else's.
    const mine = ((board.updates ?? []) as unknown as ApiUpdate[])
      // Replies are not "my note": editing one would leave the real note stale.
      .filter((u) => u.projectId === id && !u.deleted && !u.parentId && u.by === who.displayName && (u.kind ?? 'note') === 'note')
      .sort((a, b) => b.at.localeCompare(a.at));
    if (mine.length) {
      const before = mine[0];
      // More than one already? Nothing is deleted or merged — the NEWEST is the
      // one kept current, and the rest are reported so the caller (or a human)
      // can decide what to do with them.
      const duplicatesReport = mine.length > 1 ? { duplicatesFound: mine.slice(1).map((u) => u.id) } : {};

      // Same per-field rules as PATCH: text replaced; headline and events only
      // when sent (an upsert that omits them leaves them alone).
      const after: ApiUpdate = { ...before, text: body.text.trim(), editedAt: now, editedBy: who.displayName, updatedAt: now };
      if (headline) after.headline = headline;
      let appendReport: { appendedIds: string[]; skippedIds: string[] } | Record<string, never> = {};
      if (body.events !== undefined) {
        if (events.length) after.events = events;
        else delete after.events;
      } else if (appendIncoming) {
        const appended = appendSowBotEvents(before.events, appendIncoming);
        if (!appended.ok) return err(400, appended.error);
        if (appended.events.length) after.events = appended.events;
        appendReport = { appendedIds: appended.appendedIds, skippedIds: appended.skippedIds };
      }

      const unchanged =
        after.text === before.text &&
        (after.headline ?? null) === (before.headline ?? null) &&
        sameSowBotEvents(after.events, before.events);
      if (dryRun) {
        return jsonResponse(
          200,
          { dryRun: true, result: unchanged ? 'unchanged' : 'updated', created: false, update: unchanged ? before : after, ...appendReport, ...duplicatesReport, ...answerReport },
          undefined,
        );
      }
      if (unchanged) {
        // The note needs no edit, but an answer may still need recording.
        if (answers.entries.length) {
          const logged = await applyToBoard(store, { activity: answers.entries as never[] });
          if (!logged) return err(503, 'conflict, retry');
        }
        // Recorded too: a retry with the same key must get the same answer.
        await recordIdempotency(store, idem, { updateId: before.id }, Date.parse(now));
        return jsonResponse(200, { result: 'unchanged', created: false, noop: !answers.entries.length, update: before, ...appendReport, ...duplicatesReport, ...answerReport }, undefined);
      }
      const editActivity: Activity = { id: uuid(), projectId: id, actor: who.displayName, action: 'update-edit', batchId: uuid(), source: 'api', ...runTag(who), at: now };
      const mergedEdit = await applyToBoard(store, { updates: [after as never], activity: [editActivity, ...answers.entries] as never[] });
      if (!mergedEdit) return err(503, 'conflict, retry');
      await recordIdempotency(store, idem, { updateId: after.id }, Date.parse(now));
      console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'update-upsert', id: id.slice(0, 8), by: who.username }));
      return jsonResponse(200, { result: 'updated', created: false, update: after, ...appendReport, ...duplicatesReport, ...answerReport }, undefined);
    }
    // No note of mine yet → fall through and create one. `appendEvents` on a
    // note that does not exist is simply its first events.
    if (appendIncoming) events = appendIncoming;
  }

  const update = {
    id: idem ? idemId(idem, 'update', idemDay) : uuid(),
    projectId: id,
    text: body.text.trim(),
    by: who.displayName,
    at: now,
    kind: 'note',
    updatedAt: now,
    // Only when there is something to store, so the stored shape of a note
    // with no timeline is byte-identical to every note written before today.
    ...(headline ? { headline } : {}),
    ...(events.length ? { events } : {}),
  };
  // `result`/`created` only in upsert mode, so a plain post answers exactly
  // the body it always has.
  const upsertReport = upsert ? { result: 'created', created: true } : {};
  if (dryRun) return jsonResponse(200, { dryRun: true, ...upsertReport, ...answerReport, update }, undefined);
  const activity: Activity = {
    id: idem ? idemId(idem, 'activity', idemDay) : uuid(),
    projectId: id,
    actor: who.displayName,
    action: 'update-post',
    batchId: idem ? idemId(idem, 'batch', idemDay) : uuid(),
    source: 'api',
    ...runTag(who),
    at: now,
  };
  const merged = await applyToBoard(store, { updates: [update as never], activity: [activity, ...answers.entries] as never[] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idem, { updateId: update.id }, Date.parse(now));
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'update', id: id.slice(0, 8), by: who.username }));
  return jsonResponse(201, { ...upsertReport, ...answerReport, update }, undefined);
}

// ---- @bot mentions (item 10) -------------------------------------------------

const ANSWERS_MAX = 20;

/**
 * The bot this token speaks for — the registry entry whose account owns the
 * token. A token whose user is no bot has no queue and answers nothing.
 */
async function callerBot(store: Store, who: BotIdentity) {
  const bots = await loadBots(store);
  return { bots, bot: botOfUser(who.username, bots) };
}

const NOT_A_BOT = 'this token is not linked to a bot — only a registered bot has an @mention queue';

/** `answers: [updateId]` on a note write: which of MY requests this note answers. */
async function planAnswers(
  store: Store,
  board: BoardBlob,
  projectId: string,
  raw: unknown,
  who: BotIdentity,
  now: string,
): Promise<{ error: string; status?: number } | { entries: Activity[]; answeredIds: string[]; skippedAnswers: string[] }> {
  const none = { entries: [], answeredIds: [], skippedAnswers: [] };
  if (raw === undefined) return none;
  if (!Array.isArray(raw) || raw.length > ANSWERS_MAX || raw.some((x) => typeof x !== 'string' || !x)) {
    return { error: `answers must be a list of at most ${ANSWERS_MAX} update ids` };
  }
  const { bots, bot } = await callerBot(store, who);
  if (!bot) return { error: NOT_A_BOT, status: 403 };
  const all = currentRequests(await loadRequests(store), board, bots);
  const mine = new Map(all.filter((r) => r.bot === bot.handle).map((r) => [r.updateId, r]));
  const entries: Activity[] = [];
  const answeredIds: string[] = [];
  const skippedAnswers: string[] = [];
  for (const updateId of new Set(raw as string[])) {
    const request = mine.get(updateId);
    if (!request && all.some((r) => r.updateId === updateId && r.projectId === projectId)) {
      return { error: `answers: ${updateId} is addressed to another bot, not @${bot.handle}`, status: 403 };
    }
    if (!request || request.projectId !== projectId) return { error: `answers: ${updateId} is not an @${bot.handle} request on this project` };
    // Already answered, or withdrawn by its author: nothing to record.
    if (request.status !== 'open') {
      skippedAnswers.push(updateId);
      continue;
    }
    answeredIds.push(updateId);
    entries.push(answerEntry(projectId, updateId, who, bot.handle, now));
  }
  return { entries, answeredIds, skippedAnswers };
}

function answerEntry(projectId: string, updateId: string, who: BotIdentity, handle: string, now: string): Activity {
  return { id: uuid(), projectId, updateId, bot: handle, actor: who.displayName, action: 'bot-answered', batchId: uuid(), source: 'api', ...runTag(who), at: now };
}

async function getMentions(store: Store, url: URL, who: BotIdentity): Promise<Response> {
  const status = url.searchParams.get('status') ?? 'open';
  if (!['open', 'answered', 'all'].includes(status)) return err(400, 'status must be open, answered or all');
  const since = url.searchParams.get('since');
  const { bots, bot } = await callerBot(store, who);
  if (!bot) return err(403, NOT_A_BOT);
  const board = await readBoard(store);
  const names = new Map((board.projects as unknown as Project[]).filter((p) => !p.deletedAt).map((p) => [p.id, p.name]));
  const texts = new Map(((board.updates ?? []) as unknown as ApiUpdate[]).map((u) => [u.id, u]));
  // Only MY queue: a request addressed to another bot is not visible here.
  const mentions = currentRequests(await loadRequests(store), board, bots)
    .filter((r) => r.bot === bot.handle)
    .filter((r) => (status === 'all' ? true : r.status === status))
    .filter((r) => (since ? r.at >= since : true))
    .filter((r) => names.has(r.projectId))
    .map((r) => {
      const u = texts.get(r.updateId);
      return { ...r, projectName: names.get(r.projectId), text: u && !u.deleted ? u.text : null };
    });
  return jsonResponse(200, { mentions }, undefined);
}

async function answerMention(store: Store, req: Request, updateId: string, who: BotIdentity): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (body?.dryRun !== undefined && typeof body.dryRun !== 'boolean') return err(400, 'dryRun must be a boolean');
  const { bots, bot } = await callerBot(store, who);
  if (!bot) return err(403, NOT_A_BOT);
  const board = await readBoard(store);
  const all = currentRequests(await loadRequests(store), board, bots).filter((r) => r.updateId === updateId);
  const request = all.find((r) => r.bot === bot.handle);
  if (!request && all.length) return err(403, `that request is addressed to another bot, not @${bot.handle}`);
  const project = (board.projects as unknown as Project[]).find((p) => p.id === request?.projectId);
  if (!request || !project || project.deletedAt) return err(404, `no such @${bot.handle} request`);
  if (request.status === 'answered') return jsonResponse(200, { result: 'already_answered', mention: request }, undefined);
  if (request.status === 'withdrawn') return err(409, 'that request was withdrawn by its author');
  const now = new Date().toISOString();
  const mention = { ...request, status: 'answered', answeredAt: now, answeredBy: who.displayName };
  if (body?.dryRun === true) return jsonResponse(200, { dryRun: true, result: 'answered', mention }, undefined);
  // No row lock: this writes a log entry only, so an archived card can be answered.
  const merged = await applyToBoard(store, { activity: [answerEntry(request.projectId, updateId, who, bot.handle, now) as never] });
  if (!merged) return err(503, 'conflict, retry');
  return jsonResponse(200, { result: 'answered', mention }, undefined);
}

// ---- PATCH /projects/:id/updates/:updateId -----------------------------------

interface ApiUpdate {
  id: string;
  projectId: string;
  text: string;
  by: string;
  at: string;
  kind: string;
  updatedAt: string;
  editedAt?: string;
  editedBy?: string;
  deleted?: { at: string; by: string };
  parentId?: string;
  /** The red line at the top of the timeline card (2026-12-04). */
  headline?: string;
  /** The timeline itself (2026-12-04). Absent on every note written before. */
  events?: SowBotEvent[];
}

/**
 * Edit the bot's own note. From 2026-12-04 this writes THREE things, any of
 * which may appear alone: `text`, `headline` and the `events` timeline.
 *
 * `text` therefore became OPTIONAL — the body must simply carry at least one
 * of the four keys. That is the whole reason this route changed shape: once
 * the timeline is the card, the common daily write is "one more event
 * happened", and forcing the bot to re-send a 2,000-character text body to
 * append one line meant the text and the events could drift apart on every
 * single call.
 *
 * Two write modes for events, mutually exclusive:
 *   • `events`       — replace wholesale. The correction path, and the only
 *                      way to prune a note that has hit the 50 cap.
 *   • `appendEvents` — append, deduped by id (see lib/botEvents). The daily
 *                      path, and retry-safe by construction.
 */
async function editUpdate(store: Store, req: Request, projectId: string, updateId: string, who: BotIdentity): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body) return err(400, 'bad payload');

  // `dryRun: true` — full validation and the update as it WOULD be, zero
  // writes. The exact precedent from PATCH /projects/:id, for the same reason
  // (SOW Bot, 2026-12-04: "I never test against production data"), and the
  // same discipline: everything below runs normally and only the two side
  // effects (applyToBoard, the activity entry) are skipped.
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return err(400, 'dryRun must be a boolean');
  const dryRun = body.dryRun === true;

  // text: optional from 2026-12-04, but an EMPTY text is still refused. Before
  // this, `{}` and `{text: ""}` were the same 400; now they are different
  // mistakes and get different messages, because "I meant to leave the text
  // alone" and "I meant to blank the note" need different corrections.
  if (body.text !== undefined && typeof body.text !== 'string') return err(400, 'text must be a string');
  if (typeof body.text === 'string' && !body.text.trim()) {
    return err(400, 'text cannot be empty — omit it to leave the text unchanged');
  }

  const wantsHeadline = body.headline !== undefined;
  const wantsEvents = body.events !== undefined;
  const wantsAppend = body.appendEvents !== undefined;
  // Checked before either is parsed: a body carrying both has no defensible
  // reading — "replace with these, and also append those" is two intentions.
  if (wantsEvents && wantsAppend) {
    return err(400, 'send either events (a full replace) or appendEvents (an append), never both');
  }
  if (body.text === undefined && !wantsHeadline && !wantsEvents && !wantsAppend && body.answers === undefined) {
    return err(400, 'nothing to change — send text, headline, events or appendEvents');
  }

  let headline: string | null = null;
  if (wantsHeadline) {
    const parsed = parseSowBotHeadline(body.headline, true);
    if (!parsed.ok) return err(400, parsed.error);
    headline = parsed.headline;
  }
  let replacement: SowBotEvent[] | null = null;
  if (wantsEvents) {
    const parsed = parseSowBotEvents(body.events, 'events');
    if (!parsed.ok) return err(400, parsed.error);
    replacement = parsed.events;
  }
  let incoming: SowBotEvent[] | null = null;
  if (wantsAppend) {
    const parsed = parseSowBotEvents(body.appendEvents, 'appendEvents');
    if (!parsed.ok) return err(400, parsed.error);
    incoming = parsed.events;
  }

  // Idempotency-Key (honoured here from 2026-12-09). Never consumed or recorded
  // by a dry run. A replay answers `200 {idempotent: true, update}` with the
  // note AS IT IS NOW, and — like every other route — comes before the row lock.
  const idem = dryRun ? null : idemRequest(req, body);
  const prior = await idempotencyLookup(store, idem, { notes: true });
  if (prior.kind === 'reused') return idempotencyKeyReused();

  const board = await readBoard(store);
  if (prior.kind === 'replay') {
    const original = ((board.updates ?? []) as unknown as ApiUpdate[]).find((u) => u.id === prior.entry.updateId);
    return jsonResponse(200, { idempotent: true, update: original ?? null }, undefined);
  }
  // The PROJECT's state first — same rule as posting a note: fine on Done,
  // 409 on archived, 404 once the project is permanently deleted (dryRun too).
  const lock = rowWriteGuard(
    (board.projects as unknown as Project[]).find((p) => p.id === projectId),
    board.labels as unknown as Label[],
    'note',
  );
  if (!lock.ok) return rowRefusal(lock);
  const updates = (board.updates ?? []) as unknown as ApiUpdate[];
  // A deleted update reads as gone, same as GET /projects/:id already treats
  // deleted/archived projects — there is nothing left here to edit.
  const before = updates.find((u) => u.id === updateId && u.projectId === projectId && !u.deleted);
  if (!before) return err(404, 'no such update');

  // The token's own user, and only that user — never an admin override. A
  // bot token has no "act as anyone" mode; it is one fixed identity.
  if (before.by !== who.displayName) return err(403, 'can only edit your own updates');

  const text = typeof body.text === 'string' ? body.text.trim() : before.text;

  let events: SowBotEvent[] | undefined = before.events;
  let appendReport: { appendedIds: string[]; skippedIds: string[] } | Record<string, never> = {};
  if (replacement) {
    events = replacement;
  } else if (incoming) {
    const appended = appendSowBotEvents(before.events, incoming);
    // Over the cap: nothing is written and the message says what to send
    // instead, because the bot cannot discover the prune path from a bare 400.
    if (!appended.ok) return err(400, appended.error);
    events = appended.events;
    appendReport = { appendedIds: appended.appendedIds, skippedIds: appended.skippedIds };
  }

  const now = new Date().toISOString();
  const after: ApiUpdate = { ...before, text, editedAt: now, editedBy: who.displayName, updatedAt: now };
  // `headline: null` clears it, and a cleared headline DROPS the key rather
  // than storing '' — a note that never had one and a note that lost one are
  // the same state to the card.
  if (wantsHeadline) {
    if (headline) after.headline = headline;
    else delete after.headline;
  }
  // Same for an empty events list: `events: []` is the clear, and it leaves
  // the row shaped exactly like a note that never carried a timeline, which is
  // what makes the old card path reachable again.
  if (events && events.length) after.events = events;
  else delete after.events;

  // Before the noop check, exactly as PATCH /projects/:id returns its dryRun
  // before its own: a caller testing a body should get ONE response shape,
  // whatever the row happens to hold already.
  const answers = await planAnswers(store, board, projectId, body.answers, who, now);
  if ('error' in answers) return err(answers.status ?? 400, answers.error);
  const answerReport = body.answers === undefined ? {} : { answeredIds: answers.answeredIds, skippedAnswers: answers.skippedAnswers };

  if (dryRun) return jsonResponse(200, { dryRun: true, update: after, ...appendReport, ...answerReport }, undefined);

  // Nothing actually moved — the retried append lands here, which is what
  // makes a repeat call cost no activity entry and no `editedAt` bump.
  const unchanged =
    text === before.text &&
    (after.headline ?? null) === (before.headline ?? null) &&
    sameSowBotEvents(after.events, before.events);
  if (unchanged) {
    if (!answers.entries.length) {
      return jsonResponse(200, { update: before, noop: true, ...appendReport, ...answerReport }, undefined);
    }
    // Only the answer to record: the note itself is left as it was.
    const logged = await applyToBoard(store, { activity: answers.entries as never[] });
    if (!logged) return err(503, 'conflict, retry');
    await recordIdempotency(store, idem, { updateId }, Date.parse(now));
    return jsonResponse(200, { update: before, ...appendReport, ...answerReport }, undefined);
  }

  const activity: Activity = {
    id: uuid(),
    projectId,
    actor: who.displayName,
    action: 'update-edit',
    batchId: uuid(),
    source: 'api',
    ...runTag(who),
    at: now,
  };

  const merged = await applyToBoard(store, { updates: [after as never], activity: [activity, ...answers.entries] as never[] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idem, { updateId }, Date.parse(now));
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'update-edit', id: updateId.slice(0, 8), by: who.username }));
  return jsonResponse(200, { update: after, ...appendReport, ...answerReport }, undefined);
}

// ---- POST /changes/:batchId/revert ------------------------------------------

// What this route can reverse. `update` is the original (field diffs, via
// reverseFromActivity). The three LIFECYCLE actions joined on 2026-11-30 so a
// bot can undo its own `create` — "reverting a create archives the project",
// per the ask — and then undo that archive again.
//
// Still deliberately absent: `update-post` / `update-edit` / `update-delete`.
// Those are thread posts, not board state; the bot already has
// `PATCH /projects/:id/updates/:updateId` for its own notes.
const REVERSIBLE_ACTIONS = new Set(['update', 'create', 'archive', 'restore']);

/** What reverting a lifecycle entry turns into. */
const LIFECYCLE_INVERSE: Record<string, 'archive' | 'restore'> = {
  create: 'archive', // reverting "the bot added this row" = filing it away
  archive: 'restore',
  restore: 'archive',
};

/** Refused outright, as opposed to `conflicts` (= skipped because it moved on). */
interface BlockedRevert {
  projectId: string;
  action: string;
  reason: string;
  detail: string;
}

async function revertBatch(store: Store, batchId: string, who: BotIdentity): Promise<Response> {
  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const projects = board.projects as unknown as Project[];
  const activity = board.activity as unknown as Activity[];
  const updates = (board.updates ?? []) as unknown as UpdateLike[];
  const entries = activity.filter((a) => a.batchId === batchId && REVERSIBLE_ACTIONS.has(a.action ?? ''));
  if (entries.length === 0) return err(404, 'no reversible changes for that batch');

  const now = new Date().toISOString();
  const newBatch = uuid();
  const changedProjects: Project[] = [];
  const newActivity: Activity[] = [];
  const reverted: string[] = [];
  const conflicts: { projectId: string; fields: string[] }[] = [];
  // Fields whose logged change CANNOT be turned back into a value, as opposed
  // to `conflicts` (= it moved on) and `blocked` (= refused). Surfaced from
  // 2026-12-04: reverseFromActivity has always computed it, revertBatch always
  // threw it away, and `sfNotes` made that silence load-bearing — its log
  // entry is a list of section names, not the five note bodies, so a revert
  // leaves it alone and the caller has to be told so rather than inferring it
  // from an empty `reverted`.
  const skipped: { projectId: string; fields: string[] }[] = [];
  const blocked: BlockedRevert[] = [];
  const archived: Project[] = [];

  for (const entry of entries) {
    const p = projects.find((x) => x.id === entry.projectId);
    // A permanently-deleted row is gone everywhere else; un-archiving or
    // re-archiving it here would be writing to a tombstone.
    if (!p || p.deletedAt) continue;

    // --- lifecycle entries (create / archive / restore) ---
    if (entry.action !== 'update') {
      // Scoped to THIS token's own API actions, unlike the `update` path
      // below, which has always reversed anyone's logged field change.
      // Widening that to lifecycle would hand the bot the power to un-archive
      // rows a human deliberately filed away, or re-archive rows a human
      // deliberately brought back — a new and much louder capability than
      // "undo a value". Not granted.
      if (entry.actor !== who.displayName || entry.source !== 'api') {
        blocked.push({
          projectId: p.id,
          action: entry.action ?? '',
          reason: 'not_own_action',
          detail: `${entry.actor ?? 'someone else'} did that outside this API — only the actor can revert it`,
        });
        continue;
      }
      // Reverting a `create` is the same destructive act as
      // `DELETE /projects/:id`, so it answers to the SAME eligibility rule.
      // Without this, the 403 on that route is bypassable by anyone holding a
      // token: just revert the create batch instead.
      if (entry.action === 'create') {
        const verdict = botRemovable(p, activity, updates, who.displayName);
        if (!verdict.ok) {
          blocked.push({ projectId: p.id, action: 'create', reason: verdict.reason, detail: verdict.detail });
          continue;
        }
      }
      const target = LIFECYCLE_INVERSE[entry.action ?? ''];
      const alreadyThere = target === 'archive' ? !!p.archivedAt : !p.archivedAt;
      if (alreadyThere) {
        // Same contract as a field that changed since: skipped, reported,
        // never clobbered. `archivedAt` IS the field that moved on.
        conflicts.push({ projectId: p.id, fields: ['archivedAt'] });
        continue;
      }
      // Row lock (2026-12-09). Re-archiving (reverting a `create` or a
      // `restore`) is the DELETE route by another name, so a Done row refuses
      // it exactly as DELETE does. The one lifecycle move the lock does NOT
      // stop is `restore` — undoing the bot's OWN archive. That is not a write
      // to an archived row, it is the way back out of one, and without it a
      // mistaken DELETE could never be reverted.
      if (target === 'archive') {
        const lock = rowWriteGuard(p, labels, 'field');
        if (!lock.ok && lock.status === 409) {
          blocked.push({ projectId: p.id, action: entry.action ?? '', reason: lock.code, detail: lock.error });
          continue;
        }
      }
      const after: Project =
        target === 'archive'
          ? { ...p, archivedAt: now, updatedAt: now, updatedBy: who.displayName }
          : { ...p, archivedAt: undefined, updatedAt: now, updatedBy: who.displayName };
      changedProjects.push(after);
      // No `changes` map — the lifecycle actions are their own event, exactly
      // as the browser board logs them (see removeProject above).
      newActivity.push({ id: uuid(), projectId: p.id, actor: who.displayName, action: target, batchId: newBatch, source: 'api', ...runTag(who), at: now });
      reverted.push(p.id);
      // Reverting a create archives the row, which is the same disappearance
      // as DELETE /projects/:id — so it emits the same event. Queued, not
      // sent: nothing is announced until applyToBoard below actually lands.
      if (target === 'archive') archived.push(after);
      continue;
    }

    // --- field diffs ---
    // Row lock: an archived or Done row's fields are closed to a revert exactly
    // as they are to a PATCH — including the revert of the very change that
    // moved the card INTO Done. Reported per row in `blocked`, so the rest of
    // a multi-row batch still reverts.
    const lock = rowWriteGuard(p, labels, 'field');
    if (!lock.ok && lock.status === 409) {
      blocked.push({ projectId: p.id, action: 'update', reason: lock.code, detail: lock.error });
      continue;
    }
    const { patch, conflicts: c, skipped: s } = reverseFromActivity(entry, p, labels);
    if (c.length) conflicts.push({ projectId: p.id, fields: c });
    if (s.length) skipped.push({ projectId: p.id, fields: s });
    if (Object.keys(patch).length === 0) continue;
    const after: Project = { ...p, ...patch, updatedAt: now, updatedBy: who.displayName };
    const changes = changesFor(p, patch, labels);
    changedProjects.push(after);
    newActivity.push({ id: uuid(), projectId: p.id, actor: who.displayName, action: 'update', changes, batchId: newBatch, source: 'api', ...runTag(who), at: now });
    reverted.push(p.id);
  }

  if (changedProjects.length === 0) {
    const note = blocked.length
      ? 'nothing reverted — see `blocked`'
      : skipped.length
        ? 'nothing reverted — see `skipped`, those fields cannot be reversed from the log'
        : 'nothing reverted — every field changed since';
    return jsonResponse(200, { batchId: newBatch, reverted: [], conflicts, skipped, blocked, note }, undefined);
  }
  const merged = await applyToBoard(store, { projects: changedProjects as never[], activity: newActivity as never[] });
  if (!merged) return err(503, 'conflict, retry');
  for (const p of archived) {
    await sendWebhook(store, 'project.archived', archivedPayload(p, labels, who.displayName, now));
  }
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'revert', of: batchId.slice(0, 8), into: newBatch.slice(0, 8), by: who.username }));
  return jsonResponse(200, { batchId: newBatch, reverted, conflicts, skipped, blocked }, undefined);
}

// ---- POST /changes/runs/:runId/revert ---------------------------------------

/** How many of a run's entries one call will reverse. Over it is a 422, never
 *  a partial revert — half a run undone is harder to reason about than none. */
const RUN_REVERT_MAX = 200;
/** `project.archived` sends per call; the rest are counted, not sent. */
const RUN_REVERT_WEBHOOK_MAX = 20;
const RUN_TOO_LARGE = 'run_too_large';

/**
 * Undo everything ONE run wrote (item 7). Differs from revertBatch in four
 * deliberate ways:
 *
 *  - OWN entries only, fields included: an entry counts only when its actor
 *    is the calling token's user and it came through this API. Somebody
 *    else's entries under the same run id are counted and left alone.
 *  - Newest first, onto a WORKING COPY: a run usually touches one row several
 *    times (create, then patch, then patch). Each entry is reversed against
 *    the row as the previous reversals left it, so the chain unwinds cleanly
 *    instead of every older entry reading as "changed since".
 *  - ONE board write, and one activity entry per row for the NET change (plus
 *    one archive/restore entry when the row's filed state flipped).
 *  - Capped (RUN_REVERT_MAX) and rehearsable (`dryRun: true`).
 *
 * The row lock is the same one revertBatch applies, checked against the
 * working copy — so undoing the run's own DELETE (a restore) first re-opens
 * the row for the run's older field changes, while a row a human has since
 * archived, or that sits in Done, is reported in `blocked` as `row_locked`.
 */
async function revertRun(store: Store, req: Request, runId: string, who: BotIdentity): Promise<Response> {
  if (!RUN_ID.test(runId)) return err(400, RUN_ID_RULE('runId'));
  // The entries this call writes are stamped with the CALL's run id. Sending
  // the run being reverted would file the undo under the run it undoes, and a
  // second revert of that run would then undo the undo.
  if (who.runId === runId) {
    return err(400, 'X-Bot-Run-Id on this call must not be the run being reverted — send a different run id, or none');
  }
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (body && body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return err(400, 'dryRun must be a boolean');
  const dryRun = !!body && body.dryRun === true;

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const projects = board.projects as unknown as Project[];
  const activity = board.activity as unknown as Activity[];
  const updates = (board.updates ?? []) as unknown as UpdateLike[];

  const inRun = activity.filter((a) => a.runId === runId && REVERSIBLE_ACTIONS.has(a.action ?? ''));
  const own = inRun.filter((a) => a.actor === who.displayName && a.source === 'api');
  const ignoredOtherActors = inRun.length - own.length;
  if (own.length === 0) return err(404, 'no reversible changes by this token for that run');
  if (own.length > RUN_REVERT_MAX) {
    return err(
      422,
      `run has ${own.length} reversible entries — the cap is ${RUN_REVERT_MAX} per call; revert it batch by batch with POST /changes/:batchId/revert`,
      RUN_TOO_LARGE,
    );
  }
  // Newest first; entries stamped in the same millisecond unwind in reverse log order.
  const ordered = own
    .map((entry, i) => ({ entry, i }))
    .sort((a, b) => (a.entry.at < b.entry.at ? 1 : a.entry.at > b.entry.at ? -1 : b.i - a.i))
    .map((x) => x.entry);

  const now = new Date().toISOString();
  const original = new Map(projects.map((p) => [p.id, p]));
  const working = new Map<string, Project>();
  const netPatch = new Map<string, Record<string, unknown>>();
  const fieldSets = (m: Map<string, Set<string>>, id: string, fields: string[]) => {
    const set = m.get(id) ?? new Set<string>();
    for (const f of fields) set.add(f);
    m.set(id, set);
  };
  const conflictSets = new Map<string, Set<string>>();
  const skippedSets = new Map<string, Set<string>>();
  const blocked: BlockedRevert[] = [];
  const block = (b: BlockedRevert) => {
    if (!blocked.some((x) => x.projectId === b.projectId && x.action === b.action && x.reason === b.reason)) blocked.push(b);
  };

  for (const entry of ordered) {
    const p = working.get(entry.projectId) ?? original.get(entry.projectId);
    if (!p || p.deletedAt) continue;

    if (entry.action !== 'update') {
      if (entry.action === 'create') {
        const verdict = botRemovable(p, activity, updates, who.displayName);
        if (!verdict.ok) {
          block({ projectId: p.id, action: 'create', reason: verdict.reason, detail: verdict.detail });
          continue;
        }
      }
      const target = LIFECYCLE_INVERSE[entry.action ?? ''];
      const alreadyThere = target === 'archive' ? !!p.archivedAt : !p.archivedAt;
      if (alreadyThere) {
        fieldSets(conflictSets, p.id, ['archivedAt']);
        continue;
      }
      if (target === 'archive') {
        const lock = rowWriteGuard(p, labels, 'field');
        if (!lock.ok && lock.status === 409) {
          block({ projectId: p.id, action: entry.action ?? '', reason: lock.code, detail: lock.error });
          continue;
        }
      }
      working.set(p.id, { ...p, archivedAt: target === 'archive' ? now : undefined });
      continue;
    }

    const lock = rowWriteGuard(p, labels, 'field');
    if (!lock.ok && lock.status === 409) {
      block({ projectId: p.id, action: 'update', reason: lock.code, detail: lock.error });
      continue;
    }
    const { patch, conflicts: c, skipped: s } = reverseFromActivity(entry, p, labels);
    if (c.length) fieldSets(conflictSets, p.id, c);
    if (s.length) fieldSets(skippedSets, p.id, s);
    if (Object.keys(patch).length === 0) continue;
    working.set(p.id, { ...p, ...patch });
    netPatch.set(p.id, { ...(netPatch.get(p.id) ?? {}), ...patch });
  }

  const newBatch = uuid();
  const changedProjects: Project[] = [];
  const newActivity: Activity[] = [];
  const reverted: string[] = [];
  const archived: Project[] = [];
  for (const [id, w] of working) {
    const before = original.get(id)!;
    const changes = changesFor(before, netPatch.get(id) ?? {}, labels);
    const filed = !!before.archivedAt !== !!w.archivedAt ? (w.archivedAt ? 'archive' : 'restore') : null;
    if (Object.keys(changes).length === 0 && !filed) continue;
    const after: Project = { ...w, updatedAt: now, updatedBy: who.displayName };
    changedProjects.push(after);
    const base = { projectId: id, actor: who.displayName, batchId: newBatch, source: 'api', ...runTag(who), at: now };
    if (Object.keys(changes).length) newActivity.push({ ...base, id: uuid(), action: 'update', changes });
    if (filed) newActivity.push({ ...base, id: uuid(), action: filed });
    if (filed === 'archive') archived.push(after);
    reverted.push(id);
  }

  const listed = (m: Map<string, Set<string>>) => [...m].map(([projectId, fields]) => ({ projectId, fields: [...fields] }));
  const report = {
    runId,
    reverted,
    conflicts: listed(conflictSets),
    skipped: listed(skippedSets),
    blocked,
    entries: { considered: own.length, ignoredOtherActors },
  };

  if (dryRun) return jsonResponse(200, { dryRun: true, ...report }, undefined);
  if (changedProjects.length === 0) {
    const note = blocked.length
      ? 'nothing reverted — see `blocked`'
      : skippedSets.size
        ? 'nothing reverted — see `skipped`, those fields cannot be reversed from the log'
        : 'nothing reverted — every field changed since';
    return jsonResponse(200, { batchId: newBatch, ...report, note }, undefined);
  }
  const merged = await applyToBoard(store, { projects: changedProjects as never[], activity: newActivity as never[] });
  if (!merged) return err(503, 'conflict, retry');
  const toSend = archived.slice(0, RUN_REVERT_WEBHOOK_MAX);
  for (const p of toSend) {
    await sendWebhook(store, 'project.archived', archivedPayload(p, labels, who.displayName, now));
  }
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'revert-run', entries: own.length, into: newBatch.slice(0, 8), by: who.username }));
  return jsonResponse(
    200,
    { batchId: newBatch, ...report, webhooks: { sent: toSend.length, suppressed: archived.length - toSend.length } },
    undefined,
  );
}
