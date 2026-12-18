// Client wrappers for the Netlify Functions — spec/07-netlify-functions.md.
// Paths are tokenized: /api/<VITE_API_PATH_TOKEN>/<endpoint>.
//
// THE PATH TOKEN IS NOT A CREDENTIAL. It is a build-time constant compiled into
// this bundle, so anyone who can open the site can read it. It is a route
// segment and nothing more: it keeps crawlers off the functions, it does not
// authenticate anybody. What gates every data endpoint is the HttpOnly
// `sow_session` cookie the server sets at login (netlify/functions/lib/
// sessionGuard.ts); admin-only endpoints additionally re-read the caller's live
// role. Never add a server check that treats this token (or the Origin header)
// as proof of who is calling, and never put a secret in a VITE_* variable.

import type { PolishKey, RewriteMode, Session, Team, UserRole } from '../types';

const TOKEN = import.meta.env.VITE_API_PATH_TOKEN ?? 'changeme';

function apiPath(endpoint: 'health' | 'rewrite' | 'extract' | 'region' | 'notecheck' | 'updatesearch' | 'activityquery'): string {
  return `/api/${TOKEN}/${endpoint}`;
}

export interface ApiError {
  status: number;
  message: string;
  /** Set on a 429 from login: whole seconds until another attempt is allowed. */
  retryAfterSeconds?: number;
}

/**
 * Fired on window whenever a session-gated call answers 401 (the cookie is
 * missing, expired, or the account was archived / had its password reset).
 * AuthGate listens and shows the sign-in over the still-mounted app, so local
 * drafts and unsynced work are never thrown away by a re-login.
 */
export const UNAUTHORIZED_EVENT = 'sowpost:unauthorized';

/**
 * Every session-gated call goes through here so a 401 is seen in one place.
 * Login / me / logout deliberately call fetch directly — a 401 from them is an
 * answer, not "your session ended".
 */
async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
  return res;
}

async function post<T>(endpoint: 'rewrite' | 'extract' | 'region' | 'notecheck' | 'updatesearch' | 'activityquery', body: unknown): Promise<T> {
  const res = await apiFetch(apiPath(endpoint), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const j = json as { error?: string; openai?: string } | null;
    const message = j?.openai || j?.error || text || `HTTP ${res.status}`;
    throw { status: res.status, message } satisfies ApiError;
  }
  return json as T;
}

export interface PolishItem {
  id: PolishKey;
  text: string;
}

export interface RewriteResponse {
  items: PolishItem[];
  model: string;
  ms: number;
}

/**
 * Per-box character ceiling the server enforces — `RequestItem` in
 * `netlify/functions/lib/rewriteSchema.ts`. Kept here so the UI can refuse an
 * over-long note in words instead of surfacing a bare "bad payload"; a test in
 * `rewriteSchema.test.ts` fails if the two numbers drift apart.
 */
export const MAX_NOTE_CHARS = 3000;

/**
 * Polish (or rewrite) every non-empty free-text box in one call
 * (spec/10 §5, §11). `mode` defaults to 'polish' — the light copy-edit;
 * 'rewrite' is the full rewrite for rough/mixed-language notes.
 */
export function rewrite(items: PolishItem[], mode: RewriteMode = 'polish'): Promise<RewriteResponse> {
  return post<RewriteResponse>('rewrite', { items, mode });
}

/**
 * Polish a whole free-text message (Aboud 2026-11-24, the "Polish a message"
 * button). Unlike `rewrite`, this is NOT per-bullet — the message is sent and
 * returned intact, carrying the SOW-team writing persona (`mode: 'message'`).
 * The `id` is a required-by-schema placeholder; the server returns it unchanged
 * and we read the single polished string back.
 */
export async function polishMessage(text: string): Promise<string> {
  const res = await post<RewriteResponse>('rewrite', { items: [{ id: 'design', text }], mode: 'message' });
  return res.items[0]?.text ?? '';
}

export interface ExtractedFields {
  recordTitle: string | null;
  customerName: string | null;
  systemSizeKw: number | null;
  projectStatus: string | null;
  installScheduledDate: string | null;
  latestScheduledVisit: string | null;
  siteAddress: string | null;
  jurisdiction: string | null;
  utility: string | null;
  lender: string | null;
  fundingStage: string | null;
  installRegionRaw: string | null;
  scheduledWorkItems: string | null;
  unscheduledWorkItems: string | null;
  coordinatorNotes: string | null;
  confidence: 'high' | 'medium' | 'low';
}

export interface ExtractResponse {
  fields: ExtractedFields;
  model: string;
  ms: number;
}

