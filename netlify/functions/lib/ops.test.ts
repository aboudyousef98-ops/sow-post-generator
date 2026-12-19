// POST /ops — Phase 3 "save only what changed", server half (plan §2.3).
//
// Most cases drive lib/opsApply.runOps directly with an injected server clock
// and no conflict pause; the HTTP shell (ops.mts) and every legacy endpoint
// (board/records/ahjs/extrawork GET+PUT) and the REAL SOW Bot handler
// (bot.mts) are driven as handlers against the SAME in-memory store, so the
// interop cases exercise the real code on both sides.
//
// The fake store is honest about compare-and-swap: every write gets a new
// etag, onlyIfMatch / onlyIfNew are enforced, values are stored as JSON text
// (so no caller can mutate a stored blob through a shared reference), and a
// `beforeSet` hook lets a test land a competing write between our read and
// our write.
//
// Lives in lib/ — same netlify-dev phantom-function reason as the other tests.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import opsHandler from '../ops.mts';
import boardHandler from '../board.mts';
import recordsHandler from '../records.mts';
import ahjsHandler from '../ahjs.mts';
import extraworkHandler from '../extrawork.mts';
import botHandler from '../bot.mts';
import type { Op, OpResult, Touched } from '../../../src/lib/deltaOps';
import { ACTIVITY_CAP, PutSchema } from './boardMerge';
import { generateTokenValue, newTokenRecord } from './botAuth';
import { REQUESTS_KEY } from './mentions';
import {
  LEGACY_LIMITS,
  LEGACY_POSTS_PER_AHJ,
  MAX_OPS_PER_REQUEST,
  REPLAY_CAP,
  type OpsDeps,
  type OpsEnvelope,
  deltaSyncKilled,
  parseEnvelope,
  replayKey,
  runOps,
} from './opsApply';
import { sessionCookie, testUsers, useTestSessionEnv } from './testSession';

// ---- fake store -----------------------------------------------------------------

type SetOpts = { onlyIfMatch?: string; onlyIfNew?: boolean };

class FakeStore {
  text = new Map<string, string>();
  etags = new Map<string, string>();
  n = 0;
  /** Every setJSON call: key + whether it was accepted. */
  sets: { key: string; ok: boolean }[] = [];
  /** Runs inside setJSON BEFORE the condition check: a competing writer landing between read and write. */
  beforeSet: ((key: string) => Promise<void> | void) | null = null;
  /** Keys whose writes throw (a blob outage). */
  failKeys = new Set<string>();

