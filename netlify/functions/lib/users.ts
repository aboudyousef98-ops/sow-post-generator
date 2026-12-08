// Server-side rules for the shared team roster (PLAN_server_login.md §3.2, §3.3).
//
// The browser never sends or receives password material any more. The stored
// record carries one of two credentials:
//   pw                  scrypt string (new + upgraded accounts)
//   salt + passHash     legacy browser sha256 pair (accepted once, see password.ts)
// Every write path here keeps the stored credential and only changes the metadata
// the browser is allowed to edit: display name, email, role, team, archive.
//
// Pure functions. The caller hashes passwords and handles storage / CAS.

import { type StoredUser, nonDefaultTeam } from './sessionGuard';

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
export const MIN_PASSWORD_LENGTH = 4;

/** Fields that never leave the server. */
const SECRET_KEYS = ['pw', 'salt', 'passHash', 'sessionsValidAfter'] as const;

/** A user as the browser may see it: no hashes, no session-invalidation marker. */
export function publicUser(u: StoredUser): Record<string, unknown> {
  const out: Record<string, unknown> = { ...u };
  for (const k of SECRET_KEYS) delete out[k];
  return out;
}

export const SEED_ADMIN_USERNAME = 'aboudyousef';
/** Below this a seed password is refused — an empty store must not be opened with "1234". */
export const SEED_ADMIN_MIN_PASSWORD = 12;

/**
 * The first account on a fresh, EMPTY store. There is no built-in password any
 * more: the caller passes a scrypt string it hashed from the SEED_ADMIN_PASSWORD
 * env var, and when that var is unset nothing is seeded at all (login.mts).
 * The hash that used to be hard-coded here is still in git history, so the
 * account it belonged to must have its password rotated in production
 * (_RELEASE_server_login.md §8).
 */
export function seedAdmin(pw: string, now: string): StoredUser {
  return {
    username: SEED_ADMIN_USERNAME,
    displayName: 'Aboud Yousef',
    role: 'admin',
    pw,
    createdAt: now,
    updatedAt: now,
    schemaVersion: 1,
  };
}

export function activeAdminCount(users: StoredUser[]): number {
  return users.filter((u) => !u.deletedAt && u.role === 'admin').length;
}

export type UserResult<T = StoredUser[]> =
  | { ok: true; users: StoredUser[]; value?: T }
  | { ok: false; status: 400 | 404 | 409; error: string };

/** One incoming roster row, already shape-checked by zod in the function. */
export interface IncomingUser {
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  email?: string;
  /** Absent or 'sow' both mean SOW; anything else must be a known team (zod checks it). */
  team?: string;
  deletedAt?: string;
  updatedAt: string;
}

/**
 * Merge a metadata-only roster push. Credentials are never taken from the
 * incoming row. A row is applied only if it is newer than the stored one (same
 * contract as before). Archiving is one-way and ends every session of that user.
 */
export function applyRosterPut(
  stored: StoredUser[],
  incoming: IncomingUser[],
  actor: string,
  now: string,
): UserResult {
  const byName = new Map(stored.map((u) => [u.username, u] as const));
  for (const inc of incoming) {
    const cur = byName.get(inc.username);
    if (!cur) return { ok: false, status: 400, error: `unknown user "${inc.username}" — create accounts with the create action` };
    if (!(inc.updatedAt > cur.updatedAt)) continue; // stale or unchanged

    const archivingNow = !!inc.deletedAt && !cur.deletedAt;
    if (archivingNow && inc.username === actor) {
      return { ok: false, status: 400, error: 'you cannot archive the account you are signed in with' };
    }

    const next: StoredUser = {
      ...cur,
      displayName: inc.displayName.trim(),
      role: inc.role,
      updatedAt: inc.updatedAt,
    };
    const email = inc.email?.trim().toLowerCase();
    if (email) next.email = email;
    else delete next.email;
    // Team (SVT / Designer / Lead) — admin-editable metadata, like role. SOW is
    // stored as an ABSENT key, never 'sow': the same single-spelling rule the
    // browser has always followed (src/lib/auth.makeUser).
    const team = nonDefaultTeam(inc.team);
    if (team) next.team = team;
    else delete next.team;

    if (cur.deletedAt) next.deletedAt = cur.deletedAt; // one-way
    else if (archivingNow) {
      next.deletedAt = inc.deletedAt;
      next.sessionsValidAfter = now;
    }
    byName.set(inc.username, next);
  }

  const users = [...byName.values()];
  if (activeAdminCount(users) === 0) {
    return { ok: false, status: 409, error: 'at least one active admin must remain' };
  }
  return { ok: true, users };
}

export interface NewUserInput {
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  email?: string;
  team?: string;
  /** scrypt string from password.hashPassword — never the plain password */
  pw: string;
}

export function createUser(stored: StoredUser[], input: NewUserInput, now: string): UserResult<StoredUser> {
  const username = input.username.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    return { ok: false, status: 400, error: 'username: lowercase letters, digits, dot, dash or underscore (max 32)' };
  }
  if (stored.some((u) => u.username === username)) {
    return { ok: false, status: 409, error: 'that username is already taken' };
  }
  const email = input.email?.trim().toLowerCase();
  const user: StoredUser = {
    username,
    displayName: input.displayName.trim(),
    ...(email ? { email } : {}),
    ...(nonDefaultTeam(input.team) ? { team: nonDefaultTeam(input.team) } : {}),
    role: input.role,
    pw: input.pw,
    createdAt: now,
    updatedAt: now,
    schemaVersion: 1,
  };
  return { ok: true, users: [...stored, user], value: user };
}

/** Admin reset. Replaces the credential and ends every session the user holds. */
export function setUserPassword(stored: StoredUser[], username: string, pw: string, now: string): UserResult<StoredUser> {
  const idx = stored.findIndex((u) => u.username === username && !u.deletedAt);
  if (idx === -1) return { ok: false, status: 404, error: 'no such active user' };
  const { salt: _salt, passHash: _passHash, ...rest } = stored[idx];
  void _salt;
  void _passHash;
  const updated: StoredUser = { ...rest, pw, updatedAt: now, sessionsValidAfter: now };
  const users = stored.map((u, i) => (i === idx ? updated : u));
  return { ok: true, users, value: updated };
}
