// Session-gated access control — PLAN_server_login.md §3.4.
//
// guardRequest (guard.ts) answers "did this come from our site with the path
// token". Both are public — the token ships in the JS bundle — so it cannot tell
// a teammate from a stranger. guardSession adds the missing half: a valid signed
// session cookie whose user still exists, is not archived, and (optionally) is an
// admin. The Origin allow-list stays, as CSRF defence on top of SameSite=Lax.
//
// PHASE A: nothing calls this yet except `me.mts`. Phase B swaps it in for
// guardRequest on the data endpoints.

import { guardRequest, type GuardConfig } from './guard';
import {
  buildSessionCookie,
  isSecureRequest,
  needsRenewal,
  nowSeconds,
  readCookie,
  sessionSecretOk,
  signSession,
  verifySession,
} from './session';
import { getSowpostStoreStrong } from './store';

/** The slice of a stored user that the guard reads. */
export interface StoredUser {
  username: string;
  displayName?: string;
  role?: string;
  deletedAt?: string;
  /** ISO merge key — the newer record wins. */
  updatedAt: string;
  /** ISO — sessions issued before this are dead (password reset, archive). */
  sessionsValidAfter?: string;
  pw?: string;
  salt?: string;
  passHash?: string;
  [k: string]: unknown;
}

/**
 * MUST MIRROR `TEAMS` in src/types.ts (functions never import from src/).
 * 'sow' is the default meaning of an ABSENT key (src/lib/teamPerms.teamOf), so
 * it is never stored and never sent: there is exactly one way to say "SOW".
 */
export const TEAMS = ['sow', 'svt', 'designer', 'lead'] as const;
export type Team = (typeof TEAMS)[number];

/** A stored/incoming team value → the non-default team, or undefined for SOW / anything unknown. */
export function nonDefaultTeam(raw: unknown): Exclude<Team, 'sow'> | undefined {
  return raw === 'svt' || raw === 'designer' || raw === 'lead' ? raw : undefined;
}

export interface SessionUser {
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  /**
   * Present only for a non-SOW account. The browser gates SVT/Designer/Lead
   * views on it (src/lib/teamPerms), so it has to ride on the session the
   * server hands out — login and `me` are the only places a browser learns
   * who it is.
   */
  team?: Exclude<Team, 'sow'>;
}

export type SessionGuardResult =
  | {
      ok: true;
      user: SessionUser;
      corsOrigin: string;
      /** Present when the session was close to expiry and has been re-issued. */
      renewCookie?: string;
    }
  | { ok: false; status: 401 | 403 | 503; error: string; corsOrigin?: string };

export interface GuardOptions {
  /** 403 unless the (live) role is admin. */
  admin?: boolean;
}

export interface GuardDeps {
  env?: Record<string, string | undefined>;
  /** Injected in tests; defaults to the strong-consistency store. */
  readUsers?: () => Promise<StoredUser[]>;
  now?: number;
}

async function defaultReadUsers(): Promise<StoredUser[]> {
  const store = getSowpostStoreStrong();
  return ((await store.get('users', { type: 'json' })) as StoredUser[] | null) ?? [];
}

export function toSessionUser(u: StoredUser): SessionUser {
  return {
    username: u.username,
    displayName: typeof u.displayName === 'string' && u.displayName ? u.displayName : u.username,
    role: u.role === 'admin' ? 'admin' : 'member',
    ...(nonDefaultTeam(u.team) ? { team: nonDefaultTeam(u.team) } : {}),
  };
}

export function findActiveUser(users: StoredUser[], username: string): StoredUser | undefined {
  const needle = username.trim().toLowerCase();
  return users.find((u) => !u.deletedAt && typeof u.username === 'string' && u.username.toLowerCase() === needle);
}

export async function guardSession(
  cfg: GuardConfig,
  req: Request,
  opts: GuardOptions = {},
  deps: GuardDeps = {},
): Promise<SessionGuardResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? nowSeconds();

  const base = guardRequest(cfg, req);
  if (!base.ok) return { ok: false, status: 403, error: 'forbidden', corsOrigin: base.corsOrigin };
  const corsOrigin = base.corsOrigin as string;

  // Fail CLOSED. A missing signing key must never degrade to "no login required".
  const secret = env.SESSION_SECRET;
  if (!sessionSecretOk(secret)) return { ok: false, status: 503, error: 'login not configured', corsOrigin };

  const payload = verifySession(readCookie(req.headers.get('cookie')), secret, now);
  if (!payload) return { ok: false, status: 401, error: 'not signed in', corsOrigin };

  const users = await (deps.readUsers ?? defaultReadUsers)();
  const stored = findActiveUser(users, payload.u);
  if (!stored) return { ok: false, status: 401, error: 'not signed in', corsOrigin };

  if (stored.sessionsValidAfter) {
    const validAfterS = Math.floor(Date.parse(stored.sessionsValidAfter) / 1000);
    if (Number.isFinite(validAfterS) && payload.iat < validAfterS) {
      return { ok: false, status: 401, error: 'session ended', corsOrigin };
    }
  }

  const user = toSessionUser(stored);
  if (opts.admin && user.role !== 'admin') return { ok: false, status: 403, error: 'admin only', corsOrigin };

  const renewCookie = needsRenewal(payload, now)
    ? buildSessionCookie(signSession(stored.username, secret, now), { secure: isSecureRequest(req) })
    : undefined;
  return { ok: true, user, corsOrigin, renewCookie };
}

/** Append Set-Cookie header(s) to a response built by jsonResponse. */
export function withCookies(res: Response, ...cookies: (string | undefined)[]): Response {
  for (const c of cookies) if (c) res.headers.append('Set-Cookie', c);
  return res;
}