  has(key: string) {
    return this.text.has(key);
  }
  raw<T = unknown>(key: string): T {
    return (this.text.has(key) ? JSON.parse(this.text.get(key)!) : null) as T;
  }
  put(key: string, value: unknown) {
    this.text.set(key, JSON.stringify(value));
    this.etags.set(key, `"v${++this.n}"`);
  }
  async get(key: string) {
    return this.raw(key);
  }
  async getMetadata(key: string) {
    return this.has(key) ? { etag: this.etags.get(key), metadata: {} } : null;
  }
  async getWithMetadata(key: string) {
    return this.has(key) ? { data: this.raw(key), etag: this.etags.get(key) } : null;
  }
  async setJSON(key: string, value: unknown, opts: SetOpts = {}) {
    if (this.failKeys.has(key)) throw new Error('blob store down');
    if (this.beforeSet) await this.beforeSet(key);
    const refuse =
      (opts.onlyIfNew && this.has(key)) || (opts.onlyIfMatch !== undefined && this.etags.get(key) !== opts.onlyIfMatch);
    this.sets.push({ key, ok: !refuse });
    if (refuse) return { modified: false };
    this.put(key, value);
    return { modified: true, etag: this.etags.get(key) };
  }
  writesTo(key: string) {
    return this.sets.filter((s) => s.key === key);
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const sendWebhookMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
vi.mock('./webhook', () => ({ sendWebhook: (...args: unknown[]) => sendWebhookMock(...args) }));

// emitNotifications keeps its real behaviour; the spy only records (before, after).
const emitSpy = vi.fn();
vi.mock('./notify', async (importOriginal) => {
  const orig = await importOriginal<typeof import('./notify')>();
  return {
    ...orig,
    emitNotifications: async (...args: Parameters<typeof orig.emitNotifications>) => {
      emitSpy(...args);
      return orig.emitNotifications(...args);
    },
  };
});

// ---- helpers ---------------------------------------------------------------------

const SITE = 'https://sow-post-generator.netlify.app';
const OLD = '2026-12-01T00:00:00.000Z';
const T0 = Date.parse('2026-12-18T10:00:00.000Z');
let clockMs = T0;
const iso = (ms: number) => new Date(ms).toISOString();
const tick = (ms = 1000) => (clockMs += ms);

const logs: Record<string, unknown>[] = [];
const deps = (extra: OpsDeps = {}): OpsDeps => ({
  now: () => new Date(clockMs),
  pause: async () => {},
  log: (l) => logs.push(l),
  ...extra,
});

interface Body {
  results: OpResult[];
  touched: Touched;
  prevEtag?: string;
  etag?: string;
  error?: string;
}

async function run(storeName: OpsEnvelope['store'], ops: unknown[], clientId = 'dev-A', extra: OpsDeps = {}) {
  const out = await runOps(store, { store: storeName, clientId, ops }, deps(extra));
  return { status: out.status, body: out.body as Body };
}
const statuses = (b: Body) => b.results.map((r) => r.status);

let seq = 0;
const oid = () => `op-${++seq}`;
type Store4 = OpsEnvelope['store'];
const setOp = (store: Store4, coll: string, rowId: string, set: [string[], unknown][], unset?: string[][]): Op =>
  ({ id: oid(), store, kind: 'set', coll, rowId, set, ...(unset ? { unset } : {}) }) as Op;
const createOp = (store: Store4, coll: string, row: Record<string, unknown>): Op =>
  ({ id: oid(), store, kind: 'create', coll, row }) as Op;
const activityOp = (entries: Record<string, unknown>[]): Op => ({ id: oid(), store: 'board', kind: 'activity', entries }) as Op;
const childSet = (parent: string, rowId: string, set: [string[], unknown][], unset?: string[][]): Op =>
  ({ id: oid(), store: 'ahjs', kind: 'childSet', coll: 'posts', parent, rowId, set, ...(unset ? { unset } : {}) }) as Op;
const childCreate = (parent: string, row: Record<string, unknown>): Op =>
  ({ id: oid(), store: 'ahjs', kind: 'childCreate', coll: 'posts', parent, row }) as Op;

type Row = Record<string, unknown> & { id: string };
type Board = { projects: Row[]; labels: Row[]; activity: Row[]; updates: Row[]; [k: string]: unknown };
const board = () => store.raw<Board>('board');
const project = (id: string) => board().projects.find((p) => p.id === id)!;

function seedBoard(over: Partial<Board> = {}) {
  store.put('board', {
    projects: [{ id: 'p1', name: 'Proj One', statusId: null, rating: 3, notes: '', updatedAt: OLD }],
    labels: [],
    activity: [],
    updates: [],
    automations: [],
    requests: [],
    columnPerms: [],
    fields: [],
    rotationOverrides: [],
    ...over,
  });
}

function call(handler: (r: Request) => Promise<Response>, path: string, method: string, body?: unknown, headers: Record<string, string> = {}) {
  return handler(
    new Request(`${SITE}/api/tok/${path}`, {
      method,
      headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie(), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

const post = (body: unknown) => call(opsHandler, 'ops', 'POST', body);

// SOW Bot (bearer lane) — same conventions as lib/bot.test.ts.
const BOT_TOKEN = generateTokenValue();
function bot(method: string, path: string, body?: unknown) {
  return botHandler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${BOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  store.text.clear();
  store.etags.clear();
  store.n = 0;
  store.sets = [];
  store.beforeSet = null;
  store.failKeys.clear();
  store.put('users', [...testUsers(), { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' }]);
  store.put('tokens', [newTokenRecord(BOT_TOKEN, 'sow_bot', 'aboudyousef', undefined, OLD)]);
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  delete process.env.DELTA_SYNC_KILL;
  sendWebhookMock.mockClear();
  emitSpy.mockClear();
  logs.length = 0;
  clockMs = T0;
});

// ---- HTTP shell + envelope ----------------------------------------------------------

describe('POST /ops — envelope, method, kill switch', () => {
  it('answers 200 with results/touched/prevEtag/etag for a good request', async () => {
    seedBoard();
    const before = store.etags.get('board');
    const res = await post({ store: 'board', clientId: 'dev-A', ops: [setOp('board', 'projects', 'p1', [[['rating'], 5]])] });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const b = (await res.json()) as Body;
    expect(statuses(b)).toEqual(['applied']);
    expect(b.prevEtag).toBe(before);
    expect(b.etag).toBe(store.etags.get('board'));
    expect(b.etag).not.toBe(before);
    expect(b.touched.rows[0].row).toMatchObject({ id: 'p1', rating: 5 });
  });

  it('400 only for a broken envelope', async () => {
    const op = setOp('board', 'projects', 'p1', [[['rating'], 5]]);
    const bad = [
      null,
      [],
      { store: 'nope', clientId: 'a', ops: [op] },
      { clientId: 'a', ops: [op] },
      { store: 'board', ops: [op] },
      { store: 'board', clientId: '', ops: [op] },
      { store: 'board', clientId: 'x'.repeat(101), ops: [op] },
      { store: 'board', clientId: 'a', ops: 'nope' },
      { store: 'board', clientId: 'a', ops: [] },
      { store: 'board', clientId: 'a', ops: Array.from({ length: MAX_OPS_PER_REQUEST + 1 }, () => op) },
    ];
    for (const body of bad) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)?.slice(0, 80)).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad payload' });
    }
    expect((await call(opsHandler, 'ops', 'POST', '{not json')).status).toBe(400);
    expect(parseEnvelope({ store: 'board', clientId: 'a', ops: [op], extra: 1 })).not.toBeNull();
  });

  it('a malformed op inside a good envelope is per-op invalid, never a 400', async () => {
    seedBoard();
    const res = await post({ store: 'board', clientId: 'a', ops: [{ garbage: true }, setOp('board', 'projects', 'p1', [[['rating'], 4]])] });
    expect(res.status).toBe(200);
    expect(statuses((await res.json()) as Body)).toEqual(['invalid', 'applied']);
  });

  it('405 for anything but POST', async () => {
    for (const m of ['GET', 'PUT', 'DELETE']) expect((await call(opsHandler, 'ops', m, m === 'GET' ? undefined : {})).status).toBe(405);
  });

  it('413 for a body over the size cap', async () => {
    const res = await post({ store: 'board', clientId: 'a', ops: [{ id: 'x', pad: 'x'.repeat(6 * 1024 * 1024 + 10) }] });
    expect(res.status).toBe(413);
  });

  it('kill switch: DELTA_SYNC_KILL=1 or true → 404 {error:"delta sync off"}, nothing written', async () => {
    seedBoard();
    for (const v of ['1', 'true', 'TRUE', ' true ']) {
      process.env.DELTA_SYNC_KILL = v;
      const res = await post({ store: 'board', clientId: 'a', ops: [setOp('board', 'projects', 'p1', [[['rating'], 5]])] });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'delta sync off' });
    }
    expect(project('p1').rating).toBe(3);
    for (const v of ['0', 'false', '', 'yes']) expect(deltaSyncKilled({ DELTA_SYNC_KILL: v })).toBe(false);
    expect(deltaSyncKilled({})).toBe(false);
  });

  it('auth answers come from guardSession unchanged (401 without a session, 403 bad origin)', async () => {
    const op = setOp('board', 'projects', 'p1', [[['rating'], 5]]);
    const noCookie = await opsHandler(
      new Request(`${SITE}/api/tok/ops`, { method: 'POST', headers: { origin: SITE }, body: JSON.stringify({ store: 'board', clientId: 'a', ops: [op] }) }),
    );
    expect(noCookie.status).toBe(401);
    const badOrigin = await call(opsHandler, 'ops', 'POST', { store: 'board', clientId: 'a', ops: [op] }, { origin: 'https://evil.example' });
    expect(badOrigin.status).toBe(403);
  });

  it('logs one structured line with counts and the session user — never row contents', async () => {
    seedBoard();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await post({ store: 'board', clientId: 'a', ops: [setOp('board', 'projects', 'p1', [[['notes'], 'SECRET NOTE TEXT']])] });
    const lines = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"endpoint":"ops"'));
    spy.mockRestore();
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]);
    expect(line).toMatchObject({ endpoint: 'ops', store: 'board', user: 'omar', ops: 1, applied: 1, wrote: true, attempt: 0 });
    expect(lines[0]).not.toContain('SECRET');
  });
});

// ---- merge semantics -----------------------------------------------------------------

describe('two devices, server time', () => {
  it('different fields of one project from two stale devices → both kept, one row, server-time stamp', async () => {
    seedBoard();
    const a = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])], 'dev-A');
    tick();
    const b = await run('board', [setOp('board', 'projects', 'p1', [[['notes'], 'call first']])], 'dev-B');
    expect(statuses(a.body)).toEqual(['applied']);
    expect(statuses(b.body)).toEqual(['applied']);
    const rows = board().projects.filter((p) => p.id === 'p1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: 5, notes: 'call first', name: 'Proj One', updatedAt: iso(clockMs) });
  });

