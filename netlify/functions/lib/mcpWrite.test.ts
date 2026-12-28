// The MCP server's write tools (netlify/functions/lib/mcpWriteTools.ts),
// Phase 2 — PLAN_mcp_server.md §6.
//
// Same harness as mcp.test.ts: the in-memory fake store, the REAL bot handler
// behind the MCP bridge, tokens minted at runtime (never literals). Every
// response and console line is collected and checked at the end for any token.
//
// The CONTRACT TEST at the bottom is the one that matters: it walks the zod
// schema of every write tool and proves, field by field, that the bot API on
// this branch actually UNDERSTOOD the field — the bot API's PATCH silently
// ignores names it does not know, so "it answered 200" proves nothing.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { generateTokenValue, newTokenRecord } from './botAuth';
import { TOOLS, type SowTool } from './mcpTools';
import { safetyArgsOf } from './mcpSafety';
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
const BOT_TOKEN = generateTokenValue(); // admin account registered as the bot (sow_bot)
const MEMBER_TOKEN = generateTokenValue(); // member-role AI client account (claude_code)
const ALL_TOKENS = [BOT_TOKEN, MEMBER_TOKEN];

const WRITE_TOOLS = TOOLS.filter((t) => t.kind === 'write');
const DESTRUCTIVE_TOOLS = TOOLS.filter((t) => t.kind === 'destructive');

function seed() {
  store.data.clear();
  store.data.set('tokens', [
    newTokenRecord(BOT_TOKEN, 'sow_bot', 'aboudyousef', 'SOW Bot', NOW),
    newTokenRecord(MEMBER_TOKEN, 'claude_code', 'aboudyousef', 'Claude Code', NOW),
  ]);
  store.data.set('users', [
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' },
    { username: 'claude_code', displayName: 'Claude Code', role: 'member' },
    { username: 'orajab', displayName: 'Omar Rajab', role: 'member' },
  ]);
  store.data.set('board', {
    projects: [
      { id: 'p1', name: 'Smith Residence', coordinator: 'Omar Rajab', statusId: 's-design', updatedAt: NOW, sourceUrl: 'https://slack.example.com/archives/C1/p100' },
      { id: 'p2', name: 'Jones Solar', coordinator: '', statusId: 's-design', updatedAt: NOW },
      { id: 'p-done', name: 'Finished Job Co', coordinator: '', statusId: 's-done', updatedAt: NOW },
      { id: 'p-arch', name: 'Archived Zed Company', coordinator: '', statusId: 's-design', archivedAt: NOW, updatedAt: NOW },
    ],
    labels: [
      { id: 's-design', columnKey: 'status', name: 'In Design', isDefault: true },
      { id: 's-pd', columnKey: 'status', name: 'Pre-Design', predesign: true },
      { id: 's-done', columnKey: 'status', name: 'Completed', isDone: true },
      { id: 'pd-new', columnKey: 'predesign', name: 'Needs SVT', isDefault: true },
      { id: 'pd-done', columnKey: 'predesign', name: 'SVT Done' },
      { id: 'ph-design', columnKey: 'phase', name: 'Design' },
      { id: 'ph-sched', columnKey: 'phase', name: 'Schedule' },
    ],
    // The coordinator column is restricted to one named account: a member token is held to it.
    columnPerms: [{ columnKey: 'coordinator', editors: ['aboudyousef'] }],
    activity: [],
    updates: [
      { id: 'u-bot', projectId: 'p1', text: 'Original bot note', by: 'SOW Bot - Aboud', at: NOW, kind: 'note', updatedAt: NOW },
      { id: 'u-mem', projectId: 'p2', text: 'Original member note', by: 'Claude Code', at: NOW, kind: 'note', updatedAt: NOW },
      // Addressed to the bot (a mention): the answer_mention target; written by a person.
      { id: 'u-ask', projectId: 'p1', text: '@sowbot please check the roof', by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW, mentions: [{ username: 'sowbot', label: 'sowbot' }] },
      { id: 'u-ask-arch', projectId: 'p-arch', text: '@sowbot is this one dead?', by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW, mentions: [{ username: 'sowbot', label: 'sowbot' }] },
      { id: 'u-arch', projectId: 'p-arch', text: 'Old bot note', by: 'SOW Bot - Aboud', at: NOW, kind: 'note', updatedAt: NOW },
    ],
  });
  store.data.set('ahjs', []);
  store.data.set('records', []);
}

// ---- capture everything that leaves the server -------------------------------

const seen: string[] = [];
const consoleLines: string[] = [];

type Handler = (req: Request) => Promise<Response>;
let nextId = 1;

async function rpc(method: string, params: unknown, opts: { token?: string; path?: string } = {}) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${opts.token ?? BOT_TOKEN}`,
  };
  const res = await (mcpHandler as Handler)(
    new Request(`${SITE}${opts.path ?? '/api/mcp'}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    }),
  );
  const text = await res.text();
  seen.push(text);
  res.headers.forEach((v, k) => seen.push(`${k}: ${v}`));
  return { res, text, json: JSON.parse(text) };
}

