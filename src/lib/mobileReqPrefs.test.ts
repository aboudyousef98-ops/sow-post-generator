import { describe, expect, it } from 'vitest';
import { loadReqKind, sanitizeReqKind, saveReqKind } from './mobileReqPrefs';

function mem(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
}

describe('mobileReqPrefs', () => {
  it('round-trips per username', () => {
    const s = mem();
    expect(saveReqKind('omar', 'utility', s)).toBe(true);
    expect(loadReqKind('omar', s)).toBe('utility');
    expect(loadReqKind('aboud', s)).toBe('ahj');
  });
  it('sanitises junk and tolerates no user / no storage / throwing storage', () => {
    expect(sanitizeReqKind('banana')).toBe('ahj');
    expect(sanitizeReqKind(5)).toBe('ahj');
    expect(loadReqKind('', mem())).toBe('ahj');
    expect(saveReqKind(undefined, 'funding', mem())).toBe(false);
    expect(loadReqKind('omar', null)).toBe('ahj');
    const bad = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } } as unknown as Storage;
    expect(loadReqKind('omar', bad)).toBe('ahj');
    expect(saveReqKind('omar', 'general', bad)).toBe(false);
  });
});
