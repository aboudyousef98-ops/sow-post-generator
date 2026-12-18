// The four shared-store endpoints and pollsync must read through the STRONG
// store handle (2026-12-18), and a refused conditional write must be retried
// after a pause. The eventual handle throws if touched, so a regression to
// getSowpostStore() fails loudly rather than silently reading a stale copy.
//
// Lives in lib/ — same netlify-dev phantom-function reason as the other tests.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import board from '../board.mts';
import records from '../records.mts';
import ahjs from '../ahjs.mts';
import extrawork from '../extrawork.mts';
import pollsync from '../pollsync.mts';
import { sessionCookie, testUsers, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  version = 1;
  /** How many upcoming conditional writes to refuse (simulates a lost race). */
  refuse = 0;
  setTimes: number[] = [];
  reads = 0;
  etagOf(key: string) {
    return `e-${key}-${this.version}`;
  }
  async get(key: string) {
    this.reads++;
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getMetadata(key: string) {
    this.reads++;
    return this.data.has(key) ? { etag: this.etagOf(key), metadata: {} } : null;
  }
  async getWithMetadata(key: string) {
    this.reads++;
    return this.data.has(key) ? { data: this.data.get(key), etag: this.etagOf(key) } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.setTimes.push(Date.now());
    if (this.refuse > 0) {
      this.refuse--;
      return { modified: false };
    }
    this.data.set(key, value);
    this.version++;
    return { modified: true, etag: this.etagOf(key) };
  }
}

const strong = new FakeStore();
const eventual = new Proxy(
  {},
  {
    get() {
      throw new Error('eventual store handle used — endpoint must use getSowpostStoreStrong()');
    },
  },
);
vi.mock('./store', () => ({ getSowpostStore: () => eventual, getSowpostStoreStrong: () => strong }));
vi.mock('./webhook', () => ({ sendWebhook: vi.fn() }));

const SITE = 'https://sow-post-generator.netlify.app';

function call(handler: (r: Request) => Promise<Response>, path: string, method: string, body?: unknown) {
  return handler(
    new Request(`${SITE}/api/tok/${path}`, {
      method,
      headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie() },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const NOW = '2026-12-18T10:00:00.000Z';
const PUTS: [string, (r: Request) => Promise<Response>, unknown][] = [
  ['board', board, { projects: [], labels: [], activity: [], updates: [] }],
  ['records', records, { records: [{ id: 'r1', updatedAt: NOW }] }],
  ['ahjs', ahjs, { ahjs: [] }],
  ['extrawork', extrawork, { entries: [{ id: 'x1', updatedAt: NOW }] }],
];

beforeEach(() => {
  strong.data.clear();
  strong.data.set('users', testUsers());
  strong.version = 1;
  strong.refuse = 0;
  strong.setTimes = [];
  strong.reads = 0;
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('strong store handle', () => {
  for (const [name, handler, payload] of PUTS) {
    it(`${name}: GET and PUT read through the strong handle`, async () => {
      expect((await call(handler, name, 'GET')).status).toBe(200);
      expect((await call(handler, name, 'PUT', payload)).status).toBe(200);
    });
  }

  it('pollsync reads through the strong handle', async () => {
    const res = await call(pollsync, 'pollsync', 'POST', { etags: {} });
    expect(res.status).toBe(200);
  });
});

describe('conflict retry', () => {
  for (const [name, handler, payload] of PUTS) {
    it(`${name}: a refused write is retried after a pause and then succeeds`, async () => {
      strong.refuse = 1;
      const res = await call(handler, name, 'PUT', payload);
      expect(res.status).toBe(200);
      expect(strong.setTimes).toHaveLength(2);
      expect(strong.setTimes[1] - strong.setTimes[0]).toBeGreaterThanOrEqual(35);
    });
  }

  it('gives up with 503 after 5 attempts, pausing only between them', async () => {
    strong.refuse = 99;
    const started = Date.now();
    const res = await call(records, 'records', 'PUT', { records: [{ id: 'r1', updatedAt: NOW }] });
    expect(res.status).toBe(503);
    expect(strong.setTimes).toHaveLength(5);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('Cache-Control on API answers', () => {
  it('is no-store on a normal answer', async () => {
    const res = await call(records, 'records', 'GET');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