interface ToolOut {
  isError: boolean;
  text: string;
  meta?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The parsed JSON answer (success) — or null on an error. */
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function call(name: string, args: unknown, opts: { token?: string; path?: string } = {}): Promise<ToolOut> {
  const r = await rpc('tools/call', { name, arguments: args }, opts);
  expect(r.res.status).toBe(200);
  const result = r.json.result as { content: { text: string }[]; isError?: boolean };
  expect(result, r.text).toBeDefined();
  const text = result.content[0].text;
  // Block 2 (Phase 3) is the safety layer's own report: run id, counted, preview…
  const meta = result.content[1] ? JSON.parse(result.content[1].text).mcp : undefined;
  return { isError: !!result.isError, text, data: result.isError ? null : JSON.parse(text), meta };
}

interface ApiOut {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Straight to the bot API — the source of truth the tool answers are compared to. */
async function api(method: string, path: string, body?: unknown, token = BOT_TOKEN, extraHeaders: Record<string, string> = {}): Promise<ApiOut> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await botHandler(new Request(`${SITE}/api/bot/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  seen.push(text);
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** The whole store, serialized — equal before and after means nothing was written.
 *  The `tokens` blob is left out: every authenticated request touches the token's
 *  lastUsedAt (fire-and-forget, bot.mts), which is not a write the tool made. So is
 *  `mcp-ratelimit/<account>` (Phase 3): a real write the API then refuses still counts toward
 *  the write limit — that bookkeeping is the limiter's, not board data. */
const isBookkeeping = (k: string) => k === 'tokens' || k.startsWith('mcp-ratelimit');
const BOOKKEEPING = { has: isBookkeeping };
const snapshot = () => JSON.stringify([...store.data.entries()].filter(([k]) => !BOOKKEEPING.has(k)));
/** Board data only: also without the API's idempotency memory (Phase 3 sends automatic keys). */
const dataOnly = () => [...store.data.entries()].filter(([k]) => !BOOKKEEPING.has(k) && k !== 'idempotency');

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
/** An answer with its fresh ids, timestamps and the Date.now()-based row position masked, so two runs of one request compare equal. */
const norm = (v: unknown) => JSON.stringify(v).replace(UUID, '<id>').replace(ISO_TIME, (t) => (t === NOW ? t : '<time>')).replace(/"position":\d{12,}/g, '"position":<ms>');

const boardOf = () => store.data.get('board') as { projects: any[]; updates: any[]; activity: any[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
const project = (id: string) => boardOf().projects.find((p) => p.id === id);
const update = (id: string) => boardOf().updates.find((u) => u.id === id);

beforeAll(() => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
    });
  }
});

beforeEach(seed);

afterAll(() => {
  const everything = [...seen, ...consoleLines].join('\n');
  expect(seen.length).toBeGreaterThan(50);
  for (const t of ALL_TOKENS) expect(everything.includes(t), 'a token value leaked into a response or the console').toBe(false);
  vi.restoreAllMocks();
});

// ---- tools/list ----------------------------------------------------------------

/** Every JSON-Schema node that describes an object, with where it is. */
function objectNodes(node: any, at = '$'): { at: string; node: any }[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!node || typeof node !== 'object') return [];
  const out: { at: string; node: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (node.type === 'object' || node.properties) out.push({ at, node });
  for (const [k, v] of Object.entries(node.properties ?? {})) out.push(...objectNodes(v, `${at}.${k}`));
  if (node.items) out.push(...objectNodes(node.items, `${at}[]`));
  for (const k of ['anyOf', 'oneOf', 'allOf'] as const) (node[k] ?? []).forEach((v: unknown, i: number) => out.push(...objectNodes(v, `${at}.${k}${i}`)));
  return out;
}

const PHASE2_ADVERTISED = {
  sow_create_project: [
    'name', 'status', 'preDesignStatus', 'phase', 'coordinator', 'svtPartner', 'flagReasons', 'designedDate', 'sourceUrl',
    'sfAddress', 'requestedBy', 'sfNotes', 'ahj', 'dryRun',
  ],
  sow_update_project: [
    'id', 'status', 'preDesignStatus', 'phase', 'coordinator', 'svtPartner', 'flagReasons', 'sourceUrl', 'sfAddress', 'stars',
    'designedDate', 'redesign', 'redesignTypes', 'redesignDriver', 'redesignNote', 'redesignSource', 'redesignWaitingOn',
    'redesignHcoSigned', 'redesignConflict', 'ahj', 'sfNotes', 'dryRun',
  ],
  sow_post_note: ['projectId', 'text', 'headline', 'events', 'appendEvents', 'answers', 'upsert', 'dryRun'],
  sow_edit_note: ['projectId', 'updateId', 'text', 'headline', 'events', 'appendEvents', 'answers', 'dryRun'],
  sow_answer_mention: ['updateId', 'dryRun'],
} as Record<string, string[]>;

/** Phase 3 additions to the write tools: `force` on create (an API field), and the safety layer's own arguments. */
const PHASE3_SAFETY = {
  sow_create_project: ['force', 'runId', 'confirm', 'idempotencyKey'],
  sow_update_project: ['runId'],
  sow_post_note: ['runId', 'idempotencyKey'],
  sow_edit_note: ['runId'],
  sow_answer_mention: ['runId'],
} as Record<string, string[]>;

const PHASE3_DESTRUCTIVE = {
  sow_archive_project: ['id', 'runId', 'confirm'],
  sow_revert_batch: ['batchId', 'runId', 'confirm'],
  sow_revert_run: ['targetRunId', 'runId', 'confirm'],
} as Record<string, string[]>;

describe('mcp write tools: tools/list', () => {
  it('lists exactly the five write tools then the three destructive tools after the reads, with exactly the fields the API on this branch understands plus the safety arguments', async () => {
    const r = await rpc('tools/list', {});
    const tools = r.json.result.tools as { name: string; description: string; annotations: Record<string, boolean>; inputSchema: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    const writes = tools.filter((t) => !TOOLS.find((x) => x.name === t.name && x.kind === 'read'));
    expect(writes.map((t) => t.name)).toEqual([...Object.keys(PHASE2_ADVERTISED), ...Object.keys(PHASE3_DESTRUCTIVE)]);
    for (const t of writes) {
      const destructive = t.name in PHASE3_DESTRUCTIVE;
      const fields = destructive ? PHASE3_DESTRUCTIVE[t.name] : [...PHASE2_ADVERTISED[t.name], ...(PHASE3_SAFETY[t.name] ?? [])];
      expect(Object.keys(t.inputSchema.properties).sort(), t.name).toEqual([...fields].sort());
      expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: destructive });
      expect(t.description, t.name).toMatch(/data written by people and bots/);
    }
    // No reviewer/address field in any MCP schema (not offered through MCP yet, though the bot API has them since feat/bot-reviewer-address).
    const everyKey = JSON.stringify(writes.map((t) => t.inputSchema));
    for (const banned of ['reviewer', 'address"', 'overwriteAddress']) expect(everyKey, banned).not.toContain(`"${banned.replace('"', '')}":`);
  });

  it('additionalProperties is false at EVERY object level, and no zod field is silently missing from the JSON schema', async () => {
    const r = await rpc('tools/list', {});
    const tools = r.json.result.tools as { name: string; inputSchema: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const tool of WRITE_TOOLS) {
      const listed = tools.find((t) => t.name === tool.name)!;
      const nodes = objectNodes(listed.inputSchema);
      expect(nodes.length).toBeGreaterThan(0);
      for (const { at, node } of nodes) expect(node.additionalProperties, `${tool.name} ${at}`).toBe(false);
      // Every path the zod schema declares appears in the JSON schema.
      // A nullable object (sow_update_project ahj) is rendered as anyOf [object, null]; the anyOfN hop is not a field.
      const jsonPaths = new Set(nodes.flatMap(({ at, node }) => Object.keys(node.properties ?? {}).map((k) => `${at.replace(/\.(anyOf|oneOf|allOf)\d+/g, '')}.${k}`)));
      for (const path of schemaPaths(tool)) {
        expect(jsonPaths.has(`$.${path.replace(/\./g, '.').replace(/\[\]\./g, '[].')}`), `${tool.name} ${path} missing from tools/list`).toBe(true);
      }
    }
  });

