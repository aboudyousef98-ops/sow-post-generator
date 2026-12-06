import { describe, expect, it } from 'vitest';
import {
  MAX_PASSWORD_LENGTH,
  burnDummyVerification,
  hashPassword,
  legacyHash,
  verifyPasswordFields,
  verifyScrypt,
} from './password';

describe('scrypt hashing', () => {
  it('round-trips, salts every hash, and rejects a wrong password', async () => {
    const a = await hashPassword('correct horse');
    const b = await hashPassword('correct horse');
    expect(a).not.toBe(b); // random salt
    expect(a.startsWith('scrypt$N=16384,r=8,p=1$')).toBe(true);
    expect(await verifyScrypt('correct horse', a)).toBe(true);
    expect(await verifyScrypt('correct horsf', a)).toBe(false);
    expect(await verifyScrypt('', a)).toBe(false);
  });

  it('refuses to hash an empty or oversized password', async () => {
    await expect(hashPassword('')).rejects.toThrow();
    await expect(hashPassword('x'.repeat(MAX_PASSWORD_LENGTH + 1))).rejects.toThrow();
  });

  it('returns false (never throws) on malformed or hostile stored values', async () => {
    for (const bad of ['', 'scrypt', 'scrypt$a$b$c', 'bcrypt$N=1,r=1,p=1$AA$AA', 'scrypt$N=16384,r=8,p=1$$', 'scrypt$N=16384,r=8,p=1$AAAA$AAAA']) {
      await expect(verifyScrypt('x', bad)).resolves.toBe(false);
    }
  });

  it('will not honour absurd cost parameters from a tampered record', async () => {
    const real = await hashPassword('pw');
    const parts = real.split('$');
    const huge = `scrypt$N=${1 << 24},r=8,p=1$${parts[2]}$${parts[3]}`;
    await expect(verifyScrypt('pw', huge)).resolves.toBe(false);
  });
});

describe('verifyPasswordFields', () => {
  it('accepts a scrypt record and does not ask for an upgrade', async () => {
    const pw = await hashPassword('s3cret');
    await expect(verifyPasswordFields({ pw }, 's3cret')).resolves.toEqual({ ok: true, upgrade: false });
    await expect(verifyPasswordFields({ pw }, 'nope')).resolves.toEqual({ ok: false });
  });

  it('accepts the legacy browser-era sha256 pair and flags it for upgrade', async () => {
    const salt = 'fb23fe231a475e9f607a4e88';
    const passHash = legacyHash('legacy-pass', salt);
    await expect(verifyPasswordFields({ salt, passHash }, 'legacy-pass')).resolves.toEqual({ ok: true, upgrade: true });
    await expect(verifyPasswordFields({ salt, passHash }, 'legacy-pasS')).resolves.toEqual({ ok: false });
  });

  it('legacy hash is byte-identical to the browser implementation in src/lib/auth.ts', async () => {
    // The browser hashes sha256(`${salt}:${password}`) -> lowercase hex.
    const { webcrypto } = await import('node:crypto');
    const data = new TextEncoder().encode('abc:pass');
    const digest = await webcrypto.subtle.digest('SHA-256', data);
    const browserHex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(legacyHash('pass', 'abc')).toBe(browserHex);
  });

  it('prefers pw over the legacy pair when both exist (a stale hash cannot be a backdoor)', async () => {
    const pw = await hashPassword('new-pass');
    const salt = 's';
    const passHash = legacyHash('old-pass', salt);
    await expect(verifyPasswordFields({ pw, salt, passHash }, 'old-pass')).resolves.toEqual({ ok: false });
    await expect(verifyPasswordFields({ pw, salt, passHash }, 'new-pass')).resolves.toEqual({ ok: true, upgrade: false });
  });

  it('rejects a record with no credential, and empty/oversized attempts', async () => {
    await expect(verifyPasswordFields({}, 'x')).resolves.toEqual({ ok: false });
    await expect(verifyPasswordFields({ salt: '', passHash: '' }, 'x')).resolves.toEqual({ ok: false });
    const pw = await hashPassword('x');
    await expect(verifyPasswordFields({ pw }, '')).resolves.toEqual({ ok: false });
    await expect(verifyPasswordFields({ pw }, 'x'.repeat(MAX_PASSWORD_LENGTH + 1))).resolves.toEqual({ ok: false });
  });
});

describe('burnDummyVerification', () => {
  it('resolves without throwing, even for oversized input', async () => {
    await expect(burnDummyVerification('anything')).resolves.toBeUndefined();
    await expect(burnDummyVerification('x'.repeat(10_000))).resolves.toBeUndefined();
  });
});
