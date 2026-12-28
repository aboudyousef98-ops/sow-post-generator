// The MCP server's ONE way into the site: an in-process call to the bot API
// handler (netlify/functions/bot.mts default export) — PLAN_mcp_server.md §2.
//
// Every tool call becomes a normal `Request` for `/api/bot/v1/...`, carrying
// the CALLER'S OWN `Authorization` header, handed to the real bot handler. So
// every lock, duplicate check, permission, column rule and activity-log entry
// is exactly what SOW Bot gets — there is no second copy of any rule here, and
// the MCP holds no token of its own. The bot handler re-authenticates the
// token LIVE on every call, so a token revoked mid-session stops working on
// the very next tool call.
//
// Token hygiene: the Authorization value is only ever copied from the incoming
// request into the outgoing one. It is never logged, stored, put in a URL or
// returned; `scrubSecrets` below is what every error text passes through.

import botHandler from '../bot.mts';

export type BotMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface BotCall {
  method: BotMethod;
  /** Path segments under /api/bot/v1, UNENCODED — e.g. ['projects', id]. */
  path: string[];
  /** Query parameters; undefined/null/'' values are left out. */
  query?: Record<string, string | number | null | undefined>;
  /** JSON body for POST/PATCH. */
  body?: unknown;
  /**
   * Extra request headers a later phase may send (Phase 3: `X-Bot-Run-Id`,
   * `Idempotency-Key`). Only names in FORWARDABLE_HEADERS get through; the
   * caller's Authorization can never be replaced from here.
   */
  headers?: Record<string, string>;
}

export interface BotResult {
  ok: boolean;
  status: number;
  /** The parsed JSON answer, or null when the answer was not JSON. */
  body: unknown;
}

export type BotBridge = (call: BotCall) => Promise<BotResult>;
type Handler = (req: Request) => Promise<Response>;

const FORWARDABLE_HEADERS = new Set(['x-bot-run-id', 'idempotency-key']);

/** The bot API's own route prefix (bot.mts strips exactly this). */
export const BOT_API_PREFIX = '/api/bot/v1';

/**
 * One path segment, percent-encoded so an id can never become a second
 * segment (`a/b`) or a query (`a?x=`). A dot segment (`.`/`..`) is refused
 * outright: the URL parser would resolve it and climb to another route.
 */
export function encodeSegment(seg: string): string {
  if (seg === '' || seg === '.' || seg === '..') throw new BridgePathError(seg);
  // ':' stays as it is: it is legal in a path segment, run ids may contain it,
  // and the bot router does not percent-decode segments (a `%3A` would never
  // match the run id it stands for).
  return encodeURIComponent(seg).replace(/%3A/gi, ':');
}

export class BridgePathError extends Error {
  constructor(seg: string) {
    super(`invalid path segment ${JSON.stringify(seg)}`);
    this.name = 'BridgePathError';
  }
}

/** The bot API URL for `call`, on the same origin as the incoming request. */
export function botUrl(origin: string, call: Pick<BotCall, 'path' | 'query'>): string {
  const url = new URL(`${BOT_API_PREFIX}/${call.path.map(encodeSegment).join('/')}`, origin);
  for (const [k, v] of Object.entries(call.query ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/**
 * A bridge bound to one incoming MCP request: it reuses that request's origin
 * and its Authorization header, nothing else from it. `handler` is the real bot
 * handler; tests may pass it explicitly but use the real one too.
 */
export function makeBridge(incoming: Request, handler: Handler = botHandler): BotBridge {
  const authorization = incoming.headers.get('authorization') ?? '';
  const origin = new URL(incoming.url).origin;
  return async (call) => {
    const headers = new Headers();
    for (const [k, v] of Object.entries(call.headers ?? {})) {
      if (FORWARDABLE_HEADERS.has(k.toLowerCase())) headers.set(k, v);
    }
    headers.set('Authorization', authorization);
    let body: string | undefined;
    if (call.body !== undefined && call.method !== 'GET') {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(call.body);
    }
    const res = await handler(new Request(botUrl(origin, call), { method: call.method, headers, body }));
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { ok: res.ok, status: res.status, body: parsed };
  };
}

// ---- secret scrubbing --------------------------------------------------------

// A real token is `sow_live_` + 43 base64url characters (botAuth
// generateTokenValue); 20+ catches it and leaves short look-alikes alone.
const TOKEN_SHAPE = /sow_live_[A-Za-z0-9_-]{20,}/g;
const BEARER_SHAPE = /\bBearer\s+[^\s"',;\\]+/gi;

/**
 * `text` with the caller's exact token (when given) and anything shaped like a
 * real SOW token replaced. Safe to run over serialized JSON: a token is made
 * only of `[A-Za-z0-9_-]`, so a replacement can never cut through a JSON
 * escape or a quote. It does NOT touch the word "Bearer": answers carry board
 * text written by people ("the bearer of this permit…"), and rewriting that
 * would corrupt data — and once broke the JSON itself (review finding 1).
 */
export function scrubSecrets(text: string, token?: string | null): string {
  let out = text;
  if (token && token.length >= 8) out = out.split(token).join('[redacted]');
  return out.replace(TOKEN_SHAPE, 'sow_live_[redacted]');
}

/**
 * For LOG LINES and thrown-error text only (never for answers that carry board
 * data): scrubSecrets plus any `Bearer <value>`, in case an error message
 * quotes a request header.
 */
export function scrubLog(text: string, token?: string | null): string {
  return scrubSecrets(text, token).replace(BEARER_SHAPE, 'Bearer [redacted]');
}
