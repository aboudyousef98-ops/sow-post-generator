// The MCP safety layer (PLAN_mcp_server.md §4, Phase 3). Everything here runs
// at the ONE choke point every tool call passes through — `runTool` in
// mcpTools.ts calls `secureTool` + `runGuarded` + `capAnswer` — and is driven
// only by the tool's declared KIND and flags (SowTool.safety / .page), so a
// tool added later cannot forget any of it:
//
//   kind 'read'         paging (limit/offset) when the tool declares `page`;
//                       the answer-size cap. Nothing else.
//   kind 'write'        + a run id on every real write (X-Bot-Run-Id), the
//                       write rate limit, the answer-size cap; `confirm` when
//                       the tool says THIS call needs it (create with force);
//                       an automatic Idempotency-Key when the tool asks.
//   kind 'destructive'  all of the above, and NOTHING happens without
//                       `confirm: true` — the call answers a preview instead.
//
// The bot API stays the only authority on what a real call may do. A preview
// may PREDICT a refusal (to save the human a pointless confirm), but nothing
// here refuses a real call on a business rule: the API decides, and its answer
// is passed through.
//
// Token hygiene: nothing in this file ever sees the token. A client is known
// by its username and its token RECORD id (already a SHA-256 of the token);
// the record id is hashed once more (clientTag) before it is used in a run id
// or an idempotency key, and is never output, logged or stored as such.

import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BotBridge } from './mcpBridge';
import { scrubSecrets } from './mcpBridge';
import { type ClientIdentity, type SowTool, type ToolContext, type ToolResult, errorResult, okResult } from './mcpToolKit';
import { getSowpostStoreStrong } from './store';

// ---- the limits, in ONE place ------------------------------------------------

/** Real writes one client (account) may make in any rolling 60 seconds. */
export const WRITE_LIMIT_PER_MINUTE = 30;
/** Real writes one client (account) may make in any rolling 24 hours. */
export const WRITE_LIMIT_PER_DAY = 500;
export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * 60_000;
/**
 * The limiter's counters live in the site store (as run-sow-bot's do), ONE blob
 * PER ACCOUNT — `mcp-ratelimit/<username>` — so one client's burst of writes
 * never makes another client's write lose the compare-and-swap (review finding 4).
 */
export const RATE_LIMIT_BLOB = 'mcp-ratelimit';
export const rateLimitKey = (username: string) => `${RATE_LIMIT_BLOB}/${encodeURIComponent(username)}`;
/** Compare-and-swap attempts before a write is refused as "busy" (with a short random wait between them). */
const RESERVE_ATTEMPTS = 12;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How long an automatic idempotency key stays the same for an identical call (see idempotencyKeyFor). */
export const IDEMPOTENCY_WINDOW_MS = 10 * 60_000;

/** Hard cap on the characters of ONE tool answer (all content blocks together). */
export const MAX_ANSWER_CHARS = 100_000;

/** Rows per answer for the list-style read tools: default when `limit` is omitted, and the most `limit` may ask for. */
export const PAGE_LIMITS = {
  board: { defaultLimit: 50, maxLimit: 200 },
  find: { defaultLimit: 10, maxLimit: 50 },
  getProjects: { defaultLimit: 10, maxLimit: 100 },
  requirements: { defaultLimit: 25, maxLimit: 100 },
  changes: { defaultLimit: 100, maxLimit: 500 },
  mentions: { defaultLimit: 50, maxLimit: 200 },
} as const;

/** The bot API's own run-id rule (bot.mts RUN_ID) — mcpSafety.test.ts proves the two agree. */
export const RUN_ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;

/**
 * A token is made of exactly the run-id / key characters, so a confused client
 * could send its token AS a run id or key — which would then be stored in the
 * activity log / idempotency memory and echoed back. Refused by name instead.
 */
export const notTokenShaped = (v: string) => !/sow_live/i.test(v);
const NOT_A_TOKEN = 'must not be (or contain) an API token';

