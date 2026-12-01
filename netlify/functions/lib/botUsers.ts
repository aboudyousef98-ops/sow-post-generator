// Admin-only user management on the bot lane (Aboud, 2026-12-01).
//
// WHY THIS CAN LIVE ON THE BOT LANE AT ALL: the bearer lane is the one place
// in this app with a real server-side identity — `authenticate()` resolves the
// token to a LIVE user and role on every request (lib/botAuth), so "admin
// only" here is a genuine 403, not a browser-side courtesy like the rest of
// the app's role checks.
//
// ⚠ TWO LIMITS OF THE SPEC, STATED RATHER THAN PAPERED OVER:
//
// 1. "The user must change it at first sign-in" cannot be ENFORCED. Sign-in is
//    verified in the browser against the publicly-fetched roster
//    (src/lib/auth.ts: "this is identity, not hard security"); no server
//    endpoint ever checks a password. `mustChangePassword` below is therefore
//    a flag the login screen honours — good UX, zero enforcement. Anyone
//    ignoring the client keeps using the temp password. The real fix is
//    server-verified sessions (_PLAN_bot_api_and_team_scale.md §2F).
//
// 2. "Never return password hashes" is honoured here — `publicUser()` cannot
//    emit salt or passHash, and a test pins that. But GET /api/<token>/users
//    still serves every salt+hash to the browser by design, because that is
//    how login works. Omitting them on this route is correct and also not a
//    secret kept: the hash is SHA-256(salt:password) with no stretching, so
//    treat any leaked roster as crackable.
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
  salt: string;
  passHash: string;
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
 * The same hash the browser verifies against: SHA-256 of `salt:password`,
 * hex. Duplicated here rather than imported because `src/` is the browser
 * bundle and functions must not reach into it — if one changes, the other
 * must, and `botUsers.test.ts` pins the exact digest of a known pair so a
 * silent drift fails the suite instead of locking everyone out.
 */
export async function hashPassword(password: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomSalt(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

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