  it('same field from two devices → the later request wins; stamps strictly increase', async () => {
    seedBoard();
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 4]])], 'dev-A');
    const s1 = project('p1').updatedAt as string;
    // Same server millisecond: the stamp still moves forward.
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])], 'dev-B');
    const s2 = project('p1').updatedAt as string;
    tick(5);
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 2]])], 'dev-A');
    const s3 = project('p1').updatedAt as string;
    expect(project('p1').rating).toBe(2);
    expect(s1 < s2 && s2 < s3).toBe(true);
    expect(s1).toBe(iso(T0));
  });

  it('a device clock 2 minutes fast gains nothing', async () => {
    seedBoard();
    const fast = iso(clockMs + 2 * 60_000);
    // The fast device cannot send its own stamp (the server owns updatedAt)…
    const r0 = await run('board', [setOp('board', 'projects', 'p1', [[['updatedAt'], fast], [['rating'], 1]])], 'fast');
    expect(r0.body.results[0]).toMatchObject({ status: 'invalid' });
    // …its edit is stamped with server time, its activity `at` clamped to now…
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 1]]), activityOp([{ id: 'act-fast', at: fast, projectId: 'p1', action: 'update' }])], 'fast');
    expect(project('p1').updatedAt).toBe(iso(T0));
    expect(board().activity.find((a) => a.id === 'act-fast')!.at).toBe(iso(T0));
    // …and a later edit from a correct device wins.
    tick(1000);
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 4]])], 'slow');
    expect(project('p1').rating).toBe(4);
  });
});

describe('tombstones hold', () => {
  it('project: delete stays deleted; stale create → exists; explicit restore works', async () => {
    seedBoard();
    await run('board', [setOp('board', 'projects', 'p1', [[['deletedAt'], iso(clockMs)]])], 'dev-A');
    const dead = project('p1');
    const etag = store.etags.get('board');
    tick();
    const b = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 1]])], 'dev-B');
    expect(statuses(b.body)).toEqual(['deleted']);
    expect(project('p1')).toEqual(dead);
    expect(store.etags.get('board')).toBe(etag); // nothing written
    expect(b.body.touched.rows).toEqual([{ coll: 'projects', row: dead }]);

    const c = await run('board', [createOp('board', 'projects', { id: 'p1', name: 'Resurrected', rating: 1 })], 'dev-B');
    expect(statuses(c.body)).toEqual(['exists']);
    expect(project('p1').name).toBe('Proj One');
    expect(c.body.touched.rows[0].row).toEqual(dead);

    const r = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 2]], [['deletedAt']])], 'dev-A');
    expect(statuses(r.body)).toEqual(['applied']);
    expect(project('p1').deletedAt).toBeUndefined();
    expect(project('p1').rating).toBe(2);
  });

  it('archived project edited by a stale device stays archived', async () => {
    seedBoard();
    await run('board', [setOp('board', 'projects', 'p1', [[['archivedAt'], iso(clockMs)]])], 'dev-A');
    tick();
    const b = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])], 'dev-B');
    expect(statuses(b.body)).toEqual(['applied']);
    expect(project('p1')).toMatchObject({ rating: 5, archivedAt: iso(T0) });
  });

  it('records: a deleted draft stays deleted', async () => {
    store.put('records', [{ id: 'r1', kind: 'draft', text: 'hello', updatedAt: OLD }]);
    await run('records', [setOp('records', 'records', 'r1', [[['deletedAt'], iso(clockMs)]])], 'dev-A');
    tick();
    const b = await run('records', [setOp('records', 'records', 'r1', [[['text'], 'stale edit']])], 'dev-B');
    expect(statuses(b.body)).toEqual(['deleted']);
    expect(store.raw<Row[]>('records')[0]).toMatchObject({ text: 'hello', deletedAt: iso(T0) });
    expect(b.body.touched.rows[0].row).toMatchObject({ id: 'r1', deletedAt: iso(T0) });
  });

  it('extrawork: a deleted entry stays deleted', async () => {
    store.put('extrawork', { entries: [{ id: 'x1', person: 'Omar Rajab', hours: 2, updatedAt: OLD }] });
    await run('extrawork', [setOp('extrawork', 'entries', 'x1', [[['deletedAt'], iso(clockMs)]])], 'dev-A');
    tick();
    const b = await run('extrawork', [setOp('extrawork', 'entries', 'x1', [[['hours'], 9]])], 'dev-B');
    expect(statuses(b.body)).toEqual(['deleted']);
    expect(store.raw<{ entries: Row[] }>('extrawork').entries[0]).toMatchObject({ hours: 2, deletedAt: iso(T0) });
  });

  const ahj = (over: Record<string, unknown> = {}) => ({
    id: 'a1',
    name: 'City of Austin',
    aliases: [],
    schemaVersion: 1,
    updatedAt: OLD,
    posts: [{ id: 'po1', text: 'Rule one', by: 'Omar Rajab', at: OLD, history: [], pinned: false, updatedAt: OLD }],
    ...over,
  });

  it('ahjs: a deleted AHJ stays deleted, and its posts refuse edits', async () => {
    store.put('ahjs', [ahj()]);
    const del = { at: iso(clockMs), by: 'Omar Rajab' };
    await run('ahjs', [setOp('ahjs', 'ahjs', 'a1', [[['deleted'], del]])], 'dev-A');
    tick();
    const b = await run('ahjs', [setOp('ahjs', 'ahjs', 'a1', [[['name'], 'Renamed']]), childSet('a1', 'po1', [[['text'], 'stale']])], 'dev-B');
    expect(statuses(b.body)).toEqual(['deleted', 'deleted']);
    const stored = store.raw<Row[]>('ahjs')[0];
    expect(stored).toMatchObject({ name: 'City of Austin', deleted: del });
    expect((stored.posts as Row[])[0].text).toBe('Rule one');
    expect(b.body.touched.rows).toEqual([{ coll: 'ahjs', row: stored }]);
  });

  it('ahjs: a deleted post stays deleted; explicit restore works', async () => {
    store.put('ahjs', [ahj()]);
    const del = { at: iso(clockMs), by: 'Omar Rajab' };
    await run('ahjs', [childSet('a1', 'po1', [[['deleted'], del]])], 'dev-A');
    tick();
    const b = await run('ahjs', [childSet('a1', 'po1', [[['pinned'], true]])], 'dev-B');
    expect(statuses(b.body)).toEqual(['deleted']);
    const post = () => (store.raw<Row[]>('ahjs')[0].posts as Row[])[0];
    expect(post()).toMatchObject({ pinned: false, deleted: del });
    expect(b.body.touched.children[0]).toMatchObject({ parent: 'a1', coll: 'posts', row: { id: 'po1', deleted: del } });
    const r = await run('ahjs', [childSet('a1', 'po1', [[['pinned'], true]], [['deleted']])], 'dev-B');
    expect(statuses(r.body)).toEqual(['applied']);
    expect(post().deleted).toBeUndefined();
    expect(post().pinned).toBe(true);
  });
});

