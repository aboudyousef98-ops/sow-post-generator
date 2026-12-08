import { describe, expect, it } from 'vitest';
import {
  deriveUsername,
  emailTaken,
  generateTempPassword,
  guardCaller,
  guardRole,
  guardTarget,
  hashPassword,
  listForBot,
  normalizeEmail,
  publicUser,
  safeChanges,
  type TeamUserLike,
} from './botUsers';
import { verifyPasswordFields } from './password';

const u = (over: Partial<TeamUserLike> = {}): TeamUserLike => ({
  username: 'orajab',
  displayName: 'Omar Rajab',
  email: 'omar@dynamicecohome.com',
  role: 'member',
  salt: 'abc123',
  passHash: 'deadbeef',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

describe('publicUser — never leaks a credential (spec point 1)', () => {
  it('emits exactly id/name/email/role/active and nothing else', () => {
    expect(Object.keys(publicUser(u())).sort()).toEqual(['active', 'email', 'id', 'name', 'role']);
  });

  it('carries no salt or hash under any key, however nested', () => {
    const json = JSON.stringify(publicUser(u()));
    expect(json).not.toContain('abc123');
    expect(json).not.toContain('deadbeef');
    expect(json.toLowerCase()).not.toContain('salt');
    expect(json.toLowerCase()).not.toContain('hash');
  });

  it('a tombstoned user reads as inactive, not as missing', () => {
    expect(publicUser(u({ deletedAt: '2026-11-30T00:00:00.000Z' })).active).toBe(false);
    expect(publicUser(u()).active).toBe(true);
  });

  it('a user with no email reads as null, not an empty string', () => {
    expect(publicUser(u({ email: undefined })).email).toBeNull();
  });

  it('listForBot sorts by id so the bot sees a stable order', () => {
    const list = listForBot([u({ username: 'zz' }), u({ username: 'aa' }), u({ username: 'mm' })]);
    expect(list.map((x) => x.id)).toEqual(['aa', 'mm', 'zz']);
  });
});

describe('hashPassword — the legacy SHA-256 hasher is retired (2026-12-09)', () => {
  it('mints a scrypt string the login path verifies, never the old fast hash', async () => {
    const stored = await hashPassword('hunter2');
    expect(stored).toMatch(/^scrypt\$N=\d+,r=\d+,p=\d+\$/);
    // The pinned legacy digest of ("hunter2", salt "abc123") must not appear.
    expect(stored).not.toContain('3be51c0169d14d4e33f1f70bc98999018228841e29b9afe9142ee60b2ec74f60');
    expect(await verifyPasswordFields({ pw: stored }, 'hunter2')).toEqual({ ok: true, upgrade: false });
    expect(await verifyPasswordFields({ pw: stored }, 'hunter3')).toEqual({ ok: false });
  });

  it('is salted — the same password hashes differently each time', async () => {
    expect(await hashPassword('hunter2')).not.toBe(await hashPassword('hunter2'));
  });

  it('a legacy salt+passHash record still VERIFIES (read-only) and is flagged for upgrade', async () => {
    const legacy = { salt: 'abc123', passHash: '3be51c0169d14d4e33f1f70bc98999018228841e29b9afe9142ee60b2ec74f60' };
    expect(await verifyPasswordFields(legacy, 'hunter2')).toEqual({ ok: true, upgrade: true });
    expect(await verifyPasswordFields(legacy, 'wrong')).toEqual({ ok: false });
  });
});

describe('generateTempPassword', () => {
  it('is 20 chars by default and avoids glyphs people mistype', () => {
    const p = generateTempPassword();
    expect(p).toHaveLength(20);
    expect(p).not.toMatch(/[0O1lI]/);
  });

  it('does not repeat across calls', () => {
    expect(generateTempPassword()).not.toBe(generateTempPassword());
  });
});

describe('guardCaller — admin only (spec point 5)', () => {
  it('lets an admin through', () => {
    expect(guardCaller({ role: 'admin' })).toBeNull();
  });
  it('403s a member', () => {
    expect(guardCaller({ role: 'member' })).toEqual({ status: 403, error: 'admin role required' });
  });
});

describe('guardTarget — what the bot may never touch (spec point 5)', () => {
  const bot = { username: 'sow_bot', role: 'admin' as const };

  it('404s a user that does not exist', () => {
    expect(guardTarget(bot, undefined)?.status).toBe(404);
  });

  it('refuses the caller’s OWN account, and says so accurately', () => {
    // sow_bot is itself an admin, so the self rule must be checked FIRST or
    // the message would misleadingly read "cannot modify an admin".
    expect(guardTarget(bot, u({ username: 'sow_bot', role: 'admin' }))).toEqual({
      status: 403,
      error: 'cannot change your own account',
    });
  });

  it('refuses any OTHER admin account', () => {
    expect(guardTarget(bot, u({ username: 'aboudyousef', role: 'admin' }))).toEqual({
      status: 403,
      error: 'cannot modify an admin account',
    });
  });

  it('allows an ordinary member', () => {
    expect(guardTarget(bot, u())).toBeNull();
  });

  it('allows an already-deactivated member (so it can be reactivated)', () => {
    expect(guardTarget(bot, u({ deletedAt: '2026-11-30T00:00:00.000Z' }))).toBeNull();
  });
});

describe('guardRole — the bot can never mint or promote an admin', () => {
  it('accepts member', () => {
    expect(guardRole('member')).toBeNull();
  });
  it('403s admin explicitly, with a reason that names the rule', () => {
    expect(guardRole('admin')).toEqual({
      status: 403,
      error: 'the bot cannot create or promote an admin',
    });
  });
  it('403s anything else', () => {
    expect(guardRole('superuser')?.status).toBe(403);
    expect(guardRole(undefined)?.status).toBe(403);
  });
});

describe('emailTaken — 409 condition (spec point 7)', () => {
  const roster = [u({ username: 'orajab', email: 'omar@dynamicecohome.com' })];

  it('matches case-insensitively and ignoring surrounding space', () => {
    expect(emailTaken(roster, normalizeEmail('  Omar@DynamicEcoHome.com '))).toBe(true);
  });

  it('does not match a different address', () => {
    expect(emailTaken(roster, normalizeEmail('khaled@dynamicecohome.com'))).toBe(false);
  });

  it('a blank email is never "taken" — several users have none', () => {
    expect(emailTaken(roster, undefined)).toBe(false);
  });

  it('a DEACTIVATED user does not hold their email hostage', () => {
    const gone = [u({ username: 'orajab', deletedAt: '2026-11-30T00:00:00.000Z' })];
    expect(emailTaken(gone, normalizeEmail('omar@dynamicecohome.com'))).toBe(false);
  });

  it('a user does not collide with themselves on their own update', () => {
    expect(emailTaken(roster, normalizeEmail('omar@dynamicecohome.com'), 'orajab')).toBe(false);
  });
});

describe('deriveUsername', () => {
  it('builds first-initial + surname, like the existing roster', () => {
    expect(deriveUsername('Khaled Mattar', [])).toBe('kmattar');
  });
  it('suffixes a number rather than colliding', () => {
    expect(deriveUsername('Khaled Mattar', [u({ username: 'kmattar' })])).toBe('kmattar2');
  });
  it('strips anything not a-z0-9_', () => {
    expect(deriveUsername("Sa'id O'Brien-Smith", [])).toBe('sobriensmith');
  });
  it('survives a single-word name', () => {
    expect(deriveUsername('Ikhlas', [])).toBe('ikhlas');
  });
});

describe('safeChanges — no password ever reaches /changes (spec point 6)', () => {
  it('drops every password-shaped key', () => {
    const out = safeChanges({
      role: { old: 'member', new: 'member' },
      passHash: { old: 'a', new: 'b' },
      salt: { old: 'a', new: 'b' },
      tempPassword: { old: '', new: 'hunter2' },
      apiToken: { old: '', new: 'sow_live_x' },
      secretNote: { old: '', new: 'x' },
      active: { old: 'true', new: 'false' },
    });
    expect(Object.keys(out).sort()).toEqual(['active', 'role']);
  });

  it('leaves ordinary fields untouched', () => {
    const changes = { name: { old: 'A', new: 'B' } };
    expect(safeChanges(changes)).toEqual(changes);
  });
});
