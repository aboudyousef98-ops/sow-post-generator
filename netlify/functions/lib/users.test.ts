import { describe, expect, it } from 'vitest';
import type { StoredUser } from './sessionGuard';
import { applyRosterPut, createUser, publicUser, seedAdmin, setUserPassword, type IncomingUser } from './users';

const NOW = '2026-12-06T13:00:00.000Z';
const OLD = '2026-10-02T00:00:00.000Z';
const NEWER = '2026-12-06T12:00:00.000Z';

function admin(over: Partial<StoredUser> = {}): StoredUser {
  return { ...seedAdmin('scrypt$stored', OLD), ...over } as StoredUser;
}

describe('seedAdmin', () => {
  it('carries only the scrypt credential it is given — no built-in password or legacy hash', () => {
    const seeded = seedAdmin('scrypt$from-env', NOW);
    expect(seeded.pw).toBe('scrypt$from-env');
    expect(seeded).not.toHaveProperty('salt');
    expect(seeded).not.toHaveProperty('passHash');
    expect(seeded.role).toBe('admin');
    expect(seeded.createdAt).toBe(NOW);
  });
});
function member(over: Partial<StoredUser> = {}): StoredUser {
  return {
    username: 'omar',
    displayName: 'Omar Rajab',
    role: 'member',
    pw: 'scrypt$omar',
    createdAt: OLD,
    updatedAt: OLD,
    schemaVersion: 1,
    ...over,
  } as StoredUser;
}
function incoming(over: Partial<IncomingUser> = {}): IncomingUser {
  return { username: 'omar', displayName: 'Omar Rajab', role: 'member', updatedAt: NEWER, ...over };
}

describe('publicUser', () => {
  it('strips every credential and the session marker, keeps the rest', () => {
    const out = publicUser(admin({ sessionsValidAfter: NOW, pw: 'x', salt: 's', passHash: 'h' }));
    expect(out).not.toHaveProperty('pw');
    expect(out).not.toHaveProperty('salt');
    expect(out).not.toHaveProperty('passHash');
    expect(out).not.toHaveProperty('sessionsValidAfter');
    expect(out.username).toBe('aboudyousef');
    expect(out.role).toBe('admin');
  });
});