describe('legacy blob shapes — what the legacy GETs return and PUTs accept', () => {
  it('records: delta saves read back through GET /records as the legacy array', async () => {
    const r = await run('records', [
      createOp('records', 'records', { id: 'r1', kind: 'draft', text: 'a' }),
      setOp('records', 'records', 'r1', [[['text'], 'b']]),
    ]);
    expect(statuses(r.body)).toEqual(['applied', 'applied']);
    expect(Array.isArray(store.raw('records'))).toBe(true);
    const got = (await (await call(recordsHandler, 'records', 'GET')).json()) as { records: Row[] };
    // Same server millisecond for both ops: the second stamp is forced 1 ms later.
    expect(got.records).toEqual([{ id: 'r1', kind: 'draft', text: 'b', updatedAt: iso(T0 + 1) }]);
    // A legacy client echoing that back is accepted.
    expect((await call(recordsHandler, 'records', 'PUT', got)).status).toBe(200);
  });

  it('extrawork: delta saves read back through GET /extrawork as { entries }', async () => {
    await run('extrawork', [createOp('extrawork', 'entries', { id: 'x1', person: 'Omar Rajab', hours: 1, date: '2026-12-18' })]);
    expect(Object.keys(store.raw<object>('extrawork'))).toEqual(['entries']);
    const got = (await (await call(extraworkHandler, 'extrawork', 'GET')).json()) as { entries: Row[] };
    expect(got.entries).toEqual([{ id: 'x1', person: 'Omar Rajab', hours: 1, date: '2026-12-18', updatedAt: iso(T0) }]);
    expect((await call(extraworkHandler, 'extrawork', 'PUT', got)).status).toBe(200);
  });

  it('ahjs: AHJ create, child post create and post edit read back through GET /ahjs', async () => {
    const r = await run('ahjs', [
      createOp('ahjs', 'ahjs', { id: 'a1', name: 'City of Austin', aliases: [], schemaVersion: 1 }),
      childCreate('a1', { id: 'po1', text: 'Rule', by: 'Omar Rajab', at: iso(T0), history: [], pinned: false }),
    ]);
    expect(statuses(r.body)).toEqual(['applied', 'applied']);
    tick();
    const e = await run('ahjs', [childSet('a1', 'po1', [[['text'], 'Rule v2'], [['history'], [{ text: 'Rule', at: iso(clockMs), by: 'Omar Rajab' }]]])]);
    expect(statuses(e.body)).toEqual(['applied']);
    const got = (await (await call(ahjsHandler, 'ahjs', 'GET')).json()) as { ahjs: Row[] };
    expect(got.ahjs).toHaveLength(1);
    expect(got.ahjs[0]).toMatchObject({ id: 'a1', updatedAt: iso(T0) });
    const posts = got.ahjs[0].posts as Row[];
    expect(posts).toEqual([
      { id: 'po1', text: 'Rule v2', by: 'Omar Rajab', at: iso(T0), history: [{ text: 'Rule', at: iso(clockMs), by: 'Omar Rajab' }], pinned: false, updatedAt: iso(clockMs) },
    ]);
    // The post edit moved the POST's stamp, not the AHJ's (legacy merge keys).
    expect(e.body.touched.children).toEqual([{ parent: 'a1', coll: 'posts', row: posts[0] }]);
    // A legacy client holding the PRE-edit copy pushes it back: the edit holds.
    const stale = [{ ...got.ahjs[0], posts: [{ ...posts[0], text: 'Rule', history: [], updatedAt: iso(T0) }] }];
    expect((await call(ahjsHandler, 'ahjs', 'PUT', { ahjs: stale })).status).toBe(200);
    expect((store.raw<Row[]>('ahjs')[0].posts as Row[])[0].text).toBe('Rule v2');
  });

  it('ahjs: posts a legacy merge would crash on are refused per-op ("legacy shape")', async () => {
    store.put('ahjs', [{ id: 'a1', name: 'X', aliases: [], schemaVersion: 1, updatedAt: OLD, posts: [{ id: 'po1', text: 't', by: 'b', at: OLD, history: [], pinned: false, updatedAt: OLD }] }]);
    const r = await run('ahjs', [
      childCreate('a1', { id: 'po2', text: 'no history', by: 'b', at: OLD, pinned: false }),
      childSet('a1', 'po1', [], [['history']]),
      childSet('a1', 'po1', [[['history', 'x'], 1]]),
      createOp('ahjs', 'ahjs', { id: 'a2', name: 'Y', aliases: [], posts: [{ id: 'q', text: 't', history: [] }] }),
      childSet('a1', 'po1', [[['pinned'], true]]),
    ]);
    expect(statuses(r.body)).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'applied']);
    for (const res of r.body.results.slice(0, 4)) expect(res.reason).toMatch(/^legacy shape/);
  });

  it('board: an empty store gets the legacy board shape', async () => {
    await run('board', [createOp('board', 'projects', { id: 'p9', name: 'New' })]);
    const b = board();
    expect(b).toMatchObject({ projects: [{ id: 'p9', name: 'New', updatedAt: iso(T0) }], labels: [], activity: [], updates: [] });
    expect(PutSchema.safeParse(b).success).toBe(true);
    expect(store.writesTo('board')).toEqual([{ key: 'board', ok: true }]); // onlyIfNew on a missing blob
  });
});

