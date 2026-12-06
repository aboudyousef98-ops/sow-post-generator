// Request/response-level tests for POST /api/<token>/run-sow-bot (Aboud / SOW
// Bot, 2026-11-27 full spec). Lives in lib/ alongside the other netlify/
// functions test files — netlify dev auto-discovers any top-level file in
// netlify/functions/ as a function candidate (see bot.test.ts's header).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../run-sow-bot.mts';
import { TEST_SESSION_SECRET, sessionCookie, testUsers } from './testSession';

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
let STORE_NAME = 'sowpost-test';

vi.mock('./store', () => ({
  getSowpostStoreStrong: () => store,
  sowpostStoreName: () => STORE_NAME,
}));

const SITE = 'https://sow-post-generator.netlify.app';
const ALLOWED_ORIGIN = 'https://sow-post-generator.netlify.app';
const PATH_TOKEN = 'test-token';

function req(body: unknown, { origin = ALLOWED_ORIGIN, method = 'POST' }: { origin?: string | null; method?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (origin) headers.Origin = origin;
  headers.cookie = sessionCookie();
  return new Request(`${SITE}/api/${PATH_TOKEN}/run-sow-bot`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function seed() {
  store.data.clear();
  STORE_NAME = 'sowpost-test';
  store.data.set('users', [
    ...testUsers(),
    { displayName: 'Omar Rajab', deletedAt: undefined },
    { displayName: 'Gone Guy', deletedAt: '2026-01-01T00:00:00.000Z' },
  ]);
  vi.stubEnv('SESSION_SECRET', TEST_SESSION_SECRET);
  store.data.set('board', {
    projects: [
      { id: 'p1', name: 'Active One', statusId: 'status-working', updatedAt: '2026-11-27T00:00:00.000Z' },
      { id: 'p2', name: 'Completed One', statusId: 'status-done', updatedAt: '2026-11-27T00:00:00.000Z' },
      { id: 'p3', name: 'Cancelled One', statusId: 'status-cancelled', updatedAt: '2026-11-27T00:00:00.000Z' },
      { id: 'p4', name: 'Hold One', statusId: 'status-hold', updatedAt: '2026-11-27T00:00:00.000Z' },
      { id: 'p5', name: 'Deleted One', statusId: 'status-working', deletedAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-27T00:00:00.000Z' },
    ],
    labels: [
      { id: 'status-working', columnKey: 'status', name: 'Working on it', isDone: false },
      { id: 'status-done', columnKey: 'status', name: 'Done', isDone: true },
      { id: 'status-cancelled', columnKey: 'status', name: 'Cancelled', isDone: false },
      { id: 'status-hold', columnKey: 'status', name: 'Hold', isDone: false },
    ],
    activity: [],
    updates: [],
  });
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED_ORIGIN);
  vi.stubEnv('API_PATH_TOKEN', PATH_TOKEN);
  vi.stubEnv('SOW_BOT_WEBHOOK_URL', 'https://grok.example/hooks/abc');
  vi.stubEnv('SOW_BOT_WEBHOOK_AUTH', 'Bearer sow-bot-secret');
}

beforeEach(() => seed());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/:token/run-sow-bot — guard, method, config', () => {
  it('403s when the Origin is not on the allowlist', async () => {
    const res = await handler(req({ requestedBy: 'Omar Rajab' }, { origin: 'https://evil.example' }));
    expect(res.status).toBe(403);
  });

  it('405s for a non-POST method', async () => {
    const res = await handler(req(undefined, { method: 'GET' }));
    expect(res.status).toBe(405);
  });

  it('503s, no crash, when the webhook env vars are not configured yet', async () => {
    vi.stubEnv('SOW_BOT_WEBHOOK_URL', '');
    const res = await handler(req({ requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(503);
  });
});

describe('POST /api/:token/run-sow-bot — payload validation', () => {
  it('400s for a missing requestedBy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const res = await handler(req({ projectIds: ['p1'] }));
    expect(res.status).toBe(400);
  });

  it('400s for more than 40 project ids', async () => {
    const res = await handler(req({ projectIds: Array.from({ length: 41 }, (_, i) => `p${i}`), requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(400);
  });

  it('400s (strict schema) for an unexpected extra field in the body', async () => {
    const res = await handler(req({ requestedBy: 'Omar Rajab', extra: 'nope' }));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/:token/run-sow-bot — "signed-in team member" check', () => {
  it('403s for a requestedBy that is not a real roster name', async () => {
    const res = await handler(req({ requestedBy: 'Totally Made Up' }));
    expect(res.status).toBe(403);
  });

  it('403s for a soft-deleted user, even with the right display name', async () => {
    const res = await handler(req({ requestedBy: 'Gone Guy' }));
    expect(res.status).toBe(403);
  });

  it('accepts a real, live roster member', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const res = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(200);
  });
});

describe('POST /api/:token/run-sow-bot — project validation', () => {
  it('accepts an empty list as-is — SOW Bot\'s own "all without a note" case', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).projectIds).toEqual([]);
  });

  it('skips Completed, Cancelled, deleted, and unknown ids — Hold still goes through', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await handler(req({ projectIds: ['p1', 'p2', 'p3', 'p4', 'p5', 'nope'], requestedBy: 'Omar Rajab' }));
    const json = await res.json();
    expect(json.accepted.sort()).toEqual(['p1', 'p4']);
    expect(json.skipped).toEqual(
      expect.arrayContaining([
        { id: 'p2', reason: 'Completed' },
        { id: 'p3', reason: 'Cancelled' },
        { id: 'p5', reason: 'not found' },
        { id: 'nope', reason: 'not found' },
      ]),
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).projectIds.sort()).toEqual(['p1', 'p4']);
  });

  it('dedupes repeated ids before validating', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await handler(req({ projectIds: ['p1', 'p1', 'p1'], requestedBy: 'Omar Rajab' }));
    const json = await res.json();
    expect(json.accepted).toEqual(['p1']);
  });

  it('400s when every id in a non-empty list is ineligible', async () => {
    const res = await handler(req({ projectIds: ['p2', 'p3'], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/:token/run-sow-bot — the webhook call', () => {
  it('sends requestId, at, and the store name alongside projectIds/requestedBy', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await handler(req({ projectIds: ['p1'], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe('https://grok.example/hooks/abc');
    expect(init.headers.Authorization).toBe('Bearer sow-bot-secret');
    const sent = JSON.parse(init.body);
    expect(sent.projectIds).toEqual(['p1']);
    expect(sent.requestedBy).toBe('Omar Rajab');
    expect(sent.store).toBe('sowpost-test');
    expect(typeof sent.requestId).toBe('string');
    expect(sent.requestId.length).toBeGreaterThan(10);
    expect(typeof sent.at).toBe('string');

    const json = await res.json();
    expect(json.requestId).toBe(sent.requestId);
  });

  it('sends "sowpost" when the store resolves to production', async () => {
    STORE_NAME = 'sowpost';
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await handler(req({ projectIds: ['p1'], requestedBy: 'Omar Rajab' }));
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).store).toBe('sowpost');
  });

  it('502s with the exact UI message on a non-2xx webhook response, no crash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const res = await handler(req({ projectIds: ['p1'], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("SOW Bot didn't respond, try again later");
  });

  it('502s with the same message on a network error/timeout, no crash', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('timeout');
      }),
    );
    const res = await handler(req({ projectIds: ['p1'], requestedBy: 'Omar Rajab' }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("SOW Bot didn't respond, try again later");
  });
});

describe('POST /api/:token/run-sow-bot — /changes logging', () => {
  it('logs one activity entry per accepted project, same batchId, with store + webhookStatus, never the auth header or URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const res = await handler(req({ projectIds: ['p1', 'p4'], requestedBy: 'Omar Rajab' }));
    const { requestId } = await res.json();

    const board = (await store.get('board')) as {
      activity: { id: string; projectId: string; actor: string; action: string; batchId: string; changes: Record<string, { new: string }> }[];
    };
    const logged = board.activity.filter((a) => a.action === 'sow-bot-run');
    expect(logged).toHaveLength(2);
    expect(logged.map((a) => a.projectId).sort()).toEqual(['p1', 'p4']);
    for (const entry of logged) {
      expect(entry.batchId).toBe(requestId);
      expect(entry.actor).toBe('Omar Rajab');
      expect(entry.changes.store.new).toBe('sowpost-test');
      expect(entry.changes.webhookStatus.new).toBe('200');
      expect(JSON.stringify(entry)).not.toContain('sow-bot-secret');
      expect(JSON.stringify(entry)).not.toContain('grok.example');
    }
  });

  it('logs nothing when the webhook call fails (nothing was actually queued)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    await handler(req({ projectIds: ['p1'], requestedBy: 'Omar Rajab' }));
    const board = (await store.get('board')) as { activity: { action: string }[] };
    expect(board.activity.filter((a) => a.action === 'sow-bot-run')).toHaveLength(0);
  });
});

describe('POST /api/:token/run-sow-bot — rate limiting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-27T12:00:00.000Z'));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows a second call after 60+ seconds, blocks one sooner, with Retry-After', async () => {
    const first = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(first.status).toBe(200);

    vi.setSystemTime(new Date('2026-11-27T12:00:30.000Z')); // +30s, still inside 60s
    const second = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(second.status).toBe(429);
    expect(second.headers.get('Retry-After')).toBeTruthy();

    vi.setSystemTime(new Date('2026-11-27T12:01:01.000Z')); // +61s from the first call
    const third = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(third.status).toBe(200);
  });

  it('blocks the 21st call within an hour, even if each is 60+s apart', async () => {
    let t = Date.parse('2026-11-27T12:00:00.000Z');
    let lastStatus = 0;
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(new Date(t));
      const res = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
      lastStatus = res.status;
      t += 61_000;
    }
    expect(lastStatus).toBe(200); // the 20th call still fits the hourly cap
    vi.setSystemTime(new Date(t));
    const res21 = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(res21.status).toBe(429);
  });

  it('tracks each user\'s own limit independently', async () => {
    const a = await handler(req({ projectIds: [], requestedBy: 'Omar Rajab' }));
    expect(a.status).toBe(200);
    store.data.set('users', [...testUsers(), { displayName: 'Omar Rajab' }, { displayName: 'Sara Alnajjar' }]);
    const b = await handler(req({ projectIds: [], requestedBy: 'Sara Alnajjar' }));
    expect(b.status).toBe(200);
  });
});
