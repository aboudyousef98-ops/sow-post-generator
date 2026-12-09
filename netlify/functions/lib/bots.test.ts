// The bot registry: handles, per-bot queues, answer authorization, admin add and
// remove, reserved names. Fake store only.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BOTS, canonicalHandle, handleProblem, isReservedName } from './bots';
import { generateTokenValue, hashToken, newTokenRecord, type TokenRecord } from './botAuth';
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
vi.mock('./webhook', () => ({ sendWebhook: () => Promise.resolve() }));
const log = vi.spyOn(console, 'log').mockImplementation(() => {});

const SITE = 'https://example.test';
const SOW_TOKEN = generateTokenValue();
const PAST = '2026-01-01T00:00:00.000Z';
const now = () => new Date().toISOString();

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
// `as` is who is signed in (null = nobody); it defaults to the admin, because
// these routes are session-guarded since sec/0 and most of them are admin-only.
const browser = async (
  file: string,
  path: string,
  method: string,
  body?: unknown,
  as: string | null = 'aboud',
): Promise<{ status: number; json: Json; text: string }> => {
  const handler = (await import(`../${file}.mts`)).default;
  const res = await handler(
    new Request(`${SITE}/api/tok/${path}`, {
      method,
      headers: {
        origin: SITE,
        'Content-Type': 'application/json',
        ...(as ? { cookie: sessionCookie(as) } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {}, text };
};
const bots = (method: string, path = 'bots', body?: unknown, as: string | null = 'aboud') => browser('bots', path, method, body, as);

async function asBot(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const handler = (await import('../bot.mts')).default;
  const res = await handler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as Json };
}

let tick = 0;
const comment = (id: string, mentions: string[], over: Record<string, unknown> = {}) => ({
  id,
  projectId: 'p1',
  by: 'Omar Rajab',
  text: mentions.map((m) => `@${m}`).join(' ') + ' please',
  mentions: mentions.map((m) => ({ username: m, label: m })),
  kind: 'note',
  at: now(),
  updatedAt: new Date(Date.now() + tick++).toISOString(),
  ...over,
});
async function save(updates: Record<string, unknown>[]) {
  const res = await browser('board', 'board', 'PUT', { projects: [], labels: [], activity: [], updates });
  expect(res.status).toBe(200);
}
const board = () => store.data.get('board') as { activity: Json[]; updates: Json[] };

/** Admin creates a second bot; returns its one-time token. */
async function addRagbot(): Promise<string> {
  const res = await bots('POST', 'bots?user=aboud', { name: 'Rag Bot', handle: 'ragbot' });
  expect(res.status).toBe(200);
  return res.json.token as string;
}
const queue = async (token: string, query = '?status=all') => (await asBot(token, 'GET', `/mentions${query}`)).json.mentions as Json[];

beforeEach(() => {
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  useTestSessionEnv();
  log.mockClear();
  store.data.clear();
  store.data.set('tokens', [newTokenRecord(SOW_TOKEN, 'sow_bot', 'aboud', undefined, PAST)]);
  store.data.set('users', [
    { username: 'aboud', displayName: 'Aboud', role: 'admin' },
    { username: 'omar', displayName: 'Omar Rajab', role: 'member' },
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' },
  ]);
  store.data.set('board', {
    projects: [{ id: 'p1', name: 'Smith', coordinator: 'Omar Rajab', statusId: null, updatedAt: PAST }],
    labels: [],
    activity: [],
    updates: [],
  });
});

describe('the registry', () => {
  it('is computed as @sowbot → the SOW Bot account while no blob exists; nothing is written', async () => {
    expect((await bots('GET')).json.bots).toEqual(DEFAULT_BOTS);
    expect(DEFAULT_BOTS).toEqual([{ handle: 'sowbot', name: 'SOW Bot', username: 'sow_bot' }]);
    expect(store.data.has('bots')).toBe(false);
  });

  it('"@bot" stays an alias for @sowbot, in parsing and for stored requests', async () => {
    expect(canonicalHandle('bot', DEFAULT_BOTS)).toBe('sowbot');
    expect(canonicalHandle('@SowBot', DEFAULT_BOTS)).toBeNull(); // the "@" is the caller's to strip
    expect(canonicalHandle('SowBot', DEFAULT_BOTS)).toBe('sowbot');
    expect(canonicalHandle('ragbot', DEFAULT_BOTS)).toBeNull();
    await save([comment('old', ['bot']), comment('new', ['sowbot'])]);
    expect((await queue(SOW_TOKEN, '')).map((m) => [m.updateId, m.bot]).sort()).toEqual([['new', 'sowbot'], ['old', 'sowbot']]);
    expect(board().activity.filter((a) => a.action === 'bot-request').map((a) => a.bot)).toEqual(['sowbot', 'sowbot']);
  });

  it('requests and answers stored before handles existed (no `bot`) belong to @sowbot', async () => {
    store.data.set('bot-requests', [{ updateId: 'u0', projectId: 'p1', by: 'Omar Rajab', at: PAST, status: 'open' }]);
    store.data.set('board', {
      ...(board() as object),
      updates: [comment('u0', ['bot'], { at: PAST })],
      activity: [{ id: 'a0', projectId: 'p1', updateId: 'u0', actor: 'SOW Bot - Aboud', action: 'bot-answered', at: PAST }],
    });
    expect(await queue(SOW_TOKEN)).toMatchObject([{ updateId: 'u0', bot: 'sowbot', status: 'answered' }]);
  });
});

describe('one queue per bot', () => {
  it('each token sees only its own requests; a comment asking both is one request each', async () => {
    const ragToken = await addRagbot();
    await save([comment('a', ['sowbot']), comment('b', ['ragbot']), comment('both', ['sowbot', 'ragbot'])]);
    expect((await queue(SOW_TOKEN)).map((m) => m.updateId).sort()).toEqual(['a', 'both']);
    expect((await queue(ragToken)).map((m) => m.updateId).sort()).toEqual(['b', 'both']);
    expect(board().activity.filter((a) => a.action === 'bot-request' && a.updateId === 'both').map((a) => a.bot).sort()).toEqual(['ragbot', 'sowbot']);
  });

  it('a token whose account is no bot has no queue', async () => {
    await save([comment('a', ['sowbot'])]);
    const humanToken = generateTokenValue();
    store.data.set('tokens', [...(store.data.get('tokens') as TokenRecord[]), newTokenRecord(humanToken, 'omar', 'aboud', undefined, PAST)]);
    expect((await asBot(humanToken, 'GET', '/mentions')).status).toBe(403);
    expect((await asBot(humanToken, 'POST', '/mentions/a/answer', {})).status).toBe(403);
  });
});

describe('answering is only for the bot a request targets', () => {
  it('POST /mentions/:id/answer: the other bot gets 403, the target answers, and "both" needs both', async () => {
    const ragToken = await addRagbot();
    await save([comment('a', ['sowbot']), comment('both', ['sowbot', 'ragbot'])]);
    expect((await asBot(ragToken, 'POST', '/mentions/a/answer', {})).status).toBe(403);
    expect((await asBot(SOW_TOKEN, 'POST', '/mentions/a/answer', {})).json).toMatchObject({ result: 'answered', mention: { bot: 'sowbot' } });
    expect((await asBot(ragToken, 'POST', '/mentions/nope/answer', {})).status).toBe(404);
    await asBot(SOW_TOKEN, 'POST', '/mentions/both/answer', {});
    expect((await queue(ragToken)).find((m) => m.updateId === 'both')?.status).toBe('open');
    await asBot(ragToken, 'POST', '/mentions/both/answer', {});
    expect((await queue(ragToken)).find((m) => m.updateId === 'both')?.status).toBe('answered');
  });

  it('answers: [id] on a note is refused for the wrong bot (403), writing nothing', async () => {
    const ragToken = await addRagbot();
    await save([comment('a', ['sowbot'])]);
    const before = board().updates.length;
    const res = await asBot(ragToken, 'POST', '/projects/p1/updates', { text: 'mine', upsert: true, answers: ['a'] });
    expect(res.status).toBe(403);
    expect(board().updates).toHaveLength(before);
    expect((await queue(SOW_TOKEN))[0].status).toBe('open');
  });

  it('each bot answers inside its OWN single note', async () => {
    const ragToken = await addRagbot();
    await save([comment('both', ['sowbot', 'ragbot'])]);
    await asBot(SOW_TOKEN, 'POST', '/projects/p1/updates', { text: 'SOW view', upsert: true, answers: ['both'] });
    await asBot(ragToken, 'POST', '/projects/p1/updates', { text: 'Rag view', upsert: true, answers: ['both'] });
    await new Promise((r) => setTimeout(r, 5)); // a merge only takes a strictly newer updatedAt
    const revised = await asBot(ragToken, 'POST', '/projects/p1/updates', { text: 'Rag view, revised', upsert: true });
    expect(revised.json).toMatchObject({ result: 'updated' });
    const notes = board().updates.filter((u) => u.id !== 'both');
    expect(notes.map((n) => [n.by, n.text]).sort()).toEqual([['Rag Bot', 'Rag view, revised'], ['SOW Bot - Aboud', 'SOW view']]);
    expect(board().activity.filter((a) => a.action === 'bot-answered').map((a) => a.bot).sort()).toEqual(['ragbot', 'sowbot']);
  });
});

describe('admin: add and remove', () => {
  it('creating a bot makes its account and token; the token is shown ONCE and never stored, logged or listed again', async () => {
    const res = await bots('POST', 'bots?user=aboud', { name: 'Rag Bot', handle: 'RagBot' });
    expect(res.status).toBe(200);
    const token = res.json.token as string;
    expect(token).toMatch(/^sow_live_/);
    expect(res.json.bot).toMatchObject({ handle: 'ragbot', name: 'Rag Bot', username: 'bot_ragbot', createdBy: 'aboud' });
    // Hash at rest only.
    const stored = JSON.stringify([...store.data.values()]);
    expect(stored).not.toContain(token);
    expect(store.data.get('tokens')).toEqual(expect.arrayContaining([expect.objectContaining({ username: 'bot_ragbot', hash: hashToken(token) })]));
    // Never listed again, never logged.
    for (const again of [await bots('GET'), await bots('GET', 'bots?user=aboud')]) expect(again.text).not.toContain(token.slice(10));
    expect(JSON.stringify(log.mock.calls)).not.toContain(token.slice(10));
    // The registry now holds the seed AND the new bot; the account cannot be signed into by a person.
    expect((await bots('GET')).json.bots.map((b: Json) => b.handle)).toEqual(['sowbot', 'ragbot']);
    expect((store.data.get('users') as Json[]).find((u) => u.username === 'bot_ragbot')).toMatchObject({ displayName: 'Rag Bot', role: 'member', bot: true });
    expect((await asBot(token, 'GET', '/mentions')).status).toBe(200);
  });

  it('only an admin may add or remove, and ?user= cannot claim to be one', async () => {
    // A member is refused even while naming the admin in the query string.
    expect((await bots('POST', 'bots?user=aboud', { name: 'X Bot', handle: 'xbot' }, 'omar')).status).toBe(403);
    expect((await bots('DELETE', 'bots/sowbot?user=aboud', undefined, 'omar')).status).toBe(403);
    // Nobody signed in at all is a 401, not a 403.
    expect((await bots('POST', 'bots?user=aboud', { name: 'X Bot', handle: 'xbot' }, null)).status).toBe(401);
    expect(store.data.has('bots')).toBe(false);
  });

  it('refuses a handle that is malformed, reserved, taken, or already a person', async () => {
    await addRagbot();
    const add = (handle: string, name = 'Some Bot') => bots('POST', 'bots?user=aboud', { name, handle });
    expect((await add('a')).status).toBe(400);
    expect((await add('has space')).status).toBe(400);
    expect((await add('bot')).json.code).toBe('handle_reserved');
    expect((await add('ragbot')).json.code).toBe('handle_taken');
    expect((await add('sowbot')).json.code).toBe('handle_taken');
    expect((await add('omar')).json.code).toBe('handle_person'); // a username
    expect(handleProblem('omar rajab', DEFAULT_BOTS, [{ username: 'omar', displayName: 'Omar Rajab' }])).toBe('format');
    store.data.set('users', [...(store.data.get('users') as Json[]), { username: 'zed', displayName: 'zedbot', role: 'member' }]);
    expect((await add('zedbot')).json.code).toBe('handle_person'); // a display name
    expect((await add('newbot', 'Omar Rajab')).json.code).toBe('name_taken');
    expect((await bots('GET')).json.bots.map((b: Json) => b.handle)).toEqual(['sowbot', 'ragbot']);
  });

  it('removing a bot revokes its token, deactivates it, and withdraws its open requests', async () => {
    const ragToken = await addRagbot();
    await save([comment('b', ['ragbot']), comment('a', ['sowbot'])]);
    expect((await bots('DELETE', 'bots/ragbot?user=aboud')).status).toBe(200);
    expect((await asBot(ragToken, 'GET', '/mentions')).status).toBe(401);
    expect((await bots('GET')).json.bots.map((b: Json) => b.handle)).toEqual(['sowbot']);
    expect((store.data.get('users') as Json[]).find((u) => u.username === 'bot_ragbot')?.deletedAt).toBeTruthy();
    expect((await queue(SOW_TOKEN)).map((m) => [m.updateId, m.status])).toEqual([['a', 'open']]);
    // The same handle later starts clean.
    const again = await addRagbot();
    expect(await queue(again, '?status=open')).toEqual([]);
    expect((await queue(again)).map((m) => [m.updateId, m.status])).toEqual([['b', 'withdrawn']]);
  });

  it('the built-in SOW Bot cannot be removed; an unknown bot is a 404', async () => {
    expect((await bots('DELETE', 'bots/sowbot?user=aboud')).json.code).toBe('builtin');
    expect((await bots('DELETE', 'bots/ghost?user=aboud')).status).toBe(404);
    expect((await asBot(SOW_TOKEN, 'GET', '/mentions')).status).toBe(200);
  });
});

describe('reserved names', () => {
  it('a person cannot be created or renamed to a bot handle or "bot" — checked on the server', async () => {
    await addRagbot();
    const put = (users: Json[]) => browser('users', 'users', 'PUT', { users });
    const person = (over: Json) => ({ username: 'newbie', displayName: 'New Bie', role: 'member', updatedAt: now(), ...over });
    for (const over of [{ username: 'sowbot' }, { username: 'bot' }, { username: 'RagBot' }, { displayName: 'sowbot' }, { displayName: ' Bot ' }]) {
      const res = await put([person(over)]);
      expect([res.status, res.json.code]).toEqual([400, 'reserved_name']);
    }
    // A rename of an existing person is the same refusal; an unchanged name is not.
    expect((await put([{ username: 'omar', displayName: 'ragbot', role: 'member', updatedAt: now() }])).status).toBe(400);
    expect((await put([{ username: 'omar', displayName: 'Omar Rajab', role: 'member', updatedAt: now() }])).status).toBe(200);

    // Creating an account is POST {action:'create'} since sec/0 — a PUT can no
    // longer invent a user — and the same names are refused on that path too.
    const create = (over: Json) =>
      browser('users', 'users', 'POST', { action: 'create', username: 'newbie', displayName: 'New Bie', role: 'member', password: 'a-long-password', ...over });
    for (const over of [{ username: 'sowbot' }, { username: 'bot' }, { displayName: 'RagBot' }]) {
      const res = await create(over);
      expect([res.status, res.json.code]).toEqual([400, 'reserved_name']);
    }
    expect((await create({})).status).toBe(200);
    expect(store.data.get('users')).not.toEqual(expect.arrayContaining([expect.objectContaining({ username: 'sowbot' })]));
  });

  it('the shared check, for the browser: handles and aliases, case-insensitive', () => {
    expect([isReservedName('SowBot'), isReservedName(' bot '), isReservedName('Omar')]).toEqual([true, true, false]);
  });
});
