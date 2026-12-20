// Request-level tests for details.mts (the Detail Library, admin only).
// Lives in lib/ for the same reason as botconfig.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../details.mts';
import { MOCK_SPEC } from '../../../src/lib/detail/fixtures';
import type { DetailEntry, DetailSpec } from '../../../src/lib/detail/spec';
import { FakeBlobStore, jpegUrl, makeJpeg, pngUrl } from './detailTestKit';
import { generateDetail, TRIGGER_HEADER, verifyTrigger } from './detailGenerate';
import { TEST_ADMIN, TEST_MEMBER, TEST_SESSION_SECRET, sessionCookie, testUsers, useTestSessionEnv } from './testSession';

const store = new FakeBlobStore();
vi.mock('./store', () => ({ getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';
const ID = 'd_0123456789abcdef';

function call(method: string, path: string, body?: unknown, who: string | null = TEST_ADMIN) {
  const headers: Record<string, string> = { origin: SITE, 'Content-Type': 'application/json' };
  if (who) headers.cookie = sessionCookie(who);
  return handler(
    new Request(`${SITE}/api/tok/details${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
}
const entries = () => store.json<DetailEntry[]>('details/index') ?? [];

const ENV_KEYS = ['ANTHROPIC_API_KEY', 'DETAIL_AI_MOCK', 'DETAIL_GENERATE_INLINE', 'DETAIL_DAILY_CAP', 'DETAIL_MOCK_DELAY_MS', 'CONTEXT', 'BLOBS_STORE_NAME', 'NETLIFY_DEV'];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  store.data.clear();
  store.touched = [];
  store.writes = 0;
  store.failConditionalWrites = 0;
  store.data.set('users', { value: testUsers(), etag: 'u1' });
  useTestSessionEnv();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  // Default for most tests: a positively identified local run on the test
  // store (mock and inline are only honoured there), mock AI, inline, no delay.
  process.env.BLOBS_STORE_NAME = 'sowpost-test';
  process.env.NETLIFY_DEV = 'true';
  process.env.DETAIL_AI_MOCK = '1';
  process.env.DETAIL_GENERATE_INLINE = '1';
  process.env.DETAIL_MOCK_DELAY_MS = '0';
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) delete process.env[k];
});

async function createOne(extra: Record<string, unknown> = {}) {
  const res = await call('POST', '', { photoDataUrl: jpegUrl(), thumbDataUrl: jpegUrl(200, 150), ...extra });
  return { res, json: await res.json() };
}

describe('admin enforcement: EVERY route, reads included', () => {
  const routes: Array<[string, string, unknown?]> = [
    ['GET', ''],
    ['GET', '/config'],
    ['POST', '', { photoDataUrl: jpegUrl() }],
    ['GET', `/${ID}`],
    ['GET', `/${ID}/photo`],
    ['GET', `/${ID}/thumb`],
    ['PUT', `/${ID}`, { rev: 1, title: 'x' }],
    ['POST', `/${ID}/regenerate`, {}],
    ['DELETE', `/${ID}`],
    // Junk and unknown routes must be refused by the guard too, not 404'd first.
    ['GET', '/nonsense/deeper/still'],
    ['PATCH', `/${ID}`, {}],
  ];
  for (const [method, path, body] of routes) {
    it(`${method} /details${path}: a member is refused (403) and nothing is touched`, async () => {
      store.touched = [];
      const res = await call(method, path, body, TEST_MEMBER);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('admin only');
      // Only the guard's own read of the users blob; no details/* key was read or written.
      expect(store.touched.filter((k) => k !== 'users')).toEqual([]);
      expect(store.writes).toBe(0);
    });
    it(`${method} /details${path}: no session is refused (401)`, async () => {
      store.touched = [];
      const res = await call(method, path, body, null);
      expect(res.status).toBe(401);
      expect(store.touched).toEqual([]);
    });
  }

  it('a foreign Origin is refused (403) before the session is even read', async () => {
    const res = await handler(new Request(`${SITE}/api/tok/details`, { headers: { origin: 'https://evil.example', cookie: sessionCookie(TEST_ADMIN) } }));
    expect(res.status).toBe(403);
  });

  it('a wrong path token is refused', async () => {
    const res = await handler(new Request(`${SITE}/api/nope/details`, { headers: { origin: SITE, cookie: sessionCookie(TEST_ADMIN) } }));
    expect(res.status).toBe(403);
  });
});

describe('ids are validated on every route', () => {
  const bad = ['users', 'D_0123456789abcdef', 'd_0123456789abcde', 'd_0123456789abcdef0', 'd_0123456789ABCDEF', 'd_0123456789abcdeg', '%2e%2e', 'details', 'd_0123456789abcdef%2f..'];
  for (const id of bad) {
    for (const [method, suffix, body] of [
      ['GET', ''],
      ['GET', '/photo'],
      ['GET', '/thumb'],
      ['PUT', '', { rev: 1 }],
      ['POST', '/regenerate', {}],
      ['DELETE', ''],
    ] as Array<[string, string, unknown?]>) {
      it(`${method} /details/${id}${suffix} -> 404, no blob key built from it`, async () => {
        store.touched = [];
        const res = await call(method, `/${id}${suffix}`, body);
        expect(res.status).toBe(404);
        expect(store.touched.filter((k) => k !== 'users')).toEqual([]);
      });
    }
  }
  it('an unknown sub-route of a valid id is 404', async () => {
    expect((await call('GET', `/${ID}/secret`)).status).toBe(404);
    expect((await call('GET', `/${ID}/photo/extra`)).status).toBe(404);
  });
  it('minted ids match the strict pattern', async () => {
    const { json } = await createOne();
    expect(json.entry.id).toMatch(/^d_[0-9a-f]{16}$/);
    expect(store.touched.every((k) => k === 'users' || k.startsWith('details/'))).toBe(true);
  });
});

describe('POST /details: photo validation', () => {
  const cases: Array<[string, unknown]> = [
    ['missing photo', {}],
    ['not a data URL', { photoDataUrl: 'hello' }],
    ['gif', { photoDataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }],
    ['svg', { photoDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }],
    ['jpeg label, text bytes', { photoDataUrl: `data:image/jpeg;base64,${Buffer.from('<html>not an image at all</html>').toString('base64')}` }],
    ['png label, jpeg bytes', { photoDataUrl: `data:image/png;base64,${makeJpeg(100, 100).toString('base64')}` }],
    ['longest side over 2576', { photoDataUrl: jpegUrl(2577, 100) }],
    ['bad thumbnail', { photoDataUrl: jpegUrl(), thumbDataUrl: 'data:image/png;base64,AAAA' }],
    ['unknown field', { photoDataUrl: jpegUrl(), admin: true }],
  ];
  for (const [name, body] of cases) {
    it(`rejects ${name} with 400 and stores nothing`, async () => {
      const res = await call('POST', '', body);
      expect(res.status).toBe(400);
      expect(entries()).toEqual([]);
      expect([...store.data.keys()].filter((k) => k.startsWith('details/'))).toEqual([]);
    });
  }
  it('rejects a photo the AI would silently resize (2576 x 1932: 6348 visual tokens), in plain words', async () => {
    for (const url of [jpegUrl(2576, 1932), pngUrl(1932, 2576)]) {
      const res = await call('POST', '', { photoDataUrl: url });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Photo is too large for the AI; resize it and try again.' });
    }
    expect([...store.data.keys()].filter((k) => k.startsWith('details/'))).toEqual([]);
    // Right at the limit is fine: 2576 x 1456 = 92 x 52 = 4784 tokens.
    expect((await call('POST', '', { photoDataUrl: jpegUrl(2576, 1456) })).status).toBe(201);
  });
  it('accepts a PNG and a 2576 px photo', async () => {
    expect((await call('POST', '', { photoDataUrl: pngUrl(2576, 1000) })).status).toBe(201);
  });
  it('413s a body over the 6 MB cap', async () => {
    const res = await handler(
      new Request(`${SITE}/api/tok/details`, {
        method: 'POST',
        headers: { origin: SITE, cookie: sessionCookie(TEST_ADMIN), 'content-length': String(7 * 1024 * 1024) },
        body: '{}',
      }),
    );
    expect(res.status).toBe(413);
  });
});

describe('mock flow end to end', () => {
  it('create -> generate -> ready with MOCK_SPEC carried to the photo size', async () => {
    const { res, json } = await createOne({ title: 'Wall <b>1</b>', knownDimension: 'gutter box = 48 in' });
    expect(res.status).toBe(201);
    // Inline mode finished the run before answering.
    expect(json.entry).toMatchObject({ status: 'ready', mock: true, author: 'Aboud Yousef', approved: false, knownDimension: 'gutter box = 48 in', rev: 2 });
    expect(json.entry.title).toBe(MOCK_SPEC.title);

    const one = await (await call('GET', `/${json.entry.id}`)).json();
    const spec = one.spec as DetailSpec;
    expect(spec.image).toEqual({ width: 1200, height: 800 });
    expect(spec.items.length).toBe(MOCK_SPEC.items.length);
    expect(spec.scale).toMatchObject({ source: 'user' });
    expect(spec.scale.basis).toContain('gutter box = 48 in');

    const list = await (await call('GET', '')).json();
    expect(list.entries.map((e: DetailEntry) => e.id)).toEqual([json.entry.id]);
  });

  it('without inline mode the entry is `generating` and the trigger carries a valid signature for exactly that run', async () => {
    delete process.env.DETAIL_GENERATE_INLINE;
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { res, json } = await createOne();
    expect(res.status).toBe(201);
    expect(json.entry.status).toBe('generating');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${SITE}/.netlify/functions/details-generate-background`);
    const sent = JSON.parse(init.body as string) as { id: string; runId: string };
    const header = (init.headers as Record<string, string>)[TRIGGER_HEADER];
    expect(sent.id).toBe(json.entry.id);
    expect(verifyTrigger(TEST_SESSION_SECRET, header, sent.id, sent.runId)).toBe(true);
    // ...and that run, once triggered, finishes the entry.
    const out = await generateDetail({ store, id: sent.id, runId: sent.runId, sleep: async () => {} });
    expect(out).toBe('ready');
    expect((await (await call('GET', `/${sent.id}`)).json()).entry.status).toBe('ready');
  });

  it('a trigger that cannot be delivered fails the entry at once, in plain words', async () => {
    delete process.env.DETAIL_GENERATE_INLINE;
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom: sk-ant-secret')));
    const { json } = await createOne();
    expect(json.entry.status).toBe('failed');
    expect(json.entry.error).toBe('Could not start generation. Try again.');
    expect(JSON.stringify(json)).not.toContain('sk-ant');
  });
});

describe('AI not configured', () => {
  it('create answers 503 { error: "AI not configured" } and stores no photo (production-like env, no key)', async () => {
    delete process.env.BLOBS_STORE_NAME;
    delete process.env.NETLIFY_DEV;
    const { res, json } = await createOne();
    expect(res.status).toBe(503);
    expect(json).toEqual({ error: 'AI not configured' });
    expect([...store.data.keys()].filter((k) => k.startsWith('details/'))).toEqual([]);
  });
  it('production never mocks: CONTEXT=production vetoes even DETAIL_AI_MOCK=1', async () => {
    process.env.CONTEXT = 'production';
    expect((await createOne()).res.status).toBe(503);
  });
  it('production store: DETAIL_AI_MOCK=1 and DETAIL_GENERATE_INLINE=1 are both ignored', async () => {
    // The auditor's case: flag on, store resolves to production, CONTEXT unreliable.
    delete process.env.BLOBS_STORE_NAME;
    expect((await createOne()).res.status).toBe(503);
    process.env.BLOBS_STORE_NAME = 'sowpost';
    expect((await createOne()).res.status).toBe(503);
    // With a key it is live, and inline is refused: the background trigger is used.
    process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-SECRETSECRETSECRET';
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      sent.push(String(u));
      return new Response('', { status: 202 });
    });
    const { res, json } = await createOne();
    expect(res.status).toBe(201);
    expect(json.entry.status).toBe('generating');
    expect(sent).toEqual([`${SITE}/.netlify/functions/details-generate-background`]);
    expect(entries()[0].mock).toBeUndefined();
  });
  it('regenerate answers the same way', async () => {
    const { json } = await createOne();
    delete process.env.BLOBS_STORE_NAME;
    const res = await call('POST', `/${json.entry.id}/regenerate`, {});
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'AI not configured' });
  });
  it('config reports off / mock / live and never the key', async () => {
    delete process.env.DETAIL_AI_MOCK;
    delete process.env.BLOBS_STORE_NAME;
    expect(await (await call('GET', '/config')).json()).toEqual({ ai: 'off', dailyCap: 40, usedToday: 0 });
    process.env.BLOBS_STORE_NAME = 'sowpost-test';
    expect((await (await call('GET', '/config')).json()).ai).toBe('mock');
    process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-SECRETSECRETSECRET';
    const res = await call('GET', '/config');
    const text = await res.text();
    expect(JSON.parse(text).ai).toBe('live');
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('sk-ant');
  });
});

