// POST /api/<token>/run-sow-bot — triggers SOW Bot's "notes on demand"
// routine (Aboud / SOW Bot, 2026-11-27): specific projects, or — with an
// empty list — every in-scope project that doesn't have a note yet.
// Browser-facing (Origin + path-token guard), NOT the bearer-token bot lane:
// a human clicks the board button, this proxies the call server-side.
//
// Security note, stated plainly rather than overclaimed: this app has NO
// server-side session/credential check anywhere — src/lib/auth.ts says so
// itself ("this is identity, not hard security"): passwords are verified in
// the BROWSER against a publicly-fetched roster, never by a server endpoint,
// and no session token or cookie is ever issued. So "only signed-in team
// members" cannot be cryptographically enforced here. What IS enforced: the
// same Origin+path-token guard every other function in this app already
// relies on, PLUS a check that `requestedBy` names a real, live roster
// member (rejects a made-up name) — the same security ceiling the rest of
// this site already has, not a weaker one for this one button.
//
// The webhook URL and its Authorization header live ONLY in Netlify env vars
// (SOW_BOT_WEBHOOK_URL / SOW_BOT_WEBHOOK_AUTH), set by Aboud directly via
// `netlify env:set` from values shown in the Grok Bot app — never typed into
// this codebase, never logged, never returned to the browser.

import { z } from 'zod';
import { type BoardBlob, mergeBoard } from './lib/boardMerge';
import { isCancelled, isDone, labelById, type Activity, type Label, type Project } from './lib/botBoard';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { getSowpostStoreStrong, sowpostStoreName } from './lib/store';

type Store = ReturnType<typeof getSowpostStoreStrong>;

const uuid = () => crypto.randomUUID();

// `.strict()` — SOW Bot's own ask #2: "rejects anything else in the body."
const BodySchema = z
  .object({
    // SOW Bot's own stated limit: "up to 40 per click."
    projectIds: z.array(z.string()).max(40).optional(),
    requestedBy: z.string().min(1).max(80),
  })
  .strict();

const MIN_INTERVAL_MS = 60_000; // 1 call per user per 60s
const HOUR_MS = 60 * 60 * 1000;
const HOURLY_CAP = 20; // 20 per user per hour
const WEBHOOK_TIMEOUT_MS = 10_000;

interface RateEntry {
  /** ISO timestamps, pruned to the last hour on every check. */
  calls: string[];
}

function corsHeaders(cors?: string): Record<string, string> {
  if (!cors) return { 'Content-Type': 'application/json' };
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': cors,
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
}

function tooManyRequests(retryAfterSec: number, cors?: string): Response {
  return new Response(
    JSON.stringify({ error: 'Too many requests — wait a bit before running SOW Bot again' }),
    { status: 429, headers: { ...corsHeaders(cors), 'Cache-Control': 'no-store', 'Retry-After': String(Math.max(1, retryAfterSec)) } },
  );
}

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

/** Append-only — mirrors bot.mts's applyToBoard, scoped to just activity so
 *  this function never risks clobbering projects/labels it didn't read. */
async function appendActivity(store: Store, entries: Activity[]): Promise<void> {
  const full: BoardBlob = { projects: [], labels: [], activity: entries as never[], updates: [] };
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('board', { type: 'json' })) as
      | { data: BoardBlob | null; etag?: string }
      | null;
    const merged = mergeBoard(existing?.data ?? null, full);
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('board', merged, cond);
    if (res.modified || (existing && !existing.etag)) return;
  }
  // Losing the /changes trail on a write conflict must never fail the
  // request to SOW Bot itself — best-effort only.
}

/**
 * 1 call per user per 60s, 20 per user per hour (SOW Bot's own ask #6) —
 * persisted in Blobs, not in-memory, so it holds across cold starts and
 * concurrent function instances, not just one warm process.
 */