describe('applyRosterPut', () => {
  it('applies a newer metadata edit and KEEPS the stored credential', () => {
    const r = applyRosterPut([admin(), member()], [incoming({ displayName: 'Omar R.', email: ' Omar@X.com ' })], 'aboudyousef', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const omar = r.users.find((u) => u.username === 'omar')!;
    expect(omar.displayName).toBe('Omar R.');
    expect(omar.email).toBe('omar@x.com');
    expect(omar.pw).toBe('scrypt$omar');
  });

  it('cannot overwrite a credential from the browser, even with a newer row', () => {
    const sneaky = { ...incoming(), pw: 'attacker', salt: 'a', passHash: 'b' } as IncomingUser;
    const r = applyRosterPut([admin(), member()], [sneaky], 'aboudyousef', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const omar = r.users.find((u) => u.username === 'omar')!;
    expect(omar.pw).toBe('scrypt$omar');
    expect(omar).not.toHaveProperty('salt');
    expect(omar).not.toHaveProperty('passHash');
  });

  it('ignores a stale row (older or equal updatedAt)', () => {
    const r = applyRosterPut([admin(), member({ updatedAt: NEWER })], [incoming({ displayName: 'Old name', updatedAt: OLD })], 'aboudyousef', NOW);
    expect(r.ok && r.users.find((u) => u.username === 'omar')?.displayName).toBe('Omar Rajab');
  });

  it('refuses a row for a user that does not exist (creation goes through create)', () => {
    const r = applyRosterPut([admin()], [incoming({ username: 'ghost' })], 'aboudyousef', NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
  });

  it('archiving sets deletedAt AND ends sessions issued before now', () => {
    const r = applyRosterPut([admin(), member()], [incoming({ deletedAt: NOW, updatedAt: NOW })], 'aboudyousef', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const omar = r.users.find((u) => u.username === 'omar')!;
    expect(omar.deletedAt).toBe(NOW);
    expect(omar.sessionsValidAfter).toBe(NOW);
  });

  it('archive is one-way: a later row without deletedAt does not restore', () => {
    const archived = member({ deletedAt: NEWER, updatedAt: NEWER });
    const r = applyRosterPut([admin(), archived], [incoming({ updatedAt: '2026-12-07T00:00:00.000Z' })], 'aboudyousef', NOW);
    expect(r.ok && r.users.find((u) => u.username === 'omar')?.deletedAt).toBe(NEWER);
  });

  it('an admin cannot archive the account they are signed in with', () => {
    const r = applyRosterPut([admin(), member({ username: 'aboudyousef', role: 'admin' })], [incoming({ username: 'aboudyousef', role: 'admin', deletedAt: NOW, updatedAt: NOW })], 'aboudyousef', NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
  });

  it('refuses any change that would leave zero active admins', () => {
    const r = applyRosterPut([admin()], [{ username: 'aboudyousef', displayName: 'Aboud', role: 'member', updatedAt: NOW }], 'someone-else', NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(409);
  });

  it('sets a team from a newer row, and keeps the credential', () => {
    const r = applyRosterPut([admin(), member()], [incoming({ team: 'svt' })], 'aboudyousef', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const omar = r.users.find((u) => u.username === 'omar')!;
    expect(omar.team).toBe('svt');
    expect(omar.pw).toBe('scrypt$omar');
  });

  it('moving someone back to SOW REMOVES the key — absent and "sow" are the same statement', () => {
    const svt = member({ team: 'svt' });
    for (const team of ['sow', undefined] as const) {
      const r = applyRosterPut([admin(), svt], [incoming({ team })], 'aboudyousef', NOW);
      expect(r.ok && 'team' in (r.users.find((u) => u.username === 'omar') ?? {})).toBe(false);
    }
  });

  it('a row for ANOTHER user never touches somebody else’s team', () => {
    const r = applyRosterPut([admin(), member({ team: 'lead' })], [{ username: 'aboudyousef', displayName: 'Aboud Y.', role: 'admin', updatedAt: NEWER }], 'aboudyousef', NOW);
    expect(r.ok && r.users.find((u) => u.username === 'omar')?.team).toBe('lead');
  });

  it('promoting a member to admin is allowed', () => {
    const r = applyRosterPut([admin(), member()], [incoming({ role: 'admin' })], 'aboudyousef', NOW);
    expect(r.ok && r.users.find((u) => u.username === 'omar')?.role).toBe('admin');
  });
});

describe('createUser', () => {
  it('creates a member with a scrypt credential and a normalised handle', async () => {
    const r = createUser([admin()], { username: '  Khaled ', displayName: ' Khaled Mattar ', role: 'member', email: 'K@X.COM', pw: 'scrypt$k' }, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value?.username).toBe('khaled');
    expect(r.value?.displayName).toBe('Khaled Mattar');
    expect(r.value?.email).toBe('k@x.com');
    expect(r.value?.pw).toBe('scrypt$k');
  });

  it('stores a non-SOW team, and omits the key for SOW or none', () => {
    const svt = createUser([], { username: 'hamza', displayName: 'Hamza', role: 'member', team: 'svt', pw: 'p' }, NOW);
    expect(svt.ok && svt.value?.team).toBe('svt');
    const sow = createUser([], { username: 'sam', displayName: 'Sam', role: 'member', team: 'sow', pw: 'p' }, NOW);
    expect(sow.ok && 'team' in (sow.value ?? {})).toBe(false);
    const none = createUser([], { username: 'nia', displayName: 'Nia', role: 'member', pw: 'p' }, NOW);
    expect(none.ok && 'team' in (none.value ?? {})).toBe(false);
  });

  it('omits the email key entirely when none is given', () => {
    const r = createUser([], { username: 'a1', displayName: 'A', role: 'member', email: '   ', pw: 'p' }, NOW);
    expect(r.ok && 'email' in (r.value ?? {})).toBe(false);
  });

  it('rejects bad handles and taken handles, including archived ones', () => {
    expect(createUser([], { username: 'has space', displayName: 'x', role: 'member', pw: 'p' }, NOW).ok).toBe(false);
    expect(createUser([], { username: '-leading', displayName: 'x', role: 'member', pw: 'p' }, NOW).ok).toBe(false);
    expect(createUser([], { username: '../etc', displayName: 'x', role: 'member', pw: 'p' }, NOW).ok).toBe(false);
    const taken = createUser([member({ deletedAt: NOW })], { username: 'OMAR', displayName: 'x', role: 'member', pw: 'p' }, NOW);
    expect(taken.ok).toBe(false);
    if (!taken.ok) expect(taken.status).toBe(409);
  });
});

describe('setUserPassword', () => {
  it('replaces the credential, drops any legacy pair, and ends the user’s sessions', () => {
    const legacy = member({ salt: 's', passHash: 'h', pw: undefined as unknown as string });
    delete (legacy as Partial<StoredUser>).pw;
    const r = setUserPassword([admin(), legacy], 'omar', 'scrypt$new', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const omar = r.users.find((u) => u.username === 'omar')!;
    expect(omar.pw).toBe('scrypt$new');
    expect(omar).not.toHaveProperty('salt');
    expect(omar).not.toHaveProperty('passHash');
    expect(omar.sessionsValidAfter).toBe(NOW);
  });

  it('404s for an unknown or archived user', () => {
    expect(setUserPassword([admin()], 'nobody', 'p', NOW).ok).toBe(false);
    const r = setUserPassword([admin(), member({ deletedAt: NOW })], 'omar', 'p', NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(404);
  });
});