describe('daily cap', () => {
  it('counts per UTC day, 429s over the cap without storing anything, and regenerations count', async () => {
    process.env.DETAIL_DAILY_CAP = '3';
    const a = (await createOne()).json.entry.id;
    expect((await createOne()).res.status).toBe(201);
    expect((await call('POST', `/${a}/regenerate`, {})).status).toBe(200); // third
    const before = [...store.data.keys()].length;
    const over = await createOne();
    expect(over.res.status).toBe(429);
    expect(over.json.error).toMatch(/daily limit of 3/i);
    expect([...store.data.keys()].length).toBe(before);
    expect((await call('POST', `/${a}/regenerate`, {})).status).toBe(429);
    const cfg = await (await call('GET', '/config')).json();
    expect(cfg).toMatchObject({ dailyCap: 3, usedToday: 3 });
    const day = new Date().toISOString().slice(0, 10);
    expect(store.json(`details/usage/${day}`)).toEqual({ count: 3 });
  });
  it('a cap of 0 blocks everything; junk falls back to 40', async () => {
    process.env.DETAIL_DAILY_CAP = '0';
    expect((await createOne()).res.status).toBe(429);
    process.env.DETAIL_DAILY_CAP = 'lots';
    expect((await call('GET', '/config').then((r) => r.json())).dailyCap).toBe(40);
  });
});

