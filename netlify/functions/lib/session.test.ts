import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SESSION_COOKIE,
  SESSION_RENEW_BELOW_S,
  SESSION_TTL_S,
  buildSessionCookie,
  clearSessionCookie,
  isSecureRequest,
  needsRenewal,
  readCookie,
  sessionSecretOk,
  signSession,
  verifySession,
} from './session';

const SECRET = 'a'.repeat(48);
const OTHER = 'b'.repeat(48);
const NOW = 1_800_000_000;

describe('sessionSecretOk', () => {
  it('rejects missing and short keys, accepts a long one', () => {
    expect(sessionSecretOk(undefined)).toBe(false);
    expect(sessionSecretOk('')).toBe(false);
    expect(sessionSecretOk('x'.repeat(31))).toBe(false);
    expect(sessionSecretOk('x'.repeat(32))).toBe(true);
  });
});

describe('sign / verify round trip', () => {
  it('returns the payload for a fresh token', () => {
    const t = signSession('aboudyousef', SECRET, NOW);
    expect(verifySession(t, SECRET, NOW + 5)).toEqual({ u: 'aboudyousef', iat: NOW, exp: NOW + SESSION_TTL_S });
  });

  it('expires exactly at exp', () => {
    const t = signSession('a', SECRET, NOW, 100);
    expect(verifySession(t, SECRET, NOW + 99)).not.toBeNull();
    expect(verifySession(t, SECRET, NOW + 100)).toBeNull();
    expect(verifySession(t, SECRET, NOW + 5000)).toBeNull();
  });

  it('rejects a token signed with a different secret', () => {
    expect(verifySession(signSession('a', OTHER, NOW), SECRET, NOW)).toBeNull();
  });

  it('rejects a tampered payload (privilege swap) and a tampered signature', () => {
    const t = signSession('member1', SECRET, NOW);
    const [v, , sig] = t.split('.');
    const forgedBody = Buffer.from(JSON.stringify({ u: 'aboudyousef', iat: NOW, exp: NOW + 999999 })).toString('base64url');
    expect(verifySession(`${v}.${forgedBody}.${sig}`, SECRET, NOW)).toBeNull();
    expect(verifySession(`${t.slice(0, -2)}xx`, SECRET, NOW)).toBeNull();
  });

  it('never throws on garbage', () => {
    for (const junk of ['', 'x', 'a.b', 'v1..', 'v1.!!!.???', 'v2.a.b', null, undefined, 'v1.' + 'a'.repeat(5000) + '.x']) {
      expect(() => verifySession(junk as string, SECRET, NOW)).not.toThrow();
      expect(verifySession(junk as string, SECRET, NOW)).toBeNull();
    }
  });

  it('rejects a genuinely signed token whose payload is malformed', () => {
    // Sign the bad payload ourselves with the documented format (v1.<body>, HMAC-SHA256),
    // so the signature is VALID and only the payload check can reject it.
    const sign = (payload: unknown) => {
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const sig = createHmac('sha256', SECRET).update(`v1.${body}`).digest('base64url');
      return `v1.${body}.${sig}`;
    };
    expect(verifySession(sign({ u: '', iat: NOW, exp: NOW + 10 }), SECRET, NOW)).toBeNull();
    expect(verifySession(sign({ u: 'a', iat: 'x', exp: NOW + 10 }), SECRET, NOW)).toBeNull();
    expect(verifySession(sign({ u: 'a', iat: NOW }), SECRET, NOW)).toBeNull();
    // Control: the same construction with a well-formed payload IS accepted.
    expect(verifySession(sign({ u: 'a', iat: NOW, exp: NOW + 10 }), SECRET, NOW)).not.toBeNull();
  });
});

describe('needsRenewal', () => {
  it('is false for a fresh session and true once under the threshold', () => {
    const p = { u: 'a', iat: NOW, exp: NOW + SESSION_TTL_S };
    expect(needsRenewal(p, NOW)).toBe(false);
    expect(needsRenewal(p, NOW + SESSION_TTL_S - SESSION_RENEW_BELOW_S + 1)).toBe(true);
  });
});

describe('cookies', () => {
  it('builds an HttpOnly, SameSite=Lax, host-only cookie (no Domain)', () => {
    const c = buildSessionCookie('TOKEN', { secure: true });
    expect(c).toContain(`${SESSION_COOKIE}=TOKEN`);
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Lax');
    expect(c).toContain('Secure');
    expect(c).toContain('Path=/');
    expect(c).not.toMatch(/Domain=/i);
    expect(c).toContain(`Max-Age=${SESSION_TTL_S}`);
  });

  it('omits Secure on plain http (netlify dev) and clears with Max-Age=0', () => {
    expect(buildSessionCookie('T', { secure: false })).not.toContain('Secure');
    expect(clearSessionCookie({ secure: true })).toContain('Max-Age=0');
  });

  it('readCookie finds the right cookie among several and handles junk', () => {
    expect(readCookie(`a=1; ${SESSION_COOKIE}=abc.def.ghi; b=2`)).toBe('abc.def.ghi');
    expect(readCookie('a=1; b=2')).toBeNull();
    expect(readCookie(null)).toBeNull();
    expect(readCookie('')).toBeNull();
    expect(readCookie(`${SESSION_COOKIE}=`)).toBeNull();
    expect(readCookie('novalue; a=1')).toBeNull();
  });

  it('isSecureRequest follows the scheme', () => {
    expect(isSecureRequest(new Request('https://x.test/a'))).toBe(true);
    expect(isSecureRequest(new Request('http://localhost:8888/a'))).toBe(false);
  });
});
