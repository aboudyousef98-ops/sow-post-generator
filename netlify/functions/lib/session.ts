// Signed session cookie — PLAN_server_login.md §3.1.
//
// A session is a stateless, HMAC-signed token. It carries only WHO (username) and
// WHEN (iat/exp). It carries no role and no permission: the caller of
// verifySession re-reads the user from the `users` blob on every request, so an
// archived user or a demoted admin loses access immediately (same philosophy as
// botAuth.ts for bearer tokens).
//
// Pure + node:crypto only, so it unit-tests without a Netlify runtime.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'sow_session';
/** 30 days. Sessions used to never expire, and nobody ever signs out. */
export const SESSION_TTL_S = 30 * 24 * 60 * 60;
/** Re-issue (slide the expiry) when fewer than this many seconds remain. */
export const SESSION_RENEW_BELOW_S = 15 * 24 * 60 * 60;
/** A signing key shorter than this is treated as "not configured". */
export const MIN_SECRET_LENGTH = 32;

const VERSION = 'v1';

export interface SessionPayload {
  /** username (lowercase login handle) */
  u: string;
  /** issued-at, unix seconds */
  iat: number;
  /** expiry, unix seconds */
  exp: number;
}

/** True when SESSION_SECRET is present and long enough to be a real key. */
export function sessionSecretOk(secret: string | undefined): secret is string {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(`${VERSION}.${body}`).digest('base64url');
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Mint a token for `username`, valid for `ttl` seconds from `now`. */
export function signSession(
  username: string,
  secret: string,
  now: number = nowSeconds(),
  ttl: number = SESSION_TTL_S,
): string {
  const payload: SessionPayload = { u: username, iat: now, exp: now + ttl };
  const body = b64url(JSON.stringify(payload));
  return `${VERSION}.${body}.${sign(body, secret)}`;
}

/**
 * The payload when the signature is genuine and the token is unexpired, else
 * null. Never throws on garbage input — a cookie is attacker-controlled text.
 */
export function verifySession(
  token: string | null | undefined,
  secret: string,
  now: number = nowSeconds(),
): SessionPayload | null {
  if (!token || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  const [, body, sig] = parts;

  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const p = payload as Partial<SessionPayload> | null;
  if (
    !p ||
    typeof p.u !== 'string' ||
    p.u.length === 0 ||
    typeof p.iat !== 'number' ||
    typeof p.exp !== 'number' ||
    !Number.isFinite(p.iat) ||
    !Number.isFinite(p.exp)
  ) {
    return null;
  }
  if (p.exp <= now) return null;
  return { u: p.u, iat: p.iat, exp: p.exp };
}

/** True when a still-valid session is old enough that it should be re-issued. */
export function needsRenewal(payload: SessionPayload, now: number = nowSeconds()): boolean {
  return payload.exp - now < SESSION_RENEW_BELOW_S;
}

/**
 * Set-Cookie value. HttpOnly (script can't read it), SameSite=Lax (cross-site
 * POSTs don't carry it), host-only — NO Domain attribute, so a preview subdomain
 * can never read production's cookie. `secure` follows the request scheme so
 * `netlify dev` on http://localhost still works.
 */
export function buildSessionCookie(token: string, opts: { secure: boolean; maxAge?: number }): string {
  const attrs = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${opts.maxAge ?? SESSION_TTL_S}`,
  ];
  if (opts.secure) attrs.push('Secure');
  return attrs.join('; ');
}

/** Set-Cookie value that expires the session cookie immediately. */
export function clearSessionCookie(opts: { secure: boolean }): string {
  const attrs = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (opts.secure) attrs.push('Secure');
  return attrs.join('; ');
}

/** Value of cookie `name` from a Cookie request header, or null. */
export function readCookie(header: string | null | undefined, name: string = SESSION_COOKIE): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

/** Whether the request arrived over https (decides the Secure cookie flag). */
export function isSecureRequest(req: Request): boolean {
  return new URL(req.url).protocol === 'https:';
}