describe('index compare-and-swap', () => {
  it('retries when another writer wins the first conditional write', async () => {
    store.failConditionalWrites = 1; // the first index write (and usage write order) loses once
    const { res } = await createOne();
    expect(res.status).toBe(201);
    expect(entries()).toHaveLength(1);
  });
  it('gives up with 503 when every attempt loses, and removes the orphan photo', async () => {
    // usage write succeeds first (1 unconditional-success), then force the index to fail forever.
    const orig = store.setJSON.bind(store);
    store.setJSON = async (key, value, opts) => (key === 'details/index' ? { modified: false } : orig(key, value, opts));
    const { res } = await createOne();
    expect(res.status).toBe(503);
    expect([...store.data.keys()].filter((k) => /\/(photo|thumb)$/.test(k))).toEqual([]);
    store.setJSON = orig;
  });
  it('two creates both land in the index', async () => {
    await Promise.all([createOne(), createOne()]);
    expect(entries()).toHaveLength(2);
  });
});

describe('PUT /details/:id', () => {
  async function ready() {
    const { json } = await createOne();
    return json.entry as DetailEntry;
  }

  it('updates meta, bumps rev, and keeps the stored spec in step', async () => {
    const e = await ready();
    const res = await call('PUT', `/${e.id}`, { rev: e.rev, title: '  New title ', summary: 'S', category: 'EXTERNAL', referenceProject: 'P-1', approved: true });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.entry).toMatchObject({ title: 'New title', summary: 'S', category: 'EXTERNAL', referenceProject: 'P-1', approved: true, rev: e.rev + 1 });
    expect(j.spec).toMatchObject({ title: 'New title', category: 'EXTERNAL' });
    expect(store.json<DetailSpec>(`details/${e.id}/spec`)?.title).toBe('New title');
  });

  it('a stale rev is 409 rev-conflict and changes nothing (two admins)', async () => {
    const e = await ready();
    expect((await call('PUT', `/${e.id}`, { rev: e.rev, title: 'First' })).status).toBe(200);
    const writes = store.writes;
    const res = await call('PUT', `/${e.id}`, { rev: e.rev, title: 'Second' });
    expect(res.status).toBe(409);
    const j = await res.json();
    expect(j.code).toBe('rev-conflict');
    expect(j.entry.title).toBe('First');
    expect(store.writes).toBe(writes);
  });

  it('validates an edited spec: bad -> 400, good -> stored, image size cannot be moved', async () => {
    const e = await ready();
    const stored = store.json<DetailSpec>(`details/${e.id}/spec`)!;
    const bad = await call('PUT', `/${e.id}`, { rev: e.rev, spec: { ...stored, items: [{ id: 'x', shape: { kind: 'blob' } }] } });
    expect(bad.status).toBe(400);
    const good = await call('PUT', `/${e.id}`, {
      rev: e.rev,
      spec: { ...stored, image: { width: 5, height: 5 }, title: 'Edited in editor', items: stored.items.slice(0, 1) },
    });
    expect(good.status).toBe(200);
    const j = await good.json();
    expect(j.spec.items).toHaveLength(1);
    expect(j.spec.image).toEqual(stored.image);
    expect(j.entry.title).toBe('Edited in editor');
  });

  it('rejects unknown fields, bad category and an empty title', async () => {
    const e = await ready();
    for (const body of [{ rev: e.rev, deletedAt: 'x' }, { rev: e.rev, category: 'NOPE' }, { rev: e.rev, title: '   ' }, { title: 'x' }]) {
      expect((await call('PUT', `/${e.id}`, body)).status).toBe(400);
    }
  });

  it('409 busy while generating', async () => {
    const e = await ready();
    store.data.set('details/index', { value: entries().map((x) => ({ ...x, status: 'generating', updatedAt: new Date().toISOString() })), etag: 'z' });
    const res = await call('PUT', `/${e.id}`, { rev: e.rev, title: 'x' });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('busy');
  });
});

