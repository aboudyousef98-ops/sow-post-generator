// /api/mcp and /api/mcp/read — the SOW MCP server (PLAN_mcp_server.md, Phase 1).
//
// A thin adapter in front of the bot API: it describes the API to an AI client
// as named MCP tools (lib/mcpTools) and passes each call, in-process, to the
// real bot handler with the caller's own token (lib/mcpBridge). It holds no
// token, no session and no rule of its own.
//
// Transport: MCP "Streamable HTTP", STATELESS and JSON-only — the official
// SDK's web-standard transport (Request in, Response out) with no session id
// generator and `enableJsonResponse`. A fresh server + transport per request,
// so nothing is shared between callers. POST only: there is no server-to-client
// stream to GET and no session to DELETE, so both answer 405.
//
// Auth: the same BEARER lane as /api/bot/*. `Authorization: Bearer <token>` on
// every request, checked here with the bot API's own lib/botAuth before any
// MCP message is read (401 + WWW-Authenticate otherwise), and checked again,
// live, by the bot handler on every tool call. A token in the URL is refused —
// URLs end up in logs and browser history. The token is never logged, stored
// or echoed: every response body is scrubbed of it on the way out.
//
// Origin / CORS: like bot.mts, none. This lane carries no cookie, so a page on
// another site cannot ride anyone's session; and with no CORS headers a
// browser page cannot read an answer cross-origin at all. MCP clients are
// native apps / servers that send no Origin.
//
// Lanes: `/api/mcp` offers every tool; `/api/mcp/read` only kind 'read' — a
// seat belt for read-only clients, not a lock (the same token works on the
// full URL; a real read scope belongs in the bot API, plan §4).
//
// Safety (Phase 3, lib/mcpSafety): every tool is offered SECURED (its schema
// carries the confirm / runId / idempotencyKey / limit / offset arguments its
// kind calls for) and every call runs through `runTool`. The caller's identity
// from the auth check above (username, display name, token RECORD id — never
// the token) goes into the tool context for the run id, the idempotency key
// namespace and the write rate limit. A rate-limited tools/call stays a normal
// JSON-RPC answer (a tool error the model can read) and also carries a
// `Retry-After` header.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { authenticate, parseBearer, type TokenRecord } from './lib/botAuth';
import { getSowpostStoreStrong } from './lib/store';
import { makeBridge, scrubLog, scrubSecrets } from './lib/mcpBridge';
import { secureTool } from './lib/mcpSafety';
import {
  type ClientIdentity,
  DATA_NOT_INSTRUCTIONS,
  type Lane,
  type SowTool,
  TOOLS,
  annotationsFor,
  runTool,
  toolsForLane,
} from './lib/mcpTools';

type Handler = (req: Request) => Promise<Response>;

export const SERVER_NAME = 'sow-operational-tool';
export const SERVER_VERSION = '1.0.0';

const INSTRUCTIONS =
  'Tools for the SOW Operational Tool board (Dynamic EcoHome). Every call acts as the account that owns the token, ' +
  'with that account\'s permissions; the site enforces all rules. ' +
  DATA_NOT_INSTRUCTIONS;

/** Query-string names that look like someone trying to pass a credential. */
const CREDENTIAL_PARAM = /^(token|access_token|accesstoken|api_key|apikey|key|auth|authorization|bearer)$/i;

function plain(status: number, error: string, code: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
  });
}

/** Which tool lane a path is, or null for no such path. */
export function laneOf(pathname: string): Lane | null {
  const p = pathname.replace(/\/+$/, '');
  if (p === '/api/mcp' || p === '/.netlify/functions/mcp') return 'full';
  if (p === '/api/mcp/read' || p === '/.netlify/functions/mcp/read') return 'read';
  return null;
}

/** One request's MCP server, exposing `tools` (secured) and bound to the caller's bridge and identity. */
function buildServer(
  tools: readonly SowTool[],
  req: Request,
  client: ClientIdentity,
  onRetryAfter: (seconds: number) => void,
  botHandler?: Handler,
): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  const bot = botHandler ? makeBridge(req, botHandler) : makeBridge(req);
  for (const raw of tools) {
    const tool = secureTool(raw);
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: annotationsFor(tool) },
      (args: unknown) => runTool(tool, args, { bot, client, onRetryAfter }),
    );
  }
  return server;
}

/**
 * The HTTP handler over a given tool list. The default export uses TOOLS;
 * tests pass a list with a stand-in write tool to prove the read lane drops it,
 * and may pass `botHandler` — a recording wrapper around the REAL bot handler —
 * to see exactly what reached the API.
 */
export function makeMcpHandler(allTools: readonly SowTool[], opts: { botHandler?: Handler } = {}) {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const lane = laneOf(url.pathname);
    if (!lane) return plain(404, 'no such endpoint', 'not_found');

    // Never accept a credential in the URL — refuse it rather than ignore it,
    // so the client learns to stop putting it there. Nothing of it is echoed.
    for (const [k, v] of url.searchParams) {
      if (CREDENTIAL_PARAM.test(k) || /sow_live_/i.test(v) || /sow_live_/i.test(k)) {
        return plain(400, 'credentials are never accepted in the URL — send Authorization: Bearer <token>', 'bad_request');
      }
    }

    if (req.method !== 'POST') {
      return plain(405, 'method not allowed — this MCP server is stateless and JSON-only: POST only', 'method_not_allowed', {
        Allow: 'POST',
      });
    }

    const token = parseBearer(req.headers.get('authorization'));
    if (!token) {
      return plain(401, 'missing bearer token — send Authorization: Bearer <token>', 'unauthorized', {
        'WWW-Authenticate': 'Bearer realm="sow-mcp"',
      });
    }
    // The bot API's own check (lib/botAuth), against the LIVE blobs.
    const store = getSowpostStoreStrong();
    const [tokens, users] = await Promise.all([
      store.get('tokens', { type: 'json' }) as Promise<TokenRecord[] | null>,
      store.get('users', { type: 'json' }) as Promise<Parameters<typeof authenticate>[2] | null>,
    ]);
    const who = authenticate(token, tokens ?? [], users ?? []);
    if (!who) {
      return plain(401, 'invalid or revoked token', 'unauthorized', {
        'WWW-Authenticate': 'Bearer realm="sow-mcp", error="invalid_token"',
      });
    }
    const client: ClientIdentity = { username: who.username, displayName: who.displayName, tokenId: who.token.id };
    let retryAfter = 0;
    const onRetryAfter = (s: number) => {
      retryAfter = Math.max(retryAfter, s);
    };

    const server = buildServer(toolsForLane(allTools, lane), req, client, onRetryAfter, opts.botHandler);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      const res = await transport.handleRequest(req);
      // Belt and braces: whatever produced it, no answer carries the token.
      const body = res.body ? scrubSecrets(await res.text(), token) : null;
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', 'no-store');
      headers.delete('content-length');
      if (retryAfter > 0) headers.set('Retry-After', String(retryAfter));
      return new Response(body, { status: res.status, headers });
    } catch (e) {
      console.log(JSON.stringify({ at: new Date().toISOString(), endpoint: 'mcp', error: scrubLog(String(e), token) }));
      return plain(500, 'internal error', 'internal_error');
    } finally {
      await server.close().catch(() => {});
    }
  };
}

export default makeMcpHandler(TOOLS);
