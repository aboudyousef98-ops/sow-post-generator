// The Anthropic key saved from the website: validation, encryption at rest,
// precedence (saved > env > none), status masking, and the key test. Every
// key here is fake and built at runtime, so no key-like literal is in the repo.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_KEY_PREFIX,
  KEY_BLOB,
  KEY_TEST_ERRORS,
  KEY_TEST_TIMEOUT_MS,
  createModelsClient,
  deleteApiKey,
  keyStatus,
  last4Of,
  readSavedKey,
  resolveAi,
  saveApiKey,
  testApiKey,
  validateApiKey,
  type ModelsClientLike,
} from './detailKey';
import { FakeBlobStore } from './detailTestKit';
import { TEST_SESSION_SECRET } from './testSession';

const sdk = vi.hoisted(() => ({ built: [] as Array<Record<string, unknown>>, listCalls: [] as unknown[] }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class FakeAnthropic {
    models: { list: (p: unknown) => Promise<unknown> };
    constructor(opts: Record<string, unknown>) {
      sdk.built.push(opts);
      this.models = { list: async (p: unknown) => void sdk.listCalls.push(p) };
    }
  },
}));

const FAKE_KEY = ['sk', 'ant', 'api03', 'FAKE-not-a-real-key-0000000000000000wxyz'].join('-');
const ENV_KEY = ['sk', 'ant', 'api03', 'ENVFAKE-not-a-real-key-1111111111111abcd'].join('-');
/** 20 characters: valid, but too short to show a last4. */
const SHORT_KEY = ['sk', 'ant', 'api03', 'short12'].join('-');
const OTHER_SECRET = 'another-session-secret-0123456789-abcdefghijklmnop';
const NOW = new Date('2026-12-20T10:00:00.000Z');

const ENV = { SESSION_SECRET: TEST_SESSION_SECRET };
const PROD = { SESSION_SECRET: TEST_SESSION_SECRET, CONTEXT: 'production' };

let store: FakeBlobStore;
let errors: ReturnType<typeof vi.spyOn>;
let logs: ReturnType<typeof vi.spyOn>;
const consoleText = () => JSON.stringify([...errors.mock.calls, ...logs.mock.calls]);

