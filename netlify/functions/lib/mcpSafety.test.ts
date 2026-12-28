// The MCP safety layer (lib/mcpSafety.ts), Phase 3 — PLAN_mcp_server.md §4/§6.
//
// Same harness as mcp.test.ts / mcpWrite.test.ts: the in-memory fake store,
// the REAL bot handler (wrapped only to RECORD what reached it), tokens minted
// at runtime (never literals), and a controlled clock (fake Date). Every
// response body, header and console line — and the whole store at the end —
// is checked for any token value.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateTokenValue, hashToken, newTokenRecord } from './botAuth';
import { TOOLS } from './mcpTools';
import {
  DAY_MS,
  IDEMPOTENCY_WINDOW_MS,
  MAX_ANSWER_CHARS,
  PAGE_LIMITS,
  RATE_LIMIT_BLOB,
  rateLimitKey,
  WRITE_LIMIT_PER_DAY,
  WRITE_LIMIT_PER_MINUTE,
  autoRunId,
  reserveWrite,
} from './mcpSafety';
import botHandler from '../bot.mts';
import { makeMcpHandler } from '../mcp.mts';

class FakeStore {
  data = new Map<string, unknown>();
  version = new Map<string, number>();
  async get(key: string) {
    return this.data.has(key) ? structuredClone(this.data.get(key)) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: structuredClone(this.data.get(key)), etag: `etag-${key}-${this.version.get(key) ?? 0}` } : null;
  }
  async setJSON(key: string, value: unknown, cond: { onlyIfMatch?: string; onlyIfNew?: boolean } = {}) {
    const etag = `etag-${key}-${this.version.get(key) ?? 0}`;
    if (cond.onlyIfNew && this.data.has(key)) return { modified: false };
    if (cond.onlyIfMatch && cond.onlyIfMatch !== etag) return { modified: false };
    this.data.set(key, structuredClone(value));
    this.version.set(key, (this.version.get(key) ?? 0) + 1);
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
const T0 = Date.parse('2026-12-21T10:00:00.000Z');
// Minted at runtime — never a literal.
const BOT_TOKEN = generateTokenValue(); // sow_bot (admin), "SOW Bot - Aboud"
const BOT_TOKEN_2 = generateTokenValue(); // a SECOND token on the same sow_bot account
const MEMBER_TOKEN = generateTokenValue(); // claude_code (member), "Claude Code"
const ALL_TOKENS = [BOT_TOKEN, BOT_TOKEN_2, MEMBER_TOKEN];
const BOT = { username: 'sow_bot', displayName: 'SOW Bot - Aboud', tokenId: hashToken(BOT_TOKEN) };
const BOT2 = { ...BOT, tokenId: hashToken(BOT_TOKEN_2) };
const MEMBER = { username: 'claude_code', displayName: 'Claude Code', tokenId: hashToken(MEMBER_TOKEN) };

function seed() {
  store.data.clear();
  store.version.clear();
  store.data.set('tokens', [
    newTokenRecord(BOT_TOKEN, 'sow_bot', 'aboudyousef', 'SOW Bot', NOW),
    newTokenRecord(BOT_TOKEN_2, 'sow_bot', 'aboudyousef', 'SOW Bot laptop', NOW),
    newTokenRecord(MEMBER_TOKEN, 'claude_code', 'aboudyousef', 'Claude Code', NOW),
  ]);
  store.data.set('users', [
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' },
    { username: 'claude_code', displayName: 'Claude Code', role: 'member' },
    { username: 'orajab', displayName: 'Omar Rajab', role: 'member' },
  ]);
  store.data.set('board', {
    projects: [
      { id: 'p1', name: 'Smith Residence', coordinator: 'Omar Rajab', statusId: 's-design', createdBy: 'Omar Rajab', updatedBy: 'Omar Rajab', updatedAt: NOW },
      { id: 'p2', name: 'Jones Solar', coordinator: '', statusId: 's-design', updatedAt: NOW },
      { id: 'p-done', name: 'Finished Job Co', coordinator: '', statusId: 's-done', updatedAt: NOW },
      { id: 'p-arch', name: 'Archived Zed Company', coordinator: '', statusId: 's-design', archivedAt: NOW, updatedAt: NOW },
    ],
    labels: [
      { id: 's-design', columnKey: 'status', name: 'In Design', isDefault: true },
      { id: 's-done', columnKey: 'status', name: 'Completed', isDone: true },
    ],
    activity: [
      { id: 'a1', projectId: 'p1', actor: 'Omar Rajab', action: 'create', batchId: 'b-h1', at: NOW, changes: { name: { old: '—', new: 'Smith Residence' } } },
      { id: 'a2', projectId: 'p-arch', actor: 'Omar Rajab', action: 'archive', batchId: 'b-h-arch', at: NOW },
    ],
    updates: [],
  });
  store.data.set('ahjs', []);
  store.data.set('records', []);
}

// ---- capture everything that leaves the server, and what reaches the API -------

const seen: string[] = [];
const consoleLines: string[] = [];
interface Reached {
  method: string;
  path: string;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  runId: string | null;
  idem: string | null;
}
const reached: Reached[] = [];
const writesReached = () => reached.filter((r) => r.method !== 'GET');

const recording = async (req: Request) => {
  const text = req.method === 'GET' ? '' : await req.clone().text();
  reached.push({
    method: req.method,
    path: new URL(req.url).pathname.replace('/api/bot/v1', ''),
    body: text ? JSON.parse(text) : null,
    runId: req.headers.get('x-bot-run-id'),
    idem: req.headers.get('idempotency-key'),
  });
  return botHandler(req);
};
const handler = makeMcpHandler(TOOLS, { botHandler: recording });

let nextId = 1;
async function rpc(method: string, params: unknown, opts: { token?: string; path?: string } = {}) {
  const res = await handler(
    new Request(`${SITE}${opts.path ?? '/api/mcp'}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${opts.token ?? BOT_TOKEN}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    }),
  );
  const text = await res.text();
  seen.push(text);
  res.headers.forEach((v, k) => seen.push(`${k}: ${v}`));
  return { res, text, json: JSON.parse(text) };
}

interface Out {
  isError: boolean;
  text: string;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  meta: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  res: Response;
  all: string;
}

async function call(name: string, args: unknown, opts: { token?: string; path?: string } = {}): Promise<Out> {
  // The clock is frozen; each call moves it 1 ms so successive writes have distinct
  // updatedAt stamps (the board merge keeps the stored row on an exact tie).
  vi.setSystemTime(Date.now() + 1);
  const r = await rpc('tools/call', { name, arguments: args }, opts);
  expect(r.res.status).toBe(200);
  expect(r.json.error, r.text).toBeUndefined();
  const result = r.json.result as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0].text;
  let data = null;
  if (!result.isError) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  const meta = result.content[1] ? JSON.parse(result.content[1].text).mcp : undefined;
  return { isError: !!result.isError, text, data, meta, res: r.res, all: result.content.map((c) => c.text).join('\n') };
}

/** The store without the tokens blob (every authenticated call touches lastUsedAt). Equal = nothing written. */
const snapshot = () => JSON.stringify([...store.data.entries()].filter(([k]) => k !== 'tokens'));
/** …and without the limiter's own counters (a refused real write still counts). */
const dataSnapshot = () => JSON.stringify([...store.data.entries()].filter(([k]) => k !== 'tokens' && !k.startsWith(RATE_LIMIT_BLOB)));

const boardOf = () => store.data.get('board') as { projects: any[]; updates: any[]; activity: any[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
const project = (id: string) => boardOf().projects.find((p) => p.id === id);
const writesCounted = (username: string) =>
  ((store.data.get(rateLimitKey(username)) as Record<string, { writes: string[] }> | undefined)?.[username]?.writes ?? []).length;

beforeAll(() => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
    });
  }
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  seed();
  reached.length = 0;
});
afterEach(() => vi.useRealTimers());

afterAll(() => {
  const everything = [...seen, ...consoleLines].join('\n');
  expect(seen.length).toBeGreaterThan(50);
  for (const t of ALL_TOKENS) expect(everything.includes(t), 'a token value leaked into a response, header or the console').toBe(false);
  vi.restoreAllMocks();
});

// ---- tools/list ---------------------------------------------------------------------

describe('mcp safety: the tool lists', () => {
  it('/api/mcp offers exactly the 16 tools of the plan; destructive ones carry destructiveHint and a literal-true confirm', async () => {
    const r = await rpc('tools/list', {});
    const tools = r.json.result.tools as { name: string; annotations: Record<string, boolean>; inputSchema: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(tools.map((t) => t.name)).toEqual([
      'sow_list_board', 'sow_find_project', 'sow_get_project', 'sow_get_projects', 'sow_list_requirements', 'sow_match_report',
      'sow_list_changes', 'sow_list_mentions', 'sow_create_project', 'sow_update_project', 'sow_post_note', 'sow_edit_note',
      'sow_answer_mention', 'sow_archive_project', 'sow_revert_batch', 'sow_revert_run',
    ]);
    for (const name of ['sow_archive_project', 'sow_revert_batch', 'sow_revert_run']) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(t.inputSchema.properties.confirm).toMatchObject({ const: true });
      expect(t.inputSchema.required ?? []).not.toContain('confirm');
    }
    // Nothing that restores, reopens, deletes, or manages users/tokens.
    const names = tools.map((t) => t.name).join(' ');
    for (const banned of ['restore', 'unarchive', 'reopen', 'delete', 'user', 'token', 'password']) expect(names).not.toContain(banned);
    const props = JSON.stringify(tools.map((t) => Object.keys(t.inputSchema.properties)));
    for (const banned of ['archivedAt', 'deletedAt', 'restore', 'reopen']) expect(props).not.toContain(banned);
  });

  it('/api/mcp/read offers none of the write or destructive tools, and refuses calling them', async () => {
    const r = await rpc('tools/list', {}, { path: '/api/mcp/read' });
    const names = (r.json.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(TOOLS.filter((t) => t.kind === 'read').map((t) => t.name));
    for (const t of TOOLS.filter((x) => x.kind !== 'read')) expect(names).not.toContain(t.name);
    const before = snapshot();
    const out = await call('sow_archive_project', { id: 'p2', confirm: true }, { path: '/api/mcp/read' });
    expect(out.isError).toBe(true);
    expect(writesReached()).toEqual([]);
    expect(snapshot()).toBe(before);
  });
});

// ---- confirm + preview --------------------------------------------------------------

describe('mcp safety: confirm and preview', () => {
  /** A row this account created through the tool (so it may archive it). */
  async function ownRow(name = 'Own Fresh Row') {
    const c = await call('sow_create_project', { name });
    expect(c.isError, c.text).toBe(false);
    return c.data.project.id as string;
  }

  it('archive without confirm: a preview of the row, a success prediction, NOTHING written, nothing sent but reads', async () => {
    const id = await ownRow();
    const before = snapshot();
    reached.length = 0;
    const out = await call('sow_archive_project', { id });
    expect(out.isError).toBe(false);
    expect(out.data).toMatchObject({ preview: true, nothingWasDone: true, wouldDo: { project: { id, name: 'Own Fresh Row' } } });
    expect(out.data.message).toMatch(/^NOTHING WAS DONE/);
    expect(out.data.message).toContain('confirm: true');
    expect(out.data.predictions.join(' ')).toMatch(/Expected to succeed/);
    expect(out.meta).toMatchObject({ preview: true, nothingWasDone: true, countedAsWrite: false, runId: null });
    expect(writesReached()).toEqual([]);
    expect(snapshot()).toBe(before);
    expect(project(id).archivedAt).toBeUndefined();
  });

  it('archive previews predict the API refusals (not created here / Done / archived) — and the API still decides', async () => {
    const before = snapshot();
    const human = await call('sow_archive_project', { id: 'p1' });
    expect(human.data.predictions.join(' ')).toMatch(/403 forbidden, reason not_bot_created/);
    const done = await call('sow_archive_project', { id: 'p-done' });
    expect(done.data.predictions.join(' ')).toMatch(/409 row_locked\): this row is Done/);
    const arch = await call('sow_archive_project', { id: 'p-arch' });
    expect(arch.data.predictions.join(' ')).toMatch(/already archived/);
    expect(writesReached()).toEqual([]);
    expect(snapshot()).toBe(before);
  });

  it('archive WITH confirm: written through the real handler, stamped with the run id, reported back', async () => {
    const id = await ownRow();
    const out = await call('sow_archive_project', { id, confirm: true });
    expect(out.isError, out.text).toBe(false);
    expect(out.data).toMatchObject({ archived: true, project: { id } });
    expect(project(id).archivedAt).toBeTruthy();
    const runId = autoRunId(BOT, T0);
    expect(out.meta).toMatchObject({ runId, countedAsWrite: true, confirmed: true });
    expect(boardOf().activity.find((a) => a.projectId === id && a.action === 'archive').runId).toBe(runId);
  });

  it('confirm must be the literal boolean true: "true", 1 and false are refused by name and nothing is written', async () => {
    const id = await ownRow();
    const before = snapshot();
    reached.length = 0;
    for (const bad of ['true', 1, false]) {
      for (const [tool, args] of [
        ['sow_archive_project', { id }],
        ['sow_revert_batch', { batchId: 'b-h1' }],
        ['sow_revert_run', { targetRunId: autoRunId(BOT, T0) }],
        ['sow_create_project', { name: 'Smith Residence', force: true }],
      ] as [string, Record<string, unknown>][]) {
        const out = await call(tool, { ...args, confirm: bad });
        expect(out.isError, `${tool} confirm=${JSON.stringify(bad)}`).toBe(true);
        expect(out.text).toContain('confirm');
      }
    }
    expect(reached).toEqual([]);
    expect(snapshot()).toBe(before);
  });

  it('revert_batch without confirm lists the batch and its effect; with confirm it reverts', async () => {
    const upd = await call('sow_update_project', { id: 'p2', status: 'Completed' });
    expect(upd.isError, upd.text).toBe(false);
    // …then back to a reversible state for the field test: p2 is now Done, so a revert is predicted BLOCKED.
    const pv = await call('sow_revert_batch', { batchId: upd.data.batchId });
    expect(pv.data.preview).toBe(true);
    expect(pv.data.wouldDo.entries[0]).toMatchObject({ projectId: 'p2', action: 'update' });
    expect(pv.data.wouldDo.entries[0].effect).toContain('"Completed" → "In Design"');
    expect(pv.data.predictions.join(' ')).toMatch(/BLOCKED \(row_locked\): the row is Done/);

    const stars = await call('sow_update_project', { id: 'p1', stars: 4 });
    const before = snapshot();
    reached.length = 0;
    const pv2 = await call('sow_revert_batch', { batchId: stars.data.batchId });
    expect(pv2.data.wouldDo.entries[0].effect).toContain('rating: "4 stars" → "—"');
    expect(pv2.data.predictions.join(' ')).toMatch(/Expected to revert all 1/);
    expect(writesReached()).toEqual([]);
    expect(snapshot()).toBe(before);

    const done = await call('sow_revert_batch', { batchId: stars.data.batchId, confirm: true });
    expect(done.isError, done.text).toBe(false);
    expect(done.data.reverted).toEqual(['p1']);
    expect(project('p1').rating).toBeNull();
  });

  it('revert_batch preview covers a batch of more than 100 rows (review finding 6)', async () => {
    const b = boardOf();
    for (let i = 0; i < 105; i++) {
      const id = `wide-${String(i).padStart(3, '0')}`;
      b.projects.push({ id, name: `Wide ${i}`, coordinator: '', statusId: 's-design', stars: 2, updatedAt: NOW });
      b.activity.push({ id: `aw${i}`, projectId: id, actor: 'SOW Bot - Aboud', action: 'update', batchId: 'b-wide', source: 'api', at: NOW, changes: { stars: { old: '1', new: '2' } } });
    }
    const out = await call('sow_revert_batch', { batchId: 'b-wide' });
    expect(out.isError, out.text).toBe(false);
    expect(out.data.wouldDo.entries).toHaveLength(105);
    expect(out.all).not.toContain('no longer exists');
  });

  it('revert_batch preview of an unknown batch says the real call would be refused', async () => {
    const out = await call('sow_revert_batch', { batchId: 'no-such-batch' });
    expect(out.data.predictions[0]).toMatch(/WILL BE REFUSED \(404\)/);
  });

  it('forced create without confirm: the would-be row and the look-alikes it overrides, nothing written; with confirm: created', async () => {
    const before = snapshot();
    reached.length = 0;
    const pv = await call('sow_create_project', { name: 'Smith Residence', force: true });
    expect(pv.data).toMatchObject({ preview: true, nothingWasDone: true, wouldDo: { row: { name: 'Smith Residence' } } });
    expect(pv.data.wouldDo.overrides.map((d: { id: string }) => d.id)).toContain('p1');
    expect(pv.data.predictions[0]).toMatch(/look-alike/);
    // Only dry runs reached the API.
    expect(writesReached().every((r) => r.body?.dryRun === true)).toBe(true);
    expect(snapshot()).toBe(before);

    const made = await call('sow_create_project', { name: 'Smith Residence', force: true, confirm: true });
    expect(made.isError, made.text).toBe(false);
    expect(boardOf().projects.filter((p) => p.name === 'Smith Residence')).toHaveLength(2);
  });

  it('forced create preview with no look-alike says force is not needed', async () => {
    const pv = await call('sow_create_project', { name: 'Totally Unique Name Here', force: true });
    expect(pv.data.predictions[0]).toMatch(/force is not needed/);
  });

  it('a dry run of a forced create needs no confirm (it writes nothing) and is not counted', async () => {
    const before = snapshot();
    const out = await call('sow_create_project', { name: 'Smith Residence', force: true, dryRun: true });
    expect(out.data.dryRun).toBe(true);
    expect(out.meta).toMatchObject({ dryRun: true, countedAsWrite: false });
    expect(snapshot()).toBe(before);
  });
});

// ---- refusals come through ------------------------------------------------------------

describe('mcp safety: the API stays the authority — refusals are clear tool errors', () => {
  it('archiving a row this account did not create → the API\'s 403, nothing written', async () => {
    const before = dataSnapshot();
    const out = await call('sow_archive_project', { id: 'p1', confirm: true });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^SOW API error 403 \(forbidden\)/);
    expect(out.text).toContain('not_bot_created');
    expect(dataSnapshot()).toBe(before);
    expect(out.meta).toMatchObject({ countedAsWrite: true });
  });

  it('archiving a Done row → row_locked; an archived row → row_locked (archived)', async () => {
    const before = dataSnapshot();
    const done = await call('sow_archive_project', { id: 'p-done', confirm: true });
    expect(done.isError).toBe(true);
    expect(done.text).toContain('row_locked');
    expect(done.text).toContain('"rowState":"done"');
    const arch = await call('sow_archive_project', { id: 'p-arch', confirm: true });
    expect(arch.text).toContain('"rowState":"archived"');
    expect(dataSnapshot()).toBe(before);
  });

  it('no tool can restore a row someone else archived, or reopen a Done row', async () => {
    // Undo a person's archive: blocked by the API (not_own_action); the row stays archived.
    const pv = await call('sow_revert_batch', { batchId: 'b-h-arch' });
    expect(pv.data.predictions.join(' ')).toMatch(/BLOCKED \(not_own_action\)/);
    const out = await call('sow_revert_batch', { batchId: 'b-h-arch', confirm: true });
    expect(out.data.reverted).toEqual([]);
    expect(out.data.blocked[0]).toMatchObject({ projectId: 'p-arch', reason: 'not_own_action' });
    expect(project('p-arch').archivedAt).toBe(NOW);
    // Reopen a Done row by changing its status: row_locked.
    const reopen = await call('sow_update_project', { id: 'p-done', status: 'In Design' });
    expect(reopen.isError).toBe(true);
    expect(reopen.text).toContain('row_locked');
    expect(project('p-done').statusId).toBe('s-done');
  });

  it('stated plainly: the one way back from an archive is undoing THIS account\'s own archive (the API\'s rule, unchanged)', async () => {
    const c = await call('sow_create_project', { name: 'Archive Then Undo' });
    const a = await call('sow_archive_project', { id: c.data.project.id, confirm: true });
    const pv = await call('sow_revert_batch', { batchId: a.data.batchId });
    expect(pv.data.wouldDo.entries[0].effect).toMatch(/RESTORE the row/);
    await call('sow_revert_batch', { batchId: a.data.batchId, confirm: true });
    expect(project(c.data.project.id).archivedAt).toBeUndefined();
  });
});

// ---- idempotency ------------------------------------------------------------------------

describe('mcp safety: automatic idempotency keys', () => {
  it('the same create twice → exactly one row; the second answer says it was a replay', async () => {
    const args = { name: 'Retried Create Row', coordinator: 'Omar Rajab' };
    const first = await call('sow_create_project', args);
    const second = await call('sow_create_project', { coordinator: 'Omar Rajab', name: 'Retried Create Row' }); // other key order
    expect(first.isError, first.text).toBe(false);
    expect(second.isError, second.text).toBe(false);
    expect(second.data).toMatchObject({ idempotent: true, batchId: first.data.batchId });
    expect(second.meta.idempotentReplay).toBe(true);
    expect(second.meta.note).toMatch(/NOTHING NEW was written/);
    expect(boardOf().projects.filter((p) => p.name === 'Retried Create Row')).toHaveLength(1);
  });

  it('the same note post twice (upsert off) → exactly one note', async () => {
    const args = { projectId: 'p2', text: 'retried note', upsert: false };
    await call('sow_post_note', args);
    const again = await call('sow_post_note', args);
    expect(again.data.idempotent).toBe(true);
    expect(boardOf().updates.filter((u) => u.text === 'retried note')).toHaveLength(1);
  });

  it('a DIFFERENT call is never swallowed and never meets a 422 from an automatic key', async () => {
    const names = ['Alvarez Kitchen Remodel', 'Brightwater Farms', 'Coastal Dental Group', 'Delgado Family Home', 'Evergreen Storage Units', 'Fairview Chapel'];
    for (let i = 0; i < 6; i++) {
      const c = await call('sow_create_project', { name: names[i] });
      expect(c.isError, c.text).toBe(false);
      expect(c.data.idempotent).toBeUndefined();
      const n = await call('sow_post_note', { projectId: 'p2', text: `note ${i}`, upsert: false });
      expect(n.isError, n.text).toBe(false);
      expect(n.data.idempotent).toBeUndefined();
    }
    expect(boardOf().updates.filter((u) => /^note \d$/.test(u.text))).toHaveLength(6);
    expect(seen.join('\n')).not.toContain('idempotency_key_reused');
  });

  it('a deliberate identical call after the window is a new request, not swallowed for 24h', async () => {
    const args = { projectId: 'p2', text: 'daily same note', upsert: false };
    await call('sow_post_note', args);
    vi.setSystemTime(T0 + IDEMPOTENCY_WINDOW_MS + 1000);
    const later = await call('sow_post_note', args);
    expect(later.data.idempotent).toBeUndefined();
    expect(boardOf().updates.filter((u) => u.text === 'daily same note')).toHaveLength(2);
  });

  it('keys are per client: two clients posting the identical note each get their own', async () => {
    const args = { projectId: 'p2', text: 'same words', upsert: false };
    await call('sow_post_note', args, { token: BOT_TOKEN });
    const other = await call('sow_post_note', args, { token: MEMBER_TOKEN });
    expect(other.data.idempotent).toBeUndefined();
    expect(boardOf().updates.filter((u) => u.text === 'same words')).toHaveLength(2);
  });

  it('a caller-supplied key: same key + same call is a no-op; same key + different call is the API\'s 422, clearly', async () => {
    await call('sow_post_note', { projectId: 'p2', text: 'keyed', upsert: false, idempotencyKey: 'my-key-1' });
    const again = await call('sow_post_note', { projectId: 'p2', text: 'keyed', upsert: false, idempotencyKey: 'my-key-1' });
    expect(again.data.idempotent).toBe(true);
    const reused = await call('sow_post_note', { projectId: 'p2', text: 'something else', upsert: false, idempotencyKey: 'my-key-1' });
    expect(reused.isError).toBe(true);
    expect(reused.text).toContain('422');
    expect(reused.text).toContain('idempotency_key_reused');
    // A caller key is namespaced per client: another client's same key does not collide.
    const member = await call('sow_post_note', { projectId: 'p2', text: 'something else', upsert: false, idempotencyKey: 'my-key-1' }, { token: MEMBER_TOKEN });
    expect(member.isError, member.text).toBe(false);
  });

  it('only create and note post carry a key; dry runs and other writes do not', async () => {
    await call('sow_update_project', { id: 'p2', stars: 3 });
    await call('sow_create_project', { name: 'Dry Keyless', dryRun: true });
    await call('sow_create_project', { name: 'Keyed Row Here' });
    const w = writesReached();
    expect(w.find((r) => r.method === 'PATCH')!.idem).toBeNull();
    expect(w.find((r) => r.body?.dryRun === true)!.idem).toBeNull();
    expect(w.find((r) => r.body?.name === 'Keyed Row Here')!.idem).toMatch(/^mcp-a-[0-9a-f]{16}-\d+-[0-9a-f]{32}$/);
  });
});

// ---- the rate limiter ----------------------------------------------------------------------

describe('mcp safety: the write rate limiter', () => {
  const write = (i: number, token = BOT_TOKEN) => call('sow_update_project', { id: 'p2', stars: (i % 5) + 1 }, { token });

  it(`the ${WRITE_LIMIT_PER_MINUTE + 1}st write in a minute is refused with retry-after, nothing reaches the API; it recovers after the window`, async () => {
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) expect((await write(i)).isError).toBe(false);
    const before = dataSnapshot();
    reached.length = 0;
    const out = await write(99);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^rate_limited: /);
    expect(out.text).toContain('Nothing was sent to the SOW API');
    expect(out.text).toContain('"retryAfterSeconds":60');
    expect(out.res.headers.get('retry-after')).toBe('60');
    expect(reached).toEqual([]);
    expect(dataSnapshot()).toBe(before);
    expect(writesCounted('sow_bot')).toBe(WRITE_LIMIT_PER_MINUTE); // a refused-by-limiter call is not counted

    vi.setSystemTime(T0 + 30_000);
    expect((await write(100)).text).toContain('"retryAfterSeconds":30');
    vi.setSystemTime(T0 + 60_000);
    const back = await write(101);
    expect(back.isError, back.text).toBe(false);
    expect(back.res.headers.get('retry-after')).toBeNull();
  });

  it('reads, dry runs and previews are not counted (and still work while writes are limited)', async () => {
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) await write(i);
    expect((await write(50)).isError).toBe(true);
    expect((await call('sow_list_board', {})).isError).toBe(false);
    expect((await call('sow_update_project', { id: 'p2', stars: 1, dryRun: true })).isError).toBe(false);
    expect((await call('sow_archive_project', { id: 'p1' })).data.preview).toBe(true);
    expect((await call('sow_revert_batch', { batchId: 'b-h1' })).data.preview).toBe(true);
    expect(writesCounted('sow_bot')).toBe(WRITE_LIMIT_PER_MINUTE);
  });

  it('refused-by-the-API writes count (they were sent); refused-by-the-MCP ones do not', async () => {
    await call('sow_update_project', { id: 'p-done', stars: 2 }); // API 409
    expect(writesCounted('sow_bot')).toBe(1);
    await call('sow_update_project', { id: 'p2', colour: 'red' }); // schema error, never sent
    await call('sow_archive_project', { id: 'p1', confirm: 'true' }); // bad confirm, never sent
    expect(writesCounted('sow_bot')).toBe(1);
  });

  it('two clients have separate budgets', async () => {
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) await write(i, BOT_TOKEN);
    expect((await write(0, BOT_TOKEN)).isError).toBe(true);
    const member = await write(1, MEMBER_TOKEN);
    expect(member.isError, member.text).toBe(false);
  });

  it(`the daily cap of ${WRITE_LIMIT_PER_DAY} holds, and frees up as the oldest write leaves the rolling 24 hours`, async () => {
    const step = 2_100; // under 30 a minute
    for (let i = 0; i < WRITE_LIMIT_PER_DAY; i++) {
      vi.setSystemTime(T0 + i * step);
      const out = await write(i);
      expect(out.isError, `write ${i}: ${out.text}`).toBe(false);
    }
    vi.setSystemTime(T0 + WRITE_LIMIT_PER_DAY * step);
    reached.length = 0;
    const over = await write(0);
    expect(over.isError).toBe(true);
    expect(over.text).toContain('500 writes in the last 24 hours');
    const expected = Math.ceil((DAY_MS - WRITE_LIMIT_PER_DAY * step) / 1000);
    expect(over.text).toContain(`"retryAfterSeconds":${expected}`);
    expect(reached).toEqual([]);
    vi.setSystemTime(T0 + DAY_MS);
    expect((await write(1)).isError).toBe(false);
  }, 120_000);

  it('fails SAFE: a store whose swap keeps failing refuses (busy) instead of letting an unrecorded write through', async () => {
    const stuck = {
      get: async () => null,
      getWithMetadata: async () => ({ data: {}, etag: 'x' }),
      setJSON: async () => ({ modified: false }),
    };
    expect(await reserveWrite('sow_bot', T0, stuck as never)).toEqual({ ok: false, retryAfterSec: 5, reason: 'busy' });
    // A store with no etags: accepted only when the reservation is really there afterwards.
    const lossy = { data: {} as unknown, get: async () => ({}), getWithMetadata: async () => ({ data: {} }), setJSON: async () => ({ modified: true }) };
    expect((await reserveWrite('sow_bot', T0, lossy as never)).ok).toBe(false);
    const keeps = { data: {} as unknown, async get() { return this.data; }, async getWithMetadata() { return { data: this.data }; }, async setJSON(_k: string, v: unknown) { this.data = v; return { modified: true }; } };
    expect((await reserveWrite('sow_bot', T0, keeps as never)).ok).toBe(true);
  });

  it('parallel writes are not refused as "busy": a burst from one client, and two clients at once (review finding 4)', async () => {
    const results = await Promise.all([
      ...Array.from({ length: 20 }, () => reserveWrite('sow_bot', T0)),
      ...Array.from({ length: 20 }, () => reserveWrite('claude_code', T0)),
    ]);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(writesCounted('sow_bot')).toBe(20);
    expect(writesCounted('claude_code')).toBe(20);
    // …and a burst over the limit lets exactly the limit through, never more.
    const burst = await Promise.all(Array.from({ length: 20 }, () => reserveWrite('sow_bot', T0)));
    expect(burst.filter((r) => r.ok)).toHaveLength(WRITE_LIMIT_PER_MINUTE - 20);
    expect(burst.filter((r) => !r.ok).every((r) => !r.ok && r.reason === 'minute')).toBe(true);
    expect(writesCounted('sow_bot')).toBe(WRITE_LIMIT_PER_MINUTE);
  });

  it('the limiter state holds usernames and times only — no token, no token hash', async () => {
    await write(1);
    await write(2, MEMBER_TOKEN);
    // One blob per account, so one client's burst never contends with another's.
    const blobs = [...store.data.entries()].filter(([k]) => k.startsWith(RATE_LIMIT_BLOB));
    expect(blobs.map(([k]) => k).sort()).toEqual([rateLimitKey('claude_code'), rateLimitKey('sow_bot')]);
    const state = JSON.stringify(blobs);
    expect(Object.keys(store.data.get(rateLimitKey('sow_bot')) as object)).toEqual(['sow_bot']);
    for (const t of ALL_TOKENS) {
      expect(state).not.toContain(t);
      expect(state).not.toContain(hashToken(t));
    }
  });
});

// ---- run ids --------------------------------------------------------------------------------

describe('mcp safety: run ids', () => {
  it('every write carries a run id, visible in the activity log, and every write answer reports it', async () => {
    const runId = autoRunId(BOT, T0);
    expect(runId).toMatch(/^mcp-2026-12-21-sow_bot-[0-9a-f]{8}$/);
    const c = await call('sow_create_project', { name: 'Run Stamped Row' });
    const u = await call('sow_update_project', { id: 'p2', stars: 2 });
    const n = await call('sow_post_note', { projectId: 'p2', text: 'run note' });
    for (const out of [c, u, n]) expect(out.meta).toMatchObject({ runId, countedAsWrite: true, undoWholeRun: expect.stringContaining(runId) });
    for (const w of writesReached()) expect(w.runId).toBe(runId);
    const logged = boardOf().activity.filter((a) => a.source === 'api');
    expect(logged.length).toBeGreaterThanOrEqual(3);
    for (const a of logged) expect(a.runId).toBe(runId);
    // …and sow_list_changes finds them by it.
    const listed = await call('sow_list_changes', { runId });
    expect(listed.data.changes.length).toBe(logged.length);
  });

  it('the automatic id changes at midnight UTC, and differs per account and per token', () => {
    expect(autoRunId(BOT, Date.parse('2026-12-21T23:59:59.999Z'))).toContain('2026-12-21');
    expect(autoRunId(BOT, Date.parse('2026-12-22T00:00:00.000Z'))).toContain('2026-12-22');
    expect(autoRunId(BOT, T0)).not.toBe(autoRunId(MEMBER, T0));
    expect(autoRunId(BOT, T0)).not.toBe(autoRunId(BOT2, T0));
    for (const t of ALL_TOKENS) expect(autoRunId(BOT, T0)).not.toContain(t.slice(9, 17));
  });

  it('a caller run id is used as given; a malformed or token-shaped one is refused before anything is sent', async () => {
    const out = await call('sow_update_project', { id: 'p2', stars: 2, runId: 'nightly-sync.42' });
    expect(out.meta.runId).toBe('nightly-sync.42');
    expect(boardOf().activity.some((a) => a.runId === 'nightly-sync.42' && a.projectId === 'p2')).toBe(true);
    reached.length = 0;
    for (const bad of ['has space', 'x'.repeat(81), BOT_TOKEN, `pre-${MEMBER_TOKEN}`]) {
      const r = await call('sow_update_project', { id: 'p2', stars: 3, runId: bad });
      expect(r.isError).toBe(true);
      expect(r.text).toContain('runId');
    }
    expect((await call('sow_post_note', { projectId: 'p2', text: 'x', idempotencyKey: BOT_TOKEN })).isError).toBe(true);
    expect((await call('sow_revert_run', { targetRunId: BOT_TOKEN })).isError).toBe(true);
    expect(reached).toEqual([]);
  });

  it('a run id with ":" (allowed by the API) can be stamped AND reverted (review finding 2)', async () => {
    const w = await call('sow_update_project', { id: 'p2', stars: 4, runId: 'daily:r1' });
    expect(w.isError).toBe(false);
    expect(w.meta.runId).toBe('daily:r1');
    const preview = await call('sow_revert_run', { targetRunId: 'daily:r1' });
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.data.wouldDo.reverted).toEqual(['p2']);
    const done = await call('sow_revert_run', { targetRunId: 'daily:r1', confirm: true });
    expect(done.isError, done.text).toBe(false);
    expect(project('p2').stars ?? null).not.toBe(4);
  });

  it('the run-id rule agrees with the API (80 characters accepted, 81 refused)', async () => {
    const ok = await botHandler(new Request(`${SITE}/api/bot/v1/board`, { headers: { Authorization: `Bearer ${BOT_TOKEN}`, 'X-Bot-Run-Id': 'a'.repeat(80) } }));
    expect(ok.status).toBe(200);
    const bad = await botHandler(new Request(`${SITE}/api/bot/v1/board`, { headers: { Authorization: `Bearer ${BOT_TOKEN}`, 'X-Bot-Run-Id': 'a'.repeat(81) } }));
    expect(bad.status).toBe(400);
    seen.push(await ok.text(), await bad.text());
    expect((await call('sow_update_project', { id: 'p2', stars: 1, runId: 'a'.repeat(80) })).isError).toBe(false);
  });

  it('a day\'s run reverts in ONE sow_revert_run call (preview first, then confirm) and leaves other clients alone', async () => {
    // This client's day: two created rows and a field change.
    const a = await call('sow_create_project', { name: 'Harbor View Apartments' });
    const b = await call('sow_create_project', { name: 'Quincy Machine Works' });
    await call('sow_update_project', { id: 'p2', stars: 4 });
    // Another client, same day: its own row and its own field change on the same project.
    const m = await call('sow_create_project', { name: 'Westlake Pediatrics' }, { token: MEMBER_TOKEN });
    await call('sow_update_project', { id: 'p2', designedDate: '2026-12-01' }, { token: MEMBER_TOKEN });
    // A second token on the SAME account: a different automatic run id, so not part of this run.
    const t2 = await call('sow_create_project', { name: 'Ozark Feed Supply' }, { token: BOT_TOKEN_2 });
    expect(t2.meta.runId).not.toBe(a.meta.runId);

    const runId = a.meta.runId as string;
    const before = snapshot();
    reached.length = 0;
    const pv = await call('sow_revert_run', { targetRunId: runId });
    expect(pv.data).toMatchObject({ preview: true, nothingWasDone: true, wouldDo: { runId, dryRun: true } });
    expect(pv.data.wouldDo.reverted.sort()).toEqual([a.data.project.id, b.data.project.id, 'p2'].sort());
    expect(writesReached().every((r) => r.body?.dryRun === true)).toBe(true);
    expect(snapshot()).toBe(before);

    const done = await call('sow_revert_run', { targetRunId: runId, confirm: true });
    expect(done.isError, done.text).toBe(false);
    expect(done.data.reverted.sort()).toEqual([a.data.project.id, b.data.project.id, 'p2'].sort());
    // The undo is stamped with a DIFFERENT run id (the API refuses the reverted one).
    expect(done.meta.runId).toBe(`${runId}.undo`);
    expect(project(a.data.project.id).archivedAt).toBeTruthy();
    expect(project(b.data.project.id).archivedAt).toBeTruthy();
    expect(project('p2').rating).toBeNull();
    // Untouched: the other client's row and field, and the other token's row.
    expect(project(m.data.project.id).archivedAt).toBeUndefined();
    expect(project('p2').designedDate).toBe('2026-12-01');
    expect(project(t2.data.project.id).archivedAt).toBeUndefined();
  });

  it('reverting another client\'s run is the API\'s clear refusal (no entries of this account in it)', async () => {
    const m = await call('sow_update_project', { id: 'p2', stars: 2 }, { token: MEMBER_TOKEN });
    const pv = await call('sow_revert_run', { targetRunId: m.meta.runId });
    expect(pv.isError).toBe(true);
    expect(pv.text).toMatch(/404.*no reversible changes by this token/);
    expect(pv.meta).toMatchObject({ preview: true, nothingWasDone: true });
    const real = await call('sow_revert_run', { targetRunId: m.meta.runId, confirm: true });
    expect(real.isError).toBe(true);
    expect(project('p2').rating).toBe(2);
  });
});

// ---- size caps ----------------------------------------------------------------------------------

describe('mcp safety: result size caps', () => {
  function bigBoard(n: number, pad = '') {
    const b = boardOf();
    for (let i = 0; i < n; i++) {
      b.projects.push({ id: `bulk-${String(i).padStart(3, '0')}`, name: `Bulk ${i}`, coordinator: '', statusId: 's-design', updatedAt: NOW, requestedBy: pad || undefined });
    }
  }

  it('an over-cap list is truncated and says so; paging with offset reaches every row exactly once', async () => {
    bigBoard(130);
    const direct = await botHandler(new Request(`${SITE}/api/bot/v1/board`, { headers: { Authorization: `Bearer ${BOT_TOKEN}` } }));
    const all = ((await direct.json()) as { projects: { id: string }[] }).projects.map((p) => p.id);
    expect(all.length).toBe(133);
    const first = await call('sow_list_board', {});
    expect(first.data.projects).toHaveLength(PAGE_LIMITS.board.defaultLimit);
    expect(first.data.page).toMatchObject({ total: 133, offset: 0, returned: 50, nextOffset: 50 });
    expect(first.data.page.note).toMatch(/^TRUNCATED: showing 50 of 133 projects/);
    expect(first.data.page.note).toContain('offset: 50');
    const got: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page: Out = await call('sow_list_board', { offset, limit: 40 });
      got.push(...page.data.projects.map((p: { id: string }) => p.id));
      offset = page.data.page.nextOffset;
    }
    expect(got).toEqual(all);
  });

  it('limit above the max is refused by name', async () => {
    const out = await call('sow_list_board', { limit: PAGE_LIMITS.board.maxLimit + 1 });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('limit');
  });

  it('paging works on the activity log too', async () => {
    for (let i = 0; i < 120; i++) boardOf().activity.push({ id: `x${i}`, projectId: 'p2', actor: 'Omar Rajab', action: 'update', batchId: `bx${i}`, at: NOW, changes: {} });
    const first = await call('sow_list_changes', {});
    expect(first.data.page).toMatchObject({ total: 122, returned: 100, nextOffset: 100 });
    const rest = await call('sow_list_changes', { offset: 100 });
    expect(rest.data.page).toMatchObject({ returned: 22, nextOffset: null });
  });

  it('rows that would break the character cap are cut to fit, and the note says why', async () => {
    bigBoard(60, 'r'.repeat(3000));
    const out = await call('sow_list_board', { limit: 200 });
    expect(out.all.length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
    expect(out.data.page.returned).toBeLessThan(63);
    expect(out.data.page.note).toContain(`under ${MAX_ANSWER_CHARS} characters`);
  });

  it('any single answer over the hard cap becomes an explicit truncated envelope', async () => {
    boardOf().updates.push({ id: 'u-huge', projectId: 'p2', text: 'z'.repeat(MAX_ANSWER_CHARS + 50_000), by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW });
    const out = await call('sow_get_project', { id: 'p2' });
    expect(out.all.length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
    expect(out.data).toMatchObject({ truncated: true });
    expect(out.data.totalChars).toBeGreaterThan(MAX_ANSWER_CHARS);
    expect(out.data.note).toMatch(/^TRUNCATED/);
  });

  it('the hard cap is on what is SENT: text full of quotes and backslashes still fits once escaped (review finding 5)', async () => {
    boardOf().updates.push({ id: 'u-esc', projectId: 'p2', text: '"\\'.repeat(60_000), by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW });
    const out = await call('sow_get_project', { id: 'p2' });
    expect(out.data).toMatchObject({ truncated: true });
    expect(out.all.length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
    expect(out.data.partial.length).toBe(out.data.shownChars);
  });

  it('board text is never rewritten: "Bearer" in a note stays as written and the answer stays valid JSON (review finding 1)', async () => {
    const texts = ['send header "Authorization: Bearer abc"', 'The Bearer of this permit must sign', 'a \\ Bearer \\"x\\" b'];
    texts.forEach((text, i) => boardOf().updates.push({ id: `u-b${i}`, projectId: 'p2', text, by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW }));
    boardOf().projects.push({ id: 'p-bearer', name: 'Bearer "x" Residence', coordinator: '', statusId: 's-design', updatedAt: NOW });
    const out = await call('sow_get_project', { id: 'p2' });
    expect(out.isError).toBe(false);
    const got = (out.data.updates as { id: string; text: string }[]).filter((u) => u.id.startsWith('u-b')).map((u) => u.text);
    expect(got.sort()).toEqual([...texts].sort());
    const board = await call('sow_list_board', {});
    expect(board.data.projects.find((p: { id: string }) => p.id === 'p-bearer').name).toBe('Bearer "x" Residence');
  });
});

// ---- scrubbing / token hygiene ------------------------------------------------------------------

describe('mcp safety: no path echoes a token', () => {
  it('validation errors, API errors, previews and rate-limit errors are scrubbed', async () => {
    const outs = [
      await call('sow_create_project', { name: `Name ${BOT_TOKEN}`, dryRun: true }), // API echoes the name
      await call('sow_create_project', { name: `Smith Residence ${BOT_TOKEN}`, force: true }), // preview
      await call('sow_update_project', { id: BOT_TOKEN, stars: 2 }), // API 404 error
      await call('sow_update_project', { id: 'p2', [BOT_TOKEN]: 1 }), // validation error naming the field
      await call('sow_archive_project', { id: BOT_TOKEN }), // preview error path
    ];
    for (const o of outs) expect(o.all).not.toContain(BOT_TOKEN);
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) await call('sow_update_project', { id: 'p2', stars: (i % 5) + 1 });
    const limited = await call('sow_update_project', { id: BOT_TOKEN, stars: 1 });
    expect(limited.isError).toBe(true);
    expect(limited.all).not.toContain(BOT_TOKEN);
  });

  it('nothing the MCP stores (limiter, idempotency memory, run ids in the log) contains a token or a token hash', async () => {
    await call('sow_create_project', { name: 'Hygiene Row' });
    await call('sow_post_note', { projectId: 'p2', text: 'hygiene', idempotencyKey: 'k-1' });
    await call('sow_update_project', { id: 'p2', stars: 5 }, { token: MEMBER_TOKEN });
    const stored = JSON.stringify([...store.data.entries()].filter(([k]) => k !== 'tokens'));
    expect(stored).toContain('mcp-a-');
    for (const t of ALL_TOKENS) {
      expect(stored).not.toContain(t);
      expect(stored).not.toContain(hashToken(t));
    }
    // The tokens blob itself holds hashes only.
    const tokens = JSON.stringify(store.data.get('tokens'));
    for (const t of ALL_TOKENS) expect(tokens).not.toContain(t);
  });
});