export function extract(imageDataUrl: string): Promise<ExtractResponse> {
  return post<ExtractResponse>('extract', { imageDataUrl });
}

export interface RegionResponse {
  metro: 'HOU' | 'DFW';
  model: string;
  ms: number;
}

/** AI fallback for locations the offline Texas-city table doesn't know. */
export function regionLookup(location: string): Promise<RegionResponse> {
  return post<RegionResponse>('region', { location });
}

// ---- PUT options: keepalive for the page-hide flush (2026-12-18) ----------
//
// When the page is hidden (tab switch, phone locked, app swiped away) App
// pushes every store with an unsent edit at once instead of waiting for the
// debounce. A normal fetch started then may be killed with the page;
// `keepalive: true` lets it outlive the page — but browsers cap the TOTAL of
// all in-flight keepalive bodies at 64 KiB, and a request that would exceed it
// is REJECTED outright (TypeError), not downgraded. The page-hide flush can
// start up to four PUTs in one tick, so the cap is a SHARED budget:
// `keepaliveBytesInFlight` counts what is already out, and a body gets
// keepalive only if it fits in what is left of KEEPALIVE_MAX_BYTES (kept under
// 64 KiB for the browser's own accounting of headers). Anything that does not
// fit — the board alone usually does not — goes as a normal fetch: best
// effort, and the next load's mount sync still uploads it from the device.
// If a keepalive fetch is rejected anyway (another script's keepalive, or a
// browser with a smaller cap), it is retried ONCE without keepalive rather
// than marking the store failed. The full fix is Phase 3: field-level saves,
// so a single edit is a small body that always fits.

export interface PutOptions {
  /** Ask for `keepalive` — honoured only while the shared budget has room. */
  keepalive?: boolean;
  /**
   * Phase 3: told (synchronously, when the request starts — and again if a
   * rejected keepalive request is retried without it) whether this request
   * actually carries `keepalive`, i.e. will survive the page closing.
   */
  onKeepalive?: (granted: boolean) => void;
}

/** Shared ceiling for all in-flight keepalive bodies (browser cap: 64 KiB). */
export const KEEPALIVE_MAX_BYTES = 60_000;

let keepaliveBytesInFlight = 0;

/** Test-only: the budget currently held by unanswered keepalive PUTs. */
export function keepaliveBytesInUse(): number {
  return keepaliveBytesInFlight;
}

async function putFetch(path: string, body: string, opts?: PutOptions): Promise<Response> {
  return bodyFetch('PUT', path, body, opts);
}

/** putFetch for any method — the same keepalive budget (Phase 3 `/ops` is a POST). */
async function bodyFetch(method: 'PUT' | 'POST', path: string, body: string, opts?: PutOptions): Promise<Response> {
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' }, body };
  let reserved = 0;
  // Chars ≤ bytes in UTF-8, so a long string can skip the encode entirely.
  if (opts?.keepalive && body.length <= KEEPALIVE_MAX_BYTES - keepaliveBytesInFlight) {
    const bytes = new TextEncoder().encode(body).length;
    if (bytes <= KEEPALIVE_MAX_BYTES - keepaliveBytesInFlight) {
      reserved = bytes;
      keepaliveBytesInFlight += bytes;
      init.keepalive = true;
    }
  }
  opts?.onKeepalive?.(reserved > 0);
  if (!reserved) return apiFetch(path, init);
  try {
    return await apiFetch(path, init);
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
    // Rejected before it left (budget/cap) — or a genuine network error, in
    // which case the plain retry fails the same way and the caller sees it.
    keepaliveBytesInFlight -= reserved;
    reserved = 0;
    opts?.onKeepalive?.(false);
    return apiFetch(path, { ...init, keepalive: undefined });
  } finally {
    keepaliveBytesInFlight -= reserved;
  }
}

// ---- Phase 4: shared team history (Netlify Blobs behind /api/records) -----

import type { PostRecord } from '../types';

function recordsPath(): string {
  return `/api/${TOKEN}/records`;
}