// ---- per-op validation / limits -----------------------------------------------------------

describe('per-op validation', () => {
  it('an invalid op does not block its siblings; synthetic ids for unusable ids', async () => {
    seedBoard();
    const r = await run('board', [
      setOp('board', 'projects', 'p1', [[['rating'], 5]]),
      { kind: 'set', store: 'board', coll: 'projects', rowId: 'p1', set: [[['notes'], 'x']] }, // no id
      { id: 7, kind: 'set' },
      setOp('records', 'records', 'r1', [[['text'], 'x']]), // wrong store
      setOp('board', 'projects', 'p1', [[['__proto__'], 1]]),
      setOp('board', 'projects', 'nope', [[['rating'], 1]]),
      setOp('board', 'projects', 'p1', [[['notes'], 'ok']]),
    ]);
    expect(statuses(r.body)).toEqual(['applied', 'invalid', 'invalid', 'invalid', 'invalid', 'missing', 'applied']);
    expect(r.body.results[1].id).toBe('?1');
    expect(r.body.results[2].id).toBe('?2');
    expect(r.body.results[3].reason).toMatch(/not board/);
    for (const i of [1, 2, 3, 4]) expect(typeof r.body.results[i].reason).toBe('string');
    expect(project('p1')).toMatchObject({ rating: 5, notes: 'ok' });
  });

  it('creates past a legacy cap are refused "limit" (latest first); the blob still passes the legacy PUT schema', async () => {
    const labels = Array.from({ length: 999 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, updatedAt: OLD }));
    seedBoard({ labels });
    const r = await run('board', [
      createOp('board', 'labels', { id: 'n1', name: 'one' }),
      setOp('board', 'projects', 'p1', [[['rating'], 5]]),
      createOp('board', 'labels', { id: 'n2', name: 'two' }),
      createOp('board', 'labels', { id: 'n3', name: 'three' }),
      setOp('board', 'labels', 'n3', [[['name'], 'gone']]),
    ]);
    expect(statuses(r.body)).toEqual(['applied', 'applied', 'invalid', 'invalid', 'missing']);
    expect(r.body.results[2].reason).toBe('limit');
    expect(board().labels).toHaveLength(1000);
    expect(PutSchema.safeParse(board()).success).toBe(true);
    // A refused create is not in the replay log: re-sending it later answers again.
    expect(store.raw<{ stores: { board: string[] } }>(replayKey('dev-A')).stores.board).not.toContain(r.body.results[2].id);
  });

  it('LEGACY_LIMITS mirror the legacy PUT schemas', () => {
    const b = LEGACY_LIMITS.board;
    const at = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, updatedAt: OLD }));
    for (const [coll, max] of Object.entries(b)) {
      const ok = PutSchema.safeParse({ projects: [], labels: [], activity: [], [coll]: at(max) });
      const over = PutSchema.safeParse({ projects: [], labels: [], activity: [], [coll]: at(max + 1) });
      expect(ok.success, coll).toBe(true);
      expect(over.success, coll).toBe(false);
    }
    expect(Object.keys(b).sort()).toEqual(['automations', 'columnPerms', 'fields', 'labels', 'projects', 'requests', 'rotationOverrides', 'updates']);
    const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
    expect(src('records.mts')).toContain(`records: z.array(RecordSchema).max(${LEGACY_LIMITS.records.records})`);
    expect(src('ahjs.mts')).toContain(`ahjs: z.array(AhjSchema).max(${LEGACY_LIMITS.ahjs.ahjs})`);
    expect(src('ahjs.mts')).toContain(`posts: z.array(PostSchema).max(${LEGACY_POSTS_PER_AHJ})`);
    expect(src('extrawork.mts')).toContain(`entries: z.array(Stamped).max(${LEGACY_LIMITS.extrawork.entries})`);
    expect(ACTIVITY_CAP).toBe(5000);
  });
});

// ---- replay log -----------------------------------------------------------------------------

