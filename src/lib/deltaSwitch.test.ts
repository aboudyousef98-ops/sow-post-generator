// @vitest-environment jsdom
// Phase 3 — the "save only what changed" switch (lib/deltaSwitch.ts, plan §2.5).
// Precedence: URL ?deltaSync=on|off → stored device value → build default → OFF.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELTA_SWITCH_KEY, deltaSyncEnabled, describeDeltaSwitch, resetDeltaSwitchForTests } from './deltaSwitch';

function at(url: string) {
  window.history.replaceState(null, '', url);
}

function refuseStorage() {
  const proto = Object.getPrototypeOf(localStorage) as Storage;
  vi.spyOn(proto, 'setItem').mockImplementation(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  });
}

beforeEach(() => {
  localStorage.clear();
  at('/');
  resetDeltaSwitchForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetDeltaSwitchForTests();
  at('/');
});

describe('default', () => {
  it('is OFF with nothing set', () => {
    expect(deltaSyncEnabled()).toBe(false);
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBeNull();
  });

  it('the build default turns it on only for exactly "on"', () => {
    vi.stubEnv('VITE_DELTA_SYNC_DEFAULT', 'on');
    expect(deltaSyncEnabled()).toBe(true);
    for (const v of ['off', 'ON', 'true', '1', '']) {
      resetDeltaSwitchForTests();
      vi.stubEnv('VITE_DELTA_SYNC_DEFAULT', v);
      expect(deltaSyncEnabled()).toBe(false);
    }
  });
});

describe('stored device value', () => {
  it('"on" / "off" decide', () => {
    localStorage.setItem(DELTA_SWITCH_KEY, 'on');
    expect(deltaSyncEnabled()).toBe(true);
    resetDeltaSwitchForTests();
    localStorage.setItem(DELTA_SWITCH_KEY, 'off');
    expect(deltaSyncEnabled()).toBe(false);
  });

  it('beats the build default', () => {
    vi.stubEnv('VITE_DELTA_SYNC_DEFAULT', 'on');
    localStorage.setItem(DELTA_SWITCH_KEY, 'off');
    expect(deltaSyncEnabled()).toBe(false);
  });

  it('a garbage value is ignored (falls to the build default)', () => {
    localStorage.setItem(DELTA_SWITCH_KEY, 'yes please');
    expect(deltaSyncEnabled()).toBe(false);
    resetDeltaSwitchForTests();
    vi.stubEnv('VITE_DELTA_SYNC_DEFAULT', 'on');
    expect(deltaSyncEnabled()).toBe(true);
  });

  it('storage that cannot even be read is treated as unset', () => {
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    vi.spyOn(proto, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(deltaSyncEnabled()).toBe(false);
  });
});

describe('the address bar', () => {
  it('?deltaSync=on: stored, stripped from the URL (other params and hash kept), and on', () => {
    at('/board?x=1&deltaSync=on&y=2#top');
    expect(deltaSyncEnabled()).toBe(true);
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBe('on');
    expect(window.location.search).toBe('?x=1&y=2');
    expect(window.location.hash).toBe('#top');
    expect(window.location.pathname).toBe('/board');
  });

  it('?deltaSync=off beats a stored "on" and the build default, and is stored', () => {
    vi.stubEnv('VITE_DELTA_SYNC_DEFAULT', 'on');
    localStorage.setItem(DELTA_SWITCH_KEY, 'on');
    at('/?deltaSync=off');
    expect(deltaSyncEnabled()).toBe(false);
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBe('off');
    expect(window.location.search).toBe('');
  });

  it('?deltaSync=on beats a stored "off"; the next load (no param) keeps it', () => {
    localStorage.setItem(DELTA_SWITCH_KEY, 'off');
    at('/?deltaSync=on');
    expect(deltaSyncEnabled()).toBe(true);
    resetDeltaSwitchForTests();
    expect(window.location.search).toBe('');
    expect(deltaSyncEnabled()).toBe(true);
  });

  it('is case- and space-tolerant', () => {
    at('/?deltaSync=%20ON%20');
    expect(deltaSyncEnabled()).toBe(true);
  });

  it('an unrecognised value is stripped but changes nothing', () => {
    localStorage.setItem(DELTA_SWITCH_KEY, 'on');
    at('/?deltaSync=maybe');
    expect(deltaSyncEnabled()).toBe(true);
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBe('on');
    expect(window.location.search).toBe('');
  });

  it('storage refusing: still honoured for this page load, then forgotten', () => {
    refuseStorage();
    at('/?deltaSync=on');
    expect(deltaSyncEnabled()).toBe(true);
    expect(window.location.search).toBe('');
    vi.restoreAllMocks();
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBeNull();
    resetDeltaSwitchForTests();
    expect(deltaSyncEnabled()).toBe(false); // the next load: nothing stored
  });

  it('decided once per load: a later param or stored change has no effect until reset', () => {
    expect(deltaSyncEnabled()).toBe(false);
    localStorage.setItem(DELTA_SWITCH_KEY, 'on');
    at('/?deltaSync=on');
    expect(deltaSyncEnabled()).toBe(false);
  });

  it('history.replaceState throwing does not break the decision', () => {
    at('/?deltaSync=on');
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
      throw new Error('sandboxed');
    });
    expect(deltaSyncEnabled()).toBe(true);
    expect(localStorage.getItem(DELTA_SWITCH_KEY)).toBe('on');
  });
});

describe('describeDeltaSwitch', () => {
  it('words the three modes', () => {
    expect(describeDeltaSwitch(false)).toMatch(/whole store \(default\)/);
    expect(describeDeltaSwitch(true)).toMatch(/changed fields/);
    expect(describeDeltaSwitch(true, true)).toMatch(/does not support/);
  });
});
