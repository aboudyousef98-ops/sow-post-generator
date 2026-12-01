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

import { jsonResponse, readJsonBody } from './lib/guard';
import { type BoardBlob, mergeBoard } from './lib/boardMerge';
import { getSowpostStore, getSowpostStoreStrong } from './lib/store';
import { authenticate, parseBearer, type BotIdentity, type TokenRecord } from './lib/botAuth';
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
  type UpdateLike,
  botRemovable,
  coordinatorLoads,
  findSimilar,
  installFeedbackOf,
  isIsoDate,
  labelName,
  linkFromRecords,
  resolveLabelName,
  reverseFromActivity,
  sectionOf,
  serializeRow,
} from './lib/botBoard';
import { type AhjLike, type RecordLike as MatchRecord, matchReport } from './lib/botMatch';

type Store = ReturnType<typeof getSowpostStore>;

const uuid = () => crypto.randomUUID();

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
  500: 'internal_error',
  503: 'unavailable',
};
const err = (status: number, error: string, code?: string) =>
  jsonResponse(status, { error, code: code ?? STATUS_CODE[status] ?? 'error' });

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
    if (res.modified || (existing && !existing.etag)) return merged;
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
const FIELD_COLUMN: Record<string, string> = {
  statusId: 'status',
  preDesignStatusId: 'predesignStatus',
  coordinator: 'coordinator',
  designedDate: 'designedDate',
  rating: 'rating',
};
// `redesign`/`redesignNote`/`redesignSource` (Aboud 2026-11-29) have no entry
// here either, but for the opposite reason to `installFeedback` below: there
// is no board UI column for them to restrict in the first place — the field
// is bot-written only, with no human editor to scope against.
// `installFeedback` is deliberately NOT a board-project field and has no
// entry here, no PATCH route, and no body handling anywhere in this file
// (2026-11-27, SOW Bot's own request: block the bot specifically, not just
// rely on columnPerms). It lives on the Compose record, is read-only via
// `GET /board` (outcome only) and `GET /projects/:id` (full object), and is
// written exclusively through Compose's own browser-lane save path, which
// this bearer-token API has no access to at all. Do not add a write path
// for it here without revisiting that decision explicitly.

// ---- idempotency (retry-safe writes) ----------------------------------------

interface IdemEntry {
  key: string;
  batchId: string;
  at: string;
}
const IDEM_TTL_MS = 24 * 60 * 60 * 1000;

async function idempotentBatch(store: Store, key: string | null): Promise<string | null> {
  if (!key) return null;
  const list = ((await store.get('idempotency', { type: 'json' })) as IdemEntry[] | null) ?? [];
  const hit = list.find((e) => e.key === key);
  return hit?.batchId ?? null;
}

async function recordIdempotency(store: Store, key: string | null, batchId: string, nowMs: number): Promise<void> {
  if (!key) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('idempotency', { type: 'json' })) as
      | { data: IdemEntry[] | null; etag?: string }
      | null;
    const kept = (existing?.data ?? []).filter((e) => nowMs - Date.parse(e.at) < IDEM_TTL_MS && e.key !== key);
    const next = [...kept, { key, batchId, at: new Date(nowMs).toISOString() }];
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('idempotency', next, cond);
    if (res.modified || (existing && !existing.etag)) return;
  }
}

// ---- display helpers --------------------------------------------------------

function displayValue(key: string, value: unknown, labels: Label[]): string {
  if (key === 'redesignTypes') return Array.isArray(value) && value.length ? value.join(', ') : '—';
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'statusId' || key === 'phaseId' || key === 'preDesignStatusId') return labelName(labels, value as string) ?? '—';
  if (key === 'rating') return `${value} star${value === 1 ? '' : 's'}`;
  return String(value);
}

