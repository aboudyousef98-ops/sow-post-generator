// Client wrappers for the Netlify Functions — spec/07-netlify-functions.md.
// Paths are tokenized: /api/<VITE_API_PATH_TOKEN>/<endpoint>. The token is a
// build-time constant (not a secret — just a non-guessable path segment).

import type { PolishKey, RewriteMode } from '../types';

const TOKEN = import.meta.env.VITE_API_PATH_TOKEN ?? 'changeme';

function apiPath(endpoint: 'health' | 'rewrite' | 'extract' | 'region' | 'notecheck' | 'updatesearch' | 'activityquery'): string {
  return `/api/${TOKEN}/${endpoint}`;
}

export interface ApiError {
  status: number;
  message: string;
}

async function post<T>(endpoint: 'rewrite' | 'extract' | 'region' | 'notecheck' | 'updatesearch' | 'activityquery', body: unknown): Promise<T> {
  const res = await fetch(apiPath(endpoint), {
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

// ---- Phase 4: shared team history (Netlify Blobs behind /api/records) -----

import type { PostRecord } from '../types';

function recordsPath(): string {
  return `/api/${TOKEN}/records`;
}

export async function fetchSharedRecords(): Promise<PostRecord[]> {
  const res = await fetch(recordsPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { records?: PostRecord[] };
  if (!Array.isArray(json.records)) throw { status: 502, message: 'Bad records response' } satisfies ApiError;
  return json.records;
}

/** Push local records; the server merges by id/updatedAt and returns the merged set. */
export async function putSharedRecords(records: PostRecord[]): Promise<PostRecord[]> {
  const res = await fetch(recordsPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ records }),
  });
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
  const res = await fetch(ahjsPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { ahjs?: Ahj[] };
  if (!Array.isArray(json.ahjs)) throw { status: 502, message: 'Bad ahjs response' } satisfies ApiError;
  return json.ahjs;
}

/** Push local AHJs; the server deep-merges (meta by updatedAt, posts by id) and returns the merged set. */
export async function putSharedAhjs(ahjs: Ahj[]): Promise<Ahj[]> {
  const res = await fetch(ahjsPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ahjs }),
  });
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
  const res = await fetch(usersPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { users?: TeamUser[] };
  if (!Array.isArray(json.users)) throw { status: 502, message: 'Bad users response' } satisfies ApiError;
  return json.users;
}

/** Push local users; the server merges by username/updatedAt and returns the merged roster. */
export async function putSharedUsers(users: TeamUser[]): Promise<TeamUser[]> {
  const res = await fetch(usersPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ users }),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { users?: TeamUser[] };
  return Array.isArray(json.users) ? json.users : users;
}

// ---- Project Board (Netlify Blobs behind /api/board) -----------------------

import type { BoardState } from '../board/types';
import type { ActivityFilter } from './activityQuery';

function boardPath(): string {
  return `/api/${TOKEN}/board`;
}

export async function fetchSharedBoard(): Promise<BoardState> {
  const res = await fetch(boardPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { board?: BoardState };
  if (!json.board || !Array.isArray(json.board.projects)) {
    throw { status: 502, message: 'Bad board response' } satisfies ApiError;
  }
  return json.board;
}

/** Push the local board; the server merges by id/updatedAt and returns the merged state. */
export async function putSharedBoard(board: BoardState): Promise<BoardState> {
  const res = await fetch(boardPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(board),
  });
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
  const res = await fetch(extraWorkPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { entries?: ExtraWorkEntry[] };
  if (!Array.isArray(json.entries)) throw { status: 502, message: 'Bad extrawork response' } satisfies ApiError;
  return json.entries;
}

/** Push local entries; the server merges by id/updatedAt and returns the merged set. */
export async function putSharedExtraWork(entries: ExtraWorkEntry[]): Promise<ExtraWorkEntry[]> {
  const res = await fetch(extraWorkPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries }),
  });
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
}

interface PollStoreAnswer {
  etag?: string;
  data?: unknown;
}

export async function pollSync(): Promise<PollSyncChanges> {
  const res = await fetch(`/api/${TOKEN}/pollsync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ etags: syncEtags }),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { stores?: Partial<Record<SyncStore, PollStoreAnswer>> };
  const stores = json.stores;
  if (!stores) throw { status: 502, message: 'Bad pollsync response' } satisfies ApiError;

  const out: PollSyncChanges = {};
  if (Array.isArray(stores.records?.data)) out.records = stores.records.data as PostRecord[];
  if (Array.isArray(stores.ahjs?.data)) out.ahjs = stores.ahjs.data as Ahj[];
  const board = stores.board?.data as BoardState | undefined;
  if (board && Array.isArray(board.projects)) out.board = board;
  const extrawork = stores.extrawork?.data as { entries?: ExtraWorkEntry[] } | undefined;
  if (extrawork && Array.isArray(extrawork.entries)) out.extrawork = extrawork.entries;

  // Remember etags only after the payload parsed — a half-read answer must
  // not stop the next tick from re-asking.
  for (const key of SYNC_STORES) rememberEtag(key, stores[key]?.etag);
  return out;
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
  const res = await fetch(tokensPath());
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  const json = (await res.json()) as { tokens?: ApiTokenDisplay[] };
  if (!Array.isArray(json.tokens)) throw { status: 502, message: 'Bad tokens response' } satisfies ApiError;
  return json.tokens;
}

/** Mint a token for `username`. The returned `token` is the full secret — show it ONCE. */
export async function generateApiToken(username: string, label?: string): Promise<{ token: string; record: ApiTokenDisplay }> {
  const res = await fetch(tokensPath(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, label }),
  });
  if (!res.ok) throw { status: res.status, message: `HTTP ${res.status}` } satisfies ApiError;
  return (await res.json()) as { token: string; record: ApiTokenDisplay };
}

export async function revokeApiToken(id: string): Promise<{ record: ApiTokenDisplay }> {
  const res = await fetch(tokensPath(), {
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
  const res = await fetch(botConfigPath());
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
  const res = await fetch(botConfigPath(), {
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
  const res = await fetch(botConfigPath(), {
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
  const res = await fetch(apiPath('health'));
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
  const res = await fetch(runSowBotPath(), {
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
