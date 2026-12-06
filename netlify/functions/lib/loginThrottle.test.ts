import { describe, expect, it } from 'vitest';
import { MAX_FAILS, MAX_KEYS, WINDOW_MS, clearFailures, isLocked, normaliseKey, prune, recordFailure } from './loginThrottle';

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