function changesFor(before: Project, patch: Record<string, unknown>, labels: Label[]): Record<string, { old: string; new: string }> {
  const changes: Record<string, { old: string; new: string }> = {};
  for (const key of Object.keys(patch)) {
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
    store.get('users', { type: 'json' }) as Promise<{ username: string; displayName?: string; role?: string; deletedAt?: string }[] | null>,
  ]);
  const who = authenticate(parseBearer(req.headers.get('authorization')), tokens ?? [], users ?? []);
  if (!who) return err(401, 'invalid or revoked token');

  // Best-effort lastUsedAt touch — never blocks or fails the request.
  void touchLastUsed(store, who.token).catch(() => {});

  const url = new URL(req.url);
  const rest = url.pathname.replace(/^\/api\/bot\/v1\/?/, '').replace(/\/$/, '');
  const seg = rest ? rest.split('/') : [];
  const method = req.method;

  try {
    // GET /board
    if ((seg.length === 0 || (seg.length === 1 && seg[0] === 'board')) && method === 'GET') {
      return await getBoard(store, url);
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
    // POST /changes/:batchId/revert
    if (seg.length === 3 && seg[0] === 'changes' && seg[2] === 'revert' && method === 'POST') {
      return await revertBatch(store, seg[1], who);
    }
    // POST /projects
    if (seg.length === 1 && seg[0] === 'projects' && method === 'POST') {
      return await createProject(store, req, who);
    }
    // GET /projects?ids=a,b,c — the batch read. Distinct from GET /board,
    // which returns light rows for everything.
    if (seg.length === 1 && seg[0] === 'projects' && method === 'GET') {
      return await getProjects(store, url);
    }
    // PATCH /projects/:id
    if (seg.length === 2 && seg[0] === 'projects' && method === 'PATCH') {
      return await patchProject(store, req, seg[1], who);
    }
    // GET /projects/:id
    if (seg.length === 2 && seg[0] === 'projects' && method === 'GET') {
      return await getProject(store, seg[1]);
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
  const list = existing?.data ?? [];
  const next = list.map((t) => (t.id === token.id ? { ...t, lastUsedAt: now, updatedAt: now } : t));
  const cond = existing?.etag ? { onlyIfMatch: existing.etag } : {};
  await store.setJSON('tokens', next, cond);
}

// ---- GET /board -------------------------------------------------------------

async function getBoard(store: Store, url: URL): Promise<Response> {
  const board = await readBoard(store);
  const records = ((await store.get('records', { type: 'json' })) as Parameters<typeof linkFromRecords>[0] | null) ?? [];
  const labels = board.labels as unknown as Label[];
  const activity = board.activity as unknown as Activity[];
  const now = new Date().toISOString();

  const section = url.searchParams.get('section');
  const status = url.searchParams.get('status');
  const coordinator = url.searchParams.get('coordinator');
  const redesign = url.searchParams.get('redesign');

  // Always computed from the WHOLE board (never the filtered rows below), so
  // a `?status=`/`?coordinator=` query never skews someone else's load number.
  const loads = coordinatorLoads(board.projects as unknown as Project[], labels);

  const rows = (board.projects as unknown as Project[])
    .filter((p) => !p.deletedAt && !p.archivedAt)
    .map((p) => serializeRow(p, labels, activity, linkFromRecords(records, p.id), now, loads.get((p.coordinator ?? '').trim())))
    .filter((r) => (section ? r.section === section : true))
    .filter((r) => (status ? (r.status ?? '').toLowerCase() === status.toLowerCase() : true))
    .filter((r) => (coordinator ? r.coordinator.toLowerCase() === coordinator.toLowerCase() : true))
    .filter((r) => (redesign ? r.redesign === redesign.toLowerCase() : true));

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
  loads: ReturnType<typeof coordinatorLoads>,
  now: string,
) {
  return {
    project: serializeRow(p, labels, activity, linkFromRecords(records, p.id), now, loads.get((p.coordinator ?? '').trim())),
    // Full object, the per-project routes only — read-only, never part of any
    // PATCH surface (SOW Bot's own request; humans write this exclusively
    // through Compose).
    installFeedback: installFeedbackOf(records, p.id),
    // Full array, the per-project routes only — same "light row, full object
    // on request" rule as installFeedback above.
    redesignHistory: p.redesignHistory ?? [],
    updates: (board.updates ?? []).filter((u) => (u as { projectId?: string }).projectId === p.id),
    activity: activity.filter((a) => a.projectId === p.id),
  };
}

async function getProject(store: Store, id: string): Promise<Response> {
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
  return jsonResponse(200, projectPayload(p, board, records, labels, activity, loads, now), undefined);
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
async function getProjects(store: Store, url: URL): Promise<Response> {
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
    found.push(projectPayload(p, board, records, labels, activity, loads, now));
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
    // Case-insensitive exact match, same rule as `?status=`/`?coordinator=`
    // on GET /board — actors are display names ("SOW Bot - Aboud"), which
    // nobody wants to case-match by hand.
    .filter((a) => (actor ? (a.actor ?? '').toLowerCase() === actor.trim().toLowerCase() : true))
    .filter((a) => (actions.length ? actions.includes((a.action ?? '').toLowerCase()) : true));
  return jsonResponse(200, { changes }, undefined);
}

// ---- POST /projects ---------------------------------------------------------

async function createProject(store: Store, req: Request, who: BotIdentity): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body || typeof body.name !== 'string' || !body.name.trim()) return err(400, 'name required');
  const idemKey = req.headers.get('idempotency-key');
  const prior = await idempotentBatch(store, idemKey);
  if (prior) return jsonResponse(200, { idempotent: true, batchId: prior }, undefined);

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const projects = board.projects as unknown as Project[];
  const name = body.name.trim().replace(/\s+/g, ' ');

  if (body.force !== true) {
    const dups = findSimilar(projects, name);
    if (dups.length) return jsonResponse(409, { error: 'possible duplicate', code: 'conflict', duplicates: dups }, undefined);
  }

  // coordinator: null means "skip auto-assign" (unassigned); a string sets it;
  // absent also means unassigned (the API never guesses, unlike the browser).
  const coordinator = typeof body.coordinator === 'string' ? body.coordinator : '';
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

  // Design completion date (SOW Bot, 2026-12-01). Strict `YYYY-MM-DD` — the
  // board stores nothing else in this field, and a loose value would poison
  // its date-range filter and its sort-as-text ordering.
  let designedDate: string | null = null;
  if (typeof body.designedDate === 'string' && body.designedDate.trim()) {
    if (!isIsoDate(body.designedDate.trim())) return err(400, 'designedDate must be a calendar date in YYYY-MM-DD form');
    designedDate = body.designedDate.trim();
  }

  const now = new Date().toISOString();
  const batchId = uuid();
  const project: Project = {
    id: uuid(),
    name,
    coordinator,
    statusId,
    phaseId: null,
    preDesignStatusId,
    designedDate,
    rating: null,
    position: Date.parse(now),
    ...(typeof body.sourceUrl === 'string' ? { sourceUrl: body.sourceUrl } : {}),
    ...(typeof body.requestedBy === 'string' ? { requestedBy: body.requestedBy } : {}),
    createdAt: now,
    createdBy: who.displayName,
    updatedAt: now,
    updatedBy: who.displayName,
    schemaVersion: 1,
  };
  const activity: Activity = {
    id: uuid(),
    projectId: project.id,
    actor: who.displayName,
    action: 'create',
    changes: { name: { old: '—', new: name } },
    batchId,
    source: 'api',
    at: now,
  };

  const merged = await applyToBoard(store, { projects: [project as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idemKey, batchId, Date.parse(now));
  const loads = coordinatorLoads(merged.projects as unknown as Project[], labels);
  const row = serializeRow(project, labels, [activity], { installDate: null, address: null }, now, loads.get((project.coordinator ?? '').trim()));
  await sendWebhook(store, 'project.created', row);
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'create', by: who.username, batchId: batchId.slice(0, 8) }));
  return jsonResponse(201, { project: row, batchId }, undefined);
}

