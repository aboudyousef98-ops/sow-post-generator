// Server-side password hashing — PLAN_server_login.md §3.2.
//
// New accounts and upgraded accounts store `pw`:
//     scrypt$N=16384,r=8,p=1$<salt-b64url>$<hash-b64url>
// Accounts created before 2026-12-06 still carry the browser-era pair
//     salt + passHash   (hex sha256(`${salt}:${password}`), see src/lib/auth.ts)
// which verifyPasswordFields still accepts — ONCE. A successful legacy login is
// reported as `upgrade: true` and the caller rewrites the record to `pw`, so
// nobody has to reset a password and the fast hash disappears account by account.
//
// Pure + node:crypto only.

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** Above this, refuse to hash — a multi-megabyte "password" is a CPU attack. */
export const MAX_PASSWORD_LENGTH = 256;

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;
const PREFIX = 'scrypt';

function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEYLEN, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

/** Hash a new password into the `scrypt$…` storage string. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error('password length out of range');
  }
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, N, R, P);
  return `${PREFIX}$N=${N},r=${R},p=${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Verify against a `scrypt$…` string. False on any malformed input. */
export async function verifyScrypt(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== PREFIX) return false;
  const params = Object.fromEntries(
    parts[1].split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k, Number(v)];
    }),
  ) as Record<string, number>;
  const { N: n, r, p } = params;
  // Never trust cost parameters read from storage blindly: a tampered record
  // must not be able to make the server allocate gigabytes.
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 1 << 17 || r > 16 || p > 4) return false;
  try {
    const salt = Buffer.from(parts[2], 'base64url');
    const expected = Buffer.from(parts[3], 'base64url');
    if (salt.length === 0 || expected.length !== KEYLEN) return false;
    const got = await scryptAsync(password, salt, n, r, p);
    return safeEqual(got, expected);
  } catch {
    return false;
  }
}

/** The browser-era hash — hex sha256(`${salt}:${password}`). */
export function legacyHash(password: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${password}`).digest('hex');
}

export function verifyLegacy(password: string, salt: string, passHash: string): boolean {
  const got = Buffer.from(legacyHash(password, salt), 'utf8');
  const want = Buffer.from(passHash, 'utf8');
  return safeEqual(got, want);
}

export interface PasswordFields {
  pw?: string;
  salt?: string;
  passHash?: string;
}

export type VerifyResult = { ok: false } | { ok: true; upgrade: boolean };

/**
 * Check `password` against whichever credential the record holds. `pw` wins when
 * both exist. `upgrade: true` means "correct, but stored the old way — rewrite it".
 */
export async function verifyPasswordFields(fields: PasswordFields, password: string): Promise<VerifyResult> {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false };
  }
  if (typeof fields.pw === 'string' && fields.pw.length > 0) {
    return (await verifyScrypt(password, fields.pw)) ? { ok: true, upgrade: false } : { ok: false };
  }
  if (typeof fields.salt === 'string' && typeof fields.passHash === 'string' && fields.salt && fields.passHash) {
    return verifyLegacy(password, fields.salt, fields.passHash) ? { ok: true, upgrade: true } : { ok: false };
  }
  return { ok: false };
}

let dummy: Promise<string> | null = null;

/**
 * Burn the same scrypt time for a username that does not exist, so response time
 * does not reveal which usernames are real. The result is always false.
 */
export async function burnDummyVerification(password: string): Promise<void> {
  dummy ??= hashPassword('timing-equaliser');
  const stored = await dummy;
  await verifyScrypt(password.slice(0, MAX_PASSWORD_LENGTH), stored);
}
