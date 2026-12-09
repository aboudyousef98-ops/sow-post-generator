// @bot requests, the bot's mention feed and answering (item 10). Fake store only.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateTokenValue, newTokenRecord } from './botAuth';
import type { InboxItem } from './notify';
import { sessionCookie, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `e-${key}-${JSON.stringify(this.data.get(key))}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}
const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));
const webhook = vi.fn();
vi.mock('./webhook', () => ({ sendWebhook: (...a: unknown[]) => webhook(...a) }));
vi.spyOn(console, 'log').mockImplementation(() => {});

const SITE = 'https://example.test';
const TOKEN = generateTokenValue();
const PAST = '2026-01-01T00:00:00.000Z';
const BOT = 'SOW Bot - Aboud';

interface Board {
  projects: Record<string, unknown>[];
  labels: unknown[];
  activity: { id: string; action: string; updateId?: string; projectId: string; actor: string; at: string }[];
  updates: Record<string, unknown>[];
}
const board = () => store.data.get('board') as Board;
const now = () => new Date().toISOString();

/** A browser save: whole elements, newer updatedAt wins. */
async function save(updates: Record<string, unknown>[]) {
  const handler = (await import('../board.mts')).default;
  const res = await handler(
    new Request(`${SITE}/api/tok/board`, {
      method: 'PUT',
      // The browser lane is session-guarded since sec/0: Origin + token alone
      // is a 401 (and a 503 with no SESSION_SECRET set).
      headers: { origin: SITE, cookie: sessionCookie('omar'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ projects: [], labels: [], activity: [], updates }),
    }),
  );
  expect(res.status).toBe(200);
}

async function bot(method: string, path: string, body?: unknown) {
  const handler = (await import('../bot.mts')).default;
  const res = await handler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

let tick = 0;
const ask = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: 'p1',
  by: 'Omar Rajab',
  text: '@bot is the permit in?',
  mentions: [{ username: 'bot', label: 'bot' }],
  kind: 'note',
  at: now(),
  updatedAt: new Date(Date.now() + tick++).toISOString(),
  ...over,
});
const feed = async (query = '') => (await bot('GET', `/mentions${query}`)).json.mentions as { updateId: string; status: string }[];
const states = async () => (await feed('?status=all')).map((m) => [m.updateId, m.status]);
const omarInbox = () => (store.data.get('inbox:omar') ?? []) as InboxItem[];

beforeEach(() => {
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  useTestSessionEnv();
  webhook.mockClear();
  store.data.clear();
  store.data.set('tokens', [newTokenRecord(TOKEN, 'sow_bot', 'aboud', undefined, PAST)]);
  store.data.set('users', [
    { username: 'sow_bot', displayName: BOT, role: 'admin' },
    { username: 'omar', displayName: 'Omar Rajab', role: 'member' },
  ]);
  store.data.set('board', {
    projects: [
      { id: 'p1', name: 'Smith', coordinator: 'Omar Rajab', statusId: null, updatedAt: PAST },
      { id: 'p2', name: 'Jones', coordinator: '', statusId: null, updatedAt: PAST },
    ],
    labels: [],
    activity: [],
    updates: [],
  });
});

describe('an @bot comment', () => {
  it('becomes an open request, logged in /changes, with no webhook', async () => {
    await save([ask('u1')]);
    expect(await feed()).toMatchObject([
      { updateId: 'u1', projectId: 'p1', projectName: 'Smith', by: 'Omar Rajab', status: 'open', text: '@bot is the permit in?' },
    ]);
    const changes = (await bot('GET', '/changes?action=bot-request')).json.changes;
    expect(changes).toMatchObject([{ updateId: 'u1', actor: 'Omar Rajab', projectId: 'p1' }]);
    expect(store.data.get('bot-requests')).toMatchObject([{ updateId: 'u1', status: 'open' }]);
    expect(webhook).not.toHaveBeenCalled();
  });

  it('is not logged twice by a re-save; plain "@bot" text without a mention asks nothing', async () => {
    const u = ask('u1');
    await save([u]);
    await save([u]);
    await save([ask('u2', { mentions: undefined })]);
    expect(board().activity.filter((a) => a.action === 'bot-request')).toHaveLength(1);
    expect(await states()).toEqual([['u1', 'open']]);
  });

  it('survives a lost bot-requests blob (rebuilt from the board), and since= filters', async () => {
    await save([ask('u1')]);
    store.data.delete('bot-requests');
    expect(await states()).toEqual([['u1', 'open']]);
    expect(await feed('?since=2999-01-01')).toEqual([]);
    expect((await bot('GET', '/mentions?status=nope')).status).toBe(400);
  });

  it('is withdrawn by deleting the comment or removing @bot, and reopens if asked again', async () => {
    await save([ask('u1'), ask('u2')]);
    await save([ask('u1', { deleted: { at: now(), by: 'Omar Rajab' } }), ask('u2', { mentions: [] })]);
    expect((await states()).sort()).toEqual([['u1', 'withdrawn'], ['u2', 'withdrawn']]);
    expect(await feed()).toEqual([]);
    expect((await bot('POST', '/mentions/u2/answer', {})).status).toBe(409);
    await save([ask('u2')]);
    expect((await feed()).map((m) => m.updateId)).toEqual(['u2']);
  });
});

describe('answering', () => {
  beforeEach(async () => {
    await save([ask('u1')]);
  });

  it('upsert with answers: ONE board write carries the note and the answer; the asker is told once', async () => {
    const writes = vi.spyOn(store, 'setJSON');
    const res = await bot('POST', '/projects/p1/updates', { text: 'Permit is in.', upsert: true, answers: ['u1'] });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ answeredIds: ['u1'], skippedAnswers: [] });
    expect(writes.mock.calls.filter((c) => c[0] === 'board')).toHaveLength(1);
    writes.mockRestore();
    expect(await states()).toEqual([['u1', 'answered']]);
    expect((await bot('GET', '/changes?action=bot-answered')).json.changes).toMatchObject([{ updateId: 'u1', actor: BOT }]);
    expect(omarInbox()).toMatchObject([{ type: 'mention', text: `${BOT} answered your request on Smith`, popup: 'instant' }]);
  });

  it('PATCH with answers only records the answer and leaves the note alone', async () => {
    const note = (await bot('POST', '/projects/p1/updates', { text: 'Notes.', upsert: true })).json.update;
    const res = await bot('PATCH', `/projects/p1/updates/${note.id}`, { answers: ['u1'] });
    expect(res.status).toBe(200);
    expect(res.json.answeredIds).toEqual(['u1']);
    expect(board().updates.find((u) => u.id === note.id)).not.toHaveProperty('editedAt');
    const again = await bot('PATCH', `/projects/p1/updates/${note.id}`, { answers: ['u1'] });
    expect(again.json).toMatchObject({ noop: true, answeredIds: [], skippedAnswers: ['u1'] });
  });

  it('refuses an id that is not a request on that project, writing nothing', async () => {
    const before = board().updates.length;
    for (const [project, answers] of [['p2', ['u1']], ['p1', ['nope']], ['p1', 'u1']] as const) {
      const res = await bot('POST', `/projects/${project}/updates`, { text: 'x', upsert: true, answers });
      expect(res.status).toBe(400);
    }
    expect((await bot('POST', '/projects/p1/updates', { text: 'x', answers: ['u1'] })).status).toBe(400);
    expect(board().updates).toHaveLength(before);
  });

  it('dryRun answers nothing', async () => {
    const res = await bot('POST', '/projects/p1/updates', { text: 'x', upsert: true, answers: ['u1'], dryRun: true });
    expect(res.json.answeredIds).toEqual(['u1']);
    expect((await bot('POST', '/mentions/u1/answer', { dryRun: true })).json.dryRun).toBe(true);
    expect(await states()).toEqual([['u1', 'open']]);
  });

  it('POST /mentions/:id/answer works on an archived card; stays answered if the comment is then deleted', async () => {
    board().projects[0] = { ...board().projects[0], archivedAt: now() };
    expect((await bot('POST', '/mentions/u1/answer', {})).json).toMatchObject({ result: 'answered', mention: { answeredBy: BOT } });
    expect((await bot('POST', '/mentions/u1/answer', {})).json.result).toBe('already_answered');
    expect((await bot('POST', '/mentions/zzz/answer', {})).status).toBe(404);
    await save([ask('u1', { deleted: { at: now(), by: 'Omar Rajab' } })]);
    expect(await states()).toEqual([['u1', 'answered']]);
  });
});

describe('the upsert "my note"', () => {
  it('ignores replies, even a newer one by the bot', async () => {
    const first = (await bot('POST', '/projects/p1/updates', { text: 'The note.', upsert: true })).json.update;
    await save([ask('r1', { by: BOT, parentId: first.id, text: 'a reply', mentions: [] , at: '2999-01-01T00:00:00.000Z' })]);
    const res = await bot('POST', '/projects/p1/updates', { text: 'The note, updated.', upsert: true });
    expect(res.json).toMatchObject({ result: 'updated', update: { id: first.id } });
    expect(res.json.duplicatesFound).toBeUndefined();
    expect(board().updates.find((u) => u.id === 'r1')!.text).toBe('a reply');
  });
});
