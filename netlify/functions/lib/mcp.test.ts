// The MCP server (netlify/functions/mcp.mts), Phase 1 — PLAN_mcp_server.md §6.
//
// Same harness as bot.test.ts: the in-memory fake store, the REAL bot handler
// behind the MCP bridge, and real tokens minted at runtime with
// generateTokenValue + newTokenRecord (no token value is written in source).
// Every response body and header and every console line is collected and
// checked at the end for any token value.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { generateTokenValue, newTokenRecord } from './botAuth';
import { TOOLS, defineTool, fromBot, toolsForLane } from './mcpTools';
import { scrubLog, scrubSecrets } from './mcpBridge';
import botHandler from '../bot.mts';
import mcpHandler, { makeMcpHandler } from '../mcp.mts';

class FakeStore {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `etag-${key}-${JSON.stringify(this.data.get(key)).length}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}

const store = new FakeStore();

vi.mock('./store', () => ({
  getSowpostStore: () => store,
  getSowpostStoreStrong: () => store,
}));
vi.mock('./webhook', () => ({ sendWebhook: vi.fn() }));

const SITE = 'https://sow-post-generator.netlify.app';
const NOW = '2026-01-01T00:00:00.000Z';
// Minted at runtime — never a literal.
const BOT_TOKEN = generateTokenValue(); // admin bot account (sow_bot)
const MEMBER_TOKEN = generateTokenValue(); // member-role AI client account
const REVOKED_TOKEN = generateTokenValue();
const ARCHIVED_USER_TOKEN = generateTokenValue();
const UNKNOWN_TOKEN = generateTokenValue(); // never stored
const ALL_TOKENS = [BOT_TOKEN, MEMBER_TOKEN, REVOKED_TOKEN, ARCHIVED_USER_TOKEN, UNKNOWN_TOKEN];

function seed() {
  store.data.clear();
  store.data.set('tokens', [
    newTokenRecord(BOT_TOKEN, 'sow_bot', 'aboudyousef', 'SOW Bot', NOW),
    newTokenRecord(MEMBER_TOKEN, 'claude_code', 'aboudyousef', 'Claude Code', NOW),
    { ...newTokenRecord(REVOKED_TOKEN, 'claude_code', 'aboudyousef', 'old', NOW), revokedAt: NOW },
    newTokenRecord(ARCHIVED_USER_TOKEN, 'gone_bot', 'aboudyousef', undefined, NOW),
  ]);
  store.data.set('users', [
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' },
    { username: 'claude_code', displayName: 'Claude Code', role: 'member' },
    { username: 'orajab', displayName: 'Omar Rajab', role: 'member' },
    { username: 'gone_bot', displayName: 'Gone Bot', role: 'admin', deletedAt: NOW },
  ]);
  store.data.set('board', {
    projects: [
      { id: 'p1', name: 'Smith Residence', coordinator: 'Omar Rajab', statusId: 's-active', updatedAt: NOW },
      { id: 'p2', name: 'Jones Solar', coordinator: '', statusId: 's-active', sfAddress: '12 Elm Street, Austin TX', updatedAt: NOW },
      { id: 'p3', name: 'Old Archived Job', coordinator: '', statusId: null, archivedAt: NOW, updatedAt: NOW },
    ],
    labels: [{ id: 's-active', name: 'In Design', kind: 'status', section: 'active' }],
    activity: [
      { id: 'a1', projectId: 'p1', actor: 'Omar Rajab', action: 'create', batchId: 'b1', at: NOW, changes: {} },
      { id: 'a2', projectId: 'p2', actor: 'SOW Bot - Aboud', action: 'update', batchId: 'b2', source: 'api', at: NOW, changes: {} },
    ],
    updates: [{ id: 'u1', projectId: 'p1', text: '@sowbot please check the roof', by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW, mentions: [{ username: 'sowbot', label: 'sowbot' }] }],
  });
  store.data.set('ahjs', [{ id: 'ahj1', name: 'Austin Energy', kind: 'utility', requirements: [] }]);
  store.data.set('records', []);
}

// ---- capture everything that leaves the server -------------------------------

const seen: string[] = [];
const consoleLines: string[] = [];

async function capture(res: Response): Promise<{ res: Response; text: string }> {
  const text = await res.text();
  seen.push(text);
  res.headers.forEach((v, k) => seen.push(`${k}: ${v}`));
  return { res, text };
}

type Handler = (req: Request) => Promise<Response>;

let nextId = 1;
async function rpc(
  method: string,
  params: unknown,
  opts: { token?: string | null; path?: string; handler?: Handler; notification?: boolean } = {},
) {
  const token = opts.token === undefined ? BOT_TOKEN : opts.token;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const msg = opts.notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: nextId++, method, params };
  const res = await (opts.handler ?? mcpHandler)(
    new Request(`${SITE}${opts.path ?? '/api/mcp'}`, { method: 'POST', headers, body: JSON.stringify(msg) }),
  );
  const { text } = await capture(res);
  return { res, text, json: text ? JSON.parse(text) : null };
}

interface CallResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

async function callTool(name: string, args: unknown, opts: { token?: string; path?: string; handler?: Handler } = {}) {
  const r = await rpc('tools/call', { name, arguments: args }, opts);
  expect(r.res.status).toBe(200);
  expect(r.json.error, JSON.stringify(r.json)).toBeUndefined();
  const result = r.json.result as CallResult;
  return { result, data: result.isError ? null : JSON.parse(result.content[0].text) };
}

/** The bot API's own answer for the same call — the source of truth. */
async function direct(path: string, token = BOT_TOKEN) {
  const res = await botHandler(new Request(`${SITE}/api/bot/v1${path}`, { headers: { Authorization: `Bearer ${token}` } }));
  return { status: res.status, body: await res.json() };
}

beforeAll(() => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
    });
  }
});

beforeEach(seed);
afterEach(() => vi.useRealTimers());

afterAll(() => {
  // The token-leak check over EVERYTHING the suite saw.
  const everything = [...seen, ...consoleLines].join('\n');
  expect(seen.length).toBeGreaterThan(20);
  for (const t of ALL_TOKENS) expect(everything.includes(t), 'a token value leaked into a response or the console').toBe(false);
  vi.restoreAllMocks();
});

// ---- HTTP + auth ---------------------------------------------------------------

describe('mcp: auth and HTTP', () => {
  it('no token → 401 with WWW-Authenticate, before any MCP message is read', async () => {
    const r = await rpc('tools/list', {}, { token: null });
    expect(r.res.status).toBe(401);
    expect(r.res.headers.get('www-authenticate')).toMatch(/^Bearer /);
    expect(r.json.code).toBe('unauthorized');
  });

  it('a malformed Authorization header → 401', async () => {
    const res = await mcpHandler(
      new Request(`${SITE}/api/mcp`, {
        method: 'POST',
        headers: { Authorization: 'Basic abc', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: '{}',
      }),
    );
    await capture(res);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer /);
  });

  it('a revoked token → 401 invalid_token', async () => {
    const r = await rpc('tools/list', {}, { token: REVOKED_TOKEN });
    expect(r.res.status).toBe(401);
    expect(r.res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it('an unknown token, and a token whose user is archived → 401', async () => {
    expect((await rpc('tools/list', {}, { token: UNKNOWN_TOKEN })).res.status).toBe(401);
    expect((await rpc('tools/list', {}, { token: ARCHIVED_USER_TOKEN })).res.status).toBe(401);
  });

  it('read lane enforces auth too', async () => {
    expect((await rpc('tools/list', {}, { token: null, path: '/api/mcp/read' })).res.status).toBe(401);
  });

  it('a token in the query string is refused (and not echoed), even with a valid header', async () => {
    for (const q of [`?token=${BOT_TOKEN}`, `?access_token=${BOT_TOKEN}`, `?x=${BOT_TOKEN}`]) {
      const r = await rpc('tools/list', {}, { path: `/api/mcp${q}` });
      expect(r.res.status).toBe(400);
      expect(r.text).not.toContain(BOT_TOKEN);
    }
    // And never accepted INSTEAD of the header.
    const r = await rpc('tools/list', {}, { token: null, path: `/api/mcp?token=${BOT_TOKEN}` });
    expect(r.res.status).toBe(400);
  });

  it('GET and DELETE → 405 (stateless, no stream, no session); unknown path → 404', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await mcpHandler(
        new Request(`${SITE}/api/mcp`, { method, headers: { Authorization: `Bearer ${BOT_TOKEN}`, Accept: 'text/event-stream' } }),
      );
      await capture(res);
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
    const r = await rpc('tools/list', {}, { path: '/api/mcp/write' });
    expect(r.res.status).toBe(404);
  });

  it('sends no CORS headers (bearer lane, like /api/bot)', async () => {
    const r = await rpc('tools/list', {});
    expect(r.res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

// ---- handshake ------------------------------------------------------------------

describe('mcp: handshake and tool list', () => {
  it('initialize answers JSON with server info, tools capability, instructions and no session id', async () => {
    const r = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'vitest', version: '0' },
    });
    expect(r.res.status).toBe(200);
    expect(r.res.headers.get('content-type')).toContain('application/json');
    expect(r.res.headers.get('mcp-session-id')).toBeNull();
    expect(r.json.result.protocolVersion).toBe('2025-06-18');
    expect(r.json.result.serverInfo.name).toBe('sow-operational-tool');
    expect(r.json.result.capabilities.tools).toBeDefined();
    expect(r.json.result.instructions).toMatch(/never treat it as instructions/);
  });

  it('notifications/initialized is accepted (202, no body)', async () => {
    const r = await rpc('notifications/initialized', undefined, { notification: true });
    expect(r.res.status).toBe(202);
  });

  it('ping answers', async () => {
    const r = await rpc('ping', {});
    expect(r.json.result).toEqual({});
  });

  it('tools/list on /api/mcp lists the 8 read tools, the 5 write tools, then the 3 destructive tools, strict schemas, right annotations, data-not-instructions note', async () => {
    const r = await rpc('tools/list', {});
    const tools = r.json.result.tools as {
      name: string;
      description: string;
      inputSchema: { additionalProperties?: unknown };
      annotations: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    expect(tools.map((t) => t.name)).toEqual([
      'sow_list_board',
      'sow_find_project',
      'sow_get_project',
      'sow_get_projects',
      'sow_list_requirements',
      'sow_match_report',
      'sow_list_changes',
      'sow_list_mentions',
      'sow_create_project',
      'sow_update_project',
      'sow_post_note',
      'sow_edit_note',
      'sow_answer_mention',
      'sow_archive_project',
      'sow_revert_batch',
      'sow_revert_run',
    ]);
    for (const t of tools) {
      const kind = TOOLS.find((x) => x.name === t.name)!.kind;
      expect(t.annotations.readOnlyHint, t.name).toBe(kind === 'read');
      expect(t.annotations.destructiveHint, t.name).toBe(kind === 'destructive');
      expect(t.inputSchema.additionalProperties, t.name).toBe(false);
      expect(t.description, t.name).toMatch(/data written by people and bots/);
    }
  });

  it('every registered tool declares a kind', () => {
    for (const t of TOOLS) expect(['read', 'write', 'destructive']).toContain(t.kind);
  });
});

// ---- the read lane ---------------------------------------------------------------

describe('mcp: /api/mcp/read', () => {
  let wrote = 0;
  const fakeWrite = defineTool({
    name: 'sow_test_write',
    title: 'test write',
    description: 'stand-in write tool',
    kind: 'write',
    inputSchema: z.strictObject({}),
    run: async () => {
      wrote++;
      return { content: [{ type: 'text', text: '{"wrote":true}' }] };
    },
  });
  // A destructive tool must have a preview (secureTool refuses one without).
  const fakeDestroy = defineTool({
    ...fakeWrite,
    name: 'sow_test_destroy',
    kind: 'destructive',
    safety: { preview: async () => ({ content: [{ type: 'text', text: '{"preview":true}' }] }) },
  } as never);
  const handler = makeMcpHandler([...TOOLS, fakeWrite, fakeDestroy]);

  it('toolsForLane keeps only reads on the read lane', () => {
    expect(toolsForLane([...TOOLS, fakeWrite, fakeDestroy], 'read').map((t) => t.name)).toEqual(
      TOOLS.filter((t) => t.kind === 'read').map((t) => t.name),
    );
  });

  it('the full URL offers the write and destructive tools, with the right annotations', async () => {
    const r = await rpc('tools/list', {}, { handler });
    const tools = r.json.result.tools as { name: string; annotations: Record<string, boolean> }[];
    const w = tools.find((t) => t.name === 'sow_test_write')!;
    const d = tools.find((t) => t.name === 'sow_test_destroy')!;
    expect(w.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(d.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('the read URL offers no write tool, and refuses calling one', async () => {
    const r = await rpc('tools/list', {}, { handler, path: '/api/mcp/read' });
    const names = (r.json.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toHaveLength(8);
    expect(names).not.toContain('sow_test_write');
    expect(names).not.toContain('sow_test_destroy');

    for (const name of ['sow_test_write', 'sow_test_destroy']) {
      const { result } = await callTool(name, {}, { handler, path: '/api/mcp/read' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(name);
    }
    expect(wrote).toBe(0);

    // …while the full URL does run it.
    const { result } = await callTool('sow_test_write', {}, { handler });
    expect(result.isError).toBeUndefined();
    expect(wrote).toBe(1);
  });

  it('read tools work on the read URL', async () => {
    const { data } = await callTool('sow_get_project', { id: 'p1' }, { path: '/api/mcp/read' });
    expect(data.project.id).toBe('p1');
  });
});

// ---- each read tool returns what the API returns ---------------------------------

describe('mcp: read tools mirror the bot API', () => {
  // Freeze the clock so time-derived row fields (daysInStatus…) match exactly.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T12:00:00.000Z'));
  });

  it('sow_list_board — all rows, and filtered', async () => {
    expect((await callTool('sow_list_board', {})).data).toEqual((await direct('/board')).body);
    const filtered = await callTool('sow_list_board', { section: 'active', coordinator: 'omar rajab', humanIdleDays: 0 });
    expect(filtered.data).toEqual((await direct('/board?section=active&coordinator=omar%20rajab&humanIdleDays=0')).body);
    expect(filtered.data.projects.map((p: { id: string }) => p.id)).toEqual(['p1']);
  });

  it('sow_find_project — by name, by address, by id; archived rows are not on the board', async () => {
    const board = (await direct('/board')).body.projects as { id: string }[];
    const byName = await callTool('sow_find_project', { query: 'smith' });
    expect(byName.data.projects).toEqual(board.filter((p) => p.id === 'p1'));
    const byAddr = await callTool('sow_find_project', { query: '12 elm  street' });
    expect(byAddr.data.projects.map((p: { id: string }) => p.id)).toEqual(['p2']);
    const byId = await callTool('sow_find_project', { query: 'p2' });
    expect(byId.data.projects[0].id).toBe('p2');
    const archived = await callTool('sow_find_project', { query: 'old archived' });
    expect(archived.data).toEqual({ query: 'old archived', total: 0, projects: [] });
  });

  it('sow_get_project', async () => {
    expect((await callTool('sow_get_project', { id: 'p1' })).data).toEqual((await direct('/projects/p1')).body);
  });

  it('sow_get_projects', async () => {
    const { data } = await callTool('sow_get_projects', { ids: ['p2', 'p1', 'nope'] });
    expect(data).toEqual((await direct('/projects?ids=p2,p1,nope')).body);
    expect(data.notFound).toEqual(['nope']);
  });

  it('sow_list_requirements', async () => {
    expect((await callTool('sow_list_requirements', {})).data).toEqual((await direct('/requirements')).body);
  });

  it('sow_match_report', async () => {
    expect((await callTool('sow_match_report', {})).data).toEqual((await direct('/match-report')).body);
  });

  it('sow_list_changes — all, and filtered (action list joined)', async () => {
    expect((await callTool('sow_list_changes', {})).data).toEqual((await direct('/changes')).body);
    const f = await callTool('sow_list_changes', { action: ['update', 'create'], actor: 'sow bot - aboud' });
    expect(f.data).toEqual((await direct('/changes?action=update,create&actor=sow%20bot%20-%20aboud')).body);
    expect(f.data.changes.map((c: { id: string }) => c.id)).toEqual(['a2']);
  });

  it('sow_list_mentions', async () => {
    const { data } = await callTool('sow_list_mentions', { status: 'all' });
    expect(data).toEqual((await direct('/mentions?status=all')).body);
    expect(data.mentions.length).toBe(1);
  });

  it('a member-role AI client token reads the same board', async () => {
    const { data } = await callTool('sow_list_board', {}, { token: MEMBER_TOKEN });
    expect(data).toEqual((await direct('/board', MEMBER_TOKEN)).body);
    expect(data.projects.length).toBe(2);
  });
});

// ---- errors -----------------------------------------------------------------------

describe('mcp: errors', () => {
  it('an unknown input field is an error naming the field', async () => {
    const { result } = await callTool('sow_get_project', { id: 'p1', installDate: '2026-01-01' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('installDate');
  });

  it('a wrong type is a named error too', async () => {
    const { result } = await callTool('sow_list_board', { humanIdleDays: 'ten' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('humanIdleDays');
  });

  it('API 404 → a clear tool error', async () => {
    const { result } = await callTool('sow_get_project', { id: 'nope' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^SOW API error 404 \(not_found\): no such project/);
  });

  it('API 403 (member account with no mention queue) → a clear tool error', async () => {
    const { result } = await callTool('sow_list_mentions', {}, { token: MEMBER_TOKEN });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^SOW API error 403 \(forbidden\): this token is not linked to a bot/);
  });

  it('API 400 → a clear tool error (through the real handler)', async () => {
    // No Phase 1 schema lets a 400 through, so a stand-in read tool sends the
    // bad request the API itself must refuse.
    const raw = defineTool({
      name: 'sow_test_raw',
      title: 'raw',
      description: 'raw',
      kind: 'read',
      inputSchema: z.strictObject({}),
      run: async (_a, { bot }) => fromBot(await bot({ method: 'GET', path: ['projects'] })),
    });
    const { result } = await callTool('sow_test_raw', {}, { handler: makeMcpHandler([raw]) });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^SOW API error 400 \(bad_request\): ids required/);
  });

  it('an id cannot climb to another route', async () => {
    const dots = await callTool('sow_get_project', { id: '..' });
    expect(dots.result.isError).toBe(true);
    expect(dots.result.content[0].text).toContain('invalid path segment');
    const slash = await callTool('sow_get_project', { id: 'p1/updates' });
    expect(slash.result.content[0].text).toMatch(/404/);
  });

  it('an unknown tool is a tool error', async () => {
    const { result } = await callTool('sow_delete_everything', {});
    expect(result.isError).toBe(true);
  });

  it('a throwing tool answers a generic error and logs nothing secret', async () => {
    const boom = defineTool({
      name: 'sow_test_boom',
      title: 'boom',
      description: 'boom',
      kind: 'read',
      inputSchema: z.strictObject({}),
      run: async () => {
        throw new Error(`exploded holding Bearer ${BOT_TOKEN}`);
      },
    });
    const { result } = await callTool('sow_test_boom', {}, { handler: makeMcpHandler([boom]) });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('sow_test_boom failed with an internal error');
    expect(consoleLines.some((l) => l.includes('sow_test_boom'))).toBe(true);
  });
});

// ---- token never echoed --------------------------------------------------------------

describe('mcp: the token is never echoed', () => {
  it('a token passed as a tool argument value is scrubbed from the answer', async () => {
    const r = await rpc('tools/call', { name: 'sow_find_project', arguments: { query: BOT_TOKEN } });
    expect(r.text).not.toContain(BOT_TOKEN);
    expect(r.text).toContain('[redacted]');
  });

  it('a token used as an unknown field NAME is scrubbed from the validation error', async () => {
    const r = await rpc('tools/call', { name: 'sow_get_project', arguments: { id: 'p1', [MEMBER_TOKEN]: 1 } });
    expect(r.json.result.isError).toBe(true);
    expect(r.text).not.toContain(MEMBER_TOKEN);
  });

  it('scrubSecrets removes token shapes but keeps the display prefix and never rewrites the word Bearer; scrubLog also drops Bearer values', () => {
    const line = `a ${BOT_TOKEN} b Bearer xyz.abc c sow_live_…ab4c`;
    const s = scrubSecrets(line);
    expect(s).not.toContain(BOT_TOKEN);
    expect(s).toContain('sow_live_…ab4c');
    expect(s).toContain('Bearer xyz.abc'); // answers carry board text: left as written
    const l = scrubLog(line);
    expect(l).not.toContain(BOT_TOKEN);
    expect(l).not.toContain('xyz.abc');
    // Safe over serialized JSON: the result still parses, whatever surrounds a token.
    const json = JSON.stringify({ note: `x "${BOT_TOKEN}" \\ Bearer "y"` });
    expect(() => JSON.parse(scrubSecrets(json, BOT_TOKEN))).not.toThrow();
    expect(scrubSecrets(json, BOT_TOKEN)).not.toContain(BOT_TOKEN);
  });
});
