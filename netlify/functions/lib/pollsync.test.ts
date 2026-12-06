// Request/response-level tests for pollsync.mts (Aboud 2026-12-03) — the
// ETag poll that replaced the two full-body GETs the client fired every 15 s.
// The contract under test: a store whose etag matches what the client sent
// comes back as etag-only (no data — that is the whole bandwidth fix); a
// store that changed, or that the client has no etag for, comes back with
// data; a store with no blob yet comes back with its empty default so a
// brand-new deployment still answers something applyable.
//
// Lives in lib/ — not beside pollsync.mts — same netlify-dev phantom-function
// reason as every other *.test.ts in this folder.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../pollsync.mts';
import { sessionCookie, testUsers, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  etags = new Map<string, string>();
  seed(key: string, value: unknown, etag: string) {
    this.data.set(key, value);
    this.etags.set(key, etag);
  }
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getMetadata(key: string) {
    return this.data.has(key) ? { etag: this.etags.get(key), metadata: {} } : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: this.etags.get(key) } : null;
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';

function poll(body: unknown, init?: { origin?: string | null; method?: string }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.origin !== null) headers.origin = init?.origin ?? SITE;
  headers.cookie = sessionCookie();
  return handler(
    new Request(`${SITE}/api/tok/pollsync`, {
      method: init?.method ?? 'POST',
      headers,
      body: init?.method === 'GET' ? undefined : JSON.stringify(body),
    }),
  );
}

interface StoreAnswer {
  etag?: string;
  data?: unknown;
}

async function stores(res: Response): Promise<Record<string, StoreAnswer>> {
  const json = (await res.json()) as { stores: Record<string, StoreAnswer> };
  return json.stores;
}

const BOARD = { projects: [{ id: 'p1' }], labels: [], activity: [], updates: [] };
const RECORDS = [{ id: 'r1', updatedAt: '2026-12-01T00:00:00.000Z' }];

beforeEach(() => {
  store.data.clear();
  store.etags.clear();
  store.data.set('users', testUsers());
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('POST /pollsync', () => {
  it('first poll (no etags) returns data and etags for every store, defaults where no blob exists', async () => {
    store.seed('board', BOARD, 'b1');
    store.seed('records', RECORDS, 'r1');
    // ahjs + extrawork deliberately unseeded

    const res = await poll({ etags: {} });
    expect(res.status).toBe(200);
    const s = await stores(res);

    expect(s.board).toEqual({ etag: 'b1', data: BOARD });
    expect(s.records).toEqual({ etag: 'r1', data: RECORDS });
    expect(s.ahjs).toEqual({ data: [] });
    expect(s.extrawork).toEqual({ data: { entries: [] } });
  });

  it('a matching etag comes back etag-only — no data payload', async () => {
    store.seed('board', BOARD, 'b1');
    store.seed('records', RECORDS, 'r1');
    store.seed('ahjs', [], 'a1');
    store.seed('extrawork', { entries: [] }, 'e1');

    const res = await poll({ etags: { board: 'b1', records: 'r1', ahjs: 'a1', extrawork: 'e1' } });
    const s = await stores(res);

    for (const key of ['board', 'records', 'ahjs', 'extrawork']) {
      expect(s[key].data).toBeUndefined();
      expect(s[key].etag).toBeTruthy();
    }
  });

  it('only the store whose etag went stale carries data', async () => {
    store.seed('board', BOARD, 'b2'); // changed since the client last looked
    store.seed('records', RECORDS, 'r1');
    store.seed('ahjs', [], 'a1');
    store.seed('extrawork', { entries: [] }, 'e1');

    const res = await poll({ etags: { board: 'b1', records: 'r1', ahjs: 'a1', extrawork: 'e1' } });
    const s = await stores(res);

    expect(s.board).toEqual({ etag: 'b2', data: BOARD });
    expect(s.records.data).toBeUndefined();
    expect(s.ahjs.data).toBeUndefined();
    expect(s.extrawork.data).toBeUndefined();
  });

  it('rejects a request with no allowed origin', async () => {
    const res = await poll({ etags: {} }, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('rejects a malformed body', async () => {
    const res = await poll({ etags: { board: 42 } });
    expect(res.status).toBe(400);
  });

  it('rejects non-POST methods', async () => {
    const res = await poll(undefined, { method: 'GET' });
    expect(res.status).toBe(405);
  });
});
