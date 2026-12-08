// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { TeamUser } from '../types';
import {
  activeUsers,
  clearSession,
  extraWorkRoster,
  findUser,
  isLastAdmin,
  loadCachedUsers,
  loadSession,
  looksLikeEmail,
  normalizeEmail,
  mergeUsers,
  reconcileSession,
  saveCachedUsers,
  saveSession,
  toPublicUser,
} from './auth';
import { teamOf } from './teamPerms';

function user(username: string, over: Partial<TeamUser> = {}): TeamUser {
  return {
    username,
    displayName: username,
    role: 'member',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    schemaVersion: 1,
    ...over,
  };
}

describe('user list', () => {
  it('mergeUsers: newer updatedAt wins, unknown users are added', () => {
    const current = [user('a', { displayName: 'Old' })];
    const incoming = [user('a', { displayName: 'New', updatedAt: '2026-10-02T00:00:00.000Z' }), user('b')];
    const merged = mergeUsers(current, incoming);
    expect(merged).toHaveLength(2);
    expect(merged.find((u) => u.username === 'a')?.displayName).toBe('New');
  });

  it('findUser is case-insensitive and skips deleted users', () => {
    const users = [user('aboudyousef'), user('gone', { deletedAt: '2026-10-02T00:00:00.000Z' })];
    expect(findUser(users, '  AboudYousef ')?.username).toBe('aboudyousef');
    expect(findUser(users, 'gone')).toBeUndefined();
    expect(activeUsers(users)).toHaveLength(1);
  });

  it('isLastAdmin: true only for the one remaining admin', () => {
    const users = [user('boss', { role: 'admin' }), user('worker')];
    expect(isLastAdmin(users, 'boss')).toBe(true);
    expect(isLastAdmin(users, 'worker')).toBe(false);
    const twoAdmins = [...users, user('boss2', { role: 'admin' })];
    expect(isLastAdmin(twoAdmins, 'boss')).toBe(false);
    // A deleted second admin does not count as cover.
    const deadCover = [...users, user('boss2', { role: 'admin', deletedAt: '2026-10-02T00:00:00.000Z' })];
    expect(isLastAdmin(deadCover, 'boss')).toBe(true);
  });
});