describe('regenerate, delete, stale', () => {
  it('regenerate with a new known dimension runs again and counts', async () => {
    const e = (await createOne()).json.entry as DetailEntry;
    const res = await call('POST', `/${e.id}/regenerate`, { knownDimension: 'junction box = 12 in' });
    const j = await res.json();
    expect(res.status).toBe(200);
    expect(j.entry).toMatchObject({ status: 'ready', knownDimension: 'junction box = 12 in', rev: e.rev + 2 });
    const spec = store.json<DetailSpec>(`details/${e.id}/spec`)!;
    expect(spec.scale.basis).toContain('junction box = 12 in');
    // omitted keeps, '' clears
    expect((await (await call('POST', `/${e.id}/regenerate`)).json()).entry.knownDimension).toBe('junction box = 12 in');
    expect((await (await call('POST', `/${e.id}/regenerate`, { knownDimension: '' })).json()).entry.knownDimension).toBeUndefined();
  });

  it('known dimension is length-limited and stripped of control characters', async () => {
    const { json } = await createOne({ knownDimension: `a\u0000b\n${'x'.repeat(500)}` });
    expect(json.entry.knownDimension.length).toBeLessThanOrEqual(200);
    // eslint-disable-next-line no-control-regex
    expect(json.entry.knownDimension).not.toMatch(/[\u0000-\u001f]/);
  });

  it('soft delete hides the entry everywhere but keeps the blobs', async () => {
    const e = (await createOne()).json.entry as DetailEntry;
    expect((await call('DELETE', `/${e.id}`)).status).toBe(200);
    expect((await (await call('GET', '')).json()).entries).toEqual([]);
    expect((await call('GET', `/${e.id}`)).status).toBe(404);
    expect((await call('GET', `/${e.id}/photo`)).status).toBe(404);
    expect((await call('DELETE', `/${e.id}`)).status).toBe(404);
    expect(entries()[0].deletedAt).toBeTruthy();
    expect(store.data.has(`details/${e.id}/photo`)).toBe(true);
  });

  it('description is stored cleaned and clamped to 500, kept on regenerate, replaced or cleared by an explicit value', async () => {
    const { json } = await createOne({ description: `  Panel lugs\u0000\r\n${'x'.repeat(700)}` });
    expect(json.entry.description.length).toBeLessThanOrEqual(500);
    expect(json.entry.description).toMatch(/^Panel lugs \nxxx/);
    // eslint-disable-next-line no-control-regex
    expect(json.entry.description).not.toMatch(/[\u0000\r]/);
    const id = json.entry.id;
    expect((await (await call('POST', `/${id}/regenerate`)).json()).entry.description).toMatch(/^Panel lugs/);
    expect((await (await call('POST', `/${id}/regenerate`, { description: 'Neutral bar' })).json()).entry.description).toBe('Neutral bar');
    expect((await (await call('POST', `/${id}/regenerate`, { description: '' })).json()).entry.description).toBeUndefined();
    expect((await call('POST', `/${id}/regenerate`, { description: 5 })).status).toBe(400);
  });

  it('a generating entry stuck for more than 12 minutes reads as failed, and can be regenerated', async () => {
    const e = (await createOne()).json.entry as DetailEntry;
    const old = new Date(Date.now() - 13 * 60 * 1000).toISOString();
    store.data.set('details/index', { value: entries().map((x) => ({ ...x, status: 'generating', updatedAt: old })), etag: 'z' });
    const list = (await (await call('GET', '')).json()).entries as DetailEntry[];
    expect(list[0]).toMatchObject({ status: 'failed', error: 'Generation timed out. Try again.' });
    expect((await (await call('GET', `/${e.id}`)).json()).entry.status).toBe('failed');
    expect((await call('POST', `/${e.id}/regenerate`, {})).status).toBe(200);
    // A fresh one is left alone.
    store.data.set('details/index', { value: entries().map((x) => ({ ...x, status: 'generating', updatedAt: new Date().toISOString() })), etag: 'y' });
    expect((await (await call('GET', '')).json()).entries[0].status).toBe('generating');
  });

  it('list is newest first and hides deleted', async () => {
    const a = (await createOne()).json.entry.id;
    await new Promise((r) => setTimeout(r, 5));
    const b = (await createOne()).json.entry.id;
    expect((await (await call('GET', '')).json()).entries.map((x: DetailEntry) => x.id)).toEqual([b, a]);
  });
});

