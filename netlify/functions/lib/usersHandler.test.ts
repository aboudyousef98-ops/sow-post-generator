// Handler-level tests for /api/<token>/users (2026-12-09) — the pure rules are
// in users.test.ts; this runs the REAL handler against the in-memory fake
// store. Lives in lib/ for the same reason as botconfig.test.ts.
//
// What these pin: no password material ever reaches a browser, the path token
// alone opens nothing, and `team` survives the trip through the server (the
// browser gates SVT/Designer/Lead views on it).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../users.mts';
import loginHandler from '../login.mts';
import { legacyHash } from './password';
import { TEST_ADMIN, TEST_MEMBER, sessionCookie, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  version = 0;
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `e${this.version}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
    this.version++;
    return { modified: true, etag: `e${this.version}` };
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const SITE = 'https://sow-post-generator.netlify.app';
const OLD = '2026-10-02T00:00:00.000Z';
const SALT = 'a1b2c3d4e5f6a7b8c9d0e1f2';
const SECRET_KEYS = ['pw', 'salt', 'passHash', 'sessionsValidAfter'];

type Row = Record<string, unknown>;

function seedRoster(): Row[] {
  return [
    // One account of each credential generation, so "no hashes" is proven for both.
    { username: TEST_ADMIN, displayName: 'Aboud Yousef', role: 'admin', pw: 'scrypt$N=16384,r=8,p=1$c2FsdA$aGFzaA', salt: SALT, passHash: legacyHash('admin-pass', SALT), sessionsValidAfter: OLD, createdAt: OLD, updatedAt: OLD, schemaVersion: 1 },
    { username: TEST_MEMBER, displayName: 'Omar Rajab', role: 'member', salt: SALT, passHash: legacyHash('omar-pass', SALT), createdAt: OLD, updatedAt: OLD, schemaVersion: 1 },
    { username: 'hamza', displayName: 'Hamza Qadri', role: 'member', team: 'svt', salt: SALT, passHash: legacyHash('hamza-pass', SALT), createdAt: OLD, updatedAt: OLD, schemaVersion: 1 },
  ];
}

function req(method: string, body?: unknown, who: string | null = TEST_ADMIN) {
  const headers: Record<string, string> = { origin: SITE, 'Content-Type': 'application/json' };
  if (who) headers.cookie = sessionCookie(who);
  return handler(
    new Request(`${SITE}/api/tok/users`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const storedUsers = () => store.data.get('users') as Row[];
const storedUser = (username: string) => storedUsers().find((u) => u.username === username)!;

/** Every key named like a credential, at any depth. */
function credentialKeys(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => credentialKeys(v, found));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEYS.includes(k)) found.push(k);
      credentialKeys(v, found);
    }
  }
  return found;
}

beforeEach(() => {
  store.data.clear();
  store.version = 0;
  store.data.set('users', seedRoster());
  useTestSessionEnv();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('GET /users', () => {
  it('returns the roster with NO salt / passHash / pw / sessionsValidAfter, for a member too', async () => {
    for (const who of [TEST_ADMIN, TEST_MEMBER]) {
      const res = await req('GET', undefined, who);
      expect(res.status).toBe(200);
      const text = await res.text();
      const json = JSON.parse(text);
      expect(json.users).toHaveLength(3);
      expect(credentialKeys(json)).toEqual([]);
      // Not under another name either: none of the stored VALUES appear.
      for (const u of seedRoster()) {
        for (const k of ['pw', 'salt', 'passHash']) {
          if (typeof u[k] === 'string') expect(text).not.toContain(u[k] as string);
        }
      }
    }
  });

  it('still carries the non-secret fields the UI needs — including team', async () => {
    const json = await (await req('GET', undefined, TEST_MEMBER)).json();
    const hamza = (json.users as Row[]).find((u) => u.username === 'hamza')!;
    expect(hamza).toMatchObject({ displayName: 'Hamza Qadri', role: 'member', team: 'svt' });
    expect((json.users as Row[]).find((u) => u.username === TEST_MEMBER)).not.toHaveProperty('team');
  });

  it('401s with the path token and Origin but no session — they are not a credential', async () => {
    const res = await req('GET', undefined, null);
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(SALT);
  });
});

describe('writes are admin-only and never accept credentials', () => {
  it('403s a member on PUT and POST', async () => {
    expect((await req('PUT', { users: [] }, TEST_MEMBER)).status).toBe(403);
    expect((await req('POST', { action: 'setPassword', username: TEST_ADMIN, password: 'takeover-123' }, TEST_MEMBER)).status).toBe(403);
    expect(storedUser(TEST_ADMIN).pw).toBe(seedRoster()[0].pw);
  });

  it('401s every write with no session', async () => {
    expect((await req('PUT', { users: [] }, null)).status).toBe(401);
    expect((await req('POST', { action: 'create', username: 'evil', displayName: 'Evil', role: 'admin', password: 'evil-pass-1' }, null)).status).toBe(401);
    expect(storedUsers()).toHaveLength(3);
  });

  it('a PUT carrying salt/passHash/pw cannot replace a stored credential', async () => {
    const before = storedUser(TEST_MEMBER);
    const res = await req('PUT', {
      users: [{ username: TEST_MEMBER, displayName: 'Omar R.', role: 'member', updatedAt: '2026-12-09T00:00:00.000Z', pw: 'attacker', salt: 'x', passHash: 'y' }],
    });
    expect(res.status).toBe(200);
    expect(credentialKeys(await res.json())).toEqual([]);
    const after = storedUser(TEST_MEMBER);
    expect(after.displayName).toBe('Omar R.');
    expect(after.salt).toBe(before.salt);
    expect(after.passHash).toBe(before.passHash);
    expect(after).not.toHaveProperty('pw');
  });
});

describe('team is carried through the server', () => {
  it('an admin edit sets a team, and it comes back on GET', async () => {
    const res = await req('PUT', {
      users: [{ username: TEST_MEMBER, displayName: 'Omar Rajab', role: 'member', team: 'designer', updatedAt: '2026-12-09T00:00:00.000Z' }],
    });
    expect(res.status).toBe(200);
    expect(storedUser(TEST_MEMBER).team).toBe('designer');
    const json = await (await req('GET')).json();
    expect((json.users as Row[]).find((u) => u.username === TEST_MEMBER)?.team).toBe('designer');
  });

  it('moving someone back to SOW removes the key', async () => {
    await req('PUT', { users: [{ username: 'hamza', displayName: 'Hamza Qadri', role: 'member', team: 'sow', updatedAt: '2026-12-09T00:00:00.000Z' }] });
    expect(storedUser('hamza')).not.toHaveProperty('team');
  });

  it('editing ONE user leaves everyone else’s team alone', async () => {
    await req('PUT', { users: [{ username: TEST_MEMBER, displayName: 'Omar R.', role: 'member', updatedAt: '2026-12-09T00:00:00.000Z' }] });
    expect(storedUser('hamza').team).toBe('svt');
  });

  it('400s an unknown team instead of silently filing the account under SOW', async () => {
    const res = await req('PUT', { users: [{ username: 'hamza', displayName: 'Hamza Qadri', role: 'member', team: 'svtt', updatedAt: '2026-12-09T00:00:00.000Z' }] });
    expect(res.status).toBe(400);
    expect(storedUser('hamza').team).toBe('svt');
  });

  it('create stores the team with a scrypt credential, and the response has no hash', async () => {
    const res = await req('POST', { action: 'create', username: 'newsvt', displayName: 'New SVT', role: 'member', team: 'svt', password: 'first-pass-1' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.user).toMatchObject({ username: 'newsvt', team: 'svt' });
    expect(credentialKeys(json)).toEqual([]);
    expect(String(storedUser('newsvt').pw)).toMatch(/^scrypt\$/);
    expect(storedUser('newsvt')).not.toHaveProperty('passHash');
  });

  it('a member cannot change their OWN team (it is what gates their edits)', async () => {
    const res = await req('PUT', { users: [{ username: 'hamza', displayName: 'Hamza Qadri', role: 'member', team: 'lead', updatedAt: '2026-12-09T00:00:00.000Z' }] }, 'hamza');
    expect(res.status).toBe(403);
    expect(storedUser('hamza').team).toBe('svt');
  });
});

describe('existing team logins keep working after the roster is served without hashes', () => {
  it('a legacy (SHA-256) account signs in, is upgraded to scrypt once, and keeps its team', async () => {
    const login = () =>
      loginHandler(
        new Request(`${SITE}/api/tok/login`, {
          method: 'POST',
          headers: { origin: SITE, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'hamza', password: 'hamza-pass' }),
        }),
      );
    const first = await login();
    expect(first.status).toBe(200);
    expect((await first.json()).session).toMatchObject({ username: 'hamza', team: 'svt' });

    const upgraded = storedUser('hamza');
    expect(String(upgraded.pw)).toMatch(/^scrypt\$/);
    // Legacy pair kept (rollback-safe) and the team untouched by the upgrade write.
    expect(upgraded.passHash).toBe(legacyHash('hamza-pass', SALT));
    expect(upgraded.team).toBe('svt');

    const pwAfterFirst = upgraded.pw;
    expect((await login()).status).toBe(200);
    expect(storedUser('hamza').pw).toBe(pwAfterFirst); // not re-hashed on every login

    // And none of it leaks back out.
    expect(credentialKeys(await (await req('GET', undefined, 'hamza')).json())).toEqual([]);
  });
});
