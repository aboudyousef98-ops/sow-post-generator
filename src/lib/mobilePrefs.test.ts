// @vitest-environment jsdom
// Phone board view memory (Phase 1 item 1.6, 2026-12-18): per person, per
// device, never throws, validated on load.

import { beforeEach, describe, expect, it } from 'vitest';
import {
  clampWidths,
  defaultMobileBoardPrefs,
  dropStalePrefs,
  loadMobileBoardPrefs,
  MOBILE_PREFS_PREFIX,
  saveMobileBoardPrefs,
  type MobileBoardPrefs,
} from './mobilePrefs';

const sample = (): MobileBoardPrefs => ({
  mine: true,
  statusId: 's-installed',
  coordinator: 'Aboud Yousef',
  phaseId: 'phase-schedule',
  open: { predesign: true, review: false, scope: true, done: false, archived: true },
  widths: { name: 180, rating: 130 },
  staleOnly: true,
  sort: 'installDate',
});

describe('mobilePrefs', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips through localStorage under the username', () => {
    expect(saveMobileBoardPrefs('omar', sample())).toBe(true);
    expect(localStorage.getItem(`${MOBILE_PREFS_PREFIX}omar`)).toBeTruthy();
    expect(loadMobileBoardPrefs('omar')).toEqual(sample());
  });

  it('keeps each person separate on a shared device', () => {
    saveMobileBoardPrefs('omar', sample());
    expect(loadMobileBoardPrefs('aboud')).toEqual(defaultMobileBoardPrefs());
    saveMobileBoardPrefs('aboud', { ...defaultMobileBoardPrefs(), mine: true });
    expect(loadMobileBoardPrefs('omar').statusId).toBe('s-installed');
    expect(loadMobileBoardPrefs('aboud')).toMatchObject({ mine: true, statusId: null });
  });

  it('nobody signed in: nothing read or written', () => {
    expect(saveMobileBoardPrefs('', sample())).toBe(false);
    expect(localStorage.length).toBe(0);
    expect(loadMobileBoardPrefs(undefined)).toEqual(defaultMobileBoardPrefs());
  });

  it('corrupt JSON or a wrong shape falls back to defaults, field by field', () => {
    localStorage.setItem(`${MOBILE_PREFS_PREFIX}omar`, '{not json');
    expect(loadMobileBoardPrefs('omar')).toEqual(defaultMobileBoardPrefs());

    localStorage.setItem(
      `${MOBILE_PREFS_PREFIX}omar`,
      JSON.stringify({ mine: 'yes', statusId: 42, coordinator: 'Aboud Yousef', open: { done: true, review: 'no' }, widths: { name: 'wide', rating: 140, post: -3 } }),
    );
    const p = loadMobileBoardPrefs('omar');
    expect(p.mine).toBe(false);
    expect(p.statusId).toBeNull();
    expect(p.coordinator).toBe('Aboud Yousef');
    expect(p.open).toEqual({ predesign: false, review: true, scope: false, done: true, archived: false });
    expect(p.widths).toEqual({ rating: 140 });

    localStorage.setItem(`${MOBILE_PREFS_PREFIX}omar`, '[1,2]');
    expect(loadMobileBoardPrefs('omar')).toEqual(defaultMobileBoardPrefs());
  });

  it('a refusing storage (private mode, quota) never throws', () => {
    const refusing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(() => saveMobileBoardPrefs('omar', sample(), refusing)).not.toThrow();
    expect(saveMobileBoardPrefs('omar', sample(), refusing)).toBe(false);
    expect(loadMobileBoardPrefs('omar', refusing)).toEqual(defaultMobileBoardPrefs());
    expect(loadMobileBoardPrefs('omar', null)).toEqual(defaultMobileBoardPrefs());
  });

  it('drops a remembered value that no longer exists, keeps the rest', () => {
    const p = dropStalePrefs(sample(), {
      statusIds: ['s-other'],
      phaseIds: ['phase-schedule'],
      coordinators: ['Omar Rajab'],
    });
    expect(p).toMatchObject({ statusId: null, phaseId: 'phase-schedule', coordinator: null, mine: true });
    // An empty list means "not known yet" — keep the value.
    expect(dropStalePrefs(sample(), { statusIds: [], phaseIds: [], coordinators: [] })).toEqual(sample());
  });

  it('clampWidths keeps known columns, clamps, defaults the rest', () => {
    expect(
      clampWidths({ name: 900, rating: 10, gone: 200 }, { name: 150, rating: 120, post: 130 }, { name: 110, rating: 110, post: 90 }, 400),
    ).toEqual({ name: 400, rating: 110, post: 130 });
  });

  // ---- Phase 2.3 (2026-12-18): staleOnly + sort ----------------------------

  it('prefs stored before Phase 2.3 (no staleOnly / sort) load with both off, the rest intact', () => {
    const old: Partial<MobileBoardPrefs> = sample();
    delete old.staleOnly;
    delete old.sort;
    localStorage.setItem(`${MOBILE_PREFS_PREFIX}omar`, JSON.stringify(old));
    expect(loadMobileBoardPrefs('omar')).toEqual({ ...sample(), staleOnly: false, sort: null });
  });

  it('a wrong-shaped staleOnly / unknown sort falls back to off', () => {
    localStorage.setItem(`${MOBILE_PREFS_PREFIX}omar`, JSON.stringify({ staleOnly: 'yes', sort: 'name' }));
    expect(loadMobileBoardPrefs('omar')).toMatchObject({ staleOnly: false, sort: null });
    localStorage.setItem(`${MOBILE_PREFS_PREFIX}omar`, JSON.stringify({ staleOnly: true, sort: 'installDate' }));
    expect(loadMobileBoardPrefs('omar')).toMatchObject({ staleOnly: true, sort: 'installDate' });
  });
});