async function checkAndRecordRateLimit(
  store: Store,
  username: string,
  nowMs: number,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('sowbotrun-ratelimit', { type: 'json' })) as
      | { data: Record<string, RateEntry> | null; etag?: string }
      | null;
    const all = existing?.data ?? {};
    const mine = (all[username]?.calls ?? []).filter((iso) => nowMs - Date.parse(iso) < HOUR_MS);

    const last = mine.length ? Math.max(...mine.map((iso) => Date.parse(iso))) : 0;
    if (last && nowMs - last < MIN_INTERVAL_MS) {
      return { ok: false, retryAfterSec: Math.ceil((MIN_INTERVAL_MS - (nowMs - last)) / 1000) };
    }
    if (mine.length >= HOURLY_CAP) {
      const oldest = Math.min(...mine.map((iso) => Date.parse(iso)));
      return { ok: false, retryAfterSec: Math.ceil((HOUR_MS - (nowMs - oldest)) / 1000) };
    }

    const next = { ...all, [username]: { calls: [...mine, new Date(nowMs).toISOString()] } };
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('sowbotrun-ratelimit', next, cond);
    if (res.modified || (existing && !existing.etag)) return { ok: true };
  }
  // A write conflict after 5 retries fails SAFE — reject rather than let an
  // unrecorded call silently bypass the limit.
  return { ok: false, retryAfterSec: 5 };
}

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;

  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);

  const webhookUrl = process.env.SOW_BOT_WEBHOOK_URL;
  const webhookAuth = process.env.SOW_BOT_WEBHOOK_AUTH;
  if (!webhookUrl || !webhookAuth) return jsonResponse(503, { error: 'SOW Bot webhook is not configured yet' }, cors);

  const rawBody = await readJsonBody(req);
  if (rawBody === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
  const parsedBody = BodySchema.safeParse(rawBody);
  if (!parsedBody.success) return jsonResponse(400, { error: 'bad payload' }, cors);

  const requestedBy = parsedBody.data.requestedBy.trim();
  const dedupedIds = [...new Set(parsedBody.data.projectIds ?? [])];

  const store = getSowpostStoreStrong();

  // "Only signed-in team members" — see the file header for what this can
  // and cannot prove. A made-up name is rejected here; the guard above is
  // what keeps this off the open internet.
  const users =
    ((await store.get('users', { type: 'json' })) as { displayName?: string; deletedAt?: string }[] | null) ?? [];
  const isRealMember = users.some((u) => !u.deletedAt && u.displayName === requestedBy);
  if (!isRealMember) return jsonResponse(403, { error: 'not a recognized signed-in team member' }, cors);

  const now = new Date();
  const rate = await checkAndRecordRateLimit(store, requestedBy, now.getTime());
  if (!rate.ok) return tooManyRequests(rate.retryAfterSec, cors);

  // Validate ids against the LIVE board: must exist (not deleted/archived),
  // not Completed, not Cancelled (SOW Bot's own asks #7) — Hold and
  // everything else still goes through. Dedupe happened above.
  const board = await readBoard(store);
  const projects = board.projects as unknown as Project[];
  const labels = board.labels as unknown as Label[];
  const accepted: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const id of dedupedIds) {
    const p = projects.find((x) => x.id === id);
    if (!p || p.deletedAt || p.archivedAt) {
      skipped.push({ id, reason: 'not found' });
      continue;
    }
    const label = labelById(labels, p.statusId);
    if (isDone(label)) {
      skipped.push({ id, reason: 'Completed' });
      continue;
    }
    if (isCancelled(label)) {
      skipped.push({ id, reason: 'Cancelled' });
      continue;
    }
    accepted.push(id);
  }
  // An EMPTY incoming list is SOW Bot's own "all without a note" case and
  // must still go through with accepted: []. A NON-empty list that ends up
  // fully skipped is a real error worth surfacing instead of queuing nothing.
  if (dedupedIds.length > 0 && accepted.length === 0) {
    return jsonResponse(400, { error: 'none of the selected projects are eligible', skipped }, cors);
  }

  const requestId = uuid(); // SOW Bot's own ask #8 — dedup + tracing on its side.
  const nowIso = now.toISOString();
  const storeName = sowpostStoreName(process.env); // ask #5 — "sowpost" vs "sowpost-test".

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WEBHOOK_TIMEOUT_MS);
  let webhookStatus: number;
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: webhookAuth },
      body: JSON.stringify({ projectIds: accepted, requestedBy, requestId, at: nowIso, store: storeName }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    webhookStatus = res.status;
  } catch {
    clearTimeout(timer);
    console.log(
      JSON.stringify({ at: nowIso, endpoint: 'run-sow-bot', requestId, requestedBy, count: accepted.length, store: storeName, error: 'timeout or network error' }),
    );
    // No automatic retries — SOW Bot's own ask #10.
    return jsonResponse(502, { error: "SOW Bot didn't respond, try again later" }, cors);
  }
  if (webhookStatus < 200 || webhookStatus >= 300) {
    console.log(JSON.stringify({ at: nowIso, endpoint: 'run-sow-bot', requestId, requestedBy, count: accepted.length, store: storeName, webhookStatus }));
    return jsonResponse(502, { error: "SOW Bot didn't respond, try again later" }, cors);
  }

  // /changes log (ask #9) — one entry per accepted project, same batchId.
  // Never the auth header or the full webhook URL, here or in the console.log
  // above — only the status code.
  const activity: Activity[] = accepted.map((projectId) => ({
    id: uuid(),
    projectId,
    actor: requestedBy,
    action: 'sow-bot-run',
    changes: { store: { old: '', new: storeName }, webhookStatus: { old: '', new: String(webhookStatus) } },
    batchId: requestId,
    source: 'api',
    at: nowIso,
  }));
  await appendActivity(store, activity);

  console.log(JSON.stringify({ at: nowIso, endpoint: 'run-sow-bot', requestId, requestedBy, count: accepted.length, store: storeName, webhookStatus }));
  return jsonResponse(200, { queued: true, requestId, accepted, skipped }, cors);
};