  it('the write tools are NOT offered, and not callable, on /api/mcp/read', async () => {
    const r = await rpc('tools/list', {}, { path: '/api/mcp/read' });
    const names = (r.json.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toHaveLength(8);
    for (const w of WRITE_TOOLS) expect(names).not.toContain(w.name);
    const before = snapshot();
    const out = await call('sow_create_project', { name: 'Sneaky Row' }, { path: '/api/mcp/read' });
    expect(out.isError).toBe(true);
    expect(snapshot()).toBe(before);
  });
});

// ---- each tool writes, and answers what the API answers --------------------------

/**
 * Run the same request twice on identical seeds: once straight at the bot API,
 * once through the tool. The stores must end up the same and the answers must
 * be the same (ids and timestamps masked).
 */
async function parity(tool: string, args: unknown, apiCall: { method: string; path: string; body?: unknown }, token = BOT_TOKEN) {
  // Tool first (Phase 3): its answer reports the run id it stamped, which the
  // direct API call then sends too, so the two activity logs compare equal.
  seed();
  const viaTool = await call(tool, args, { token });
  const toolStore = norm(dataOnly());
  expect(viaTool.meta?.runId, 'a write answer reports its run id').toMatch(/^mcp-\d{4}-\d{2}-\d{2}-/);
  seed();
  const viaApi = await api(apiCall.method, apiCall.path, apiCall.body, token, { 'X-Bot-Run-Id': viaTool.meta.runId });
  const apiStore = norm(dataOnly());
  expect(viaApi.status).toBeLessThan(300);
  expect(viaTool.isError, viaTool.text).toBe(false);
  expect(norm(viaTool.data)).toBe(norm(viaApi.body));
  expect(toolStore).toBe(apiStore);
  // Leave the store as the TOOL left it, for the caller's own checks.
  seed();
  return (await call(tool, args, { token })).data;
}

describe('mcp write tools: each one writes, and answers what the API answers', () => {
  it('sow_create_project → POST /projects', async () => {
    const args = { name: 'Brand New Roof Job', status: 'pre-design', coordinator: 'omar rajab', flagReasons: ['kw15'], sfNotes: { alerts: 'Call first' } };
    const data = await parity('sow_create_project', args, { method: 'POST', path: '/projects', body: args });
    // Written: the row is on the board, under the roster's spelling, and a follow-up read sees it.
    const row = project(data.project.id);
    expect(row).toMatchObject({ name: 'Brand New Roof Job', coordinator: 'Omar Rajab', statusId: 's-pd', flagReasons: ['kw15'], createdBy: 'SOW Bot - Aboud' });
    expect(row.sfNotes).toEqual({ alerts: 'Call first' });
    const read = await call('sow_get_project', { id: data.project.id });
    expect(read.data.project.name).toBe('Brand New Roof Job');
    expect(data.sfNotesFilled).toEqual(['alerts']);
  });

  it('sow_update_project → PATCH /projects/:id', async () => {
    const args = { id: 'p2', status: 'Pre-Design', stars: 4, flagReasons: ['kw20'], ahj: { name: 'Harris County', type: 'COUNTY', floodZone: 'AE' } };
    const { id, ...body } = args;
    const data = await parity('sow_update_project', args, { method: 'PATCH', path: `/projects/${id}`, body });
    expect(project('p2')).toMatchObject({ statusId: 's-pd', rating: 4, flagReasons: ['kw20'], ahj: { name: 'Harris County', type: 'COUNTY', floodZone: 'AE' } });
    expect(data.project.status).toBe('Pre-Design');
    // clearing with null goes through too
    const cleared = await call('sow_update_project', { id: 'p2', stars: null, ahj: null });
    expect(cleared.isError, cleared.text).toBe(false);
    expect(project('p2').rating).toBeNull();
    expect(project('p2').ahj).toBeUndefined();
  });

  it('sow_update_project: sfNotes fills empty sections only and reports what it skipped', async () => {
    await call('sow_update_project', { id: 'p2', sfNotes: { alerts: 'first' } });
    const again = await call('sow_update_project', { id: 'p2', sfNotes: { alerts: 'second', ahjDesign: 'new section' } });
    expect(again.data.sfNotesFilled).toEqual(['ahjDesign']);
    expect(again.data.sfNotesSkipped).toEqual(['alerts']);
    expect(project('p2').sfNotes).toEqual({ alerts: 'first', ahjDesign: 'new section' });
  });

  it('sow_post_note → POST /projects/:id/updates: upsert is ON by default and edits this account\'s own note', async () => {
    const args = { projectId: 'p1', text: 'Today: waiting on the utility', headline: 'Utility pending', appendEvents: [{ id: 'e1', date: '2026-02-03', type: 'ahj-utility', summary: 'Sent to utility' }] };
    const { projectId, ...rest } = args;
    const data = await parity('sow_post_note', args, { method: 'POST', path: `/projects/${projectId}/updates`, body: { ...rest, upsert: true } });
    // The bot already had u-bot on p1: it was edited in place, not stacked.
    expect(data).toMatchObject({ result: 'updated', created: false });
    expect(update('u-bot')).toMatchObject({ text: 'Today: waiting on the utility', headline: 'Utility pending' });
    expect(update('u-bot').events).toHaveLength(1);
    expect(boardOf().updates.filter((u) => u.projectId === 'p1' && u.by === 'SOW Bot - Aboud')).toHaveLength(1);
  });

  it('sow_post_note: a project with no note of this account gets a new one (201 created); upsert:false always adds another', async () => {
    const first = await call('sow_post_note', { projectId: 'p2', text: 'bot note one' });
    expect(first.data).toMatchObject({ result: 'created', created: true });
    const second = await call('sow_post_note', { projectId: 'p2', text: 'bot note two' });
    expect(second.data.result).toBe('updated');
    const third = await call('sow_post_note', { projectId: 'p2', text: 'bot note three', upsert: false });
    expect(third.data.update.text).toBe('bot note three');
    expect(boardOf().updates.filter((u) => u.projectId === 'p2' && u.by === 'SOW Bot - Aboud')).toHaveLength(2);
    // Notes are still open on a Done row.
    expect((await call('sow_post_note', { projectId: 'p-done', text: 'closing remark' })).isError).toBe(false);
  });

  it('sow_edit_note → PATCH /projects/:id/updates/:updateId', async () => {
    const args = { projectId: 'p1', updateId: 'u-bot', text: 'Edited text', headline: 'New headline', events: [{ date: '2026-02-03', type: 'survey', summary: 'Survey done' }] };
    const { projectId, updateId, ...body } = args;
    const data = await parity('sow_edit_note', args, { method: 'PATCH', path: `/projects/${projectId}/updates/${updateId}`, body });
    expect(data.update.text).toBe('Edited text');
    expect(update('u-bot')).toMatchObject({ text: 'Edited text', headline: 'New headline', editedBy: 'SOW Bot - Aboud' });
    // headline: null clears it
    await call('sow_edit_note', { projectId: 'p1', updateId: 'u-bot', headline: null });
    expect(update('u-bot').headline).toBeUndefined();
  });

  it('sow_answer_mention → POST /mentions/:updateId/answer', async () => {
    const data = await parity('sow_answer_mention', { updateId: 'u-ask' }, { method: 'POST', path: '/mentions/u-ask/answer', body: {} });
    expect(data.result).toBe('answered');
    const open = await call('sow_list_mentions', { status: 'open' });
    expect(open.data.mentions.map((m: { updateId: string }) => m.updateId)).not.toContain('u-ask');
    // Answering again is harmless; an archived project's request can still be answered.
    expect((await call('sow_answer_mention', { updateId: 'u-ask' })).data.result).toBe('already_answered');
    expect((await call('sow_answer_mention', { updateId: 'u-ask-arch' })).data.result).toBe('answered');
  });

  it('a member-role token writes what a member may write', async () => {
    const member = { token: MEMBER_TOKEN };
    const created = await call('sow_create_project', { name: 'Member Made Job' }, member);
    expect(created.isError, created.text).toBe(false);
    expect(project(created.data.project.id).createdBy).toBe('Claude Code');
    expect((await call('sow_update_project', { id: 'p2', stars: 3, designedDate: '2026-03-04' }, member)).isError).toBe(false);
    expect(project('p2')).toMatchObject({ rating: 3, designedDate: '2026-03-04', updatedBy: 'Claude Code' });
    expect((await call('sow_post_note', { projectId: 'p2', text: 'member note' }, member)).data.result).toBe('updated'); // its own u-mem
    expect(update('u-mem').text).toBe('member note');
    expect((await call('sow_edit_note', { projectId: 'p2', updateId: 'u-mem', text: 'member edit' }, member)).isError).toBe(false);
    expect(update('u-mem').text).toBe('member edit');
  });
});

// ---- refusals come back as clear tool errors -------------------------------------

describe('mcp write tools: refusals', () => {
  const body = { name: 'x' };

  it('an unknown field is an error that names the field, and nothing is written (every tool, nested objects too)', async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ['sow_create_project', { ...body, colour: 'red' }, 'colour'],
      ['sow_update_project', { id: 'p1', stars: 3, colour: 'red' }, 'colour'],
      ['sow_post_note', { projectId: 'p1', text: 't', colour: 'red' }, 'colour'],
      ['sow_edit_note', { projectId: 'p1', updateId: 'u-bot', text: 't', colour: 'red' }, 'colour'],
      ['sow_answer_mention', { updateId: 'u-ask', colour: 'red' }, 'colour'],
      // nested objects are strict too
      ['sow_create_project', { ...body, ahj: { name: 'A', type: 'CITY', reviewer: 'x' } }, 'reviewer'],
      ['sow_update_project', { id: 'p1', sfNotes: { alerts: 'a', ahjNotes: 'typo' } }, 'ahjNotes'],
      ['sow_post_note', { projectId: 'p1', text: 't', events: [{ date: '2026-01-01', type: 'other', summary: 's', ur1: 'https://x.test' }] }, 'ur1'],
      ['sow_edit_note', { projectId: 'p1', updateId: 'u-bot', appendEvents: [{ date: '2026-01-01', type: 'other', summary: 's', colour: 'red' }] }, 'colour'],
    ];
    const before = snapshot();
    for (const [tool, args, field] of cases) {
      const out = await call(tool, args);
      expect(out.isError, tool).toBe(true);
      expect(out.text, `${tool} should name ${field}`).toContain(field);
    }
    expect(snapshot()).toBe(before);
  });

  it('reviewer, address and overwriteAddress (not offered through MCP yet) are named errors, never forwarded', async () => {
    const before = snapshot();
    for (const field of ['reviewer', 'address', 'overwriteAddress']) {
      for (const [tool, args] of [
        ['sow_create_project', { name: 'Rev Test' }],
        ['sow_update_project', { id: 'p1', stars: 2 }],
      ] as [string, Record<string, unknown>][]) {
        const out = await call(tool, { ...args, [field]: field === 'overwriteAddress' ? true : 'x' });
        expect(out.isError, `${tool} ${field}`).toBe(true);
        expect(out.text).toContain(field);
      }
    }
    expect(snapshot()).toBe(before);
  });