// ---- PATCH /projects/:id ----------------------------------------------------

async function patchProject(store: Store, req: Request, id: string, who: BotIdentity): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body) return err(400, 'bad payload');
  const idemKey = req.headers.get('idempotency-key');
  const prior = await idempotentBatch(store, idemKey);
  if (prior) return jsonResponse(200, { idempotent: true, batchId: prior }, undefined);

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const before = (board.projects as unknown as Project[]).find((p) => p.id === id);
  if (!before) return err(404, 'no such project');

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
  if (typeof body.coordinator === 'string') patch.coordinator = body.coordinator;
  if (body.coordinator === null) patch.coordinator = '';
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
  if (Object.keys(patch).length === 0) return err(400, 'nothing to change');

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

  const now = new Date().toISOString();
  const batchId = uuid();
  const changes = changesFor(before, patch, labels);
  if (Object.keys(changes).length === 0) {
    const noopLoads = coordinatorLoads(board.projects as unknown as Project[], labels);
    const noopRow = serializeRow(
      before,
      labels,
      board.activity as unknown as Activity[],
      { installDate: null, address: null },
      now,
      noopLoads.get((before.coordinator ?? '').trim()),
    );
    return jsonResponse(200, { project: noopRow, batchId, noop: true }, undefined);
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
  const after: Project = { ...before, ...patch, updatedAt: now, updatedBy: who.displayName, ...redesignExtra };
  const activity: Activity = { id: uuid(), projectId: id, actor: who.displayName, action: 'update', changes, batchId, source: 'api', at: now };

  const merged = await applyToBoard(store, { projects: [after as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idemKey, batchId, Date.parse(now));
  const records = ((await store.get('records', { type: 'json' })) as Parameters<typeof linkFromRecords>[0] | null) ?? [];
  const loads = coordinatorLoads(merged.projects as unknown as Project[], labels);
  const row = serializeRow(after, labels, merged.activity as unknown as Activity[], linkFromRecords(records, id), now, loads.get((after.coordinator ?? '').trim()));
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
  return jsonResponse(200, { project: row, batchId }, undefined);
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
  const idemKey = req.headers.get('idempotency-key');
  const prior = await idempotentBatch(store, idemKey);
  if (prior) return jsonResponse(200, { idempotent: true, batchId: prior }, undefined);

  const board = await readBoard(store);
  const labels = board.labels as unknown as Label[];
  const before = (board.projects as unknown as Project[]).find((p) => p.id === id);
  // A `deletedAt` tombstone reads as gone everywhere else in this app (and in
  // editUpdate above, for a deleted update) — so it reads as gone here too,
  // rather than as "already archived, nothing to do".
  if (!before || before.deletedAt) return err(404, 'no such project');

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

  // Already archived by this same bot — retry-safe without an
  // Idempotency-Key, same noop convention as PATCH /projects/:id. (A human
  // RESTORING it in the meantime does not land here: that logs a `restore`
  // by someone else, which botRemovable refuses above.)
  if (before.archivedAt) {
    return jsonResponse(200, { project: { id: before.id, name: before.name }, archived: true, archivedAt: before.archivedAt, noop: true }, undefined);
  }

  const now = new Date().toISOString();
  const batchId = uuid();
  const after: Project = { ...before, archivedAt: now, updatedAt: now, updatedBy: who.displayName };
  // `archive` is its OWN action with no `changes` map — exactly how the
  // browser board logs a human archive (activityForPatch in src/lib/board.ts
  // skips archivedAt/deletedAt: "logged as their own actions"). So
  // reverseFromActivity, which only understands a `changes` diff, cannot
  // reverse it — revertBatch handles the lifecycle actions explicitly instead.
  const activity: Activity = { id: uuid(), projectId: id, actor: who.displayName, action: 'archive', batchId, source: 'api', at: now };

  const merged = await applyToBoard(store, { projects: [after as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  await recordIdempotency(store, idemKey, batchId, Date.parse(now));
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
  const board = await readBoard(store);
  if (!(board.projects as unknown as Project[]).some((p) => p.id === id)) return err(404, 'no such project');
  const now = new Date().toISOString();
  const update = { id: uuid(), projectId: id, text: body.text.trim(), by: who.displayName, at: now, kind: 'note', updatedAt: now };
  const activity: Activity = { id: uuid(), projectId: id, actor: who.displayName, action: 'update-post', batchId: uuid(), source: 'api', at: now };
  const merged = await applyToBoard(store, { updates: [update as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'update', id: id.slice(0, 8), by: who.username }));
  return jsonResponse(201, { update }, undefined);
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
}

async function editUpdate(store: Store, req: Request, projectId: string, updateId: string, who: BotIdentity): Promise<Response> {
  const body = (await readJsonBody(req)) as Record<string, unknown> | null | 'too-large';
  if (body === 'too-large') return err(413, 'payload too large');
  if (!body || typeof body.text !== 'string' || !body.text.trim()) return err(400, 'text required');

  const board = await readBoard(store);
  const updates = (board.updates ?? []) as unknown as ApiUpdate[];
  // A deleted update reads as gone, same as GET /projects/:id already treats
  // deleted/archived projects — there is nothing left here to edit.
  const before = updates.find((u) => u.id === updateId && u.projectId === projectId && !u.deleted);
  if (!before) return err(404, 'no such update');

  // The token's own user, and only that user — never an admin override. A
  // bot token has no "act as anyone" mode; it is one fixed identity.
  if (before.by !== who.displayName) return err(403, 'can only edit your own updates');

  const text = body.text.trim();
  const now = new Date().toISOString();
  if (text === before.text) {
    return jsonResponse(200, { update: before, noop: true }, undefined);
  }

  const after: ApiUpdate = { ...before, text, editedAt: now, editedBy: who.displayName, updatedAt: now };
  const activity: Activity = {
    id: uuid(),
    projectId,
    actor: who.displayName,
    action: 'update-edit',
    batchId: uuid(),
    source: 'api',
    at: now,
  };

  const merged = await applyToBoard(store, { updates: [after as never], activity: [activity as never] });
  if (!merged) return err(503, 'conflict, retry');
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'update-edit', id: updateId.slice(0, 8), by: who.username }));
  return jsonResponse(200, { update: after }, undefined);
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
      const after: Project =
        target === 'archive'
          ? { ...p, archivedAt: now, updatedAt: now, updatedBy: who.displayName }
          : { ...p, archivedAt: undefined, updatedAt: now, updatedBy: who.displayName };
      changedProjects.push(after);
      // No `changes` map — the lifecycle actions are their own event, exactly
      // as the browser board logs them (see removeProject above).
      newActivity.push({ id: uuid(), projectId: p.id, actor: who.displayName, action: target, batchId: newBatch, source: 'api', at: now });
      reverted.push(p.id);
      // Reverting a create archives the row, which is the same disappearance
      // as DELETE /projects/:id — so it emits the same event. Queued, not
      // sent: nothing is announced until applyToBoard below actually lands.
      if (target === 'archive') archived.push(after);
      continue;
    }

    // --- field diffs (unchanged behaviour) ---
    const { patch, conflicts: c } = reverseFromActivity(entry, p, labels);
    if (c.length) conflicts.push({ projectId: p.id, fields: c });
    if (Object.keys(patch).length === 0) continue;
    const after: Project = { ...p, ...patch, updatedAt: now, updatedBy: who.displayName };
    const changes = changesFor(p, patch, labels);
    changedProjects.push(after);
    newActivity.push({ id: uuid(), projectId: p.id, actor: who.displayName, action: 'update', changes, batchId: newBatch, source: 'api', at: now });
    reverted.push(p.id);
  }

  if (changedProjects.length === 0) {
    const note = blocked.length
      ? 'nothing reverted — see `blocked`'
      : 'nothing reverted — every field changed since';
    return jsonResponse(200, { batchId: newBatch, reverted: [], conflicts, blocked, note }, undefined);
  }
  const merged = await applyToBoard(store, { projects: changedProjects as never[], activity: newActivity as never[] });
  if (!merged) return err(503, 'conflict, retry');
  for (const p of archived) {
    await sendWebhook(store, 'project.archived', archivedPayload(p, labels, who.displayName, now));
  }
  console.log(JSON.stringify({ at: now, endpoint: 'bot', op: 'revert', of: batchId.slice(0, 8), into: newBatch.slice(0, 8), by: who.username }));
  return jsonResponse(200, { batchId: newBatch, reverted, conflicts, blocked }, undefined);
}
