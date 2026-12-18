// PUT /notifications/prefs|defaults with `?base=` (2026-12-18): a settings
// sheet opened before another device saved must not silently undo that save.
// No `base` keeps today's blind write so an old open tab survives a deploy.
//
// Lives in lib/ — same netlify-dev phantom-function reason as the other tests.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../notifications.mts';
import { sessionCookie, TEST_ADMIN, testUsers, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  etags = new Map<string, string>();
  n = 0;
  /** true = behave like the local emulator: blobs have no etag. */
  noEtags = false;
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: this.etags.get(key) } : null;
  }
  async setJSON(key: string, value: unknown, opts: { onlyIfMatch?: string; onlyIfNew?: boolean } = {}) {
    if (opts.onlyIfNew && this.data.has(key)) return { modified: false };
    if (opts.onlyIfMatch !== undefined && this.etags.get(key) !== opts.onlyIfMatch) return { modified: false };
    this.data.set(key, value);
    if (!this.noEtags) this.etags.set(key, `v${++this.n}`);
    return { modified: true, etag: this.etags.get(key) };
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';

function call(op: 'prefs' | 'defaults', method: string, opts: { base?: string; body?: unknown; user?: string } = {}) {
  const q = opts.base === undefined ? '' : `?base=${encodeURIComponent(opts.base)}`;
  return handler(
    new Request(`${SITE}/api/tok/notifications/${op}${q}`, {
      method,
      headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie(opts.user) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
}

const KEY = 'notify-prefs:omar';

beforeEach(() => {
  store.data.clear();
  store.etags.clear();
  store.n = 0;
  store.noEtags = false;
  store.data.set('users', testUsers());
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('GET prefs', () => {
  it('returns version null when nothing is stored, the etag once it is', async () => {
    expect(await (await call('prefs', 'GET')).json()).toMatchObject({ stored: {}, version: null });
    await call('prefs', 'PUT', { body: { digestHour: 7 } });
    const got = (await (await call('prefs', 'GET')).json()) as { version: string; prefs: { digestHour: number } };
    expect(got.version).toBe('v1');
    expect(got.prefs.digestHour).toBe(7);
  });
});

describe('PUT prefs', () => {
  it('without base: writes unconditionally (old open tab) and returns the new version', async () => {
    await call('prefs', 'PUT', { body: { digestHour: 7 } });
    const res = await call('prefs', 'PUT', { body: { digestHour: 8 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stored: { digestHour: 8 }, version: 'v2' });
    expect(store.data.get(KEY)).toEqual({ digestHour: 8 });
  });

  it('with the matching base: writes and returns the new version', async () => {
    await call('prefs', 'PUT', { body: { digestHour: 7 } });
    const res = await call('prefs', 'PUT', { base: 'v1', body: { digestHour: 9 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stored: { digestHour: 9 }, version: 'v2' });
    // The returned version works as the next base: a second save is not rejected.
    expect((await call('prefs', 'PUT', { base: 'v2', body: { digestHour: 10 } })).status).toBe(200);
  });

  it('with an old base: 409 carrying the current values, nothing overwritten', async () => {
    await call('prefs', 'PUT', { body: { digestHour: 7 } }); // phone loaded v1
    await call('prefs', 'PUT', { base: 'v1', body: { digestHour: 9 } }); // laptop saved -> v2
    const res = await call('prefs', 'PUT', { base: 'v1', body: { digestHour: 3 } }); // phone saves stale
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; stored: unknown; version: string; prefs: { digestHour: number } };
    expect(body).toMatchObject({ error: 'stale', stored: { digestHour: 9 }, version: 'v2' });
    expect(body.prefs.digestHour).toBe(9);
    expect(store.data.get(KEY)).toEqual({ digestHour: 9 });
  });

  it('base=none when nothing is stored: writes', async () => {
    const res = await call('prefs', 'PUT', { base: 'none', body: { digestHour: 5 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ version: 'v1' });
  });

  it('base=none when something now exists: 409, nothing overwritten', async () => {
    await call('prefs', 'PUT', { body: { digestHour: 7 } });
    const res = await call('prefs', 'PUT', { base: 'none', body: { digestHour: 5 } });
    expect(res.status).toBe(409);
    expect(store.data.get(KEY)).toEqual({ digestHour: 7 });
  });

  it('a store with no etags (emulator): the check is skipped, the write goes through', async () => {
    store.noEtags = true;
    await call('prefs', 'PUT', { body: { digestHour: 7 } });
    const res = await call('prefs', 'PUT', { base: 'none', body: { digestHour: 8 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stored: { digestHour: 8 }, version: null });
  });
});

describe('defaults scope shares the check', () => {
  it('admin: old base is rejected with the current team defaults', async () => {
    await call('defaults', 'PUT', { user: TEST_ADMIN, body: { digestHour: 7 } });
    await call('defaults', 'PUT', { user: TEST_ADMIN, base: 'v1', body: { digestHour: 9 } });
    const res = await call('defaults', 'PUT', { user: TEST_ADMIN, base: 'v1', body: { digestHour: 3 } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ stored: { digestHour: 9 }, version: 'v2' });
    expect(store.data.get('notify-defaults')).toEqual({ digestHour: 9 });
  });

  it('a member is still refused before any check', async () => {
    expect((await call('defaults', 'PUT', { base: 'none', body: { digestHour: 3 } })).status).toBe(403);
  });
});