beforeEach(() => {
  store = new FakeBlobStore();
  sdk.built.length = 0;
  sdk.listCalls.length = 0;
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  logs = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', async () => {
    throw new Error('network is not allowed in tests');
  });
});
afterEach(() => {
  expect(consoleText()).not.toContain(FAKE_KEY);
  expect(consoleText()).not.toContain(ENV_KEY);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('validateApiKey', () => {
  const bad: Array<[string, unknown]> = [
    ['empty', ''],
    ['only spaces', '   '],
    ['non-string', 12345],
    ['null', null],
    ['an object', { apiKey: FAKE_KEY }],
    ['too short', `${API_KEY_PREFIX}abc`],
    ['too long', `${API_KEY_PREFIX}${'a'.repeat(600)}`],
    ['a space inside', `${FAKE_KEY.slice(0, 20)} ${FAKE_KEY.slice(20)}`],
    ['a tab inside', `${FAKE_KEY.slice(0, 20)}\t${FAKE_KEY.slice(20)}`],
    ['a newline inside', `${FAKE_KEY.slice(0, 20)}\n${FAKE_KEY.slice(20)}`],
    ['a control character inside', `${FAKE_KEY.slice(0, 20)}\u0007${FAKE_KEY.slice(20)}`],
    ['a non-ASCII character', `${FAKE_KEY}é`],
    ['wrong prefix', FAKE_KEY.replace(API_KEY_PREFIX, 'sk-proj-')],
    ['an OpenAI-looking key', `sk-${'x'.repeat(40)}`],
  ];
  for (const [name, value] of bad) {
    it(`refuses ${name}, in plain words that never contain the value`, () => {
      const r = validateApiKey(value);
      expect(r.ok).toBe(false);
      const error = (r as { error: string }).error;
      expect(error.length).toBeGreaterThan(5);
      if (typeof value === 'string' && value.trim().length > 8) {
        expect(error).not.toContain(value.trim());
        expect(error).not.toContain(value.trim().slice(API_KEY_PREFIX.length, API_KEY_PREFIX.length + 10));
      }
    });
  }
  it('trims surrounding whitespace and accepts', () => {
    expect(validateApiKey(`  \n${FAKE_KEY}\t `)).toEqual({ ok: true, key: FAKE_KEY });
    expect(validateApiKey(SHORT_KEY)).toEqual({ ok: true, key: SHORT_KEY });
  });
  it('the prefix is one constant (the single place to relax)', () => {
    expect(API_KEY_PREFIX).toBe('sk-ant-');
  });
});

describe('last4', () => {
  it('only for keys of 24 characters or more', () => {
    expect(last4Of(FAKE_KEY)).toBe('wxyz');
    expect(SHORT_KEY.length).toBe(20);
    expect(last4Of(SHORT_KEY)).toBeUndefined();
    expect(last4Of('x'.repeat(23))).toBeUndefined();
    expect(last4Of('x'.repeat(24))).toBe('xxxx');
  });
});

describe('encryption at rest', () => {
  it('the stored blob never holds the plaintext key, and it decrypts back', async () => {
    expect(await saveApiKey(store, ENV, FAKE_KEY, 'Aboud Yousef', NOW)).toEqual({ ok: true });
    const raw = JSON.stringify(store.data.get(KEY_BLOB));
    expect(raw).not.toContain(FAKE_KEY);
    expect(raw).not.toContain(FAKE_KEY.slice(API_KEY_PREFIX.length, -4));
    expect(raw).not.toContain('FAKE-not-a-real');
    const rec = store.json<Record<string, unknown>>(KEY_BLOB)!;
    expect(Object.keys(rec).sort()).toEqual(['ct', 'iv', 'last4', 'tag', 'updatedAt', 'updatedBy', 'v']);
    expect(rec).toMatchObject({ v: 1, last4: 'wxyz', updatedAt: NOW.toISOString(), updatedBy: 'Aboud Yousef' });
    expect(Buffer.from(rec.iv as string, 'base64')).toHaveLength(12);
    expect(Buffer.from(rec.tag as string, 'base64')).toHaveLength(16);
    expect(await readSavedKey(store, ENV)).toEqual({ state: 'ok', key: FAKE_KEY, last4: 'wxyz', updatedAt: NOW.toISOString(), updatedBy: 'Aboud Yousef' });
  });

  it('a fresh IV every save: the same key never gives the same ciphertext', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    const a = store.json<{ iv: string; ct: string }>(KEY_BLOB)!;
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    const b = store.json<{ iv: string; ct: string }>(KEY_BLOB)!;
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it('a short key is stored without last4', async () => {
    await saveApiKey(store, ENV, SHORT_KEY, 'A', NOW);
    expect(store.json<Record<string, unknown>>(KEY_BLOB)!.last4).toBeUndefined();
    const s = await readSavedKey(store, ENV);
    expect(s).toMatchObject({ state: 'ok', key: SHORT_KEY });
    expect((s as { last4?: string }).last4).toBeUndefined();
  });

  for (const field of ['ct', 'tag', 'iv'] as const) {
    it(`a tampered ${field} is unreadable (authenticated), keeping who saved it`, async () => {
      await saveApiKey(store, ENV, FAKE_KEY, 'Aboud Yousef', NOW);
      const rec = store.json<Record<string, string>>(KEY_BLOB)!;
      const bytes = Buffer.from(rec[field], 'base64');
      bytes[0] ^= 0x01;
      store.data.set(KEY_BLOB, { value: { ...rec, [field]: bytes.toString('base64') }, etag: 'x' });
      expect(await readSavedKey(store, ENV)).toEqual({ state: 'unreadable', updatedAt: NOW.toISOString(), updatedBy: 'Aboud Yousef' });
    });
  }

  it('malformed records are unreadable, never a throw', async () => {
    for (const value of ['just a string', 42, [], { v: 2, iv: 'a', ct: 'b', tag: 'c', updatedAt: 'x', updatedBy: 'y' }, { v: 1 }, { v: 1, iv: '', ct: '', tag: '', updatedAt: 'x', updatedBy: 'y' }]) {
      store.data.set(KEY_BLOB, { value, etag: 'x' });
      expect((await readSavedKey(store, ENV)).state).toBe('unreadable');
    }
  });

  it('a different SESSION_SECRET (rotation) makes it unreadable; generation falls back to env, else none', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, 'Aboud Yousef', NOW);
    const rotated = { SESSION_SECRET: OTHER_SECRET };
    expect((await readSavedKey(store, rotated)).state).toBe('unreadable');
    const withEnv = await resolveAi(store, { ...rotated, ANTHROPIC_API_KEY: ENV_KEY });
    expect(withEnv).toMatchObject({ mode: 'live', apiKey: ENV_KEY, source: 'env', saved: { state: 'unreadable' } });
    const without = await resolveAi(store, { ...rotated, CONTEXT: 'production' });
    expect(without).toMatchObject({ mode: 'off', source: 'none' });
    expect(without.apiKey).toBeUndefined();
    expect(keyStatus(without)).toEqual({ saved: true, source: 'none', ai: 'off', updatedAt: NOW.toISOString(), updatedBy: 'Aboud Yousef', unreadable: true });
  });

  it('without a usable SESSION_SECRET, saving is refused (nothing stored) and reading is unreadable', async () => {
    for (const env of [{}, { SESSION_SECRET: 'short' }]) {
      expect(await saveApiKey(store, env, FAKE_KEY, 'A', NOW)).toEqual({ ok: false, reason: 'secret' });
      expect(store.data.has(KEY_BLOB)).toBe(false);
    }
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    expect((await readSavedKey(store, {})).state).toBe('unreadable');
  });

  it('updatedBy is cleaned and clipped', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, `Ab\u0000oud${'x'.repeat(300)}`, NOW);
    const by = store.json<{ updatedBy: string }>(KEY_BLOB)!.updatedBy;
    expect(by.length).toBeLessThanOrEqual(100);
    // eslint-disable-next-line no-control-regex
    expect(by).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe('store failures never throw and never leak', () => {
  it('a blob READ failure is state error; resolveAi falls back to env (live) or off', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    vi.spyOn(store, 'get').mockRejectedValue(new Error(`blob read failed for ${FAKE_KEY}`));
    expect(await readSavedKey(store, ENV)).toEqual({ state: 'error' });
    expect(await resolveAi(store, { ...ENV, ANTHROPIC_API_KEY: ENV_KEY })).toMatchObject({ mode: 'live', apiKey: ENV_KEY, source: 'env', saved: { state: 'error' } });
    const off = await resolveAi(store, PROD);
    expect(off).toMatchObject({ mode: 'off', source: 'none' });
    expect(keyStatus(off)).toEqual({ saved: false, source: 'none', ai: 'off', readFailed: true });
  });
  it('a write failure is reason write; a delete failure is false', async () => {
    vi.spyOn(store, 'setJSON').mockRejectedValue(new Error(`write failed ${FAKE_KEY}`));
    expect(await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW)).toEqual({ ok: false, reason: 'write' });
    vi.spyOn(store, 'delete').mockRejectedValue(new Error('nope'));
    expect(await deleteApiKey(store)).toBe(false);
  });
  it('delete is idempotent', async () => {
    expect(await deleteApiKey(store)).toBe(true);
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    expect(await deleteApiKey(store)).toBe(true);
    expect(await deleteApiKey(store)).toBe(true);
    expect(await readSavedKey(store, ENV)).toEqual({ state: 'none' });
  });
});

describe('resolveAi: saved > env > none, mock rules unchanged', () => {
  it('none, env only, saved only, both (saved wins)', async () => {
    expect(await resolveAi(store, PROD)).toEqual({ mode: 'off', source: 'none', saved: { state: 'none' } });
    expect(await resolveAi(store, { ...PROD, ANTHROPIC_API_KEY: ENV_KEY })).toMatchObject({ mode: 'live', apiKey: ENV_KEY, source: 'env' });
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    expect(await resolveAi(store, PROD)).toMatchObject({ mode: 'live', apiKey: FAKE_KEY, source: 'saved' });
    const both = await resolveAi(store, { ...PROD, ANTHROPIC_API_KEY: ENV_KEY });
    expect(both).toMatchObject({ mode: 'live', apiKey: FAKE_KEY, source: 'saved' });
    // The saved info carries no key.
    expect(JSON.stringify(both.saved)).not.toContain(FAKE_KEY);
  });
  it('production store without CONTEXT: saved key -> live; DETAIL_AI_MOCK=1 ignored', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    expect((await resolveAi(store, { ...ENV, DETAIL_AI_MOCK: '1' })).mode).toBe('live');
    expect((await resolveAi(store, { ...ENV, DETAIL_AI_MOCK: '1', BLOBS_STORE_NAME: 'sowpost' })).mode).toBe('live');
    expect((await resolveAi(store, { ...PROD, DETAIL_AI_MOCK: '1' })).mode).toBe('live');
  });
  it('non-production: DETAIL_AI_MOCK=1 still forces mock with a saved key; without the flag the saved key is live', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, 'A', NOW);
    const local = { ...ENV, BLOBS_STORE_NAME: 'sowpost-test', NETLIFY_DEV: 'true' };
    expect(await resolveAi(store, { ...local, DETAIL_AI_MOCK: '1' })).toMatchObject({ mode: 'mock', source: 'saved' });
    expect((await resolveAi(store, local)).mode).toBe('live');
    await deleteApiKey(store);
    expect((await resolveAi(store, local)).mode).toBe('mock');
  });
});