export async function fetchSharedRecords(): Promise<PostRecord[]> {
  const res = await apiFetch(recordsPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { records?: PostRecord[] };
  if (!Array.isArray(json.records)) throw { status: 502, message: 'Bad records response' } satisfies ApiError;
  return json.records;
}

/** Push local records; the server merges by id/updatedAt and returns the merged set. */
export async function putSharedRecords(records: PostRecord[], opts?: PutOptions): Promise<PostRecord[]> {
  const res = await putFetch(recordsPath(), JSON.stringify({ records }), opts);
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { records?: PostRecord[]; etag?: string };
  rememberEtag('records', json.etag);
  return Array.isArray(json.records) ? json.records : records;
}

// ---- Phase 5: shared AHJ requirements (Netlify Blobs behind /api/ahjs) ----

import type { Ahj } from '../types';

function ahjsPath(): string {
  return `/api/${TOKEN}/ahjs`;
}

export async function fetchSharedAhjs(): Promise<Ahj[]> {
  const res = await apiFetch(ahjsPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { ahjs?: Ahj[] };
  if (!Array.isArray(json.ahjs)) throw { status: 502, message: 'Bad ahjs response' } satisfies ApiError;
  return json.ahjs;
}

/** Push local AHJs; the server deep-merges (meta by updatedAt, posts by id) and returns the merged set. */
export async function putSharedAhjs(ahjs: Ahj[], opts?: PutOptions): Promise<Ahj[]> {
  const res = await putFetch(ahjsPath(), JSON.stringify({ ahjs }), opts);
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { ahjs?: Ahj[]; etag?: string };
  rememberEtag('ahjs', json.etag);
  return Array.isArray(json.ahjs) ? json.ahjs : ahjs;
}

// ---- Phase 9: shared team login roster (Netlify Blobs behind /api/users) ---

import type { TeamUser } from '../types';

function usersPath(): string {
  return `/api/${TOKEN}/users`;
}

export async function fetchSharedUsers(): Promise<TeamUser[]> {
  const res = await apiFetch(usersPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { users?: TeamUser[] };
  if (!Array.isArray(json.users)) throw { status: 502, message: 'Bad users response' } satisfies ApiError;
  return json.users;
}

/** Push local users; the server merges by username/updatedAt and returns the merged roster. */
export async function putSharedUsers(users: TeamUser[]): Promise<TeamUser[]> {
  const res = await apiFetch(usersPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ users }),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { users?: TeamUser[] };
  return Array.isArray(json.users) ? json.users : users;
}

// ---- Sessions (server-verified login, PLAN_server_login.md §3.3) ----------
// login / me / logout answer with plain fetch on purpose — see apiFetch.

function sessionPath(endpoint: 'login' | 'logout' | 'me'): string {
  return `/api/${TOKEN}/${endpoint}`;
}

/** Sign in. Rejects with ApiError: 401 wrong details, 429 locked (see retryAfterSeconds), 503 not configured. */
export async function login(username: string, password: string): Promise<Session> {
  let res: Response;
  try {
    res = await fetch(sessionPath('login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    // A network failure has no status — the login screen tells this apart from a wrong password.
    throw { status: 0, message: 'network' } satisfies ApiError;
  }
  const json = (await res.json().catch(() => null)) as
    | { session?: Session; error?: string; retryAfterSeconds?: number }
    | null;
  if (!res.ok) {
    const headerSeconds = Number(res.headers.get('Retry-After'));
    const retryAfterSeconds = json?.retryAfterSeconds ?? (Number.isFinite(headerSeconds) ? headerSeconds : undefined);
    throw { status: res.status, message: json?.error || `HTTP ${res.status}`, retryAfterSeconds } satisfies ApiError;
  }
  if (!json?.session) throw { status: 502, message: 'Bad login response' } satisfies ApiError;
  return json.session;
}

/**
 * The session the server currently recognises, or null when it does not
 * (401). A network failure THROWS so the caller can tell "not signed in" apart
 * from "cannot tell right now" — the offline case keeps a cached session.
 */
export async function me(): Promise<Session | null> {
  const res = await fetch(sessionPath('me'));
  if (res.status === 401) return null;
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { session?: Session };
  if (!json.session) throw { status: 502, message: 'Bad me response' } satisfies ApiError;
  return json.session;
}

/** Best-effort: clears the cookie server-side. The browser forgets the session either way. */
export async function logout(): Promise<void> {
  await fetch(sessionPath('logout'), { method: 'POST' }).catch(() => undefined);
}

// ---- Team accounts: create + password (admin only, server hashes) ---------

export interface NewTeamUserInput {
  username: string;
  displayName: string;
  role: UserRole;
  email?: string;
  /** Omit for SOW — absent is the one spelling of the default team. */
  team?: Team;
  password: string;
}

/** Create an account. The server hashes the password and answers the public record (no credentials). */
export async function createTeamUser(input: NewTeamUserInput): Promise<TeamUser> {
  const res = await apiFetch(usersPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'create', ...input }),
  });
  const json = (await res.json().catch(() => null)) as { user?: TeamUser; error?: string } | null;
  if (!res.ok) throw { status: res.status, message: json?.error || `HTTP ${res.status}` } satisfies ApiError;
  if (!json?.user) throw { status: 502, message: 'Bad create response' } satisfies ApiError;
  return json.user;
}

/** Admin reset. Ends every session that user holds — they sign in again with the new password. */
export async function setTeamUserPassword(username: string, password: string): Promise<void> {
  const res = await apiFetch(usersPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'setPassword', username, password }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    throw { status: res.status, message: json?.error || `HTTP ${res.status}` } satisfies ApiError;
  }
}