describe('photo and thumb', () => {
  it('serve the stored bytes with the right type and no-cache, nosniff headers', async () => {
    const e = (await createOne()).json.entry as DetailEntry;
    for (const [what, bytes] of [['photo', makeJpeg(1200, 800)], ['thumb', makeJpeg(200, 150)]] as const) {
      const res = await call('GET', `/${e.id}/${what}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/jpeg');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    }
  });
  it('a PNG is served as image/png; a missing thumb is 404', async () => {
    const e = (await call('POST', '', { photoDataUrl: pngUrl() }).then((r) => r.json())).entry as DetailEntry;
    expect((await call('GET', `/${e.id}/photo`)).headers.get('Content-Type')).toBe('image/png');
    expect((await call('GET', `/${e.id}/thumb`)).status).toBe(404);
  });
  it('bytes that are not an image are never served', async () => {
    const e = (await createOne()).json.entry as DetailEntry;
    store.data.set(`details/${e.id}/photo`, { value: new TextEncoder().encode('<script>alert(1)</script>').buffer, etag: 'q' });
    expect((await call('GET', `/${e.id}/photo`)).status).toBe(404);
  });
});

describe('audit fixes: timed-out entries, regenerate, spec ordering', () => {
  /** An entry left `generating` by a background run that has not finished. */
  async function stuckEntry() {
    delete process.env.DETAIL_GENERATE_INLINE;
    vi.stubGlobal('fetch', async () => new Response('', { status: 202 }));
    const id = (await createOne()).json.entry.id as string;
    const runId = store.json<{ runId: string }>(`details/${id}/gen`)!.runId;
    return { id, runId };
  }
  const lateRun = (id: string, runId: string) =>
    generateDetail({ store, id, runId, mode: 'mock', sleep: async () => {}, env: { DETAIL_MOCK_DELAY_MS: '0' } });

  it('PUT on a timed-out entry stores it as failed; the late run is refused and cannot overwrite the edit', async () => {
    const { id, runId } = await stuckEntry();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 13 * 60 * 1000);
    try {
      const rev = entries()[0].rev;
      const put = await call('PUT', `/${id}`, { rev, title: 'Admin title' });
      expect(put.status).toBe(200);
      const pj = await put.json();
      expect(pj.entry).toMatchObject({ status: 'failed', error: 'Generation timed out. Try again.', title: 'Admin title' });
      expect(entries()[0]).toMatchObject({ status: 'failed', title: 'Admin title', rev: rev + 2 });
      // The lost run wakes up and finishes now.
      expect(await lateRun(id, runId)).toBe('skipped');
      expect(entries()[0]).toMatchObject({ status: 'failed', title: 'Admin title' });
      expect(store.data.has(`details/${id}/spec`)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('DELETE on a timed-out entry stores it as failed + deleted; the late run is refused', async () => {
    const { id, runId } = await stuckEntry();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 13 * 60 * 1000);
    try {
      expect((await call('DELETE', `/${id}`)).status).toBe(200);
      expect(entries()[0]).toMatchObject({ status: 'failed', error: 'Generation timed out. Try again.' });
      expect(entries()[0].deletedAt).toBeTruthy();
      expect(await lateRun(id, runId)).toBe('skipped');
      expect(store.data.has(`details/${id}/spec`)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a PUT before the stale window is still 409 busy and stores nothing', async () => {
    const { id } = await stuckEntry();
    const before = entries()[0];
    expect((await call('PUT', `/${id}`, { rev: before.rev, title: 'x' })).status).toBe(409);
    expect(entries()[0]).toEqual(before);
  });

  it('regenerate resets approved: a new AI drawing is unreviewed', async () => {
    const e = (await createOne()).json.entry as DetailEntry;
    await call('PUT', `/${e.id}`, { rev: entries()[0].rev, approved: true });
    expect(entries()[0].approved).toBe(true);
    const r = await call('POST', `/${e.id}/regenerate`, {});
    expect(r.status).toBe(200);
    expect(entries()[0]).toMatchObject({ status: 'ready', approved: false });
  });

  it('losing the daily-cap race on regenerate leaves a ready entry ready (and untouched)', async () => {
    process.env.DETAIL_DAILY_CAP = '2';
    const id = (await createOne()).json.entry.id as string;
    expect(entries()[0].status).toBe('ready');
    const before = entries()[0];
    // Another admin takes the last slot between our read and our reservation.
    const day = new Date().toISOString().slice(0, 10);
    const realGet = store.getWithMetadata.bind(store);
    let fired = false;
    vi.spyOn(store, 'getWithMetadata').mockImplementation(async (k: string) => {
      if (!fired && k === `details/usage/${day}`) {
        fired = true;
        await store.setJSON(k, { count: 2 });
      }
      return realGet(k);
    });
    const r = await call('POST', `/${id}/regenerate`, {});
    expect(r.status).toBe(429);
    expect(entries()[0]).toEqual(before);
    expect(store.json(`details/usage/${day}`)).toEqual({ count: 2 });
  });

  it('a regenerate that finds the entry busy gives its cap slot back', async () => {
    const { id } = await stuckEntry();
    const day = new Date().toISOString().slice(0, 10);
    // Pre-check passes (entry read as ready), then the index shows it generating.
    const cur = entries()[0];
    store.data.set('details/index', { value: [{ ...cur, status: 'ready' }], etag: 'r1' });
    const realGet = store.getWithMetadata.bind(store);
    vi.spyOn(store, 'getWithMetadata').mockImplementation(async (k: string) => {
      if (k === 'details/index') store.data.set('details/index', { value: [cur], etag: 'r2' });
      return realGet(k);
    });
    expect((await call('POST', `/${id}/regenerate`, {})).status).toBe(409);
    expect(store.json(`details/usage/${day}`)).toEqual({ count: 1 });
  });

  it('spec writes carry the entry rev: an older write landing late is skipped', async () => {
    const id = (await createOne()).json.entry.id as string;
    const rev = entries()[0].rev;
    // PUT A is slow: its index write lands, but its spec write is held back.
    const realSet = store.setJSON.bind(store);
    let held: (() => Promise<unknown>) | null = null;
    vi.spyOn(store, 'setJSON').mockImplementation(async (k: string, v: unknown, o?: { onlyIfMatch?: string; onlyIfNew?: boolean }) => {
      if (k === `details/${id}/spec` && !held && (v as DetailSpec).title === 'A') {
        let go!: () => void;
        const gate = new Promise<void>((r) => (go = r));
        held = async () => {
          go();
          await new Promise((r) => setTimeout(r, 0));
        };
        await gate; // B's write lands meanwhile; A's etag is now stale
      }
      return realSet(k, v, o);
    });
    const a = call('PUT', `/${id}`, { rev, title: 'A' });
    await new Promise((r) => setTimeout(r, 5));
    const b = await call('PUT', `/${id}`, { rev: rev + 1, title: 'B' });
    expect(b.status).toBe(200);
    await held!();
    const aj = await (await a).json();
    expect(entries()[0]).toMatchObject({ title: 'B', rev: rev + 2 });
    const stored = await (await call('GET', `/${id}`)).json();
    expect(stored.spec.title).toBe('B');
    expect(stored.spec.rev).toBeUndefined(); // bookkeeping stays out of the API shape
    expect(aj.spec.title).toBe('B'); // A answers with what is really stored
  });
});