describe('replay protection', () => {
  it('the same request twice → second is all duplicate, no write, no second webhook/notification', async () => {
    seedBoard();
    const batch = [
      setOp('board', 'projects', 'p1', [[['statusId'], 's-work']]),
      activityOp([{ id: 'act1', at: iso(T0), projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'New', new: 'Working' } } }]),
    ];
    const a = await run('board', batch);
    expect(statuses(a.body)).toEqual(['applied', 'applied']);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledTimes(1);
    const etag = store.etags.get('board');
    const boardWrites = store.writesTo('board').length;

    tick();
    const b = await run('board', batch);
    expect(statuses(b.body)).toEqual(['duplicate', 'duplicate']);
    expect(b.body.prevEtag).toBe(etag);
    expect(b.body.etag).toBe(etag);
    expect(store.etags.get('board')).toBe(etag);
    expect(store.writesTo('board')).toHaveLength(boardWrites);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledTimes(1);
    // The duplicate answer still carries the current server copy of each target.
    expect(b.body.touched.rows).toEqual([{ coll: 'projects', row: project('p1') }]);
    expect(b.body.touched.activity.map((e) => e.id)).toEqual(['act1']);
  });

  it('a replayed noop is protected too (it would revert a newer change)', async () => {
    seedBoard();
    const stale = setOp('board', 'projects', 'p1', [[['rating'], 3]]); // already 3 → noop
    expect(statuses((await run('board', [stale], 'dev-A')).body)).toEqual(['noop']);
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])], 'dev-B');
    expect(statuses((await run('board', [stale], 'dev-A')).body)).toEqual(['duplicate']);
    expect(project('p1').rating).toBe(5);
  });

  it('the same op id twice in ONE batch applies once', async () => {
    seedBoard();
    const op = setOp('board', 'projects', 'p1', [[['rating'], 5]]);
    expect(statuses((await run('board', [op, op])).body)).toEqual(['applied', 'duplicate']);
  });

  it('logs are per device and per store; ids are sanitised into the key', async () => {
    seedBoard();
    const op = setOp('board', 'projects', 'p1', [[['rating'], 5]]);
    await run('board', [op], 'tab/1 ü');
    expect(replayKey('tab/1 ü')).toBe('opsdone/tab_1__');
    expect(store.raw(replayKey('tab/1 ü'))).toEqual({ v: 1, stores: { board: [op.id] } });
    // Another device sending the same id is not a duplicate (it is a noop here).
    expect(statuses((await run('board', [op], 'other')).body)).toEqual(['noop']);
  });

  it('is capped at the last 300 ids, most recent last', async () => {
    store.put('records', []);
    const creates = Array.from({ length: 350 }, (_, i) => createOp('records', 'records', { id: `r${i}` }));
    await run('records', creates);
    const log = store.raw<{ stores: { records: string[] } }>(replayKey('dev-A')).stores.records;
    expect(log).toHaveLength(REPLAY_CAP);
    expect(log[0]).toBe(creates[50].id);
    expect(log[REPLAY_CAP - 1]).toBe(creates[349].id);
    const again = await run('records', [creates[0], creates[349]]);
    expect(statuses(again.body)).toEqual(['exists', 'duplicate']); // forgotten → re-applied harmlessly
    const log2 = store.raw<{ stores: { records: string[] } }>(replayKey('dev-A')).stores.records;
    expect(log2).toHaveLength(REPLAY_CAP);
    expect(log2[REPLAY_CAP - 1]).toBe(creates[0].id);
  });

  it('a replay-log write failure never fails the request', async () => {
    seedBoard();
    store.failKeys.add(replayKey('dev-A'));
    const r = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])]);
    expect(r.status).toBe(200);
    expect(statuses(r.body)).toEqual(['applied']);
    expect(project('p1').rating).toBe(5);
    expect(logs.some((l) => l.event === 'replay-write-failed')).toBe(true);
  });
});

// ---- compare-and-swap ----------------------------------------------------------------------

describe('compare-and-swap', () => {
  it('a competing write between read and write → retried on THEIR copy, both changes present', async () => {
    seedBoard();
    let raced = false;
    store.beforeSet = (key) => {
      if (key !== 'board' || raced) return;
      raced = true;
      const b = board();
      b.projects[0] = { ...b.projects[0], notes: 'from the other device', updatedAt: iso(T0 + 5000) };
      store.put('board', b);
    };
    const r = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])]);
    expect(statuses(r.body)).toEqual(['applied']);
    expect(store.writesTo('board').map((w) => w.ok)).toEqual([false, true]);
    expect(project('p1')).toMatchObject({ rating: 5, notes: 'from the other device' });
    // Stamped after the competitor's (later) stamp, so legacy merges keep it.
    expect((project('p1').updatedAt as string) > iso(T0 + 5000)).toBe(true);
    expect(r.body.touched.rows[0].row).toEqual(project('p1'));
  });

  it('persistent conflict → 503 {error:"conflict, retry"}, nothing fired, nothing logged as done', async () => {
    seedBoard();
    store.beforeSet = (key) => {
      if (key === 'board') store.put('board', board()); // bumps the etag every time
    };
    const r = await run('board', [
      setOp('board', 'projects', 'p1', [[['statusId'], 's-work']]),
      activityOp([{ id: 'act1', at: iso(T0), projectId: 'p1', action: 'update', changes: { statusId: { old: 'a', new: 'b' } } }]),
    ]);
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: 'conflict, retry' });
    expect(store.writesTo('board').filter((w) => w.ok)).toHaveLength(0);
    expect(store.writesTo('board')).toHaveLength(5);
    expect(sendWebhookMock).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
    expect(store.has(replayKey('dev-A'))).toBe(false);
  });

  it('through the HTTP shell: persistent conflict answers 503', async () => {
    seedBoard();
    store.beforeSet = (key) => {
      if (key === 'board') store.put('board', board());
    };
    const res = await post({ store: 'board', clientId: 'a', ops: [setOp('board', 'projects', 'p1', [[['rating'], 5]])] });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'conflict, retry' });
  });

  it('nothing changed → no write, etag unchanged', async () => {
    seedBoard();
    const etag = store.etags.get('board');
    const r = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 3]]), setOp('board', 'projects', 'zz', [[['rating'], 3]])]);
    expect(statuses(r.body)).toEqual(['noop', 'missing']);
    expect(store.writesTo('board')).toHaveLength(0);
    expect(r.body.prevEtag).toBe(etag);
    expect(r.body.etag).toBe(etag);
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('nothing changed on a store that does not exist yet → no write, no etags', async () => {
    const r = await run('records', [setOp('records', 'records', 'r1', [[['text'], 'x']])]);
    expect(statuses(r.body)).toEqual(['missing']);
    expect(store.has('records')).toBe(false);
    expect(r.body.prevEtag).toBeUndefined();
    expect(r.body.etag).toBeUndefined();
  });
});

