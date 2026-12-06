// Request/response-level tests for the Bot API webhook settings endpoint
// (Aboud 2026-11-30: delivery log + "Send test event"). Lives in lib/ — not
// beside botconfig.mts — same reason as bot.test.ts: netlify dev auto-
// discovers a top-level netlify/functions/*.test.ts as a phantom function.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../botconfig.mts';
import { TEST_ADMIN, TEST_MEMBER, sessionCookie, testUsers, useTestSessionEnv } from './testSession';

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
vi.mock('./store', () => ({ getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';
const SECRET = 'super-secret-signing-key';

function req(method: string, body?: unknown, who: string = TEST_ADMIN) {
  return handler(
    new Request(`${SITE}/api/tok/botconfig`, {
      method,
      headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie(who) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  store.data.clear();
  store.data.set('users', testUsers());
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  vi.unstubAllGlobals();
});

describe('admin gate (PLAN_server_login §3.4 / Phase B)', () => {
  it('403s a signed-in member, even though they hold a valid session', async () => {
    const res = await req('GET', undefined, TEST_MEMBER);
    expect(res.status).toBe(403);
  });

  it('401s with no session cookie at all', async () => {
    const res = await handler(
      new Request(`${SITE}/api/tok/botconfig`, { method: 'GET', headers: { origin: SITE } }),
    );
    expect(res.status).toBe(401);
  });
});

describe('GET /botconfig', () => {
  it('returns the empty default with an empty delivery log when nothing is saved', async () => {
    const res = await req('GET');
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.config).toMatchObject({ enabled: false, webhookUrl: '', hasSecret: false });
    expect(json.deliveries).toEqual([]);
  });

  it('never returns the secret itself, only hasSecret', async () => {
    store.data.set('botconfig', {
      enabled: true,
      webhookUrl: 'https://bot.example.com/hooks',
      webhookSecret: SECRET,
      events: ['project.created'],
      updatedAt: '2026-11-30T00:00:00.000Z',
      updatedBy: 'Aboud Yousef',
    });
    const res = await req('GET');
    const json = await res.json();
    expect(json.config.hasSecret).toBe(true);
    expect(JSON.stringify(json)).not.toContain(SECRET);
  });

  it('returns deliveries newest first', async () => {
    store.data.set('webhookDeliveries', [
      { id: '1', at: '2026-11-30T10:00:00.000Z', event: 'project.created', status: 200, ok: true },
      { id: '2', at: '2026-11-30T11:00:00.000Z', event: 'project.status_changed', status: 500, ok: false },
    ]);
    const res = await req('GET');
    const json = await res.json();
    expect(json.deliveries.map((d: { id: string }) => d.id)).toEqual(['2', '1']);
  });
});

describe('POST /botconfig — Send test event', () => {
  it('400s when the action is missing or wrong', async () => {
    expect((await req('POST', {})).status).toBe(400);
    expect((await req('POST', { action: 'nope' })).status).toBe(400);
  });

  it('400s with a clear error when no webhook URL is saved yet', async () => {
    const res = await req('POST', { action: 'test' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/no webhook url/i);
  });

  it('fires against the SAVED config, signs with X-Hub-Signature-256, logs and returns the delivery', async () => {
    store.data.set('botconfig', {
      enabled: false, // test bypasses this
      webhookUrl: 'https://bot.example.com/hooks',
      webhookSecret: SECRET,
      events: [],
      updatedAt: '2026-11-30T00:00:00.000Z',
      updatedBy: 'Aboud Yousef',
    });
    let capturedHeaders: Record<string, string> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        capturedHeaders = init.headers as Record<string, string>;
        return new Response(null, { status: 200 });
      }),
    );

    const res = await req('POST', { action: 'test' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.delivery).toMatchObject({ event: 'test', status: 200, ok: true });
    expect(capturedHeaders['X-Hub-Signature-256']).toMatch(/^sha256=[0-9a-f]{64}$/);

    // Persisted, and never leaks the secret.
    const log = (await store.get('webhookDeliveries')) as unknown[];
    expect(log).toHaveLength(1);
    const getRes = await req('GET');
    expect(JSON.stringify(await getRes.json())).not.toContain(SECRET);
  });
});
