// The @sowbot mention webhook (lib/mentionWebhook.ts) through the real
// board.mts PUT path. Fake store + mocked fetch only — no network.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../board.mts';
import { SENT_CAP, SENT_KEY, notifyMentionWebhook } from './mentionWebhook';
import { sessionCookie, testUsers, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  failKey: string | null = null;
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    if (key === this.failKey) throw new Error('blobs down');
    return this.data.has(key) ? { data: this.data.get(key), etag: `e-${key}-${JSON.stringify(this.data.get(key)).length}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}
const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));
vi.mock('./webhook', () => ({ sendWebhook: vi.fn() }));

const SITE = 'https://example.test';
const URL_ = 'https://hooks.example.test/secret-path-xyz';
const AUTH = 'Bearer super-secret-auth-value';
const PAST = '2026-01-01T00:00:00.000Z';
const AT = '2026-12-14T10:00:00.000Z';

const fetchMock = vi.fn();
let logs: string[] = [];

let tick = 0;
const note = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: 'p1',
  by: 'Omar Rajab',
  text: '@sowbot is the permit in?',
  mentions: [{ username: 'sowbot' }],
  kind: 'note',
  at: AT,
  updatedAt: new Date(Date.parse(AT) + tick++).toISOString(),
  ...over,
});

async function save(updates: Record<string, unknown>[]) {
  const res = await handler(
    new Request(`${SITE}/api/tok/board`, {
      method: 'PUT',
      headers: { origin: SITE, cookie: sessionCookie(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ projects: [], labels: [], activity: [], updates }),
    }),
  );
  expect(res.status).toBe(200);
  return res;
}

const sentBody = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body as string);

beforeEach(() => {
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  process.env.SOW_BOT_WEBHOOK_URL = URL_;
  process.env.SOW_BOT_WEBHOOK_AUTH = AUTH;
  useTestSessionEnv();
  store.data.clear();
  store.failKey = null;
  store.data.set('users', [...testUsers(), { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' }]);
  store.data.set('board', {
    projects: [{ id: 'p1', name: 'Smith', statusId: null, updatedAt: PAST }],
    labels: [],
    activity: [],
    updates: [],
  });
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  logs = [];
  const capture = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
});

afterEach(() => {
  delete process.env.SOW_BOT_WEBHOOK_URL;
  delete process.env.SOW_BOT_WEBHOOK_AUTH;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // No secret ever reaches the console, in any test.
  const out = logs.join('\n');
  expect(out).not.toContain(URL_);
  expect(out).not.toContain('secret-path-xyz');
  expect(out).not.toContain(AUTH);
  expect(out).not.toContain('super-secret');
});

describe('mention webhook — fires', () => {
  it('on a new @sowbot mention, with the exact body and headers', async () => {
    await save([note('u1')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: AUTH });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(sentBody()).toEqual({
      source: 'mention',
      mentions: [{ updateId: 'u1', projectId: 'p1', projectName: 'Smith', by: 'Omar Rajab', at: AT }],
      requestedBy: 'Omar Rajab',
    });
    expect(init.body).not.toContain('permit');
  });

  it('on the legacy @bot alias', async () => {
    await save([note('u1', { text: '@bot hi', mentions: [{ username: 'bot' }] })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBody().mentions[0].updateId).toBe('u1');
  });

  it('once per save, listing every new sowbot request; projectName empty when the project is missing', async () => {
    await save([note('u1'), note('u2', { projectId: 'gone' })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBody().mentions.map((m: { updateId: string; projectName: string }) => [m.updateId, m.projectName])).toEqual([
      ['u1', 'Smith'],
      ['u2', ''],
    ]);
  });
});

describe('mention webhook — does not fire', () => {
  it('for an edit that keeps an existing mention', async () => {
    await save([note('u1')]);
    fetchMock.mockClear();
    await save([note('u1', { text: '@sowbot is the permit in yet?' })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('for a withdrawn request', async () => {
    await save([note('u1')]);
    fetchMock.mockClear();
    await save([note('u1', { text: 'never mind', mentions: [] })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('for a mention of another bot', async () => {
    store.data.set('bots', [
      { handle: 'sowbot', name: 'SOW Bot', username: 'sow_bot' },
      { handle: 'permitbot', name: 'Permit Bot', username: 'bot_permitbot', createdAt: PAST },
    ]);
    await save([note('u1', { text: '@permitbot hi', mentions: [{ username: 'permitbot' }] })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('for a comment authored by a bot user (name convention or roster/registry)', async () => {
    store.data.set('users', [...testUsers(), { username: 'sow_bot', displayName: 'Helper', role: 'admin' }]);
    await save([note('u1', { by: 'SOW Bot - Aboud' }), note('u2', { by: 'sow_bot' }), note('u3', { by: 'Helper' })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('when the env is missing (and the save still succeeds)', async () => {
    delete process.env.SOW_BOT_WEBHOOK_URL;
    await save([note('u1')]);
    process.env.SOW_BOT_WEBHOOK_URL = URL_;
    delete process.env.SOW_BOT_WEBHOOK_AUTH;
    await save([note('u2')]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.data.has(SENT_KEY)).toBe(false);
  });

  it('from the bot API write path (bot.mts never calls it)', () => {
    const src = readFileSync(new URL('../bot.mts', import.meta.url), 'utf8');
    expect(src).not.toContain('mentionWebhook');
  });
});

describe('mention webhook — dedupe by updateId', () => {
  it('never fires twice for the same updateId, even after withdraw + re-ask', async () => {
    await save([note('u1')]);
    await save([note('u1', { mentions: [] })]);
    await save([note('u1')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.data.get(SENT_KEY)).toEqual(['u1']);
  });

  it('skips ids already recorded and keeps the list capped', async () => {
    store.data.set(SENT_KEY, Array.from({ length: SENT_CAP }, (_, i) => `old${i}`).concat('u1').slice(-SENT_CAP));
    await save([note('u1'), note('u2')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBody().mentions.map((m: { updateId: string }) => m.updateId)).toEqual(['u2']);
    const sent = store.data.get(SENT_KEY) as string[];
    expect(sent).toHaveLength(SENT_CAP);
    expect(sent.at(-1)).toBe('u2');
  });

  it('fails safe: no send when the dedupe store is unavailable, save still 200', async () => {
    store.failKey = SENT_KEY;
    await save([note('u1')]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('mention webhook — failures never break the save', () => {
  it('network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await save([note('u1')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('timeout or network error');
  });

  it('non-2xx', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));
    await save([note('u1')]);
    expect(logs.join('\n')).toContain('"webhookStatus":500');
  });

  it('timeout aborts within the bound and resolves without throwing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fetchMock.mockImplementation(
      (_u: string, init: RequestInit) =>
        new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const before = store.data.get('board') as never;
    const after = { ...(before as object), updates: [note('u1')] } as never;
    const p = notifyMentionWebhook(store, before, after, [{ handle: 'sowbot', name: 'SOW Bot', username: 'sow_bot' }]);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(p).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