// ---- board side effects ------------------------------------------------------------------------

describe('board side effects — same pipeline as the whole-board PUT', () => {
  const statusEntry = { id: 'act1', at: iso(T0), projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'New project', new: 'Working on it' } } };

  it('a status change via ops fires project.status_changed once, with the PUT path payload', async () => {
    // The PUT path, for the reference payload.
    seedBoard();
    const putBody = { ...board(), projects: [{ ...project('p1'), statusId: 's-work', updatedAt: iso(T0) }], activity: [statusEntry] };
    expect((await call(boardHandler, 'board', 'PUT', putBody)).status).toBe(200);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    const viaPut = sendWebhookMock.mock.calls[0].slice(1);
    sendWebhookMock.mockClear();

    // The ops path on the same starting board.
    seedBoard();
    const r = await run('board', [setOp('board', 'projects', 'p1', [[['statusId'], 's-work']]), activityOp([statusEntry])]);
    expect(statuses(r.body)).toEqual(['applied', 'applied']);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(sendWebhookMock.mock.calls[0][0]).toBe(store);
    expect(sendWebhookMock.mock.calls[0].slice(1)).toEqual(viaPut);
    expect(viaPut).toEqual([
      'project.status_changed',
      { project: { id: 'p1', name: 'Proj One', status: 'Working on it' }, from: 'New project', to: 'Working on it', actor: 'Omar Rajab' },
    ]);
  });

  it('emitNotifications gets (before, after) of exactly the write', async () => {
    seedBoard();
    const before = board();
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])]);
    expect(emitSpy).toHaveBeenCalledTimes(1);
    const [s, b, a] = emitSpy.mock.calls[0];
    expect(s).toBe(store);
    expect(b).toEqual(before);
    expect(a).toEqual(board());
  });

  it('a refused CAS attempt fires nothing; the successful one fires exactly once', async () => {
    seedBoard();
    let raced = false;
    store.beforeSet = (key) => {
      if (key === 'board' && !raced) {
        raced = true;
        store.put('board', board());
      }
    };
    await run('board', [setOp('board', 'projects', 'p1', [[['statusId'], 's-work']]), activityOp([statusEntry])]);
    expect(store.writesTo('board').map((w) => w.ok)).toEqual([false, true]);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(emitSpy).toHaveBeenCalledTimes(1);
  });

  it('a @sowbot comment created via ops logs the bot-request entry in the same write and in touched.activity', async () => {
    seedBoard();
    const note = { id: 'u1', projectId: 'p1', text: '@sowbot check this', by: 'Omar Rajab', at: iso(T0), kind: 'note', mentions: [{ username: 'sowbot' }] };
    const r = await run('board', [createOp('board', 'updates', note)]);
    expect(statuses(r.body)).toEqual(['applied']);
    const asked = board().activity.filter((a) => a.action === 'bot-request');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ updateId: 'u1', bot: 'sowbot', at: iso(T0) });
    expect(r.body.touched.activity).toEqual([asked[0]]);
    expect(store.writesTo('board')).toHaveLength(1);
    // syncBotRequests ran after the write.
    expect(store.raw<{ updateId: string; status: string }[]>(REQUESTS_KEY)).toEqual([expect.objectContaining({ updateId: 'u1', status: 'open' })]);
    // No status webhook for the bot-request entry itself.
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('non-board stores run no board side effects', async () => {
    await run('records', [createOp('records', 'records', { id: 'r1' })]);
    expect(emitSpy).not.toHaveBeenCalled();
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });
});

// ---- legacy interop -------------------------------------------------------------------------------

describe('legacy whole-board PUT interop', () => {
  it('a legacy PUT holding the PRE-op row does not undo the op; its response still validates', async () => {
    seedBoard();
    const preOp = board();
    clockMs = Date.now(); // the legacy lane stamps with the real clock
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])]);
    const res = await call(boardHandler, 'board', 'PUT', preOp);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { board: Board; etag: string };
    expect(PutSchema.safeParse(json.board).success).toBe(true);
    expect(json.board.projects.find((p) => p.id === 'p1')!.rating).toBe(5);
    expect(project('p1').rating).toBe(5);
  });

  it('a legacy PUT of an unrelated row and an ops write interleave without loss', async () => {
    seedBoard();
    clockMs = Date.now();
    const legacy = { ...board(), projects: [...board().projects, { id: 'p2', name: 'Legacy Row', updatedAt: new Date().toISOString() }] };
    let raced = false;
    store.beforeSet = async (key) => {
      if (key !== 'board' || raced) return;
      raced = true;
      store.beforeSet = null; // the legacy PUT's own write goes straight through
      expect((await call(boardHandler, 'board', 'PUT', legacy)).status).toBe(200);
    };
    const r = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5]])]);
    expect(statuses(r.body)).toEqual(['applied']);
    expect(project('p1').rating).toBe(5);
    expect(project('p2').name).toBe('Legacy Row');
    expect(PutSchema.safeParse(board()).success).toBe(true);
  });
});

// ---- SOW Bot compatibility ------------------------------------------------------------------------