  it('`force` (Phase 3) does nothing without confirm: true — a preview, no row; with confirm the duplicate is created', async () => {
    const before = snapshot();
    const out = await call('sow_create_project', { name: 'Smith Residence', force: true });
    expect(out.isError).toBe(false);
    expect(out.data).toMatchObject({ preview: true, nothingWasDone: true });
    expect(boardOf().projects).toHaveLength(4);
    expect(snapshot()).toBe(before);
    const done = await call('sow_create_project', { name: 'Smith Residence', force: true, confirm: true });
    expect(done.isError, done.text).toBe(false);
    expect(boardOf().projects).toHaveLength(5);
  });

  it('row_locked: a Done row and an archived row refuse field changes (and an archived row refuses notes)', async () => {
    const before = snapshot();
    const done = await call('sow_update_project', { id: 'p-done', stars: 2 });
    expect(done.isError).toBe(true);
    expect(done.text).toContain('row_locked');
    expect(done.text).toContain('"rowState":"done"');
    const arch = await call('sow_update_project', { id: 'p-arch', stars: 2 });
    expect(arch.isError).toBe(true);
    expect(arch.text).toContain('row_locked');
    expect(arch.text).toContain('"rowState":"archived"');
    const note = await call('sow_post_note', { projectId: 'p-arch', text: 'hello' });
    expect(note.isError).toBe(true);
    expect(note.text).toContain('row_locked');
    const edit = await call('sow_edit_note', { projectId: 'p-arch', updateId: 'u-arch', text: 'hello' });
    expect(edit.isError).toBe(true);
    expect(edit.text).toContain('row_locked');
    expect(snapshot()).toBe(before);
  });

  it('duplicate create: 409 conflict with the look-alike rows in the error; nothing written', async () => {
    const before = snapshot();
    const out = await call('sow_create_project', { name: 'Smith Residence' });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('409');
    expect(out.text).toContain('conflict');
    expect(out.text).toContain('"duplicates"');
    expect(out.text).toContain('p1');
    expect(out.text).toContain('Smith Residence');
    // the same source link is a certain duplicate
    const sameLink = await call('sow_create_project', { name: 'Totally Different', sourceUrl: 'https://slack.example.com/archives/C1/p100' });
    expect(sameLink.isError).toBe(true);
    expect(sameLink.text).toContain('"certain":true');
    expect(snapshot()).toBe(before);
  });

  it('a name the roster / board does not know comes back as the API\'s 400 with its close matches', async () => {
    const coord = await call('sow_update_project', { id: 'p2', coordinator: 'Omar Rajaab' });
    expect(coord.isError).toBe(true);
    expect(coord.text).toContain('400');
    expect(coord.text).toContain('Omar Rajab');
    const status = await call('sow_update_project', { id: 'p2', status: 'Nonexistent' });
    expect(status.isError).toBe(true);
    expect(status.text).toContain('unknown status');
  });

  it('403: a member is held to the column permission (coordinator is admin-only here)', async () => {
    const before = snapshot();
    const out = await call('sow_update_project', { id: 'p2', coordinator: 'Omar Rajab' }, { token: MEMBER_TOKEN });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('403');
    expect(out.text).toContain('forbidden');
    expect(out.text).toContain('coordinator column is restricted');
    expect(snapshot()).toBe(before);
  });

  it('403: editing someone else\'s note', async () => {
    const before = snapshot();
    const out = await call('sow_edit_note', { projectId: 'p1', updateId: 'u-ask', text: 'rewriting a person\'s note' });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('403');
    expect(out.text).toContain('forbidden');
    expect(out.text).toContain('own updates');
    expect(snapshot()).toBe(before);
  });

  it('403: an account that is not a registered bot cannot answer a mention', async () => {
    const before = snapshot();
    const out = await call('sow_answer_mention', { updateId: 'u-ask' }, { token: MEMBER_TOKEN });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('403');
    expect(out.text).toContain('forbidden');
    expect(snapshot()).toBe(before);
  });

  it('API size/shape limits are checked before the call (over-long headline, 21 appended events, bad enum)', async () => {
    const before = snapshot();
    const long = await call('sow_post_note', { projectId: 'p1', text: 't', headline: 'h'.repeat(201) });
    expect(long.isError).toBe(true);
    expect(long.text).toContain('headline');
    const ev = { date: '2026-01-01', type: 'other', summary: 's' };
    const many = await call('sow_post_note', { projectId: 'p1', text: 't', appendEvents: Array.from({ length: 21 }, () => ev) });
    expect(many.isError).toBe(true);
    const badType = await call('sow_update_project', { id: 'p1', redesignDriver: 'nobody' });
    expect(badType.isError).toBe(true);
    expect(badType.text).toContain('redesignDriver');
    expect(snapshot()).toBe(before);
  });
});

// ---- dryRun writes nothing ---------------------------------------------------------

describe('mcp write tools: dryRun', () => {
  it('writes nothing on every tool that offers it (all five), and answers dryRun:true', async () => {
    const offering = WRITE_TOOLS.filter((t) => 'dryRun' in t.inputSchema.shape);
    expect(offering.map((t) => t.name).sort()).toEqual(Object.keys(PHASE2_ADVERTISED).sort());
    const calls: [string, Record<string, unknown>][] = [
      ['sow_create_project', { name: 'Rehearsal Row', sfNotes: { alerts: 'a' } }],
      ['sow_update_project', { id: 'p1', stars: 5, sfNotes: { alerts: 'a' } }],
      ['sow_post_note', { projectId: 'p1', text: 'rehearsed' }],
      ['sow_post_note', { projectId: 'p2', text: 'rehearsed, no note yet', upsert: false }],
      ['sow_edit_note', { projectId: 'p1', updateId: 'u-bot', text: 'rehearsed edit' }],
      ['sow_answer_mention', { updateId: 'u-ask' }],
    ];
    const before = snapshot();
    for (const [tool, args] of calls) {
      const out = await call(tool, { ...args, dryRun: true });
      expect(out.isError, `${tool}: ${out.text}`).toBe(false);
      expect(out.data.dryRun, tool).toBe(true);
      expect(snapshot(), `${tool} wrote something on a dry run`).toBe(before);
    }
    // …and the real call afterwards still works (nothing was consumed).
    expect((await call('sow_answer_mention', { updateId: 'u-ask' })).data.result).toBe('answered');
  });

  it('a dry-run create still runs the duplicate check', async () => {
    const out = await call('sow_create_project', { name: 'Smith Residence', dryRun: true });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('conflict');
  });
});

// ---- the contract test ---------------------------------------------------------------
//
// For every input field every write tool advertises, prove the bot API
// UNDERSTOOD it. The schemas are walked, so a field added later is covered
// automatically — or this test fails because it has no sample below.
//
// "Understood" is decided against the bot API directly, in dry-run mode (every
// write route offers one), by a signal that an ignored name can never give:
//
//   1. DIFFERENCE. The answer to a dry run carrying the field's sample value
//      must differ from the answer to the same dry run WITHOUT it (ids and
//      timestamps masked) — the API's would-be row / would-be note / wouldChange
//      shows the value. A name the API ignores leaves the answer identical.
//   2. REFLECTION. The sample's value (or the spec's own `shows` check) is
//      visible in that answer.
//   3. REFUSAL (where the field can be refused). A deliberately invalid value
//      answers 400 whose message names the field — an ignored name is never
//      refused.
//
// Then the same dry run is sent through the TOOL and must answer the same.