describe('keyStatus never carries the key', () => {
  it('ok: saved, last4, who and when, source and mode', async () => {
    await saveApiKey(store, ENV, FAKE_KEY, 'Aboud Yousef', NOW);
    const s = keyStatus(await resolveAi(store, { ...PROD, ANTHROPIC_API_KEY: ENV_KEY }));
    expect(s).toEqual({ saved: true, last4: 'wxyz', source: 'saved', ai: 'live', updatedAt: NOW.toISOString(), updatedBy: 'Aboud Yousef' });
    expect(JSON.stringify(s)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(s)).not.toContain(ENV_KEY);
  });
  it('env only: saved false, source env, no last4', async () => {
    expect(keyStatus(await resolveAi(store, { ...PROD, ANTHROPIC_API_KEY: ENV_KEY }))).toEqual({ saved: false, source: 'env', ai: 'live' });
  });
});

describe('testApiKey (injected client, no network)', () => {
  const client = (list: () => Promise<unknown>) => {
    const calls: unknown[] = [];
    const made: string[] = [];
    const make = async (k: string): Promise<ModelsClientLike> => {
      made.push(k);
      return { models: { list: async (p) => (calls.push(p), list()) } };
    };
    return { make, calls, made };
  };
  const leaky = (status: number | undefined, name = 'Error') =>
    Object.assign(new Error(`invalid x-api-key: ${FAKE_KEY} {"type":"authentication_error"}`), { status, name, headers: { 'x-api-key': FAKE_KEY } });

  it('ok: one models.list({ limit: 1 }) with the given key', async () => {
    const c = client(async () => ({ data: [] }));
    expect(await testApiKey(FAKE_KEY, c.make)).toEqual({ ok: true });
    expect(c.made).toEqual([FAKE_KEY]);
    expect(c.calls).toEqual([{ limit: 1 }]);
  });
  const cases: Array<[string, Error, string]> = [
    ['401', leaky(401), KEY_TEST_ERRORS.rejected],
    ['403', leaky(403), KEY_TEST_ERRORS.rejected],
    ['429', leaky(429), KEY_TEST_ERRORS.rateLimited],
    ['500', leaky(500), KEY_TEST_ERRORS.provider],
    ['529', leaky(529), KEY_TEST_ERRORS.provider],
    ['timeout', leaky(undefined, 'APIConnectionTimeoutError'), KEY_TEST_ERRORS.unreachable],
    ['connection', leaky(undefined, 'APIConnectionError'), KEY_TEST_ERRORS.unreachable],
    ['abort', leaky(undefined, 'AbortError'), KEY_TEST_ERRORS.unreachable],
    ['other', leaky(404), KEY_TEST_ERRORS.generic],
  ];
  for (const [name, err, want] of cases) {
    it(`${name} -> a fixed sentence, never the provider text or the key`, async () => {
      const r = await testApiKey(FAKE_KEY, client(async () => Promise.reject(err)).make);
      expect(r).toEqual({ ok: false, error: want });
      expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
      expect(JSON.stringify(r)).not.toContain('authentication_error');
    });
  }
  it('a client factory that throws is a generic failure', async () => {
    expect(await testApiKey(FAKE_KEY, async () => Promise.reject(new Error(FAKE_KEY)))).toEqual({ ok: false, error: KEY_TEST_ERRORS.generic });
  });
  it('the default client is the SDK with an 8 s timeout and no retries (SDK mocked)', async () => {
    expect(await testApiKey(FAKE_KEY)).toEqual({ ok: true });
    expect(sdk.built).toEqual([{ apiKey: FAKE_KEY, timeout: KEY_TEST_TIMEOUT_MS, maxRetries: 0 }]);
    expect(sdk.listCalls).toEqual([{ limit: 1 }]);
    expect(KEY_TEST_TIMEOUT_MS).toBe(8000);
    await createModelsClient(ENV_KEY);
    expect(sdk.built[1].apiKey).toBe(ENV_KEY);
  });
});
