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
  randomSalt,
  safeChanges,
  type TeamUserLike,
} from './botUsers';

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

describe('hashPassword — must stay byte-identical to the browser (src/lib/auth.ts)', () => {
  // Pinned digest. If this fails, the server is minting passwords the login
  // screen cannot verify — i.e. locking people out — so it must fail loudly.
  it('matches SHA-256(salt:password) hex for a known pair', async () => {
    // Value computed INDEPENDENTLY with node's crypto, not copied from this
    // module's own output — otherwise the test only proves it agrees with
    // itself: `sha256("abc123:hunter2")`.
    expect(await hashPassword('hunter2', 'abc123')).toBe(
      '3be51c0169d14d4e33f1f70bc98999018228841e29b9afe9142ee60b2ec74f60',
    );
  });

  it('is salt-sensitive — the same password under two salts differs', async () => {
    expect(await hashPassword('hunter2', 'a')).not.toBe(await hashPassword('hunter2', 'b'));
  });

  it('randomSalt is 32 hex chars and does not repeat', () => {
    const a = randomSalt();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(randomSalt());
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