describe('session + cache storage', () => {
  beforeEach(() => localStorage.clear());

  it('session round-trips and clears', () => {
    expect(loadSession()).toBeNull();
    saveSession({ username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' });
    expect(loadSession()?.displayName).toBe('Aboud Yousef');
    clearSession();
    expect(loadSession()).toBeNull();
  });

  it('garbage in the session key reads as logged-out, not a crash', () => {
    localStorage.setItem('sowpost.session', '{not json');
    expect(loadSession()).toBeNull();
  });

  it('cached users round-trip', () => {
    expect(loadCachedUsers()).toEqual([]);
    saveCachedUsers([user('a')]);
    expect(loadCachedUsers()).toHaveLength(1);
  });
});

// Settings.authors is device-local and shipped with only 3 of the 5 real
// people in it, so Anas and Ya'rob were absent from the Extra Work roster on
// their own devices (2026-10-08). The roster must come from the synced users
// blob instead — these tests pin that.
describe('extraWorkRoster', () => {
  beforeEach(() => localStorage.clear());

  it('lists every account by display name, alphabetically', () => {
    saveCachedUsers([
      // Stored under the pre-2026-10-17 spelling on purpose: a cached roster
      // can still hold it, and the roster is expected to normalise rather
      // than pass it through. Was asserted as "Ya'rob Alnabelsi" until
      // 2026-11-05, when that turned out to be how he saw himself twice.
      user('yalnabelsi', { displayName: "Ya'rob Alnabelsi" }),
      user('aboudyousef', { displayName: 'Aboud Yousef', role: 'admin' }),
      user('ayaghmour', { displayName: 'Anas Yaghmour' }),
    ]);
    expect(extraWorkRoster()).toEqual(['Aboud Yousef', 'Anas Yaghmour', 'Yarob Alnabelsi']);
  });

  it('excludes deleted users', () => {
    saveCachedUsers([
      user('a', { displayName: 'Active One' }),
      user('b', { displayName: 'Gone', deletedAt: '2026-10-08T00:00:00.000Z' }),
    ]);
    expect(extraWorkRoster()).toEqual(['Active One']);
  });

  it('always includes the signed-in user, even if the cache missed them', () => {
    saveCachedUsers([user('a', { displayName: 'Active One' })]);
    expect(extraWorkRoster('Anas Yaghmour')).toEqual(['Active One', 'Anas Yaghmour']);
  });

  it('never duplicates the signed-in user', () => {
    saveCachedUsers([user('ayaghmour', { displayName: 'Anas Yaghmour' })]);
    expect(extraWorkRoster('Anas Yaghmour')).toEqual(['Anas Yaghmour']);
  });

  it('falls back to the given roster when no users are cached (offline/first run)', () => {
    expect(extraWorkRoster('', ['Aboud Yousef', 'Omar Rajab'])).toEqual(['Aboud Yousef', 'Omar Rajab']);
  });

  it('prefers the users blob over the fallback once it exists', () => {
    saveCachedUsers([user('ayaghmour', { displayName: 'Anas Yaghmour' })]);
    expect(extraWorkRoster('', ['Aboud Yousef'])).toEqual(['Anas Yaghmour']);
  });

  it('ignores blank display names and trims', () => {
    saveCachedUsers([
      user('a', { displayName: '  Padded Name  ' }),
      user('b', { displayName: '   ' }),
    ]);
    expect(extraWorkRoster()).toEqual(['Padded Name']);
  });
});

// Yarob reported seeing his own name twice, and only he saw it (2026-11-05).
//
// The session is written ONCE at login (main.tsx) and never refreshed, and
// sessions do not expire. He last signed in before the 2026-10-17 rename, so
// his browser still held displayName "Ya'rob Alnabelsi" while the shared users
// blob — checked against the live backup — correctly held "Yarob Alnabelsi".
// extraWorkRoster dedupes with a Set, which only collapses EXACT strings, so
// both spellings survived into every people picker on his screen.
//
// Worse than cosmetic: `me` is the actor stamped on everything he writes, and
// it is matched exactly when filtering by coordinator or asking the activity
// log "what did I touch yesterday".
describe('a stale session cannot resurrect a renamed person', () => {
  beforeEach(() => localStorage.clear());

  const roster: TeamUser[] = [
    user('aboudyousef', { displayName: 'Aboud Yousef' }),
    user('yalnabelsi', { displayName: 'Yarob Alnabelsi' }),
  ];

  it('loadSession normalises a legacy display name', () => {
    localStorage.setItem(
      'sowpost.session',
      JSON.stringify({ username: 'yalnabelsi', displayName: "Ya'rob Alnabelsi", role: 'member' }),
    );
    expect(loadSession()?.displayName).toBe('Yarob Alnabelsi');
  });

  it('the roster shows one Yarob, not two, even from a legacy session name', () => {
    saveCachedUsers(roster);
    const names = extraWorkRoster("Ya'rob Alnabelsi");
    expect(names.filter((n) => n.toLowerCase().includes('nabelsi'))).toEqual(['Yarob Alnabelsi']);
  });

  it('a legacy name inside the cached user list is collapsed too', () => {
    saveCachedUsers([user('yalnabelsi', { displayName: "Ya'rob Alnabelsi" })]);
    expect(extraWorkRoster('Yarob Alnabelsi')).toEqual(['Yarob Alnabelsi']);
  });

  it('the curly-apostrophe spelling collapses as well', () => {
    saveCachedUsers(roster);
    expect(extraWorkRoster('Ya’rob Alnabelsi')).toEqual(['Aboud Yousef', 'Yarob Alnabelsi']);
  });

  // The general fix: the users blob is authoritative, so ANY rename reaches a
  // signed-in browser on the next roster pull — not just the one in the
  // legacy map.
  describe('reconcileSession', () => {
    it('adopts the display name the team list holds', () => {
      const stale = { username: 'yalnabelsi', displayName: 'Old Spelling', role: 'member' as const };
      expect(reconcileSession(stale, roster)?.displayName).toBe('Yarob Alnabelsi');
    });

    it('adopts a role change too — a demotion must not need a re-login', () => {
      const stale = { username: 'yalnabelsi', displayName: 'Yarob Alnabelsi', role: 'admin' as const };
      expect(reconcileSession(stale, roster)?.role).toBe('member');
    });

    it('returns the SAME object when nothing changed, so React does not churn', () => {
      const good = { username: 'yalnabelsi', displayName: 'Yarob Alnabelsi', role: 'member' as const };
      expect(reconcileSession(good, roster)).toBe(good);
    });

    it('leaves the session alone when the roster has not arrived', () => {
      const s = { username: 'yalnabelsi', displayName: 'Yarob Alnabelsi', role: 'member' as const };
      expect(reconcileSession(s, [])).toBe(s);
    });

    it('does NOT sign out a user the roster no longer lists', () => {
      // Deleting someone is an admin action with its own consequences; having
      // a stale cache must never be the thing that logs a person out.
      const s = { username: 'ghost', displayName: 'Ghost', role: 'member' as const };
      expect(reconcileSession(s, roster)).toBe(s);
    });

    it('ignores a deleted record rather than adopting its name', () => {
      const dead = [user('yalnabelsi', { displayName: 'Deleted Name', deletedAt: '2026-11-01T00:00:00.000Z' })];
      const s = { username: 'yalnabelsi', displayName: 'Yarob Alnabelsi', role: 'member' as const };
      expect(reconcileSession(s, dead)).toBe(s);
    });

    it('no session is nothing to reconcile', () => {
      expect(reconcileSession(null, roster)).toBeNull();
    });
  });
});

describe('the normalised session is written back, not just re-derived', () => {
  beforeEach(() => localStorage.clear());

  it('persists the corrected name so the legacy entry can be retired', () => {
    localStorage.setItem(
      'sowpost.session',
      JSON.stringify({ username: 'yalnabelsi', displayName: "Ya'rob Alnabelsi", role: 'member' }),
    );
    loadSession();
    const stored = JSON.parse(localStorage.getItem('sowpost.session') as string);
    expect(stored.displayName).toBe('Yarob Alnabelsi');
    expect(stored.username).toBe('yalnabelsi');
    expect(stored.role).toBe('member');
  });

  it('does not touch storage when there was nothing to normalise', () => {
    const good = JSON.stringify({ username: 'orajab', displayName: 'Omar Rajab', role: 'member' });
    localStorage.setItem('sowpost.session', good);
    loadSession();
    expect(localStorage.getItem('sowpost.session')).toBe(good);
  });
});


// ---- Account email (Aboud 2026-11-15 — contact info only) -------------------

// ---- Credentials never live in the browser (server-verified login) ----------

describe('no credential material in the browser', () => {
  beforeEach(() => localStorage.clear());

  it('saveCachedUsers strips every password-related field before it is written', () => {
    const leaky = {
      ...user('omar', { displayName: 'Omar Rajab' }),
      salt: 'old-salt',
      passHash: 'old-hash',
      pw: 'scrypt$N=16384,r=8,p=1$aa$bb',
      sessionsValidAfter: '2026-12-01T00:00:00.000Z',
    } as TeamUser;
    saveCachedUsers([leaky]);
    const raw = localStorage.getItem('sowpost.users') ?? '';
    expect(raw).not.toContain('old-salt');
    expect(raw).not.toContain('old-hash');
    expect(raw).not.toContain('scrypt$');
    expect(raw).not.toContain('sessionsValidAfter');
    expect(JSON.parse(raw)[0].displayName).toBe('Omar Rajab');
  });

  it('a cache written by the previous build is cleaned on the first read', () => {
    localStorage.setItem(
      'sowpost.users',
      JSON.stringify([{ ...user('omar'), salt: 'old-salt', passHash: 'old-hash' }]),
    );
    const [u] = loadCachedUsers();
    expect(u.username).toBe('omar');
    expect(JSON.stringify(u)).not.toContain('old-hash');
    expect(JSON.stringify(u)).not.toContain('old-salt');
  });

  it('toPublicUser keeps the contact fields and the archive marker, and nothing else', () => {
    const out = toPublicUser({ ...user('khaled', { email: 'k@x.co', deletedAt: '2026-11-01T00:00:00.000Z' }), pw: 'x' } as TeamUser);
    expect(out.email).toBe('k@x.co');
    expect(out.deletedAt).toBe('2026-11-01T00:00:00.000Z');
    expect(out).not.toHaveProperty('pw');
  });
});

describe('account email', () => {
  it('normalizeEmail trims, lowercases, and drops empties', () => {
    expect(normalizeEmail(' A@B.co ')).toBe('a@b.co');
    expect(normalizeEmail('')).toBeUndefined();
    expect(normalizeEmail(undefined)).toBeUndefined();
  });

  it('looksLikeEmail is a light sanity check, not an RFC parser', () => {
    expect(looksLikeEmail('kmattar@dynamicecohome.com')).toBe(true);
    expect(looksLikeEmail('not-an-email')).toBe(false);
    expect(looksLikeEmail('a@b')).toBe(false);
  });
});

// ---- Team on the account (Aboud 2026-12-07 — the SVT collab) ---------------

describe('account team', () => {
  // Accounts are created on the server now (lib/users.createUser has the
  // matching tests); what the browser owns is keeping the team through its
  // cache and its roster pushes.
  it('toPublicUser omits the team when there is none — absent IS sow', () => {
    // The six accounts that predate teams have no key, so writing 'sow' would
    // give the roster two spellings of the same thing.
    const plain = toPublicUser(user('a1'));
    expect('team' in plain).toBe(false);
    expect(teamOf(plain)).toBe('sow');
    expect('team' in toPublicUser(user('omar', { team: 'sow' }))).toBe(false);
  });

  it('toPublicUser keeps an explicit non-SOW team — it is not credential material', () => {
    expect(toPublicUser(user('sara', { team: 'svt' })).team).toBe('svt');
  });

  it('the offline roster cache round-trips the team (SVT gating survives a reload offline)', () => {
    saveCachedUsers([user('sara', { team: 'svt' }), user('lina', { team: 'designer' }), user('omar')]);
    const cached = loadCachedUsers();
    expect(cached.map((u) => teamOf(u))).toEqual(['svt', 'designer', 'sow']);
  });

  describe('reconcileSession carries the team, like a rename or a role change', () => {
    const svtRecord = [user('sara', { displayName: 'Sara Al Najjar', team: 'svt' })];

    it('a session stored before teams existed picks the team up on the next poll', () => {
      const old = { username: 'sara', displayName: 'Sara Al Najjar', role: 'member' as const };
      expect(reconcileSession(old, svtRecord)?.team).toBe('svt');
    });

    it('moving someone back to SOW REMOVES the key rather than storing "sow"', () => {
      const svt = { username: 'sara', displayName: 'Sara Al Najjar', role: 'member' as const, team: 'svt' as const };
      const back = reconcileSession(svt, [user('sara', { displayName: 'Sara Al Najjar' })]);
      expect(back).not.toBe(svt);
      expect('team' in back!).toBe(false);
    });

    it('an absent key on both sides is NOT a change — no re-render every poll', () => {
      const s = { username: 'sara', displayName: 'Sara Al Najjar', role: 'member' as const };
      expect(reconcileSession(s, [user('sara', { displayName: 'Sara Al Najjar' })])).toBe(s);
    });

    it('the same team on both sides is not a change either', () => {
      const s = { username: 'sara', displayName: 'Sara Al Najjar', role: 'member' as const, team: 'svt' as const };
      expect(reconcileSession(s, svtRecord)).toBe(s);
    });
  });
});