interface FieldSpec {
  /** The top-level argument this path lives in. */
  field: string;
  /** Its value for the probe. */
  sample: unknown;
  /** Its value for the baseline; omitted = the argument is left out. */
  baseline?: unknown;
  /** Companion arguments both the probe and the baseline need. */
  base?: Record<string, unknown>;
  /** An invalid value for `field` the API must refuse with a 400 naming `names`. */
  invalid?: unknown;
  names?: string;
  /** Beyond the generic "sample's strings appear in the answer". */
  shows?: (answer: any) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface ToolSpec {
  /** The API call for an argument set. */
  route: (args: Record<string, unknown>) => { method: string; path: string; body: Record<string, unknown> };
  /** Companion arguments for every probe of this tool. */
  base: Record<string, unknown>;
  /** Arguments that only ROUTE the call, never reach the body — tested explicitly below. */
  routing: string[];
  fields: Record<string, FieldSpec>;
}

const ev = (over: Record<string, unknown> = {}) => ({ id: 'ev-1', date: '2026-02-03', type: 'survey', summary: 'Survey done', ...over });
const AHJ = { name: 'Harris County', type: 'COUNTY' };
const hasEvent = (a: any, key: string, val: unknown) => // eslint-disable-line @typescript-eslint/no-explicit-any
  (a.update?.events ?? []).some((e: any) => e[key] === val); // eslint-disable-line @typescript-eslint/no-explicit-any

const SPECS: Record<string, ToolSpec> = {
  sow_create_project: {
    route: (a) => ({ method: 'POST', path: '/projects', body: a }),
    base: { name: 'Brand New Roof Job' },
    // confirm / runId / idempotencyKey are the safety layer's: never in the body (proved explicitly below).
    routing: ['dryRun', 'confirm', 'runId', 'idempotencyKey'],
    fields: {
      // Phase 3. On a name the duplicate check flags, a dry run WITH force answers 200 and the would-be row; without it,
      // 409. The API reads only `force === true`, so there is no value it refuses with a 400 (no `invalid`).
      force: { field: 'force', sample: true, base: { name: 'Smith Residence' }, shows: (a) => a.project.name === 'Smith Residence' },
      name: { field: 'name', sample: 'Another Fresh Job', baseline: 'Brand New Roof Job', invalid: '', names: 'name', shows: (a) => a.project.name === 'Another Fresh Job' },
      status: { field: 'status', sample: 'Pre-Design', invalid: 'Nonexistent', names: 'status', shows: (a) => a.project.status === 'Pre-Design' },
      preDesignStatus: { field: 'preDesignStatus', sample: 'SVT Done', invalid: 'Nonexistent', names: 'pre-design', shows: (a) => a.project.preDesignStatus === 'SVT Done' },
      phase: { field: 'phase', sample: 'Schedule', invalid: 'Nonexistent', names: 'phase', shows: (a) => a.project.phase === 'Schedule' },
      coordinator: { field: 'coordinator', sample: 'Omar Rajab', invalid: 'Nobody Here', names: 'coordinator', shows: (a) => a.project.coordinator === 'Omar Rajab' },
      svtPartner: { field: 'svtPartner', sample: 'Omar Rajab', invalid: 'Nobody Here', names: 'svtPartner', shows: (a) => a.project.svtPartner === 'Omar Rajab' },
      flagReasons: { field: 'flagReasons', sample: ['kw15'], invalid: ['nope'], names: 'flag reason', shows: (a) => a.project.flagReasons.includes('kw15') },
      designedDate: { field: 'designedDate', sample: '2026-03-04', invalid: '04/03/2026', names: 'designedDate', shows: (a) => a.project.designedDate === '2026-03-04' },
      sourceUrl: { field: 'sourceUrl', sample: 'https://example.com/thread/1', invalid: 'http://insecure.test', names: 'sourceUrl', shows: (a) => a.project.sourceUrl === 'https://example.com/thread/1' },
      sfAddress: { field: 'sfAddress', sample: '12 Elm Street, Austin TX', invalid: 5, names: 'sfAddress', shows: (a) => a.project.sfAddress === '12 Elm Street, Austin TX' },
      requestedBy: { field: 'requestedBy', sample: 'Omar Rajab', shows: (a) => a.project.requestedBy === 'Omar Rajab' },
      sfNotes: { field: 'sfNotes', sample: { alerts: 'Call first' }, invalid: { ahjNotes: 'x' }, names: 'ahjNotes', shows: (a) => a.sfNotesFilled?.includes('alerts') },
      'sfNotes.alerts': { field: 'sfNotes', sample: { alerts: 'Call first' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('alerts') },
      'sfNotes.ahjDesign': { field: 'sfNotes', sample: { ahjDesign: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('ahjDesign') },
      'sfNotes.ahjBattery': { field: 'sfNotes', sample: { ahjBattery: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('ahjBattery') },
      'sfNotes.utilityDesign': { field: 'sfNotes', sample: { utilityDesign: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('utilityDesign') },
      'sfNotes.utilityBattery': { field: 'sfNotes', sample: { utilityBattery: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('utilityBattery') },
      ahj: { field: 'ahj', sample: AHJ, invalid: { name: 'A', type: 'TOWN' }, names: 'ahj.type', shows: (a) => a.project.ahj?.name === 'Harris County' },
      'ahj.name': { field: 'ahj', sample: { ...AHJ, name: 'Fort Bend County' }, baseline: AHJ, shows: (a) => a.project.ahj?.name === 'Fort Bend County' },
      'ahj.type': { field: 'ahj', sample: { ...AHJ, type: 'CITY' }, baseline: AHJ, shows: (a) => a.project.ahj?.type === 'CITY' },
      'ahj.floodZone': { field: 'ahj', sample: { ...AHJ, floodZone: 'AE' }, baseline: AHJ, shows: (a) => a.project.ahj?.floodZone === 'AE' },
      'ahj.source': { field: 'ahj', sample: { ...AHJ, source: 'Census' }, baseline: AHJ, shows: (a) => a.project.ahj?.source === 'Census' },
      'ahj.sourceUrl': { field: 'ahj', sample: { ...AHJ, sourceUrl: 'https://census.test/x' }, baseline: AHJ, shows: (a) => a.project.ahj?.sourceUrl === 'https://census.test/x' },
      'ahj.checkedAt': { field: 'ahj', sample: { ...AHJ, checkedAt: '2026-02-03' }, baseline: AHJ, shows: (a) => a.project.ahj?.checkedAt === '2026-02-03' },
    },
  },

  sow_update_project: {
    route: ({ id, ...body }) => ({ method: 'PATCH', path: `/projects/${String(id)}`, body }),
    base: { id: 'p1', designedDate: '2026-01-15' },
    routing: ['id', 'dryRun', 'runId'],
    fields: {
      status: { field: 'status', sample: 'Pre-Design', invalid: 'Nonexistent', names: 'status', shows: (a) => a.project.status === 'Pre-Design' },
      preDesignStatus: { field: 'preDesignStatus', sample: 'SVT Done', invalid: 'Nonexistent', names: 'pre-design', shows: (a) => a.project.preDesignStatus === 'SVT Done' },
      phase: { field: 'phase', sample: 'Schedule', invalid: 'Nonexistent', names: 'phase', shows: (a) => a.project.phase === 'Schedule' },
      coordinator: { field: 'coordinator', sample: 'SOW Bot - Aboud', invalid: 'Nobody Here', names: 'coordinator', shows: (a) => a.project.coordinator === 'SOW Bot - Aboud' },
      svtPartner: { field: 'svtPartner', sample: 'Omar Rajab', invalid: 'Nobody Here', names: 'svtPartner', shows: (a) => a.project.svtPartner === 'Omar Rajab' },
      flagReasons: { field: 'flagReasons', sample: ['kw15'], invalid: ['nope'], names: 'flag reason', shows: (a) => a.project.flagReasons.includes('kw15') },
      sourceUrl: { field: 'sourceUrl', sample: 'https://example.com/thread/2', invalid: 'http://insecure.test', names: 'sourceUrl', shows: (a) => a.project.sourceUrl === 'https://example.com/thread/2' },
      sfAddress: { field: 'sfAddress', sample: '12 Elm Street, Austin TX', invalid: 5, names: 'sfAddress', shows: (a) => a.project.sfAddress === '12 Elm Street, Austin TX' },
      stars: { field: 'stars', sample: 5, invalid: 9, names: 'stars', base: { id: 'p1', designedDate: '2026-01-15' }, shows: (a) => a.project.stars === 5 },
      designedDate: { field: 'designedDate', sample: '2026-03-04', invalid: '04/03/2026', names: 'designedDate', base: { id: 'p1', stars: 2 }, shows: (a) => a.project.designedDate === '2026-03-04' },
      redesign: { field: 'redesign', sample: 'possible', invalid: 'maybe', names: 'redesign', shows: (a) => a.project.redesign === 'possible' },
      redesignTypes: { field: 'redesignTypes', sample: ['HCO only'], invalid: ['Nope'], names: 'redesign type', shows: (a) => a.project.redesignTypes.includes('HCO only') },
      redesignDriver: { field: 'redesignDriver', sample: 'AHJ', invalid: 'nobody', names: 'redesignDriver', shows: (a) => a.project.redesignDriver === 'AHJ' },
      redesignNote: { field: 'redesignNote', sample: 'moving the battery', shows: (a) => a.project.redesignNote === 'moving the battery' },
      redesignSource: { field: 'redesignSource', sample: '#design-sow-team', shows: (a) => a.project.redesignSource === '#design-sow-team' },
      redesignWaitingOn: { field: 'redesignWaitingOn', sample: 'CLR', invalid: 'nobody', names: 'redesignWaitingOn', shows: (a) => a.project.redesignWaitingOn === 'CLR' },
      redesignHcoSigned: { field: 'redesignHcoSigned', sample: 'no', invalid: 'maybe', names: 'redesignHcoSigned', shows: (a) => a.project.redesignHcoSigned === 'no' },
      redesignConflict: { field: 'redesignConflict', sample: 'two sources disagree', shows: (a) => a.project.redesignConflict === 'two sources disagree' },
      sfNotes: { field: 'sfNotes', sample: { alerts: 'Call first' }, invalid: { ahjNotes: 'x' }, names: 'ahjNotes', shows: (a) => a.sfNotesFilled?.includes('alerts') },
      'sfNotes.alerts': { field: 'sfNotes', sample: { alerts: 'Call first' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('alerts') },
      'sfNotes.ahjDesign': { field: 'sfNotes', sample: { ahjDesign: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('ahjDesign') },
      'sfNotes.ahjBattery': { field: 'sfNotes', sample: { ahjBattery: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('ahjBattery') },
      'sfNotes.utilityDesign': { field: 'sfNotes', sample: { utilityDesign: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('utilityDesign') },
      'sfNotes.utilityBattery': { field: 'sfNotes', sample: { utilityBattery: 'x' }, baseline: {}, shows: (a) => a.sfNotesFilled?.includes('utilityBattery') },
      ahj: { field: 'ahj', sample: AHJ, invalid: { name: 'A', type: 'TOWN' }, names: 'ahj.type', shows: (a) => a.project.ahj?.name === 'Harris County' },
      'ahj.name': { field: 'ahj', sample: { ...AHJ, name: 'Fort Bend County' }, baseline: AHJ, shows: (a) => a.project.ahj?.name === 'Fort Bend County' },
      'ahj.type': { field: 'ahj', sample: { ...AHJ, type: 'CITY' }, baseline: AHJ, shows: (a) => a.project.ahj?.type === 'CITY' },
      'ahj.floodZone': { field: 'ahj', sample: { ...AHJ, floodZone: 'AE' }, baseline: AHJ, shows: (a) => a.project.ahj?.floodZone === 'AE' },
      'ahj.source': { field: 'ahj', sample: { ...AHJ, source: 'Census' }, baseline: AHJ, shows: (a) => a.project.ahj?.source === 'Census' },
      'ahj.sourceUrl': { field: 'ahj', sample: { ...AHJ, sourceUrl: 'https://census.test/x' }, baseline: AHJ, shows: (a) => a.project.ahj?.sourceUrl === 'https://census.test/x' },
      'ahj.checkedAt': { field: 'ahj', sample: { ...AHJ, checkedAt: '2026-02-03' }, baseline: AHJ, shows: (a) => a.project.ahj?.checkedAt === '2026-02-03' },
    },
  },

  sow_post_note: {
    route: ({ projectId, ...body }) => ({ method: 'POST', path: `/projects/${String(projectId)}/updates`, body }),
    // p2 has no note of the bot's: the dry run is a would-be CREATE. upsert is sent explicitly, as the tool does.
    base: { projectId: 'p2', text: 'a note', upsert: true },
    routing: ['projectId', 'dryRun', 'runId', 'idempotencyKey'],
    fields: {
      text: { field: 'text', sample: 'different note text', baseline: 'a note', invalid: '', names: 'text', shows: (a) => a.update.text === 'different note text' },
      headline: { field: 'headline', sample: 'Utility pending', invalid: 'a\nb', names: 'headline', shows: (a) => a.update.headline === 'Utility pending' },
      events: { field: 'events', sample: [ev()], invalid: [{ date: 'x', type: 'survey', summary: 's' }], names: 'events[0].date', shows: (a) => hasEvent(a, 'id', 'ev-1') },
      'events.id': { field: 'events', sample: [ev({ id: 'ev-7' })], baseline: [ev()], shows: (a) => hasEvent(a, 'id', 'ev-7') },
      'events.date': { field: 'events', sample: [ev({ date: '2026-05-06' })], baseline: [ev()], shows: (a) => hasEvent(a, 'date', '2026-05-06') },
      'events.type': { field: 'events', sample: [ev({ type: 'install' })], baseline: [ev()], shows: (a) => hasEvent(a, 'type', 'install') },
      'events.summary': { field: 'events', sample: [ev({ summary: 'Another summary' })], baseline: [ev()], shows: (a) => hasEvent(a, 'summary', 'Another summary') },
      'events.detail': { field: 'events', sample: [ev({ detail: 'more words' })], baseline: [ev()], shows: (a) => hasEvent(a, 'detail', 'more words') },
      'events.channel': { field: 'events', sample: [ev({ channel: '#design-sow-team' })], baseline: [ev()], shows: (a) => hasEvent(a, 'channel', '#design-sow-team') },
      'events.url': { field: 'events', sample: [ev({ url: 'https://example.com/e' })], baseline: [ev()], shows: (a) => hasEvent(a, 'url', 'https://example.com/e') },
      // appendEvents is only legal with upsert: the API refuses it otherwise, by name.
      appendEvents: { field: 'appendEvents', sample: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, invalid: [{ date: 'x', type: 'survey', summary: 's' }], names: 'appendEvents[0].date', shows: (a) => a.appendedIds?.length === 1 },
      'appendEvents.id': { field: 'appendEvents', sample: [ev({ id: 'ev-7' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => a.update.events.some((e: any) => e.id === 'ev-7') }, // eslint-disable-line @typescript-eslint/no-explicit-any
      'appendEvents.date': { field: 'appendEvents', sample: [ev({ date: '2026-05-06' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => hasEvent(a, 'date', '2026-05-06') },
      'appendEvents.type': { field: 'appendEvents', sample: [ev({ type: 'install' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => hasEvent(a, 'type', 'install') },
      'appendEvents.summary': { field: 'appendEvents', sample: [ev({ summary: 'Another summary' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => hasEvent(a, 'summary', 'Another summary') },
      'appendEvents.detail': { field: 'appendEvents', sample: [ev({ detail: 'more words' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => hasEvent(a, 'detail', 'more words') },
      'appendEvents.channel': { field: 'appendEvents', sample: [ev({ channel: '#design-sow-team' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => hasEvent(a, 'channel', '#design-sow-team') },
      'appendEvents.url': { field: 'appendEvents', sample: [ev({ url: 'https://example.com/e' })], baseline: [ev()], base: { projectId: 'p1', text: 'a note', upsert: true }, shows: (a) => hasEvent(a, 'url', 'https://example.com/e') },
      // answers: the request id the note answers; an id that is not the bot's request is refused, by name.
      answers: { field: 'answers', sample: ['u-ask'], base: { projectId: 'p1', text: 'a note', upsert: true }, invalid: ['nope'], names: 'answers', shows: (a) => a.answeredIds?.includes('u-ask') },
      // upsert: absent = a plain create (no `result`); present = the answer reports result/created.
      upsert: { field: 'upsert', sample: true, base: { projectId: 'p2', text: 'a note' }, invalid: 'yes', names: 'upsert', shows: (a) => a.result === 'created' },
    },
  },

  sow_edit_note: {
    route: ({ projectId, updateId, ...body }) => ({ method: 'PATCH', path: `/projects/${String(projectId)}/updates/${String(updateId)}`, body }),
    base: { projectId: 'p1', updateId: 'u-bot', headline: 'baseline headline' },
    routing: ['projectId', 'updateId', 'dryRun', 'runId'],
    fields: {
      text: { field: 'text', sample: 'edited note text', invalid: '', names: 'text', shows: (a) => a.update.text === 'edited note text' },
      headline: { field: 'headline', sample: 'A new headline', baseline: 'baseline headline', invalid: 'a\nb', names: 'headline', shows: (a) => a.update.headline === 'A new headline' },
      events: { field: 'events', sample: [ev()], invalid: [{ date: 'x', type: 'survey', summary: 's' }], names: 'events[0].date', shows: (a) => hasEvent(a, 'id', 'ev-1') },
      'events.id': { field: 'events', sample: [ev({ id: 'ev-7' })], baseline: [ev()], shows: (a) => hasEvent(a, 'id', 'ev-7') },
      'events.date': { field: 'events', sample: [ev({ date: '2026-05-06' })], baseline: [ev()], shows: (a) => hasEvent(a, 'date', '2026-05-06') },
      'events.type': { field: 'events', sample: [ev({ type: 'install' })], baseline: [ev()], shows: (a) => hasEvent(a, 'type', 'install') },
      'events.summary': { field: 'events', sample: [ev({ summary: 'Another summary' })], baseline: [ev()], shows: (a) => hasEvent(a, 'summary', 'Another summary') },
      'events.detail': { field: 'events', sample: [ev({ detail: 'more words' })], baseline: [ev()], shows: (a) => hasEvent(a, 'detail', 'more words') },
      'events.channel': { field: 'events', sample: [ev({ channel: '#design-sow-team' })], baseline: [ev()], shows: (a) => hasEvent(a, 'channel', '#design-sow-team') },
      'events.url': { field: 'events', sample: [ev({ url: 'https://example.com/e' })], baseline: [ev()], shows: (a) => hasEvent(a, 'url', 'https://example.com/e') },
      appendEvents: { field: 'appendEvents', sample: [ev()], invalid: [{ date: 'x', type: 'survey', summary: 's' }], names: 'appendEvents[0].date', shows: (a) => a.appendedIds?.length === 1 },
      'appendEvents.id': { field: 'appendEvents', sample: [ev({ id: 'ev-7' })], baseline: [ev()], shows: (a) => hasEvent(a, 'id', 'ev-7') },
      'appendEvents.date': { field: 'appendEvents', sample: [ev({ date: '2026-05-06' })], baseline: [ev()], shows: (a) => hasEvent(a, 'date', '2026-05-06') },
      'appendEvents.type': { field: 'appendEvents', sample: [ev({ type: 'install' })], baseline: [ev()], shows: (a) => hasEvent(a, 'type', 'install') },
      'appendEvents.summary': { field: 'appendEvents', sample: [ev({ summary: 'Another summary' })], baseline: [ev()], shows: (a) => hasEvent(a, 'summary', 'Another summary') },
      'appendEvents.detail': { field: 'appendEvents', sample: [ev({ detail: 'more words' })], baseline: [ev()], shows: (a) => hasEvent(a, 'detail', 'more words') },
      'appendEvents.channel': { field: 'appendEvents', sample: [ev({ channel: '#design-sow-team' })], baseline: [ev()], shows: (a) => hasEvent(a, 'channel', '#design-sow-team') },
      'appendEvents.url': { field: 'appendEvents', sample: [ev({ url: 'https://example.com/e' })], baseline: [ev()], shows: (a) => hasEvent(a, 'url', 'https://example.com/e') },
      answers: { field: 'answers', sample: ['u-ask'], invalid: ['nope'], names: 'answers', shows: (a) => a.answeredIds?.includes('u-ask') },
    },
  },

  // Phase 3: the destructive tools have NO body fields — every argument routes (a path segment) or is the safety
  // layer's. Listed so the walk above covers them, and a body field added later fails until it gets a sample.
  sow_archive_project: {
    route: ({ id }) => ({ method: 'DELETE', path: `/projects/${String(id)}`, body: {} }),
    base: { id: 'p1' },
    routing: ['id', 'runId', 'confirm'],
    fields: {},
  },
  sow_revert_batch: {
    route: ({ batchId }) => ({ method: 'POST', path: `/changes/${String(batchId)}/revert`, body: {} }),
    base: { batchId: 'b1' },
    routing: ['batchId', 'runId', 'confirm'],
    fields: {},
  },
  sow_revert_run: {
    route: ({ targetRunId }) => ({ method: 'POST', path: `/changes/runs/${String(targetRunId)}/revert`, body: {} }),
    base: { targetRunId: 'r1' },
    routing: ['targetRunId', 'runId', 'confirm'],
    fields: {},
  },

  sow_answer_mention: {
    route: ({ updateId, ...body }) => ({ method: 'POST', path: `/mentions/${String(updateId)}/answer`, body }),
    base: { updateId: 'u-ask' },
    routing: ['updateId', 'dryRun', 'runId'], // the route has no other body field
    fields: {},
  },
};

/** Every dotted path a tool's zod schema declares: `ahj`, `ahj.name`, `events`, `events.date`, … */
function schemaPaths(tool: SowTool): string[] {
  const out: string[] = [];
  const walk = (schema: z.ZodType, prefix: string) => {
    let s = schema as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    while (['optional', 'nullable', 'default', 'readonly'].includes(s.def.type)) s = s.def.innerType;
    if (s.def.type === 'array') return walk(s.def.element, `${prefix}[]`);
    if (s.def.type === 'object') {
      for (const [k, v] of Object.entries(s.shape)) {
        const path = prefix ? `${prefix}.${k}` : k;
        out.push(path);
        walk(v as z.ZodType, path);
      }
    }
  };
  walk(tool.inputSchema, '');
  return out;
}

/** The spec key for a schema path (`events[].date` → `events.date`). */
const specKey = (path: string) => path.replace(/\[\]/g, '');

const leafStrings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(leafStrings) : v && typeof v === 'object' ? Object.values(v).flatMap(leafStrings) : [];

/**
 * Did the API understand this field? Pure API, no tool involved. Returns the
 * reasons it did NOT (empty = understood), so a failing case explains itself.
 */
async function apiUnderstood(spec: ToolSpec, f: FieldSpec): Promise<string[]> {
  const why: string[] = [];
  const base = f.base ?? spec.base;
  const probe = (value: unknown, omit = false) => {
    const args: Record<string, unknown> = { ...base, dryRun: true };
    if (omit) delete args[f.field];
    else args[f.field] = value;
    const { method, path, body } = spec.route(args);
    return api(method, path, body);
  };
  seed();
  const hasBaseline = 'baseline' in f;
  const withField = await probe(f.sample);
  const without = hasBaseline ? await probe(f.baseline) : await probe(undefined, true);
  if (withField.status !== 200) why.push(`the sample was refused: ${withField.status} ${JSON.stringify(withField.body)}`);
  if (norm(withField) === norm(without)) why.push('the answer is identical with and without the field — the API ignored it');
  if (withField.status === 200) {
    const text = JSON.stringify(withField.body);
    const reflected = f.shows ? f.shows(withField.body) : leafStrings(f.sample).every((s) => text.includes(s));
    if (!reflected) why.push('the sample value does not appear in the answer');
  }
  if ('invalid' in f) {
    const bad = await probe(f.invalid);
    if (bad.status !== 400) why.push(`an invalid value was not refused (status ${bad.status})`);
    else if (!JSON.stringify(bad.body.error).includes(f.names ?? f.field)) why.push(`the 400 does not name the field: ${bad.body.error}`);
  }
  // A dry run never writes.
  return why;
}

describe('mcp write tools: the contract test — the API understands every field a tool advertises', () => {
  for (const tool of [...WRITE_TOOLS, ...DESTRUCTIVE_TOOLS]) {
    describe(tool.name, () => {
      const spec = SPECS[tool.name];

      it('has a sample for EVERY field its schema declares (and no stale ones), routing args handled explicitly', () => {
        expect(spec, `${tool.name} has no contract spec`).toBeDefined();
        const paths = schemaPaths(tool).map(specKey);
        const top = Object.keys(tool.inputSchema.shape);
        const routing = new Set(spec.routing);
        for (const r of routing) expect(top, `${r} is not an argument of ${tool.name}`).toContain(r);
        const unspecced = paths.filter((p) => !routing.has(p) && !(p in spec.fields));
        expect(unspecced, `fields with no contract sample — add them to SPECS: ${unspecced.join(', ')}`).toEqual([]);
        const stale = Object.keys(spec.fields).filter((k) => !paths.includes(k));
        expect(stale, `contract samples for fields the tool no longer has: ${stale.join(', ')}`).toEqual([]);
      });

      for (const [path, f] of Object.entries(spec.fields)) {
        it(`${path}: the API understands it (dry run differs, reflects it, refuses a bad value by name), and the tool answers the same`, async () => {
          expect(await apiUnderstood(spec, f)).toEqual([]);
          // …and through the tool, same answer as straight to the API.
          seed();
          const args = { ...(f.base ?? spec.base), [f.field]: f.sample, dryRun: true };
          const { method, path: apiPath, body } = spec.route(args);
          const direct = await api(method, apiPath, body);
          const before = snapshot();
          const viaTool = await call(tool.name, args);
          expect(viaTool.isError, viaTool.text).toBe(false);
          expect(norm(viaTool.data)).toBe(norm(direct.body));
          expect(snapshot()).toBe(before);
          if ('invalid' in f) {
            const bad = await call(tool.name, { ...args, [f.field]: f.invalid });
            expect(bad.isError).toBe(true);
          }
        });
      }
    });
  }

  it('routing arguments: id / projectId / updateId pick the row, dryRun is honoured — each explicitly', async () => {
    // id (update_project) routes to the named row only.
    await call('sow_update_project', { id: 'p2', stars: 4 });
    expect(project('p2').rating).toBe(4);
    expect(project('p1').rating).toBeUndefined();
    // projectId + updateId (edit_note) route to that note only.
    await call('sow_edit_note', { projectId: 'p2', updateId: 'u-mem', text: 'routed here' }, { token: MEMBER_TOKEN });
    expect(update('u-mem').text).toBe('routed here');
    expect(update('u-bot').text).toBe('Original bot note');
    // projectId (post_note) routes to that project.
    await call('sow_post_note', { projectId: 'p2', text: 'p2 note', upsert: false });
    expect(boardOf().updates.some((u) => u.projectId === 'p2' && u.text === 'p2 note')).toBe(true);
    expect(boardOf().updates.some((u) => u.projectId === 'p1' && u.text === 'p2 note')).toBe(false);
    // updateId (answer_mention) answers that request only.
    await call('sow_answer_mention', { updateId: 'u-ask-arch' });
    const open = (await call('sow_list_mentions', { status: 'open' })).data.mentions.map((m: { updateId: string }) => m.updateId);
    expect(open).toContain('u-ask');
    expect(open).not.toContain('u-ask-arch');
    // dryRun never reaches a write — covered per tool above; here: it is accepted as a boolean only.
    expect((await call('sow_update_project', { id: 'p1', stars: 1, dryRun: 'yes' })).isError).toBe(true);
    // answer_mention has no body field besides dryRun (runId is the safety layer's, a header).
    expect(Object.keys(WRITE_TOOLS.find((t) => t.name === 'sow_answer_mention')!.inputSchema.shape).sort()).toEqual(['dryRun', 'runId', 'updateId']);
  });

  it('safety arguments (confirm / runId / idempotencyKey) route the call and NEVER reach the API body; force does', async () => {
    // A recording wrapper around the REAL bot handler: what actually reached the API.
    const seenReqs: { method: string; path: string; body: any; runId: string | null; idem: string | null }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const recording = async (req: Request) => {
      const text = req.method === 'GET' ? '' : await req.clone().text();
      seenReqs.push({
        method: req.method,
        path: new URL(req.url).pathname,
        body: text ? JSON.parse(text) : null,
        runId: req.headers.get('x-bot-run-id'),
        idem: req.headers.get('idempotency-key'),
      });
      return botHandler(req);
    };
    const handler = makeMcpHandler(TOOLS, { botHandler: recording });
    const via = async (name: string, args: Record<string, unknown>) => {
      const res = await handler(
        new Request(`${SITE}/api/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${BOT_TOKEN}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
        }),
      );
      const text = await res.text();
      seen.push(text);
      return JSON.parse(text).result as { isError?: boolean; content: { text: string }[] };
    };
    const cases: [string, Record<string, unknown>][] = [
      ['sow_create_project', { name: 'Routing Probe Row', force: true, confirm: true, runId: 'probe-run-1', idempotencyKey: 'probe-key-1' }],
      ['sow_update_project', { id: 'p2', stars: 2, runId: 'probe-run-1' }],
      ['sow_post_note', { projectId: 'p2', text: 'probe', runId: 'probe-run-1', idempotencyKey: 'probe-key-2' }],
      ['sow_edit_note', { projectId: 'p2', updateId: 'u-mem', text: 'x', runId: 'probe-run-1' }],
      ['sow_answer_mention', { updateId: 'u-ask', runId: 'probe-run-1' }],
    ];
    for (const [name, args] of cases) {
      seenReqs.length = 0;
      await via(name, args);
      const writes = seenReqs.filter((r) => r.method !== 'GET');
      expect(writes.length, name).toBe(1);
      for (const k of safetyArgsOf(TOOLS.find((t) => t.name === name)!)) expect(Object.keys(writes[0].body ?? {}), `${name} sent ${k} in the body`).not.toContain(k);
      expect(writes[0].runId, name).toBe('probe-run-1');
      if ('idempotencyKey' in args) expect(writes[0].idem, name).toContain(String(args.idempotencyKey));
    }
    // `force` is an API field: it IS in the create body.
    seenReqs.length = 0;
    await via('sow_create_project', { name: 'Another Probe Row', force: true, confirm: true });
    expect(seenReqs.find((r) => r.method === 'POST')!.body.force).toBe(true);
    // confirm: true on a NON-forced create is harmless: created, and confirm is not in the body.
    seenReqs.length = 0;
    const plainConfirm = await via('sow_create_project', { name: 'Plain Confirmed Row', confirm: true });
    expect(plainConfirm.isError).toBeUndefined();
    expect(seenReqs.find((r) => r.method === 'POST')!.body).not.toHaveProperty('confirm');
    expect(boardOf().projects.some((p) => p.name === 'Plain Confirmed Row')).toBe(true);
  });

  it('has teeth: a made-up field FAILS the same check when sent straight to the API', async () => {
    // Until 2026-12-28 this also used `reviewer` / `overwriteAddress` as fields the API
    // ignored, because the reviewer/address branch was unmerged then. Merged with
    // feat/bot-reviewer-address, the API now understands them, so only made-up names
    // prove the check has teeth. The MCP tools still refuse reviewer/address by name
    // (their schemas do not offer those fields yet).
    const fake = (field: string, sample: unknown, extra: Partial<FieldSpec> = {}): FieldSpec => ({ field, sample, ...extra });
    const cases: [string, FieldSpec][] = [
      ['sow_update_project', fake('colour', 'red')],
      ['sow_create_project', fake('colour', 'red')],
      ['sow_post_note', fake('colour', 'red')],
      ['sow_edit_note', fake('colour', 'red')],
    ];
    for (const [toolName, f] of cases) {
      const why = await apiUnderstood(SPECS[toolName], f);
      expect(why.length, `${toolName} ${f.field} was wrongly judged understood`).toBeGreaterThan(0);
    }
    // Spelled out for the PATCH route: a name it does not know, alone, is "nothing to change" — and next to a real field it is silently dropped.
    const alone = await api('PATCH', '/projects/p1', { colour: 'red', dryRun: true });
    expect(alone.status).toBe(400);
    expect(alone.body.error).toContain('nothing to change');
    const beside = await api('PATCH', '/projects/p1', { stars: 4, colour: 'red', dryRun: true });
    const without = await api('PATCH', '/projects/p1', { stars: 4, dryRun: true });
    expect(beside.status).toBe(200);
    expect(norm(beside.body)).toBe(norm(without.body));
    // …while `reviewer` (feat/bot-reviewer-address) IS understood by the API now…
    const rev = await api('PATCH', '/projects/p1', { reviewer: 'Omar Rajab', dryRun: true });
    expect(rev.status).toBe(200);
    // …and the tool refuses the same body by name instead.
    expect((await call('sow_update_project', { id: 'p1', stars: 4, reviewer: 'Omar Rajab', dryRun: true })).text).toContain('reviewer');
  });
});
