import { describe, expect, it } from 'vitest';
import {
  MAX_FAILS,
  MAX_KEYS,
  WINDOW_MS,
  clearFailures,
  clientIp,
  isLocked,
  normaliseKey,
  prune,
  recordFailure,
  throttleKey,
} from './loginThrottle';

const T0 = 1_800_000_000_000;

describe('loginThrottle', () => {
  it('locks on the 5th failure inside the window, not before', () => {
    let a = {};
    for (let i = 0; i < MAX_FAILS - 1; i++) a = recordFailure(a, 'bob', T0 + i);
    expect(isLocked(a, 'bob', T0 + 10).locked).toBe(false);
    a = recordFailure(a, 'bob', T0 + 10);
    const lock = isLocked(a, 'bob', T0 + 11);
    expect(lock.locked).toBe(true);
    expect(lock.retryAfterS).toBeGreaterThan(0);
    expect(lock.retryAfterS).toBeLessThanOrEqual(WINDOW_MS / 1000);
  });

  it('unlocks once the failures age out of the window', () => {
    let a = {};
    for (let i = 0; i < MAX_FAILS; i++) a = recordFailure(a, 'bob', T0 + i);
    expect(isLocked(a, 'bob', T0 + 1000).locked).toBe(true);
    expect(isLocked(a, 'bob', T0 + WINDOW_MS + 10).locked).toBe(false);
  });

  it('is per username and clearFailures resets one without touching others', () => {
    let a = {};
    for (let i = 0; i < MAX_FAILS; i++) a = recordFailure(a, 'bob', T0 + i);
    a = recordFailure(a, 'alice', T0);
    expect(isLocked(a, 'alice', T0 + 1).locked).toBe(false);
    a = clearFailures(a, 'bob');
    expect(isLocked(a, 'bob', T0 + 2).locked).toBe(false);
    expect(Object.keys(a)).toEqual(['alice']);
  });

  it('prune drops expired entries and empty keys', () => {
    const p = prune({ old: [T0 - WINDOW_MS - 1], fresh: [T0 - 1000, T0 - WINDOW_MS - 5] }, T0);
    expect(p).toEqual({ fresh: [T0 - 1000] });
  });

  it('normalises the key and bounds the stored object', () => {
    expect(normaliseKey('  BoB  ')).toBe('bob');
    expect(normaliseKey('x'.repeat(500)).length).toBe(64);
    let a = {};
    for (let i = 0; i < MAX_KEYS + 50; i++) a = recordFailure(a, `user${i}`, T0 + i);
    expect(Object.keys(a).length).toBeLessThanOrEqual(MAX_KEYS);
    expect(a).toHaveProperty(`user${MAX_KEYS + 49}`);
    expect(a).not.toHaveProperty('user0');
  });
});

describe('throttle key — username + client IP (2026-12-09)', () => {
  it('five failures from one address lock that address only, not the same username elsewhere', () => {
    const office = throttleKey('Bob', '203.0.113.7');
    const stranger = throttleKey('bob', '198.51.100.9');
    expect(office).not.toBe(stranger);
    let a = {};
    for (let i = 0; i < MAX_FAILS; i++) a = recordFailure(a, stranger, T0 + i);
    expect(isLocked(a, stranger, T0 + 10).locked).toBe(true);
    expect(isLocked(a, office, T0 + 10).locked).toBe(false);
  });

  it('normalises both halves, so case and padding do not open a fresh bucket', () => {
    expect(throttleKey('  BoB ', ' 2001:DB8::1 ')).toBe(throttleKey('bob', '2001:db8::1'));
    expect(throttleKey('bob', '')).toBe('bob|unknown');
  });

  it('clientIp prefers the platform value, then Netlify’s header, and never x-forwarded-for', () => {
    const req = (headers: Record<string, string>) => new Request('https://x.test/', { headers });
    expect(clientIp(req({ 'x-nf-client-connection-ip': '203.0.113.7' }), { ip: '198.51.100.9' })).toBe('198.51.100.9');
    expect(clientIp(req({ 'x-nf-client-connection-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    // A caller-controlled header must not be able to mint a new bucket per request.
    expect(clientIp(req({ 'x-forwarded-for': '10.0.0.1' }))).toBe('unknown');
    expect(clientIp(req({}), null)).toBe('unknown');
  });
});