// ---- Project Board (Netlify Blobs behind /api/board) -----------------------

import type { BoardState } from '../board/types';
import type { ActivityFilter } from './activityQuery';

function boardPath(): string {
  return `/api/${TOKEN}/board`;
}

export async function fetchSharedBoard(): Promise<BoardState> {
  const res = await apiFetch(boardPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { board?: BoardState };
  if (!json.board || !Array.isArray(json.board.projects)) {
    throw { status: 502, message: 'Bad board response' } satisfies ApiError;
  }
  return json.board;
}

/** Push the local board; the server merges by id/updatedAt and returns the merged state. */
export async function putSharedBoard(board: BoardState, opts?: PutOptions): Promise<BoardState> {
  const res = await putFetch(boardPath(), JSON.stringify(board), opts);
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { board?: BoardState; etag?: string };
  rememberEtag('board', json.etag);
  return json.board && Array.isArray(json.board.projects) ? json.board : board;
}

// ---- Extra Work tracker (Netlify Blobs behind /api/extrawork) --------------

import type { ExtraWorkEntry } from '../extrawork/types';

function extraWorkPath(): string {
  return `/api/${TOKEN}/extrawork`;
}

export async function fetchSharedExtraWork(): Promise<ExtraWorkEntry[]> {
  const res = await apiFetch(extraWorkPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { entries?: ExtraWorkEntry[] };
  if (!Array.isArray(json.entries)) throw { status: 502, message: 'Bad extrawork response' } satisfies ApiError;
  return json.entries;
}

/** Push local entries; the server merges by id/updatedAt and returns the merged set. */
export async function putSharedExtraWork(entries: ExtraWorkEntry[], opts?: PutOptions): Promise<ExtraWorkEntry[]> {
  const res = await putFetch(extraWorkPath(), JSON.stringify({ entries }), opts);
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { entries?: ExtraWorkEntry[]; etag?: string };
  rememberEtag('extrawork', json.etag);
  return Array.isArray(json.entries) ? json.entries : entries;
}

// ---- ETag poll: /api/pollsync (2026-12-03) ---------------------------------
// One POST per tick carrying the etags this tab last saw for the four shared
// stores; the server answers data ONLY for stores that actually changed.
// Replaces the 15 s full-body board+extrawork GET pair — an idle tick went
// from ~2.1 MB to ~300 bytes, and records/ahjs (which never polled at all)
// joined the loop. The registry is module state: per tab, in memory, reset
// by a page load — which is exactly when the mount sync re-downloads
// everything anyway.

export type SyncStore = 'records' | 'ahjs' | 'board' | 'extrawork';

const SYNC_STORES: readonly SyncStore[] = ['records', 'ahjs', 'board', 'extrawork'];

const syncEtags: Partial<Record<SyncStore, string>> = {};

/** Test-only: module state survives between vitest cases. */
export function resetSyncEtags(): void {
  for (const key of SYNC_STORES) delete syncEtags[key];
  settingsEtag = undefined;
  settingsPollSupported = true;
}

function rememberEtag(store: SyncStore, etag: unknown): void {
  if (typeof etag === 'string' && etag) syncEtags[store] = etag;
}

/** Only the stores that changed since this tab last looked; absent = no news. */
export interface PollSyncChanges {
  records?: PostRecord[];
  ahjs?: Ahj[];
  board?: BoardState;
  extrawork?: ExtraWorkEntry[];
  /** Team settings (2026-12-18): absent = no news; null = the team has no copy yet. */
  settings?: TeamSettingsDoc | null;
  /**
   * Phase 3, only with `deferEtags`: the etag the answer carried per store
   * (with or without data). Nothing of it has been remembered — the caller
   * does that (rememberSyncEtag) once it knows what memory holds.
   */
  etags?: Partial<Record<SyncStore, string>>;
}

interface PollStoreAnswer {
  etag?: string;
  data?: unknown;
}

export interface PollSyncOptions {
  /**
   * Phase 3 stale-snapshot guard: evaluated per store WHEN THE ANSWER ARRIVES.
   * A store for which it returns true is dropped from the result and its etag
   * is NOT remembered, so the next tick asks for it again. Absent = every
   * store is taken (the pre-Phase-3 behaviour, unchanged).
   */
  skip?: (store: SyncStore) => boolean;
  /**
   * Phase 3 (second review, finding 2): remember NONE of the four stores'
   * etags; hand them back in `etags` instead. The caller replays the /ops
   * answers that landed while this request was out on top of the snapshot
   * and decides which etag that result stands for.
   */
  deferEtags?: boolean;
}

export async function pollSync(opts?: PollSyncOptions): Promise<PollSyncChanges> {
  const send = (withSettings: boolean) =>
    apiFetch(`/api/${TOKEN}/pollsync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // `settings` is sent even with no etag yet (''): that is how the server
      // knows this tab wants the settings key at all — see pollsync.mts.
      body: JSON.stringify({ etags: withSettings ? { ...syncEtags, settings: settingsEtag ?? '' } : syncEtags }),
    });
  let res = await send(settingsPollSupported);
  // A server from before team settings has a strict schema and answers 400
  // to the unknown key. Stop asking (for this page load) and poll as before,
  // so a version mismatch never turns every poll red.
  if (res.status === 400 && settingsPollSupported) {
    settingsPollSupported = false;
    res = await send(false);
  }
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as {
    stores?: Partial<Record<SyncStore, PollStoreAnswer>> & { settings?: PollStoreAnswer };
  };
  const stores = json.stores;
  if (!stores) throw { status: 502, message: 'Bad pollsync response' } satisfies ApiError;
  if (opts?.skip) {
    for (const key of SYNC_STORES) if (opts.skip(key)) delete stores[key];
  }

  const out: PollSyncChanges = {};
  if (Array.isArray(stores.records?.data)) out.records = stores.records.data as PostRecord[];
  if (Array.isArray(stores.ahjs?.data)) out.ahjs = stores.ahjs.data as Ahj[];
  const board = stores.board?.data as BoardState | undefined;
  if (board && Array.isArray(board.projects)) out.board = board;
  const extrawork = stores.extrawork?.data as { entries?: ExtraWorkEntry[] } | undefined;
  if (extrawork && Array.isArray(extrawork.entries)) out.extrawork = extrawork.entries;

  let settingsOk = true;
  if (stores.settings?.data !== undefined) {
    const doc = parseSettingsAnswer(stores.settings.data);
    if (doc === undefined) settingsOk = false;
    else out.settings = doc;
  }

  // Remember etags only after the payload parsed — a half-read answer must
  // not stop the next tick from re-asking.
  if (opts?.deferEtags) {
    out.etags = {};
    for (const key of SYNC_STORES) {
      const e = stores[key]?.etag;
      if (typeof e === 'string' && e) out.etags[key] = e;
    }
  } else for (const key of SYNC_STORES) rememberEtag(key, stores[key]?.etag);
  if (settingsOk && typeof stores.settings?.etag === 'string' && stores.settings.etag) settingsEtag = stores.settings.etag;
  return out;
}

/**
 * Phase 3 stale-snapshot guard, for a whole-store GET whose answer is being
 * DISCARDED (it may predate an /ops write that has since been acked): the
 * fetch already remembered its etag, which would make the next poll answer
 * "unchanged" and the snapshot's other news would never arrive. Forgetting it
 * makes the next poll download the store.
 */
export function forgetEtag(store: SyncStore): void {
  delete syncEtags[store];
}

/** Phase 3: remember an etag a `deferEtags` poll handed back (undefined = forget). */
export function rememberSyncEtag(store: SyncStore, etag: string | undefined): void {
  if (etag) rememberEtag(store, etag);
  else delete syncEtags[store];
}

/** The etag this tab last saw for a store (undefined = none yet). */
export function currentEtag(store: SyncStore): string | undefined {
  return syncEtags[store];
}

/**
 * After an `/ops` answer: the write went from `prevEtag` to `etag`. Adopt the
 * new etag only when this tab's copy WAS `prevEtag` (or both are unknown) —
 * i.e. nothing else changed the store in between. Otherwise keep the old one,
 * so the next poll downloads the store and this tab sees the other change.
 */
export function adoptOpsEtag(store: SyncStore, prevEtag: string | undefined, etag: string | undefined): boolean {
  if ((syncEtags[store] ?? undefined) !== (prevEtag || undefined)) return false;
  rememberEtag(store, etag);
  return true;
}

// ---- Phase 3: save only what changed — POST /api/<token>/ops ---------------
// See src/lib/deltaOps.ts for the op model and plan §2.3 for the server.

import type { Op, OpResult, Touched } from './deltaOps';

export type PostOpsResult =
  | {
      kind: 'ok';
      results: OpResult[];
      touched: Touched;
      prevEtag?: string;
      etag?: string;
      /**
       * True when this tab's copy of the store was exactly `prevEtag` — the
       * write sat directly on what this tab holds, so the touched rows can be
       * patched in and the new etag was adopted. False: this tab holds an
       * older OR newer copy (a poll may have landed after the write), the
       * rows cannot be ordered against it, and the store must be re-pulled.
       */
      inStep: boolean;
    }
  /** This server has no delta endpoint: 404 (or the kill switch), or a 200 that is not an ops answer (SPA fallback). */
  | { kind: 'unsupported' };

const EMPTY_TOUCHED = (): Touched => ({ rows: [], children: [], singles: [], activity: [] });

/**
 * Send queued ops of one store. Resolves `ok` / `unsupported`; THROWS an
 * ApiError (with status) for every other answer and rejects as fetch does on
 * a network error. `keepalive` follows the same shared budget as the PUTs.
 */
export async function postOps(
  store: SyncStore,
  clientId: string,
  ops: readonly Op[],
  opts?: PutOptions,
): Promise<PostOpsResult> {
  const res = await bodyFetch('POST', `/api/${TOKEN}/ops`, JSON.stringify({ store, clientId, ops }), opts);
  // 404: no endpoint / the kill switch. 405 / 501: an older deploy whose SPA
  // fallback (or host) refuses a POST to an unknown path.
  if (res.status === 404 || res.status === 405 || res.status === 501) return { kind: 'unsupported' };
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    throw { status: res.status, message: json?.error || `HTTP ${res.status}` } satisfies ApiError;
  }
  const text = await res.text().catch(() => '');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: 'unsupported' };
  }
  const j = json as { results?: unknown; touched?: unknown; prevEtag?: unknown; etag?: unknown } | null;
  if (!j || typeof j !== 'object' || !Array.isArray(j.results)) return { kind: 'unsupported' };
  const results = (j.results as unknown[]).filter(
    (r): r is OpResult => !!r && typeof r === 'object' && typeof (r as OpResult).id === 'string' && typeof (r as OpResult).status === 'string',
  );
  const t = j.touched && typeof j.touched === 'object' ? (j.touched as Partial<Touched>) : {};
  const touched: Touched = {
    ...EMPTY_TOUCHED(),
    rows: Array.isArray(t.rows) ? t.rows : [],
    children: Array.isArray(t.children) ? t.children : [],
    singles: Array.isArray(t.singles) ? t.singles : [],
    activity: Array.isArray(t.activity) ? t.activity : [],
  };
  const prevEtag = typeof j.prevEtag === 'string' && j.prevEtag ? j.prevEtag : undefined;
  const etag = typeof j.etag === 'string' && j.etag ? j.etag : undefined;
  const inStep = adoptOpsEtag(store, prevEtag, etag);
  return { kind: 'ok', results, touched, prevEtag, etag, inStep };
}

// ---- Team settings: /api/settings (Phase 1.1, 2026-12-18) -----------------
// One shared copy of Admin › Settings. GET for every session; PUT for admins,
// carrying only the changed parts (`patch`) and/or the device's whole copy as
// a `seed` that the server uses ONLY when no team copy exists yet. See
// netlify/functions/settings.mts for the contract and lib/teamSettings.ts for
// the client half.

import type { SettingsPatch, TeamSettings, TeamSettingsDoc } from './teamSettings';
export type { TeamSettingsDoc } from './teamSettings';

let settingsEtag: string | undefined;
let settingsPollSupported = true;

function settingsPath(): string {
  return `/api/${TOKEN}/settings`;
}

/**
 * A /settings (or pollsync `settings`) answer → the doc, null for "no team
 * copy yet", or undefined when it is not a settings answer at all.
 */
function parseSettingsAnswer(json: unknown): TeamSettingsDoc | null | undefined {
  if (!json || typeof json !== 'object' || !('settings' in json)) return undefined;
  const j = json as { settings: unknown; rev?: unknown; updatedAt?: unknown; updatedBy?: unknown };
  if (j.settings === null) return null;
  if (!j.settings || typeof j.settings !== 'object' || !Array.isArray((j.settings as TeamSettings).authors)) return undefined;
  return {
    settings: j.settings as TeamSettings,
    rev: typeof j.rev === 'number' ? j.rev : 0,
    updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : undefined,
    updatedBy: typeof j.updatedBy === 'string' ? j.updatedBy : undefined,
  };
}

/**
 * The thrown ApiError carries `unavailable: true` when this deploy has no
 * settings endpoint: a 404/405, or a 200 that is not a settings answer (a
 * missing redirect falls through to the SPA's index.html). The caller then
 * keeps settings local instead of reporting "Not saved" forever.
 */
export interface SettingsApiError extends ApiError {
  unavailable?: boolean;
}

export function isSettingsUnavailable(e: unknown): boolean {
  return !!(e && typeof e === 'object' && (e as SettingsApiError).unavailable);
}

async function readSettingsResponse(res: Response): Promise<TeamSettingsDoc | null> {
  if (res.status === 404 || res.status === 405) {
    throw { status: res.status, message: 'settings sync unavailable', unavailable: true } satisfies SettingsApiError;
  }
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw { status: res.status, message: json?.code || json?.error || `HTTP ${res.status}` } satisfies ApiError;
  }
  const json = (await res.json().catch(() => undefined)) as { etag?: unknown } | undefined;
  const doc = parseSettingsAnswer(json);
  if (doc === undefined) {
    throw { status: res.status, message: 'settings sync unavailable', unavailable: true } satisfies SettingsApiError;
  }
  if (json && typeof json.etag === 'string' && json.etag) settingsEtag = json.etag;
  return doc;
}

/** The team copy, or null when none exists yet. */
export async function fetchTeamSettings(): Promise<TeamSettingsDoc | null> {
  return readSettingsResponse(await apiFetch(settingsPath()));
}

export interface TeamSettingsPut {
  patch?: SettingsPatch;
  seed?: TeamSettings;
}

/** Admin only. Answers the full current team copy after the write. */
export async function putTeamSettings(body: TeamSettingsPut, opts?: PutOptions): Promise<TeamSettingsDoc> {
  const doc = await readSettingsResponse(await putFetch(settingsPath(), JSON.stringify(body), opts));
  // A PUT always answers a doc; null here would be a server bug — treat as failed.
  if (!doc) throw { status: 502, message: 'Bad settings response' } satisfies ApiError;
  return doc;
}

// ---- Bot API: tokens + webhook config (Netlify Functions behind /api) ------
// Admin-only. A generated token's full secret is returned ONCE by
// generateApiToken and is unrecoverable afterwards — never log it. The server
// only ever echoes a short `prefix` for display; the webhook secret is never
// returned at all, only `hasSecret`.

export interface ApiTokenDisplay {
  id: string;
  prefix: string;
  username: string;
  label?: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export interface WebhookDelivery {
  id: string;
  at: string;
  event: string;
  /** 0 = never got a response (timeout/network error), never a real HTTP status. */
  status: number;
  ok: boolean;
}

export interface BotConfigView {
  enabled: boolean;
  webhookUrl: string;
  events: string[];
  hasSecret: boolean;
  updatedAt: string;
  updatedBy: string;
  /** Newest first, capped — a diagnostic tail, not a full history (2026-11-30). */
  deliveries: WebhookDelivery[];
}

function tokensPath(): string {
  return `/api/${TOKEN}/tokens`;
}

function botConfigPath(): string {
  return `/api/${TOKEN}/botconfig`;
}

export async function listApiTokens(): Promise<ApiTokenDisplay[]> {
  const res = await apiFetch(tokensPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { tokens?: ApiTokenDisplay[] };
  if (!Array.isArray(json.tokens)) throw { status: 502, message: 'Bad tokens response' } satisfies ApiError;
  return json.tokens;
}

/** Mint a token for `username`. The returned `token` is the full secret — show it ONCE. */
export async function generateApiToken(username: string, label?: string): Promise<{ token: string; record: ApiTokenDisplay }> {
  const res = await apiFetch(tokensPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, label }),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  return (await res.json()) as { token: string; record: ApiTokenDisplay };
}

export async function revokeApiToken(id: string): Promise<{ record: ApiTokenDisplay }> {
  const res = await apiFetch(tokensPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'revoke', id }),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  return (await res.json()) as { record: ApiTokenDisplay };
}

/**
 * The server keeps deliveries OUTSIDE the config blob: GET answers
 * { config, deliveries } (botconfig.mts publicView never includes them) and
 * PUT answers { config } alone. The view type promises a real array, so the
 * merge has to happen here — returning json.config raw left deliveries
 * undefined and crashed Admin › Settings on first render (2026-12-06).
 */
function toBotConfigView(json: { config?: Omit<BotConfigView, 'deliveries'>; deliveries?: WebhookDelivery[] }): BotConfigView {
  if (!json.config) throw { status: 502, message: 'Bad botconfig response' } satisfies ApiError;
  return { ...json.config, deliveries: Array.isArray(json.deliveries) ? json.deliveries : [] };
}

export async function getBotConfig(): Promise<BotConfigView> {
  const res = await apiFetch(botConfigPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  return toBotConfigView(await res.json());
}

/**
 * Patch the bot webhook config. Omitting `webhookSecret` keeps the stored
 * secret; `''` clears it. The server never returns the secret — only `hasSecret`.
 */
export async function putBotConfig(patch: {
  enabled?: boolean;
  webhookUrl?: string;
  webhookSecret?: string;
  events?: string[];
  updatedBy?: string;
}): Promise<BotConfigView> {
  const res = await apiFetch(botConfigPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  return toBotConfigView(await res.json());
}

/**
 * "Send test event" — fires against the CURRENTLY SAVED config (save first
 * if you changed the URL/secret), bypassing the enabled/events gate so it
 * works even before flipping the webhook on.
 */
export async function sendTestWebhook(): Promise<WebhookDelivery> {
  const res = await apiFetch(botConfigPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'test' }),
  });
  const json = (await res.json()) as { delivery?: WebhookDelivery; error?: string };
  if (!res.ok) throw { status: res.status, message: json.error || `HTTP ${res.status}` } satisfies ApiError;
  if (!json.delivery) throw { status: 502, message: 'Bad test-event response' } satisfies ApiError;
  return json.delivery;
}

export interface HealthResponse {
  ok: boolean;
  hasKey: boolean;
}

export async function health(): Promise<HealthResponse> {
  const res = await apiFetch(apiPath('health'));
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  return (await res.json()) as HealthResponse;
}

/**
 * The semantic half of the pre-post note check (_PLAN_note_check.md).
 *
 * Send ONLY the notes already eligible for this project — scoping is the
 * client's job (lib/noteMatch.eligibleNotes), not the model's. Throws on any
 * failure; the caller is expected to fall back to the local keyword pass
 * rather than block the post.
 */
export function noteCheck(
  // NOT named `post` — that would shadow the module's post() helper below.
  postText: string,
  lines: { lineId: string; text: string }[],
): Promise<{ hits: { lineId: string; why: string; trigger: string }[]; model: string; ms: number }> {
  return post<{ hits: { lineId: string; why: string; trigger: string }[]; model: string; ms: number }>('notecheck', {
    post: postText,
    lines,
  });
}

/**
 * Natural-language search over the project Updates threads (Aboud 2026-10-17
 * #3). Rejects with ApiError when the key is missing or the model misbehaves;
 * the caller falls back to its local keyword pass rather than showing an error.
 */
export function updateSearch(
  query: string,
  updates: { projectId: string; projectName: string; by: string; at: string; kind: string; text: string }[],
): Promise<{ hits: { projectId: string; why: string }[]; model: string; ms: number }> {
  return post<{ hits: { projectId: string; why: string }[]; model: string; ms: number }>('updatesearch', {
    query,
    updates,
  });
}

/**
 * Turn a question about who-did-what-when into a filter over the activity log
 * (Aboud 2026-11-05). The opposite shape to updateSearch above: it sends NO
 * corpus — only the question and enough context to resolve "yesterday" and a
 * first name — and the caller applies the returned filter locally and exactly.
 *
 * Rejects when the key is missing or the model misbehaves; the caller falls
 * back to lib/activityQuery.parseLocalFilter rather than showing an error.
 */
export function activityQuery(
  query: string,
  context: { me: string; today: string; roster: string[]; fields: string[]; actions: string[] },
): Promise<{ filter: ActivityFilter; understood: boolean; model: string; ms: number }> {
  return post<{ filter: ActivityFilter; understood: boolean; model: string; ms: number }>('activityquery', {
    query,
    ...context,
  });
}

function runSowBotPath(): string {
  return `/api/${TOKEN}/run-sow-bot`;
}

export interface RunSowBotResult {
  requestId: string;
  /** Ids actually sent on to SOW Bot. */
  accepted: string[];
  /** Ids the server dropped before sending — not found, Completed, or Cancelled. */
  skipped: { id: string; reason: string }[];
}

/**
 * Ask SOW Bot to write notes now (Aboud / SOW Bot, 2026-11-27) — specific
 * project ids, or (an empty array) every in-scope project that doesn't have
 * a note yet. Resolves once SOW Bot's webhook has ACKED the request, not
 * once notes are actually written — that still takes a few minutes on its
 * side, which is why the board shows "Queued," not "Done."
 */
export async function runSowBot(projectIds: string[], requestedBy: string): Promise<RunSowBotResult> {
  const res = await apiFetch(runSowBotPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectIds, requestedBy }),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const message = (json as { error?: string } | null)?.error || `HTTP ${res.status}`;
    throw { status: res.status, message } satisfies ApiError;
  }
  return json as RunSowBotResult;
}
