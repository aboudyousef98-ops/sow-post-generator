// Handler-level tests for login / logout / me (PLAN_server_login.md §7).
// Lives in lib/ for the same reason as botconfig.test.ts: netlify dev auto-
// discovers a top-level netlify/functions/*.test.ts as a phantom function.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import loginHandler from '../login.mts';
import logoutHandler from '../logout.mts';
import meHandler from '../me.mts';
import { legacyHash } from './password';
import { SESSION_COOKIE, signSession } from './session';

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
vi.mock('./store', () => ({
  getSowpostStore: () => store,
  getSowpostStoreStrong: () => store,
}));

const SITE = 'https://sow-post-generator.netlify.app';
const SECRET = 's'.repeat(48);
const SALT = 'fb23fe231a475e9f607a4e88';
const WRONG = 'Wrong username or password.';

function legacyAdmin(extra: Record<string, unknown> = {}) {
  return {
    username: 'aboudyousef',
    displayName: 'Aboud Yousef',
    role: 'admin',
    salt: SALT,
    passHash: legacyHash('old-pass', SALT),
    createdAt: '2026-10-02T00:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
    schemaVersion: 1,
    ...extra,
  };
}

function postLogin(body: unknown, origin: string | null = SITE, ip?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (origin) headers.origin = origin;
  return loginHandler(
    new Request(`${SITE}/api/tok/login`, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    // What Netlify passes as the second argument; absent ⇒ the 'unknown' bucket.
    ip ? { ip } : undefined,
  );
}

function getMe(cookie?: string) {
  const headers: Record<string, string> = { origin: SITE };
  if (cookie) headers.cookie = cookie;
  return meHandler(new Request(`${SITE}/api/tok/me`, { headers }));
}

function sessionCookieFrom(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  const m = set.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return m ? `${SESSION_COOKIE}=${m[1]}` : '';
}

beforeEach(() => {
  store.data.clear();
  store.version = 0;
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
  process.env.SESSION_SECRET = SECRET;
  delete process.env.SEED_ADMIN_PASSWORD;
  store.data.set('users', [legacyAdmin()]);
});

describe('POST login', () => {
  it('fails CLOSED with 503 when SESSION_SECRET is missing or short', async () => {
    delete process.env.SESSION_SECRET;
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' })).status).toBe(503);
    process.env.SESSION_SECRET = 'short';
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' })).status).toBe(503);
  });

  it('rejects a foreign Origin and a missing Origin with 403', async () => {
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' }, 'https://evil.example')).status).toBe(403);
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' }, null)).status).toBe(403);
  });

  it('answers 405 to GET and 400 to a malformed body', async () => {
    const get = await loginHandler(new Request(`${SITE}/api/tok/login`, { headers: { origin: SITE } }));
    expect(get.status).toBe(405);
    expect((await postLogin('not json')).status).toBe(400);
    expect((await postLogin({ username: 'aboudyousef' })).status).toBe(400);
    expect((await postLogin({ username: 'aboudyousef', password: 'x', extra: 1 })).status).toBe(400);
  });

  it('gives the SAME message for a wrong password and an unknown username', async () => {
    const wrongPw = await postLogin({ username: 'aboudyousef', password: 'nope' });
    const unknown = await postLogin({ username: 'nobody-here', password: 'nope' });
    expect(wrongPw.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect((await wrongPw.json()).error).toBe(WRONG);
    expect((await unknown.json()).error).toBe(WRONG);
    expect(wrongPw.headers.get('set-cookie')).toBeNull();
  });

  it('logs in a legacy account, sets an HttpOnly cookie, and upgrades the stored hash to scrypt', async () => {
    const res = await postLogin({ username: 'AboudYousef', password: 'old-pass' });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Secure');
    expect(cookie).not.toMatch(/Domain=/i);
    expect((await res.json()).session).toEqual({ username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' });

    const [user] = store.data.get('users') as Record<string, unknown>[];
    expect(String(user.pw)).toMatch(/^scrypt\$/);
    // The legacy pair stays, so a rollback to the old build keeps working for this
    // user — but it is inert here: once `pw` exists only scrypt is checked.
    expect(user.salt).toBe(SALT);
    expect(user.passHash).toBe(legacyHash('old-pass', SALT));
  });

  it('after the upgrade the retained legacy hash is NOT a second way in', async () => {
    await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    // Reset the password the way an admin would: new scrypt pw, legacy pair untouched.
    const { hashPassword } = await import('./password');
    const [user] = store.data.get('users') as Record<string, unknown>[];
    store.data.set('users', [{ ...user, pw: await hashPassword('brand-new') }]);
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' })).status).toBe(401);
    expect((await postLogin({ username: 'aboudyousef', password: 'brand-new' })).status).toBe(200);
  });

  it('a second login uses the new scrypt credential and does not re-upgrade', async () => {
    await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    const again = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    expect(again.status).toBe(200);
    const bad = await postLogin({ username: 'aboudyousef', password: 'old-pasS' });
    expect(bad.status).toBe(401);
  });

  it('locks after 5 failures with 429 + Retry-After, even for the correct password', async () => {
    for (let i = 0; i < 5; i++) await postLogin({ username: 'aboudyousef', password: 'wrong' + i });
    const locked = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('a lockout on one username does not block another', async () => {
    store.data.set('users', [legacyAdmin(), legacyAdmin({ username: 'omar', displayName: 'Omar', role: 'member', salt: SALT, passHash: legacyHash('omar-pw', SALT) })]);
    for (let i = 0; i < 5; i++) await postLogin({ username: 'aboudyousef', password: 'wrong' + i });
    expect((await postLogin({ username: 'omar', password: 'omar-pw' })).status).toBe(200);
  });

  it('the lock is per username + client IP: a stranger elsewhere cannot lock a teammate out', async () => {
    const STRANGER = '198.51.100.9';
    const OFFICE = '203.0.113.7';
    for (let i = 0; i < 5; i++) await postLogin({ username: 'aboudyousef', password: 'wrong' + i }, SITE, STRANGER);
    // The address that guessed is locked out, even with the right password…
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' }, SITE, STRANGER)).status).toBe(429);
    // …and the real owner, signing in from somewhere else, is not.
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' }, SITE, OFFICE)).status).toBe(200);
  });

  it('a successful login clears only its own bucket, not the other address’s failures', async () => {
    const STRANGER = '198.51.100.9';
    for (let i = 0; i < 5; i++) await postLogin({ username: 'aboudyousef', password: 'wrong' + i }, SITE, STRANGER);
    await postLogin({ username: 'aboudyousef', password: 'old-pass' }, SITE, '203.0.113.7');
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' }, SITE, STRANGER)).status).toBe(429);
  });
});

describe('team rides on the session (SVT gating)', () => {
  it('login and me both carry a non-SOW team, read live from the users blob', async () => {
    store.data.set('users', [legacyAdmin({ team: 'svt' })]);
    const login = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    expect((await login.json()).session).toEqual({ username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin', team: 'svt' });
    const cookie = sessionCookieFrom(login);
    expect((await (await getMe(cookie)).json()).session.team).toBe('svt');

    // An admin moves them to another team: the very next `me` says so.
    const [user] = store.data.get('users') as Record<string, unknown>[];
    store.data.set('users', [{ ...user, team: 'lead' }]);
    expect((await (await getMe(cookie)).json()).session.team).toBe('lead');
  });

  it('a SOW account (no key, "sow", or junk) has NO team key on the session', async () => {
    for (const team of [undefined, 'sow', 'not-a-team']) {
      store.data.set('users', [legacyAdmin(team === undefined ? {} : { team })]);
      const login = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
      expect((await login.json()).session).not.toHaveProperty('team');
    }
  });
});

describe('seeding an EMPTY store (no built-in password)', () => {
  beforeEach(() => {
    store.data.delete('users');
  });

  it('seeds nothing without SEED_ADMIN_PASSWORD — the login is a plain 401 and no users blob is written', async () => {
    const res = await postLogin({ username: 'aboudyousef', password: 'anything-at-all' });
    expect(res.status).toBe(401);
    expect(store.data.has('users')).toBe(false);
  });

  it('refuses a too-short SEED_ADMIN_PASSWORD rather than opening the store with it', async () => {
    process.env.SEED_ADMIN_PASSWORD = 'short';
    expect((await postLogin({ username: 'aboudyousef', password: 'short' })).status).toBe(401);
    expect(store.data.has('users')).toBe(false);
  });

  it('with SEED_ADMIN_PASSWORD set, seeds ONE scrypt admin that signs in with it', async () => {
    process.env.SEED_ADMIN_PASSWORD = 'a-long-seed-password-1';
    const res = await postLogin({ username: 'aboudyousef', password: 'a-long-seed-password-1' });
    expect(res.status).toBe(200);
    const users = store.data.get('users') as Record<string, unknown>[];
    expect(users).toHaveLength(1);
    expect(String(users[0].pw)).toMatch(/^scrypt\$/);
    expect(users[0]).not.toHaveProperty('salt');
    expect(users[0]).not.toHaveProperty('passHash');
    // Nothing of the env value is stored in the clear.
    expect(JSON.stringify(users)).not.toContain('a-long-seed-password-1');
  });

  it('never seeds over a store that already has accounts', async () => {
    store.data.set('users', [legacyAdmin()]);
    process.env.SEED_ADMIN_PASSWORD = 'a-long-seed-password-1';
    expect((await postLogin({ username: 'aboudyousef', password: 'a-long-seed-password-1' })).status).toBe(401);
    expect((await postLogin({ username: 'aboudyousef', password: 'old-pass' })).status).toBe(200);
  });
});

describe('me + session lifecycle', () => {
  it('401 without a cookie, 200 with a valid one', async () => {
    expect((await getMe()).status).toBe(401);
    const login = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    const me = await getMe(sessionCookieFrom(login));
    expect(me.status).toBe(200);
    expect((await me.json()).session.role).toBe('admin');
  });

  it('401 for a cookie signed with another secret, or a tampered one', async () => {
    const forged = signSession('aboudyousef', 'z'.repeat(48));
    expect((await getMe(`${SESSION_COOKIE}=${forged}`)).status).toBe(401);
    const real = signSession('aboudyousef', SECRET);
    expect((await getMe(`${SESSION_COOKIE}=${real.slice(0, -3)}AAA`)).status).toBe(401);
  });

  it('401 once the user is archived, even with a still-valid cookie', async () => {
    const login = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    const cookie = sessionCookieFrom(login);
    store.data.set('users', [legacyAdmin({ deletedAt: '2026-12-06T16:00:00.000Z' })]);
    expect((await getMe(cookie)).status).toBe(401);
  });

  it('401 for sessions issued before sessionsValidAfter (force-logout)', async () => {
    const login = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    const cookie = sessionCookieFrom(login);
    const future = new Date(Date.now() + 60_000).toISOString();
    store.data.set('users', [legacyAdmin({ sessionsValidAfter: future })]);
    expect((await getMe(cookie)).status).toBe(401);
  });

  it('reflects a demotion immediately: the role comes from the users blob, not the cookie', async () => {
    const login = await postLogin({ username: 'aboudyousef', password: 'old-pass' });
    const cookie = sessionCookieFrom(login);
    store.data.set('users', [legacyAdmin({ role: 'member' })]);
    const me = await getMe(cookie);
    expect(me.status).toBe(200);
    expect((await me.json()).session.role).toBe('member');
  });

  it('logout clears the cookie', async () => {
    const res = await logoutHandler(new Request(`${SITE}/api/tok/logout`, { method: 'POST', headers: { origin: SITE } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
