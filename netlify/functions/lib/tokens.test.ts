// Handler-level tests for /api/<token>/tokens (2026-12-09). Lives in lib/ for
// the same reason as botconfig.test.ts: netlify dev auto-discovers a top-level
// netlify/functions/*.test.ts as a phantom function.
//
// What these pin: the path token + Origin are PUBLIC (the token ships in the
// JS bundle), so on their own they must never mint, list or revoke a bearer
// token. Before the session guard, anyone who opened the site could mint a
// token for any username — an admin's included.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../tokens.mts';
import { authenticate, type TokenRecord } from './botAuth';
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
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';

/** `who: null` = the path token and Origin only, no session cookie at all. */
function req(method: string, body?: unknown, who: string | null = TEST_ADMIN) {
  const headers: Record<string, string> = { origin: SITE, 'Content-Type': 'application/json' };
  if (who) headers.cookie = sessionCookie(who);
  return handler(
    new Request(`${SITE}/api/tok/tokens`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const stored = () => (store.data.get('tokens') as TokenRecord[] | undefined) ?? [];

beforeEach(() => {
  store.data.clear();
  store.data.set('users', [
    ...testUsers(),
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin', pw: 'scrypt$placeholder', updatedAt: '2026-10-02T00:00:00.000Z' },
    { username: 'gone', displayName: 'Former Teammate', role: 'member', pw: 'scrypt$placeholder', updatedAt: '2026-10-02T00:00:00.000Z', deletedAt: '2026-11-01T00:00:00.000Z' },
  ]);
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('the path token alone is not a credential', () => {
  it('401s every method with no session cookie, and writes nothing', async () => {
    expect((await req('GET', undefined, null)).status).toBe(401);
    expect((await req('POST', { username: 'sow_bot' }, null)).status).toBe(401);
    expect((await req('POST', { action: 'revoke', id: 'x' }, null)).status).toBe(401);
    expect(store.data.has('tokens')).toBe(false);
  });

  it('403s a signed-in MEMBER on every method — minting is admin-only', async () => {
    expect((await req('GET', undefined, TEST_MEMBER)).status).toBe(403);
    // Not even for themselves.
    expect((await req('POST', { username: TEST_MEMBER }, TEST_MEMBER)).status).toBe(403);
    expect((await req('POST', { username: TEST_ADMIN }, TEST_MEMBER)).status).toBe(403);
    expect(store.data.has('tokens')).toBe(false);
  });

  it('401s a forged cookie (signed with another secret)', async () => {
    process.env.SESSION_SECRET = 'a-completely-different-secret-0123456789-abcdef';
    expect((await req('POST', { username: 'sow_bot' })).status).toBe(401);
    expect(store.data.has('tokens')).toBe(false);
  });

  it('503s (fails closed) when SESSION_SECRET is missing', async () => {
    delete process.env.SESSION_SECRET;
    expect((await req('POST', { username: 'sow_bot' })).status).toBe(503);
    expect(store.data.has('tokens')).toBe(false);
  });

  it('a demoted admin loses the ability at once — the role is read live', async () => {
    const users = store.data.get('users') as Record<string, unknown>[];
    store.data.set('users', users.map((u) => (u.username === TEST_ADMIN ? { ...u, role: 'member' } : u)));
    expect((await req('POST', { username: 'sow_bot' })).status).toBe(403);
  });
});

describe('minting', () => {
  it('an admin mints a token for a live roster user; createdBy is the SESSION admin, not the target', async () => {
    const res = await req('POST', { username: 'sow_bot', label: 'morning sync' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(typeof json.token).toBe('string');
    const [rec] = stored();
    expect(rec.username).toBe('sow_bot');
    expect(rec.createdBy).toBe(TEST_ADMIN);
    // The value is never stored, and never echoed back inside the record.
    expect(JSON.stringify(stored())).not.toContain(json.token);
    expect(JSON.stringify(json.record)).not.toContain(json.token);
    expect(json.record).not.toHaveProperty('hash');
    // …and it really is a working bearer credential for that user.
    const who = authenticate(json.token, stored(), store.data.get('users') as never[]);
    expect(who?.username).toBe('sow_bot');
  });

  it('createdBy cannot be chosen by the caller — an extra body key is a 400', async () => {
    const res = await req('POST', { username: 'sow_bot', createdBy: 'somebody-else' });
    expect(res.status).toBe(400);
    expect(store.data.has('tokens')).toBe(false);
  });

  it('400s a username that is not on the roster, and mints nothing', async () => {
    const res = await req('POST', { username: 'nobody-here' });
    expect(res.status).toBe(400);
    expect((await res.json()).token).toBeUndefined();
    expect(store.data.has('tokens')).toBe(false);
  });

  it('400s an ARCHIVED user — a token for them could never authenticate', async () => {
    expect((await req('POST', { username: 'gone' })).status).toBe(400);
    expect(store.data.has('tokens')).toBe(false);
  });

  it('stores the roster’s own spelling of the username, so bearer auth matches it', async () => {
    const res = await req('POST', { username: '  SOW_Bot ' });
    expect(res.status).toBe(200);
    expect(stored()[0].username).toBe('sow_bot');
  });
});

describe('listing and revoking', () => {
  it('GET lists tokens for an admin and never returns a token VALUE', async () => {
    const minted = await (await req('POST', { username: 'sow_bot' })).json();
    const res = await req('GET');
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.tokens).toHaveLength(1);
    expect(json.tokens[0]).not.toHaveProperty('hash');
    // (`id` IS the SHA-256 of the value — the revoke handle. It cannot be used
    // to authenticate: bearer auth hashes what it is given.)
    expect(JSON.stringify(json)).not.toContain(minted.token);
  });

  it('an admin revokes a token and it stops authenticating', async () => {
    const minted = await (await req('POST', { username: 'sow_bot' })).json();
    const id = stored()[0].id;
    expect((await req('POST', { action: 'revoke', id })).status).toBe(200);
    expect(authenticate(minted.token, stored(), store.data.get('users') as never[])).toBeNull();
  });

  it('a revoke lands even in the same millisecond as the mint, and is never undone', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-09T10:00:00.000Z'), toFake: ['Date'] });
    try {
      const minted = await (await req('POST', { username: 'sow_bot' })).json();
      const id = stored()[0].id;
      expect((await req('POST', { action: 'revoke', id })).status).toBe(200);
      expect(stored()[0].revokedAt).toBeTruthy();
      expect(authenticate(minted.token, stored(), store.data.get('users') as never[])).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
