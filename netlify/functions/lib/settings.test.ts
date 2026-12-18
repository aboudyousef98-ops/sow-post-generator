// GET/PUT /settings + the settings key of /pollsync (2026-12-18, Phase 1.1):
// the team's ONE shared copy of Admin › Settings. The contract under test:
// any session reads; only an admin writes; a seed creates the first copy and
// never overwrites one; a patch changes only the parts it names — per region
// lead, per phrase, per chip list — on the server's CURRENT copy, so a stale
// device cannot undo another device's unrelated change.
//
// Lives in lib/ — same netlify-dev phantom-function reason as the other tests.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../settings.mts';
import pollsync from '../pollsync.mts';
import { applyPatch, mergeRoster, type TeamSettings } from './teamSettings';
import { sessionCookie, TEST_ADMIN, TEST_MEMBER, testUsers, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  etags = new Map<string, string>();
  n = 0;
  /** How many upcoming conditional writes to refuse, and what to write first (a competing device). */
  race: { key: string; value: unknown }[] = [];
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getMetadata(key: string) {
    return this.data.has(key) ? { etag: this.etags.get(key), metadata: {} } : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: this.etags.get(key) } : null;
  }
  put(key: string, value: unknown) {
    this.data.set(key, value);
    this.etags.set(key, `v${++this.n}`);
  }
  async setJSON(key: string, value: unknown, opts: { onlyIfMatch?: string; onlyIfNew?: boolean } = {}) {
    // A competing writer lands between our read and our write.
    const rival = this.race.shift();
    if (rival) this.put(rival.key, rival.value);
    if (opts.onlyIfNew && this.data.has(key)) return { modified: false };
    if (opts.onlyIfMatch !== undefined && this.etags.get(key) !== opts.onlyIfMatch) return { modified: false };
    this.put(key, value);
    return { modified: true, etag: this.etags.get(key) };
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';

function call(method: string, opts: { body?: unknown; user?: string } = {}) {
  return handler(
    new Request(`${SITE}/api/tok/settings`, {
      method,
      headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie(opts.user ?? TEST_ADMIN) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
}

function team(over: Partial<TeamSettings> = {}): TeamSettings {
  return {
    authors: ['Aboud Yousef', 'Omar Rajab'],
    fixedTags: ['Tarek Abu Hseini'],
    designers: ['Khaled Mattar'],
    clrAgents: ['Adam Hallett'],
    projectManagers: ['Mirna Jamalieh'],
    utilities: ['Oncor'],
    regionLead: { HOU: 'Diego Banegas', DFW: 'Wesley Bomfim', OTHER: null },
    defaults: { siteSurvey: 'All good.', design: 'All good.', homeowner: 'No feedback.' },
    chips: { siteSurvey: ['a'], design: ['b'] },
    schemaVersion: 1,
    ...over,
  };
}

interface Doc {
  settings: TeamSettings | null;
  rev?: number;
  updatedAt?: string;
  updatedBy?: string;
  etag?: string;
  seeded?: boolean;
  code?: string;
}

beforeEach(() => {
  store.data.clear();
  store.etags.clear();
  store.n = 0;
  store.race = [];
  store.data.set('users', testUsers());
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('GET /settings', () => {
  it('answers { settings: null } before any team copy exists — for a member too', async () => {
    const res = await call('GET', { user: TEST_MEMBER });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ settings: null });
  });

  it('a member reads the stored team copy with its rev, author, time and etag', async () => {
    store.put('settings', { settings: team(), rev: 4, updatedAt: '2026-12-18T10:00:00.000Z', updatedBy: 'Aboud Yousef' });
    const res = await call('GET', { user: TEST_MEMBER });
    const doc = (await res.json()) as Doc;
    expect(doc.settings).toEqual(team());
    expect(doc.rev).toBe(4);
    expect(doc.updatedBy).toBe('Aboud Yousef');
    expect(doc.etag).toBe('v1');
  });

  it('needs a session', async () => {
    const res = await handler(new Request(`${SITE}/api/tok/settings`, { method: 'GET', headers: { origin: SITE } }));
    expect(res.status).toBe(401);
  });
});

describe('PUT /settings', () => {
  it('a member is refused (403) and nothing is written', async () => {
    const res = await call('PUT', { user: TEST_MEMBER, body: { seed: team() } });
    expect(res.status).toBe(403);
    expect(store.data.has('settings')).toBe(false);
  });

  it('a seed creates the first copy (rev 1, server time, author from the session)', async () => {
    const res = await call('PUT', { body: { seed: team() } });
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Doc;
    expect(doc.seeded).toBe(true);
    expect(doc.settings).toEqual(team());
    expect(doc.rev).toBe(1);
    expect(doc.updatedBy).toBe('Aboud Yousef');
    expect(Date.parse(doc.updatedAt!)).toBeGreaterThan(Date.now() - 5000);
    expect(doc.etag).toBe('v1');
  });

  it('a second seed never overwrites — answers the existing copy with seeded:false', async () => {
    await call('PUT', { body: { seed: team() } });
    const res = await call('PUT', { body: { seed: team({ utilities: ['Other device'] }) } });
    const doc = (await res.json()) as Doc;
    expect(res.status).toBe(200);
    expect(doc.seeded).toBe(false);
    expect(doc.settings!.utilities).toEqual(['Oncor']);
    expect((store.data.get('settings') as Doc).settings!.utilities).toEqual(['Oncor']);
  });

  it('a seed that loses the race to another device seeding at the same moment keeps THEIR copy', async () => {
    const theirs = { settings: team({ utilities: ['Theirs'] }), rev: 1, updatedAt: 'x', updatedBy: 'Omar Rajab' };
    store.race = [{ key: 'settings', value: theirs }];
    const res = await call('PUT', { body: { seed: team({ utilities: ['Mine'] }) } });
    const doc = (await res.json()) as Doc;
    expect(doc.seeded).toBe(false);
    expect(doc.settings!.utilities).toEqual(['Theirs']);
  });

  it('a patch with no team copy yet is refused with code not-seeded', async () => {
    const res = await call('PUT', { body: { patch: { utilities: ['Oncor', 'TNMP'] } } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as Doc).code).toBe('not-seeded');
    expect(store.data.has('settings')).toBe(false);
  });

  it('patch + seed with no copy yet: the seed becomes the copy, with the patch on top', async () => {
    const res = await call('PUT', { body: { seed: team(), patch: { regionLead: { HOU: 'Omar Rajab' } } } });
    const doc = (await res.json()) as Doc;
    expect(doc.seeded).toBe(true);
    expect(doc.settings!.regionLead).toEqual({ HOU: 'Omar Rajab', DFW: 'Wesley Bomfim', OTHER: null });
  });

  it('patch + seed when a copy exists: the seed is ignored, only the patch is applied', async () => {
    store.put('settings', { settings: team(), rev: 2, updatedAt: 'x', updatedBy: 'x' });
    const res = await call('PUT', {
      body: { seed: team({ designers: ['Stale device list'] }), patch: { utilities: ['TNMP'] } },
    });
    const doc = (await res.json()) as Doc;
    expect(doc.seeded).toBeUndefined();
    expect(doc.settings!.designers).toEqual(['Khaled Mattar']);
    expect(doc.settings!.utilities).toEqual(['TNMP']);
    expect(doc.rev).toBe(3);
  });

  it('a patch changes only what it names — one lead, one phrase, one chip list', async () => {
    store.put('settings', { settings: team(), rev: 7, updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'x' });
    const res = await call('PUT', {
      body: { patch: { regionLead: { DFW: null }, defaults: { homeowner: 'Nothing to add.' }, chips: { design: ['c'] } } },
    });
    const doc = (await res.json()) as Doc;
    expect(doc.settings).toEqual(
      team({
        regionLead: { HOU: 'Diego Banegas', DFW: null, OTHER: null },
        defaults: { siteSurvey: 'All good.', design: 'All good.', homeowner: 'Nothing to add.' },
        chips: { siteSurvey: ['a'], design: ['c'] },
      }),
    );
    expect(doc.rev).toBe(8);
    expect(doc.updatedAt).not.toBe('2026-01-01T00:00:00.000Z');
    expect(store.data.get('settings')).toMatchObject({ rev: 8 });
  });

  it('a patch from a stale device keeps the other device’s newer, unrelated change', async () => {
    // Device A (stale) last saw HOU = Diego. Device B has since set DFW and a
    // phrase. A now changes HOU: B's changes must survive.
    store.put('settings', {
      settings: team({ regionLead: { HOU: 'Diego Banegas', DFW: 'Omar Rajab', OTHER: null }, defaults: { siteSurvey: 'B wrote this', design: 'All good.', homeowner: 'No feedback.' } }),
      rev: 3,
      updatedAt: 'x',
      updatedBy: 'Device B',
    });
    const res = await call('PUT', { body: { patch: { regionLead: { HOU: 'Khaled Mattar' } } } });
    const doc = (await res.json()) as Doc;
    expect(doc.settings!.regionLead).toEqual({ HOU: 'Khaled Mattar', DFW: 'Omar Rajab', OTHER: null });
    expect(doc.settings!.defaults.siteSurvey).toBe('B wrote this');
  });

  // Review fix 2026-12-18: rosters were replaced whole — the second of two
  // admins adding a designer within a poll interval wiped the first one's name.
  it('two admins each add a designer from the same starting list: both names are kept', async () => {
    store.put('settings', { settings: team(), rev: 1, updatedAt: 'x', updatedBy: 'x' });
    const base = { designers: ['Khaled Mattar'] };
    await call('PUT', { body: { patch: { designers: ['Khaled Mattar', 'Imran Haddad'], base } } });
    const res = await call('PUT', { body: { patch: { designers: ['Khaled Mattar', 'Wesley Bomfim'], base } } });
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Doc;
    expect(doc.settings!.designers).toEqual(['Khaled Mattar', 'Imran Haddad', 'Wesley Bomfim']);
    expect(doc.settings).not.toHaveProperty('base');
  });

  it('a stale device removing a name does not drop a name someone else added since', async () => {
    store.put('settings', { settings: team({ designers: ['Khaled Mattar', 'Diego Banegas', 'Imran Haddad'] }), rev: 4, updatedAt: 'x', updatedBy: 'x' });
    const res = await call('PUT', {
      body: { patch: { designers: ['Khaled Mattar'], base: { designers: ['Khaled Mattar', 'Diego Banegas'] } } },
    });
    expect(((await res.json()) as Doc).settings!.designers).toEqual(['Khaled Mattar', 'Imran Haddad']);
  });

  it('a roster patch without a base (an older tab) still replaces the list; a malformed base is refused', async () => {
    store.put('settings', { settings: team(), rev: 1, updatedAt: 'x', updatedBy: 'x' });
    const res = await call('PUT', { body: { patch: { designers: ['Only'] } } });
    expect(((await res.json()) as Doc).settings!.designers).toEqual(['Only']);
    expect((await call('PUT', { body: { patch: { designers: ['A'], base: { nope: ['A'] } } } })).status).toBe(400);
  });

  it('a write that loses the etag race re-reads and applies the patch onto the NEWER copy', async () => {
    store.put('settings', { settings: team(), rev: 1, updatedAt: 'x', updatedBy: 'x' });
    // Between our read and our write, another device changes designers.
    store.race = [{ key: 'settings', value: { settings: team({ designers: ['Racing device'] }), rev: 2, updatedAt: 'y', updatedBy: 'y' } }];
    const res = await call('PUT', { body: { patch: { utilities: ['TNMP'] } } });
    const doc = (await res.json()) as Doc;
    expect(res.status).toBe(200);
    expect(doc.settings!.designers).toEqual(['Racing device']);
    expect(doc.settings!.utilities).toEqual(['TNMP']);
    expect(doc.rev).toBe(3);
  });

  it.each([
    ['not JSON at all', 'garbage'],
    ['empty body', {}],
    ['unknown top-level key', { patch: { utilities: ['a'] }, extra: 1 }],
    ['unknown settings key', { patch: { lastAuthor: 'Me' } }],
    ['wrong type', { patch: { utilities: 'Oncor' } }],
    ['unknown region', { patch: { regionLead: { MARS: 'x' } } }],
    ['over-long name', { patch: { designers: ['x'.repeat(121)] } }],
    ['too many names', { patch: { designers: Array.from({ length: 301 }, (_, i) => `n${i}`) } }],
    ['over-long phrase', { patch: { defaults: { design: 'x'.repeat(501) } } }],
    ['seed missing keys', { seed: { authors: [] } }],
    ['seed with lastAuthor', { seed: { ...team(), lastAuthor: 'Me' } }],
  ])('rejects a bad payload (%s) with 400', async (_label, body) => {
    store.put('settings', { settings: team(), rev: 1, updatedAt: 'x', updatedBy: 'x' });
    const res = await call('PUT', { body });
    expect(res.status).toBe(400);
    expect((store.data.get('settings') as Doc).rev).toBe(1);
  });

  it('a seed missing OTHER in regionLead (an older device copy) is stored with OTHER: null', async () => {
    const res = await call('PUT', { body: { seed: { ...team(), regionLead: { HOU: 'A', DFW: 'B' } } } });
    expect(((await res.json()) as Doc).settings!.regionLead).toEqual({ HOU: 'A', DFW: 'B', OTHER: null });
  });

  it('rejects other methods', async () => {
    expect((await call('POST', { body: {} })).status).toBe(405);
  });
});

describe('applyPatch', () => {
  it('mergeRoster: same list as the base → the edit as sent; otherwise only its adds and removes', () => {
    expect(mergeRoster(['A', 'B'], ['A', 'B'], ['B', 'A'])).toEqual(['B', 'A']);
    expect(mergeRoster(['A', 'B', 'C'], ['A', 'B'], ['A', 'D'])).toEqual(['A', 'C', 'D']);
    expect(mergeRoster(['A', 'B'], undefined, ['Z'])).toEqual(['Z']);
  });

  it('without a base replaces rosters whole, merges leads / phrases / chips per key, never mutates the base', () => {
    const base = team();
    const out = applyPatch(base, { authors: ['Only'], regionLead: { OTHER: 'X' }, chips: { homeowner: ['h'] } });
    expect(out.authors).toEqual(['Only']);
    expect(out.regionLead).toEqual({ HOU: 'Diego Banegas', DFW: 'Wesley Bomfim', OTHER: 'X' });
    expect(out.chips).toEqual({ siteSurvey: ['a'], design: ['b'], homeowner: ['h'] });
    expect(base).toEqual(team());
  });
});

describe('POST /pollsync — settings', () => {
  function poll(etags: Record<string, string>) {
    return pollsync(
      new Request(`${SITE}/api/tok/pollsync`, {
        method: 'POST',
        headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie() },
        body: JSON.stringify({ etags }),
      }),
    );
  }
  type Stores = Record<string, { etag?: string; data?: unknown }>;

  it('an old tab that does not ask for settings gets the four stores only', async () => {
    store.put('settings', { settings: team(), rev: 1, updatedAt: 'x', updatedBy: 'x' });
    const res = await poll({});
    expect(res.status).toBe(200);
    const { stores } = (await res.json()) as { stores: Stores };
    expect(Object.keys(stores).sort()).toEqual(['ahjs', 'board', 'extrawork', 'records']);
  });

  it('asked with no etag: data; with the current etag: etag only; after a change: data again', async () => {
    let s = ((await (await poll({ settings: '' })).json()) as { stores: Stores }).stores;
    expect(s.settings).toEqual({ data: { settings: null } });

    store.put('settings', { settings: team(), rev: 1, updatedAt: 'x', updatedBy: 'x' });
    s = ((await (await poll({ settings: '' })).json()) as { stores: Stores }).stores;
    expect(s.settings.etag).toBe('v1');
    expect((s.settings.data as Doc).settings).toEqual(team());

    s = ((await (await poll({ settings: 'v1' })).json()) as { stores: Stores }).stores;
    expect(s.settings).toEqual({ etag: 'v1' });

    await call('PUT', { body: { patch: { utilities: ['TNMP'] } } });
    s = ((await (await poll({ settings: 'v1' })).json()) as { stores: Stores }).stores;
    expect(s.settings.etag).toBe('v2');
    expect((s.settings.data as Doc).settings!.utilities).toEqual(['TNMP']);
  });

  it('still rejects an unknown etag key (the schema stays strict)', async () => {
    expect((await poll({ settingz: '' })).status).toBe(400);
  });
});