describe('SOW Bot compatibility (real bot.mts handler on the same store)', () => {
  const keysOf = (o: object) => Object.keys(o).sort();

  async function botShapes() {
    const get = await bot('GET', '/board');
    expect(get.status).toBe(200);
    const getJson = await get.json();
    const patch = await bot('PATCH', '/projects/p1', { redesign: 'confirmed', redesignNote: 'Panel count' });
    expect(patch.status).toBe(200);
    const patchJson = await patch.json();
    const create = await bot('POST', '/projects', { name: 'Bot Created', sfNotes: { alerts: 'Dog on site.' } });
    expect(create.status).toBe(201);
    const createJson = await create.json();
    return {
      get: keysOf(getJson),
      row: keysOf(getJson.projects.find((r: { id: string }) => r.id === 'p1')),
      patch: keysOf(patchJson),
      patchRow: keysOf(patchJson.project),
      create: keysOf(createJson),
      createRow: keysOf(createJson.project),
    };
  }

  it('bot reads and writes a board written by the ops path, with unchanged response shapes', async () => {
    clockMs = Date.now() - 60_000;
    // Baseline: a board only the legacy lane ever wrote.
    seedBoard();
    const baseline = await botShapes();

    // Same starting point, but every change to it came through /ops.
    store.text.delete('board');
    await run('board', [
      createOp('board', 'projects', { id: 'p1', name: 'Proj One', statusId: null, rating: 3, notes: '' }),
      createOp('board', 'projects', { id: 'p0', name: 'Other' }),
    ]);
    tick();
    await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 4]]), setOp('board', 'projects', 'p0', [[['notes'], 'x']])]);
    const viaOps = await botShapes();
    expect(viaOps).toEqual(baseline);
    // The bot's writes landed on top of the ops fields, nothing lost.
    expect(project('p1')).toMatchObject({ rating: 4, redesign: 'confirmed', redesignNote: 'Panel count' });
    expect(project('p0').notes).toBe('x');
    expect(PutSchema.safeParse(board()).success).toBe(true);
  });

  it('ops applied on top of bot-written rows keep the bot fields (sfNotes, redesign, createdBy…)', async () => {
    seedBoard();
    expect((await bot('PATCH', '/projects/p1', { sfNotes: { alerts: 'Dog on site.' }, redesign: 'possible' })).status).toBe(200);
    const created = (await (await bot('POST', '/projects', { name: 'Bot Row', sfNotes: { alerts: 'Roof only.' } })).json()) as { project: { id: string } };
    const botP1 = project('p1');
    const botRow = project(created.project.id);
    expect(botP1.sfNotes).toEqual({ alerts: 'Dog on site.' });

    // The human's ops land after the bot's writes but before its next PATCH
    // (realistic ordering on one server clock). NOTE: the bot lane merges
    // whole rows by "newer updatedAt wins", so a bot write stamped EARLIER than
    // the stored row is dropped — pre-existing behaviour, same as with a
    // legacy PUT from a fast-clock device; not changed here.
    const settle = () => new Promise((r) => setTimeout(r, 5));
    await settle();
    clockMs = Date.now();
    const r = await run('board', [
      setOp('board', 'projects', 'p1', [[['rating'], 5], [['updatedBy'], 'Omar Rajab']]),
      setOp('board', 'projects', created.project.id, [[['notes'], 'human note']]),
    ]);
    expect(statuses(r.body)).toEqual(['applied', 'applied']);
    const { updatedAt: _a, updatedBy: _b, rating: _c, ...botFields } = botP1;
    expect(project('p1')).toMatchObject({ ...botFields, rating: 5, updatedBy: 'Omar Rajab' });
    const { updatedAt: _d, ...botRowFields } = botRow;
    expect(project(created.project.id)).toMatchObject({ ...botRowFields, notes: 'human note' });
    // The bot still reads it and can keep writing to it.
    await settle();
    const again = await bot('PATCH', `/projects/${created.project.id}`, { redesign: 'confirmed' });
    expect(again.status).toBe(200);
    expect(project(created.project.id)).toMatchObject({ notes: 'human note', redesign: 'confirmed', sfNotes: { alerts: 'Roof only.' } });
    void _a;
    void _b;
    void _c;
    void _d;
  });

  it('a bot-written structured ahj survives ops from a device that never saw it, and comes back in touched', async () => {
    seedBoard();
    const ahj = { name: 'Harris County', type: 'COUNTY', floodZone: 'AE', source: 'Census', checkedAt: '2026-12-09' };
    expect((await bot('PATCH', '/projects/p1', { ahj })).status).toBe(200);
    expect(project('p1').ahj).toEqual(ahj);

    // A stale device (its copy of p1 has no ahj) changes other fields: the
    // delta carries only those fields, so the server row keeps its ahj.
    await new Promise((r) => setTimeout(r, 5));
    clockMs = Date.now();
    const r = await run('board', [setOp('board', 'projects', 'p1', [[['rating'], 5], [['notes'], 'human note']])]);
    expect(statuses(r.body)).toEqual(['applied']);
    expect(project('p1')).toMatchObject({ ahj, rating: 5, notes: 'human note' });
    // The answer that device merges back carries the ahj, so its banner shows.
    const touched = r.body.touched.rows.find((t) => (t.row as Row).id === 'p1');
    expect(touched?.row).toMatchObject({ ahj });
    // The blob still passes the legacy whole-board schema, and the bot reads it back.
    expect(PutSchema.safeParse(board()).success).toBe(true);
    const got = (await (await bot('GET', '/projects/p1')).json()) as { project: { ahj: unknown } };
    expect(got.project.ahj).toEqual(ahj);
  });

  it('bot activity entries survive an ops activity append (union by id)', async () => {
    seedBoard();
    await bot('PATCH', '/projects/p1', { redesign: 'possible' });
    const botEntries = board().activity.map((a) => a.id);
    expect(botEntries.length).toBeGreaterThan(0);
    clockMs = Date.now();
    await run('board', [activityOp([{ id: 'human-1', at: iso(clockMs), projectId: 'p1', action: 'comment' }])]);
    const ids = board().activity.map((a) => a.id);
    for (const id of botEntries) expect(ids).toContain(id);
    expect(ids).toContain('human-1');
  });
});