/** Every argument name the safety layer may add to (and strip from) a tool's calls; safetyArgsOf says which ones a given tool has. */
export const SAFETY_ARGS = ['confirm', 'runId', 'idempotencyKey', 'limit', 'offset'] as const;

// ---- client identity → tags --------------------------------------------------

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A one-way per-TOKEN tag (a hash of the token record id, which is itself a hash). */
export function clientTag(client: ClientIdentity): string {
  return sha256(`sow-mcp-client\n${client.tokenId}`);
}

/** The UTC calendar day of `nowMs`, `YYYY-MM-DD`. The run-id day boundary is midnight UTC. */
export const utcDay = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);

/**
 * The automatic run id: `mcp-<UTC date>-<username>-<8 hex of the token tag>`.
 *
 * Why not the plan's bare `mcp-<date>`: `POST /changes/runs/:runId/revert`
 * reverts only entries whose actor is the calling account's DISPLAY NAME (and
 * source api) — so two accounts are kept apart only while their display names
 * differ, and two tokens on ONE account are not kept apart at all. With one
 * shared `mcp-<date>`, a run revert by one client could undo another client's
 * work in those cases. Putting the username AND a per-token tag in the id
 * makes each client's day its own run, whatever the display names are.
 */
export function autoRunId(client: ClientIdentity, nowMs: number): string {
  const user = client.username.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 24) || 'client';
  return `mcp-${utcDay(nowMs)}-${user}-${clientTag(client).slice(0, 8)}`;
}

