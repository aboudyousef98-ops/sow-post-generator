// Admin-only user management on the bot lane (Aboud, 2026-12-01).
//
// WHY THIS CAN LIVE ON THE BOT LANE AT ALL: the bearer lane is the one place
// in this app with a real server-side identity — `authenticate()` resolves the
// token to a LIVE user and role on every request (lib/botAuth), so "admin
// only" here is a genuine 403, not a browser-side courtesy like the rest of
// the app's role checks.
//
// STATUS (2026-12-09): these are helpers only — no route in bot.mts calls them
// yet. Two notes for whoever wires them up, both changed by the server-verified
// login (_PLAN_server_login.md):
//
// 1. Sign-in is now verified on the SERVER (login.mts), and members cannot
//    change their own password in-app — only an admin reset (Aboud's decision,
//    plan §8.3). `mustChangePassword` below therefore has no screen to honour
//    it; treat it as advisory until that decision is revisited.
//
// 2. "Never return password hashes" holds on BOTH lanes now: `publicUser()`
//    here cannot emit a credential, and GET /api/<token>/users strips
//    pw/salt/passHash too (lib/users.publicUser). Passwords are hashed with
//    scrypt (lib/password.ts); the legacy SHA-256(salt:password) pair is only
//    ever READ, so that existing logins keep working until they upgrade.
//
// Keyed by USERNAME: the roster has no separate id field, so `:id` in these
// routes is the username. "Deactivate, never delete" maps onto the existing
// reversible `deletedAt` tombstone rather than a new `active` column, so a
// deactivated user behaves exactly like one removed in the Users screen.

export interface TeamUserLike {
  username: string;
  displayName: string;
  email?: string;
  role: 'admin' | 'member';
  /** scrypt string — new and upgraded accounts (lib/password.ts). */
  pw?: string;
  /** Legacy browser-era pair. Read-only history: never written by new code. */
  salt?: string;
  passHash?: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string;
  /** Advisory only — see limit 1 in the header. */
  mustChangePassword?: boolean;
  schemaVersion?: number;
}

/** What the bot is allowed to see. Never salt, never passHash, never tokens. */
export interface PublicUser {
  id: string;
  name: string;
  email: string | null;
  role: 'admin' | 'member';
  active: boolean;
}

export function publicUser(u: TeamUserLike): PublicUser {
  return {
    id: u.username,
    name: u.displayName,
    email: u.email ?? null,
    role: u.role,
    active: !u.deletedAt,
  };
}

export function listForBot(users: TeamUserLike[]): PublicUser[] {
  return users.map(publicUser).sort((a, b) => a.id.localeCompare(b.id));
}

/** Trimmed + lowercased, or undefined — same rule as src/lib/auth.ts. */
export function normalizeEmail(raw: string | undefined | null): string | undefined {
  const clean = (raw ?? '').trim().toLowerCase();
  return clean || undefined;
}

export function emailTaken(users: TeamUserLike[], email: string | undefined, exceptUsername?: string): boolean {
  if (!email) return false;
  return users.some((u) => !u.deletedAt && u.username !== exceptUsername && normalizeEmail(u.email) === email);
}

/**
 * Password hashing for any account this lane creates or resets — scrypt, the
 * ONE server hasher (lib/password.ts), returning the `scrypt$…` string that is
 * stored as `pw`.
 *
 * This module used to carry its own copy of the browser-era fast hash,
 * SHA-256(`salt:password`), plus a `randomSalt()` for it (retired 2026-12-09).
 * Nothing may mint that format any more: the browser no longer verifies
 * passwords, and the server only still READS the legacy pair so existing
 * logins keep working until each is upgraded on its next sign-in
 * (password.verifyPasswordFields / login.mts). Re-exported rather than
 * re-implemented so there is no second hasher to drift.
 */
export { hashPassword } from './password';

/**
 * A temporary password that a human has to retype off a Slack message, so
 * the ambiguous glyphs are gone (no O/0, l/1/I). 20 chars from a 58-symbol
 * alphabet ≈ 117 bits — far past anything that matters here, and the limiting
 * factor is the unstretched hash, not the entropy.
 */
const TEMP_ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateTempPassword(length = 20): string {
  const out: string[] = [];
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  for (let i = 0; i < length; i++) out.push(TEMP_ALPHABET[buf[i] % TEMP_ALPHABET.length]);
  return out.join('');
}

export type GuardFailure = { status: 403 | 404; error: string };

/** Is the CALLER allowed to administer users at all? (spec point 5) */
export function guardCaller(who: { role: 'admin' | 'member' }): GuardFailure | null {
  if (who.role !== 'admin') return { status: 403, error: 'admin role required' };
  return null;
}

/**
 * Is the caller allowed to touch THIS account? Three refusals, all 403:
 *  - its own account (no self-service role or state changes)
 *  - any admin's account (the bot never administers an admin)
 *  - a missing account is a 404, checked here so every route answers alike
 *
 * Note the ordering: self is checked before admin so sow_bot — itself an
 * admin — gets the accurate "cannot change your own account" rather than the
 * misleading "cannot modify an admin".
 */
export function guardTarget(
  who: { username: string; role: 'admin' | 'member' },
  target: TeamUserLike | undefined,
): GuardFailure | null {
  if (!target) return { status: 404, error: 'no such user' };
  if (target.username === who.username) return { status: 403, error: 'cannot change your own account' };
  if (target.role === 'admin') return { status: 403, error: 'cannot modify an admin account' };
  return null;
}

/** The bot may never mint or promote an admin (spec point 5). */
export function guardRole(role: unknown): GuardFailure | null {
  if (role === 'member') return null;
  if (role === 'admin') return { status: 403, error: 'the bot cannot create or promote an admin' };
  return { status: 403, error: 'role must be "member"' };
}

/** A username derived from a display name, unique against the roster. */
export function deriveUsername(name: string, users: TeamUserLike[]): string {
  const parts = name.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const base =
    (parts.length > 1 ? parts[0][0] + parts.slice(1).join('') : parts[0] ?? 'user').replace(/[^a-z0-9_]/g, '') ||
    'user';
  const taken = new Set(users.map((u) => u.username));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}${Date.now()}`;
}

/**
 * The /changes entry for a user action (spec point 6). `projectId` is
 * deliberately EMPTY: these are not project events, and an empty id matches
 * no project name-map, so a user change cannot leak into a project's activity
 * modal or the notification bell. `changes` carries only what changed —
 * never a password, a hash, or a salt, which `botUsers.test.ts` pins.
 */
export interface UserActivity {
  id: string;
  projectId: '';
  actor: string;
  action: 'user-create' | 'user-update' | 'user-reset-password';
  changes: Record<string, { old: string; new: string }>;
  batchId?: string;
  source: 'api';
  at: string;
}

const FORBIDDEN_LOG_KEYS = /pass|salt|hash|secret|token/i;

/** Belt and braces: strip anything password-shaped before it reaches /changes. */
export function safeChanges(changes: Record<string, { old: string; new: string }>): Record<string, { old: string; new: string }> {
  const out: Record<string, { old: string; new: string }> = {};
  for (const [k, v] of Object.entries(changes)) {
    if (FORBIDDEN_LOG_KEYS.test(k)) continue;
    out[k] = v;
  }
  return out;
}
