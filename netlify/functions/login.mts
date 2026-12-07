// POST /api/<token>/login — PLAN_server_login.md §3.3.
//
// Verifies a username + password ON THE SERVER and answers with a signed,
// HttpOnly session cookie. NOT session-gated (it is how you get a session); it
// keeps the Origin + path-token check and adds a per-username failure throttle.
//
// A successful login against a user that still has the legacy salt/passHash ADDS a
// scrypt `pw` to that record and KEEPS the legacy pair, so rolling back to the
// previous (browser-hashing) build never locks anyone out. Once `pw` exists it is
// the only credential this build checks. A later release removes the legacy pair.

import { z } from 'zod';
import { guardRequest, jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { type Attempts, clearFailures, isLocked, normaliseKey, prune, recordFailure } from './lib/loginThrottle';
import { MAX_PASSWORD_LENGTH, burnDummyVerification, hashPassword, verifyPasswordFields } from './lib/password';
import { buildSessionCookie, isSecureRequest, sessionSecretOk, signSession } from './lib/session';
import { type StoredUser, findActiveUser, toSessionUser, withCookies } from './lib/sessionGuard';
import { seedAdmin } from './lib/users';
import { getSowpostStoreStrong } from './lib/store';

const BodySchema = z
  .object({ username: z.string().min(1).max(64), password: z.string().min(1).max(MAX_PASSWORD_LENGTH) })
  .strict();

type Store = ReturnType<typeof getSowpostStoreStrong>;

const WRONG = 'Wrong username or password.';

async function readAttempts(store: Store): Promise<Attempts> {
  try {
    return ((await store.get('loginattempts', { type: 'json' })) as Attempts | null) ?? {};
  } catch {
    return {}; // the throttle must never be the reason a real login fails
  }
}

/** Best-effort, no compare-and-swap: a lost update only weakens the throttle slightly. */
async function writeAttempts(store: Store, attempts: Attempts): Promise<void> {
  try {
    await store.setJSON('loginattempts', attempts);
  } catch {
    /* see readAttempts */
  }
}

/**
 * Give a legacy user a scrypt `pw` (legacy salt+passHash are kept — see below), compare-and-swap.
 * Failure here is logged and swallowed — the login itself already succeeded.
 */
async function upgradeCredential(store: Store, username: string, password: string): Promise<void> {
  const pw = await hashPassword(password);
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('users', { type: 'json' })) as
      | { data: StoredUser[] | null; etag?: string }
      | null;
    const list = existing?.data ?? [];
    const current = findActiveUser(list, username);
    if (!current || current.pw) return; // gone, or somebody already upgraded it
    // ADD `pw`, KEEP the legacy salt/passHash. Removing them here would make a
    // rollback to the previous (browser-hashing) build lock out everyone who had
    // signed in since the deploy — PLAN §5: "do not delete salt/passHash in the
    // same deploy". `pw` wins whenever it exists (password.ts), so the legacy pair
    // is inert for this build. A LATER release drops it, once rollback is moot.
    const upgraded: StoredUser = { ...current, pw, updatedAt: new Date().toISOString() };
    const next = list.map((u) => (u.username === current.username ? upgraded : u));
    const cond = existing?.etag ? { onlyIfMatch: existing.etag } : {};
    const res = await store.setJSON('users', next, cond);
    if (res.modified) return;
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), endpoint: 'login', op: 'upgrade-failed', username }));
}

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = guardRequest(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status ?? 403, { error: 'forbidden' }, guard.corsOrigin);
  const cors = guard.corsOrigin;

  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);

  const secret = process.env.SESSION_SECRET;
  if (!sessionSecretOk(secret)) return jsonResponse(503, { error: 'login not configured' }, cors);

  const raw = await readJsonBody(req);
  if (raw === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
  const { username, password } = parsed.data;

  const store = getSowpostStoreStrong();
  const key = normaliseKey(username);
  const now = Date.now();

  let attempts = prune(await readAttempts(store), now);
  const lock = isLocked(attempts, key, now);
  if (lock.locked) {
    const res = jsonResponse(429, { error: 'Too many attempts. Try again later.', retryAfterSeconds: lock.retryAfterS }, cors);
    res.headers.set('Retry-After', String(lock.retryAfterS));
    return res;
  }

  let users = ((await store.get('users', { type: 'json' })) as StoredUser[] | null) ?? [];
  if (users.length === 0) {
    // Fresh deployment: create the first admin. onlyIfNew, so two first logins cannot race.
    users = [seedAdmin()];
    try {
      await store.setJSON('users', users, { onlyIfNew: true });
    } catch {
      users = ((await store.get('users', { type: 'json' })) as StoredUser[] | null) ?? users;
    }
  }
  const user = findActiveUser(users, username);

  let verified: Awaited<ReturnType<typeof verifyPasswordFields>> = { ok: false };
  if (user) verified = await verifyPasswordFields(user, password);
  else await burnDummyVerification(password); // same cost whether or not the name exists

  if (!user || !verified.ok) {
    attempts = recordFailure(attempts, key, now);
    await writeAttempts(store, attempts);
    console.log(JSON.stringify({ at: new Date(now).toISOString(), endpoint: 'login', ok: false }));
    return jsonResponse(401, { error: WRONG }, cors);
  }

  if (verified.upgrade) {
    try {
      await upgradeCredential(store, user.username, password);
    } catch (e) {
      console.log(JSON.stringify({ at: new Date().toISOString(), endpoint: 'login', op: 'upgrade-error', message: String(e) }));
    }
  }
  if (attempts[key]) await writeAttempts(store, clearFailures(attempts, key));

  const token = signSession(user.username, secret);
  console.log(JSON.stringify({ at: new Date(now).toISOString(), endpoint: 'login', ok: true, username: user.username, upgraded: verified.upgrade }));
  return withCookies(
    jsonResponse(200, { session: toSessionUser(user) }, cors),
    buildSessionCookie(token, { secure: isSecureRequest(req) }),
  );
};