/** JSON with object keys sorted, so the same arguments in another order give the same key. */
export function canonicalJson(value: unknown): string {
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

/**
 * The Idempotency-Key for one bot-API call of a create / note-post tool.
 *
 * The bot API remembers a key for 24 hours, GLOBALLY (not per token), and
 * answers a replay of the same key + same METHOD/path/body with the original
 * result, and the same key with a different request with 422. So the key is:
 *
 *   mcp-a-<client tag>-<10-minute bucket>-<sha256(method, path, canonical body)>
 *
 *  - Same call retried at once → same key → the API replays; nothing twice.
 *  - A DIFFERENT call → a different body hash → a different key. Since the key
 *    is derived from exactly what is sent, an automatic key can never meet the
 *    API's "same key, different body" 422.
 *  - Per client: the tag is per token, so two clients sending identical bodies
 *    never share a key (nor see each other's replay).
 *  - Not forever: the bucket changes every IDEMPOTENCY_WINDOW_MS (10 min), so
 *    a deliberate identical call later is a new request, not swallowed for 24h.
 *
 * Trade-off, stated plainly: inside one 10-minute bucket a deliberate identical
 * call IS swallowed (the answer says so and tells the AI to pass its own
 * `idempotencyKey` to really repeat it); and a retry that straddles a bucket
 * boundary gets a new key and is NOT deduplicated. What then still stands is
 * the API's own duplicate check on create (409 unless forced) and note upsert
 * (on by default: a repeat edits the same note instead of adding one). A
 * stateless server cannot do better without storing per-call state; JSON-RPC
 * request ids are no help (they restart at 1 per client session).
 *
 * A caller-supplied key is namespaced the same way (`mcp-k-<tag>-<key>`), so
 * one client's key can never replay or block another client's request.
 */
export function idempotencyKeyFor(
  client: ClientIdentity,
  call: { method: string; path: string[]; body?: unknown },
  nowMs: number,
  callerKey?: string,
): string {
  const tag = clientTag(client).slice(0, 16);
  if (callerKey) return `mcp-k-${tag}-${callerKey}`;
  const bucket = Math.floor(nowMs / IDEMPOTENCY_WINDOW_MS);
  const h = sha256(`${call.method}\n${call.path.join('/')}\n${canonicalJson(call.body ?? null)}`).slice(0, 32);
  return `mcp-a-${tag}-${bucket}-${h}`;
}

// ---- the safety arguments (added to the schemas by secureTool) ---------------

const runIdArg = z
  .string()
  .regex(RUN_ID_PATTERN, 'runId must be 1 to 80 characters of letters, digits, ".", "_", ":" or "-"')
  .refine(notTokenShaped, `runId ${NOT_A_TOKEN}`)
  .optional()
  .describe(
    'Optional run id stamped on this write (1-80 of letters, digits . _ : -). Omit it to use the automatic run id: one per ' +
      'client per UTC day (the day changes at midnight UTC), "mcp-YYYY-MM-DD-<account>-<tag>". Every write answer reports the run ' +
      'id it used; sow_revert_run with that id undoes the whole run.',
  );

const confirmArg = z
  .literal(true)
  .optional()
  .describe(
    'Must be exactly the boolean true to really do it. Without it NOTHING is done: you get a preview of what would happen. ' +
      'Show that preview to the human and only call again with confirm: true if they agree.',
  );

const idempotencyKeyArg = z
  .string()
  .regex(IDEMPOTENCY_KEY_PATTERN, 'idempotencyKey must be 1 to 100 characters of letters, digits, ".", "_", ":" or "-"')
  .refine(notTokenShaped, `idempotencyKey ${NOT_A_TOKEN}`)
  .optional()
  .describe(
    'Optional. Without it an automatic key makes an identical retry within 10 minutes a no-op. Pass your own key to control ' +
      'that yourself: the same key + same arguments within 24 hours is a no-op; a new key always writes; the same key with ' +
      'DIFFERENT arguments is refused (422).',
  );

const offsetArg = z.number().int().min(0).max(1_000_000).optional().describe('Rows to skip (for the next page). Default 0.');
const limitArg = (p: { defaultLimit: number; maxLimit: number }) =>
  z.number().int().min(1).max(p.maxLimit).optional().describe(`Most rows to return (default ${p.defaultLimit}, max ${p.maxLimit}).`);

function safetyNote(tool: SowTool): string {
  const limits = `${WRITE_LIMIT_PER_MINUTE} writes a minute and ${WRITE_LIMIT_PER_DAY} a day per client`;
  if (tool.kind === 'destructive') {
    return (
      `\n\nSAFETY: does NOTHING without confirm: true — without it the answer is a preview of exactly what would happen. ` +
      `Show the preview to the human and call again with confirm: true only if they agree. Every real call is stamped with a run ` +
      `id (reported in the answer) and counts toward the write limit (${limits}).`
    );
  }
  if (tool.kind === 'write') {
    return (
      `\n\nSAFETY: every real write is stamped with a run id (reported in the answer; by default one per client per UTC day) ` +
      `and counts toward the write limit (${limits}); dry runs do not count.` +
      (tool.safety?.needsConfirm ? ' Some options need confirm: true (see their descriptions).' : '')
    );
  }
  if (tool.page) {
    return `\n\nLong answers are paged: at most ${tool.page.maxLimit} rows per call (default ${tool.page.defaultLimit}); the answer's \`page\` says how to get the rest.`;
  }
  return '';
}

/** Secured tool → the safety argument names secureTool added to IT (only those are stripped before `run`). */
const ADDED = new WeakMap<SowTool, string[]>();

/** The safety argument names a secured tool carries (empty for a tool that was never secured). */
export const safetyArgsOf = (tool: SowTool): string[] => ADDED.get(tool) ?? [];

/**
 * The tool as the server offers it: its schema extended with the safety
 * arguments its kind and flags call for, its description with the safety
 * rules. Idempotent. Throws if a tool already declares an argument the layer
 * needs to add (a read tool may keep its own e.g. `runId` filter — no safety
 * `runId` is added to a read tool), or could need confirm without a preview.
 */
export function secureTool(tool: SowTool): SowTool {
  if (ADDED.has(tool)) return tool;
  const gated = tool.kind === 'destructive' || !!tool.safety?.needsConfirm;
  if (gated && !tool.safety?.preview) throw new Error(`${tool.name}: a tool that can need confirm must have a preview`);
  const extra: Record<string, z.ZodType> = {};
  if (tool.page) {
    extra.limit = limitArg(tool.page);
    extra.offset = offsetArg;
  }
  if (tool.kind !== 'read') extra.runId = runIdArg;
  if (gated) extra.confirm = confirmArg;
  if (tool.kind !== 'read' && tool.safety?.autoIdempotency) extra.idempotencyKey = idempotencyKeyArg;
  const shape = tool.inputSchema.shape as Record<string, unknown>;
  for (const k of Object.keys(extra)) {
    if (k in shape) throw new Error(`${tool.name}: the argument "${k}" is reserved for the MCP safety layer`);
  }
  const secured: SowTool = {
    ...tool,
    inputSchema: tool.inputSchema.extend(extra) as SowTool['inputSchema'],
    description: tool.description + safetyNote(tool),
  };
  ADDED.set(secured, Object.keys(extra));
  return secured;
}

// ---- results -------------------------------------------------------------------

const PREDICTION_NOTE =
  'Predictions are read from the board as it is right now, as a courtesy. The site itself decides on the real call and its answer is final.';

/** A preview answer: what WOULD happen, and plainly that nothing did. */
export function previewResult(toolName: string, wouldDo: unknown, predictions: string[]): ToolResult {
  return okResult({
    preview: true,
    nothingWasDone: true,
    message:
      `NOTHING WAS DONE — this is only a preview. Show it to the human. Only if they agree, call ${toolName} again with the ` +
      'same arguments plus confirm: true.',
    wouldDo,
    predictions,
    predictionsNote: PREDICTION_NOTE,
  });
}

/** Appends the safety layer's report as its own content block, after the API's answer (which stays block 1, unchanged). */
function withMeta(res: ToolResult, meta: Record<string, unknown>): ToolResult {
  return { ...res, content: [...res.content, { type: 'text', text: JSON.stringify({ mcp: meta }) }] };
}

/** The answer's first block as JSON, or null. */
function firstJson(res: ToolResult): Record<string, unknown> | null {
  try {
    const v = JSON.parse(res.content[0]?.text ?? '');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Pages a list answer: `limit` rows from `offset` of the array at
 * `tool.page.key`, fewer if they would not fit under MAX_ANSWER_CHARS. An
 * answer that fits whole on page one is returned UNTOUCHED (byte-for-byte what
 * the API said); otherwise a `page` object says how many there were, how many
 * came back and the offset for the rest — truncation is never silent.
 */
export function pageResult(tool: SowTool, res: ToolResult, limit?: number, offset?: number): ToolResult {
  if (res.isError || !tool.page) return res;
  const obj = firstJson(res);
  const arr = obj?.[tool.page.key];
  if (!obj || !Array.isArray(arr)) return res;
  const lim = limit ?? tool.page.defaultLimit;
  const off = offset ?? 0;
  const total = arr.length;
  const wanted = arr.slice(off, off + lim);
  // Fit under the hard cap: the rest of the answer + room for `page`, then rows while they fit (at least one).
  let size = JSON.stringify({ ...obj, [tool.page.key]: [] }).length + 800;
  let n = 0;
  for (const row of wanted) {
    const s = JSON.stringify(row).length + 1;
    if (n > 0 && size + s > MAX_ANSWER_CHARS) break;
    size += s;
    n++;
  }
  const rows = wanted.slice(0, n);
  const byteLimited = n < wanted.length;
  if (off === 0 && rows.length === total) return res;
  const nextOffset = off + rows.length < total ? off + rows.length : null;
  const page = {
    total,
    offset: off,
    limit: lim,
    returned: rows.length,
    nextOffset,
    note:
      `TRUNCATED: showing ${rows.length} of ${total} ${tool.page.key} (from offset ${off}).` +
      (nextOffset !== null
        ? ` There are more: call ${tool.name} again with the same arguments and offset: ${nextOffset} for the next page.`
        : off >= total
          ? ' The offset is past the end; there are no more rows.'
          : ' This is the last page.') +
      (byteLimited ? ` Fewer than ${lim} rows came back to keep the answer under ${MAX_ANSWER_CHARS} characters.` : ''),
  };
  return { ...res, content: [{ type: 'text', text: JSON.stringify({ ...obj, [tool.page.key]: rows, page }) }, ...res.content.slice(1)] };
}

/**
 * The last thing every answer passes: every block scrubbed of anything
 * token-shaped, and the whole answer held under MAX_ANSWER_CHARS. Over the cap
 * the first block becomes an explicit `truncated` envelope (the first part of
 * the text, how long it really was, and how to narrow the request).
 */
export function capAnswer(res: ToolResult): ToolResult {
  const content = res.content.map((c) => ({ ...c, text: scrubSecrets(c.text) }));
  const total = content.reduce((n, c) => n + c.text.length, 0);
  if (total <= MAX_ANSWER_CHARS) return { ...res, content };
  const rest = content.slice(1).reduce((n, c) => n + c.text.length, 0);
  const first = content[0]?.text ?? '';
  // The cap is on what is SENT: `partial` is JSON-escaped inside the envelope
  // (every quote and backslash doubles), so measure the serialized envelope and
  // shrink until the whole answer fits.
  const build = (keep: number) =>
    JSON.stringify({
      truncated: true,
      totalChars: first.length,
      shownChars: Math.min(keep, first.length),
      note:
        `TRUNCATED: this answer was ${first.length} characters; the hard cap is ${MAX_ANSWER_CHARS}. Only the first ` +
        `${Math.min(keep, first.length)} characters are shown in "partial" (not valid JSON on their own). Narrow the request ` +
        '(filters, a smaller limit, fewer ids) to get it whole.',
      partial: first.slice(0, keep),
    });
  let keep = Math.max(0, Math.min(first.length, MAX_ANSWER_CHARS - rest - 1500));
  let envelope = build(keep);
  while (keep > 0 && envelope.length + rest > MAX_ANSWER_CHARS) {
    keep = Math.max(0, Math.floor(keep * 0.9) - 100);
    envelope = build(keep);
  }
  return { ...res, content: [{ type: 'text', text: envelope }, ...content.slice(1)] };
}

// ---- the write rate limiter ----------------------------------------------------

interface RateState {
  [username: string]: { writes: string[] };
}

export type RateVerdict = { ok: true } | { ok: false; retryAfterSec: number; reason: 'minute' | 'day' | 'busy' };

type Store = ReturnType<typeof getSowpostStoreStrong>;

const stampMs = (s: string) => Date.parse(s.split('|')[0]);

/**
 * Reserve one write for `username` at `nowMs`, or refuse with how long to
 * wait. The pattern of run-sow-bot.mts's limiter: counters persisted in the
 * site store (so they hold across cold starts and concurrent instances), a
 * compare-and-swap write on the blob's etag, up to RESERVE_ATTEMPTS tries with
 * a short random wait between them. One blob per account (rateLimitKey).
 *
 * WHAT COUNTS (decided here, once): every call that is SENT to the bot API as
 * a real write — reserved before the call goes out, never refunded, so a call
 * the API then refuses (403, 409, 400…) still counts. A client hammering
 * refused writes is exactly what a limit is for, and a refund would need a
 * second racing store write. NOT counted: reads, previews, dry runs, calls the
 * MCP refuses before sending (bad arguments, missing confirm), and calls this
 * limiter itself refuses (so waiting is enough to recover).
 *
 * Windows are ROLLING: any 60 seconds, any 24 hours.
 *
 * Races, honestly: with an etag the write is a true compare-and-swap
 * (Netlify Blobs `onlyIfMatch`), so two concurrent reservations cannot both
 * take the last slot — one fails the swap and re-reads. The copied pattern has
 * one hole: when the store returns no etag it writes unconditionally, and two
 * concurrent writers can then lose one reservation (an UNDERcount, the unsafe
 * direction). Here that branch re-reads and only accepts when its own
 * uniquely-stamped reservation is really in the blob; otherwise it retries.
 * Two writers can still interleave so that both see their stamp and the later
 * blob drops one — narrowing, not closing, the hole on an etag-less store.
 * After RESERVE_ATTEMPTS failed attempts it refuses ('busy') rather than let an unrecorded
 * write through; a store that throws fails the call before anything reaches
 * the API.
 */
export async function reserveWrite(username: string, nowMs: number, store: Store = getSowpostStoreStrong()): Promise<RateVerdict> {
  const key = rateLimitKey(username);
  for (let attempt = 0; attempt < RESERVE_ATTEMPTS; attempt++) {
    // Lost the swap to a parallel write of the SAME account: wait a little, at random, and re-read.
    if (attempt > 0) await pause(5 + Math.random() * 15 * attempt);
    const existing = (await store.getWithMetadata(key, { type: 'json' })) as { data: RateState | null; etag?: string } | null;
    // Prune to the last 24 hours, so the blob cannot grow forever.
    const pruned: RateState = {};
    for (const [user, entry] of Object.entries(existing?.data ?? {})) {
      const kept = (entry?.writes ?? []).filter((s) => nowMs - stampMs(s) < DAY_MS);
      if (kept.length) pruned[user] = { writes: kept };
    }
    const mine = pruned[username]?.writes ?? [];
    const lastMinute = mine.filter((s) => nowMs - stampMs(s) < MINUTE_MS);
    let retry = 0;
    let reason: 'minute' | 'day' = 'minute';
    if (lastMinute.length >= WRITE_LIMIT_PER_MINUTE) {
      const oldest = Math.min(...lastMinute.map(stampMs));
      retry = Math.ceil((MINUTE_MS - (nowMs - oldest)) / 1000);
    }
    if (mine.length >= WRITE_LIMIT_PER_DAY) {
      const oldest = Math.min(...mine.map(stampMs));
      const dayRetry = Math.ceil((DAY_MS - (nowMs - oldest)) / 1000);
      if (dayRetry > retry) {
        retry = dayRetry;
        reason = 'day';
      }
    }
    if (lastMinute.length >= WRITE_LIMIT_PER_MINUTE || mine.length >= WRITE_LIMIT_PER_DAY) {
      return { ok: false, retryAfterSec: Math.max(1, retry), reason };
    }

    const stamp = `${new Date(nowMs).toISOString()}|${randomUUID().slice(0, 8)}`;
    const next: RateState = { ...pruned, [username]: { writes: [...mine, stamp] } };
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON(key, next, cond);
    if (res.modified && (!existing || existing.etag)) return { ok: true };
    if (existing && !existing.etag) {
      const check = (await store.get(key, { type: 'json' })) as RateState | null;
      if (check?.[username]?.writes?.includes(stamp)) return { ok: true };
    }
  }
  return { ok: false, retryAfterSec: 5, reason: 'busy' };
}

// ---- bridges ---------------------------------------------------------------------

/** A bridge that can only read: GET, or a call whose body says dryRun: true. Anything else throws (→ internal error, nothing sent). */
export function readOnlyBridge(bot: BotBridge): BotBridge {
  return async (call) => {
    const dry = !!call.body && typeof call.body === 'object' && (call.body as { dryRun?: unknown }).dryRun === true;
    if (call.method !== 'GET' && !dry) throw new Error('safety: a preview or dry run tried to write');
    return bot(call);
  };
}

/** A bridge that stamps every write call with the run id and, when asked, an idempotency key. */
function stampingBridge(
  bot: BotBridge,
  opts: { runId: string; client: ClientIdentity; nowMs: number; idempotency: boolean; callerKey?: string },
): BotBridge {
  return async (call) => {
    if (call.method === 'GET') return bot(call);
    const headers: Record<string, string> = { ...(call.headers ?? {}), 'X-Bot-Run-Id': opts.runId };
    if (opts.idempotency) headers['Idempotency-Key'] = idempotencyKeyFor(opts.client, call, opts.nowMs, opts.callerKey);
    return bot({ ...call, headers });
  };
}

// ---- the guard -------------------------------------------------------------------

/**
 * One tool call through the safety layer. `rawArgs` were validated by the MCP
 * layer against the SECURED schema; the safety arguments are taken off here
 * and never reach the tool's own `run` (so never the bot API body).
 */
export async function runGuarded(tool: SowTool, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
  // Take off exactly the arguments secureTool added to THIS tool — nothing else.
  const all = { ...((rawArgs ?? {}) as Record<string, unknown>) };
  const safety: Record<string, unknown> = {};
  for (const k of safetyArgsOf(tool)) {
    safety[k] = all[k];
    delete all[k];
  }
  const args = all;
  const { confirm, runId, idempotencyKey, limit, offset } = safety;

  if (tool.kind === 'read') {
    // A read tool gets a bridge that cannot write, whatever its `run` does.
    const res = await tool.run(args as never, { ...ctx, bot: readOnlyBridge(ctx.bot) });
    return pageResult(tool, res, limit as number | undefined, offset as number | undefined);
  }

  const dryRun = args.dryRun === true;
  const gated = tool.kind === 'destructive' || !!tool.safety?.needsConfirm?.(args as never);

  // Not confirmed → a preview, read-only by construction. Not counted, not stamped.
  if (gated && confirm !== true && !dryRun) {
    const preview = tool.safety?.preview;
    if (!preview) return errorResult(`${tool.name} needs confirm: true and offers no preview — nothing was done`);
    const res = await preview(args as never, { ...ctx, bot: readOnlyBridge(ctx.bot) });
    return withMeta(res, {
      preview: true,
      nothingWasDone: true,
      countedAsWrite: false,
      runId: null,
      next: `Show this to the human. Only if they agree, call ${tool.name} again with the same arguments plus confirm: true.`,
    });
  }

  // A dry run writes nothing: read-only bridge, not counted, not stamped.
  if (dryRun) {
    const res = await tool.run(args as never, { ...ctx, bot: readOnlyBridge(ctx.bot) });
    return withMeta(res, { dryRun: true, countedAsWrite: false, runId: null });
  }

  // A real write.
  const nowMs = Date.now();
  const callerRunId = typeof runId === 'string' ? runId : undefined;
  let effectiveRunId = callerRunId ?? autoRunId(ctx.client, nowMs);
  // The API refuses a run revert stamped with the run it reverts; the automatic id steps aside.
  if (!callerRunId && tool.safety?.avoidRunId?.(args as never) === effectiveRunId) effectiveRunId = `${effectiveRunId}.undo`;

  const verdict = await reserveWrite(ctx.client.username, nowMs);
  if (!verdict.ok) {
    ctx.onRetryAfter?.(verdict.retryAfterSec);
    const why =
      verdict.reason === 'busy'
        ? 'the write counter could not be updated (busy)'
        : verdict.reason === 'minute'
          ? `this client already made ${WRITE_LIMIT_PER_MINUTE} writes in the last minute`
          : `this client already made ${WRITE_LIMIT_PER_DAY} writes in the last 24 hours`;
    return errorResult(
      `rate_limited: ${why} (limit: ${WRITE_LIMIT_PER_MINUTE} writes a minute, ${WRITE_LIMIT_PER_DAY} a day per client). ` +
        `Nothing was sent to the SOW API and nothing was written. Retry after ${verdict.retryAfterSec} seconds.\n` +
        JSON.stringify({ code: 'rate_limited', retryAfterSeconds: verdict.retryAfterSec }),
    );
  }

  const bot = stampingBridge(ctx.bot, {
    runId: effectiveRunId,
    client: ctx.client,
    nowMs,
    idempotency: !!tool.safety?.autoIdempotency,
    callerKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
  });
  const res = await tool.run(args as never, { ...ctx, bot });
  const replay = !res.isError && firstJson(res)?.idempotent === true;
  return withMeta(res, {
    runId: effectiveRunId,
    runIdSource: callerRunId ? 'caller' : 'automatic (one per client per UTC day)',
    countedAsWrite: true,
    undoWholeRun: `sow_revert_run with targetRunId "${effectiveRunId}"`,
    ...(confirm === true && gated ? { confirmed: true } : {}),
    ...(replay
      ? {
          idempotentReplay: true,
          note:
            'This exact call was already made (same arguments, same client, within the retry window or under the same idempotencyKey): ' +
            'NOTHING NEW was written; the answer refers to the first call. To really do it again, pass a new idempotencyKey.',
        }
      : {}),
  });
}
