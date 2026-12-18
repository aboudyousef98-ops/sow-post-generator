// Unit tests for lib/rotation — the SVT_SOW_Collab channel duty rotation
// (_PLAN_rotation.md). The agreed rule is "one weekday LATER per person per
// week, wrapping Friday back to Monday", so most of these tests follow ONE
// person across consecutive weeks rather than checking a single week's row:
// a per-week snapshot would pass for a rotation that moved the wrong way.
//
// 2026-12-07 is a Monday — every fixture date below is anchored to it.

import { describe, expect, it } from 'vitest';
import { shiftIsoDays } from './dates';
import {
  dutyFor,
  dutyNotice,
  generatedDuty,
  hourWindow,
  liveOverrides,
  nextDutyDay,
  rotationText,
  REQUESTED_ROTATION,
  rotationWeeks,
  seedOrderFrom,
  type RotationConfig,
  type RotationOverride,
} from './rotation';

const FIVE = ['Aboud', 'Hisham', 'Anas', 'Lozi', 'Sanad'];

function config(order: string[], startDate = '2026-12-07'): RotationConfig {
  return { order, startDate, hour: '10:00', updatedAt: '2026-12-09T00:00:00.000Z', updatedBy: 'aboudyousef' };
}

describe('generatedDuty — week one', () => {
  it('assigns the roster in order across Monday to Friday', () => {
    const c = config(FIVE);
    expect(generatedDuty(c, '2026-12-07')).toBe('Aboud'); // Mon
    expect(generatedDuty(c, '2026-12-08')).toBe('Hisham'); // Tue
    expect(generatedDuty(c, '2026-12-09')).toBe('Anas'); // Wed
    expect(generatedDuty(c, '2026-12-10')).toBe('Lozi'); // Thu
    expect(generatedDuty(c, '2026-12-11')).toBe('Sanad'); // Fri
  });
});

describe('generatedDuty — the one-day-later rule', () => {
  it('moves one weekday later each week', () => {
    const c = config(FIVE);
    // Aboud: Mon, then Tue, then Wed, then Thu, then Fri.
    expect(generatedDuty(c, '2026-12-07')).toBe('Aboud'); // wk0 Mon
    expect(generatedDuty(c, '2026-12-15')).toBe('Aboud'); // wk1 Tue
    expect(generatedDuty(c, '2026-12-23')).toBe('Aboud'); // wk2 Wed
    expect(generatedDuty(c, '2026-12-31')).toBe('Aboud'); // wk3 Thu
    expect(generatedDuty(c, '2027-01-08')).toBe('Aboud'); // wk4 Fri
  });

  it('wraps Friday back to Monday', () => {
    const c = config(FIVE);
    // Aboud is on Friday in week 4, so week 5 puts him back on Monday.
    expect(generatedDuty(c, '2027-01-08')).toBe('Aboud'); // wk4 Fri
    expect(generatedDuty(c, '2027-01-11')).toBe('Aboud'); // wk5 Mon
  });

  it('is not merely the same day every week', () => {
    // Guards the mirror-image bug: a rotation that never moves, or moves one
    // day EARLIER, would still satisfy a single-week snapshot.
    const c = config(FIVE);
    expect(generatedDuty(c, '2026-12-14')).not.toBe('Aboud'); // wk1 Mon
    expect(generatedDuty(c, '2026-12-14')).toBe('Sanad');
  });
});

describe('generatedDuty — weekends', () => {
  it('puts nobody on duty at the weekend', () => {
    const c = config(FIVE);
    expect(generatedDuty(c, '2026-12-12')).toBeNull(); // Sat
    expect(generatedDuty(c, '2026-12-13')).toBeNull(); // Sun
  });
});

describe('generatedDuty — roster size', () => {
  const SEVEN = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

  it('gives a 7-person roster five weeks on then two off', () => {
    const c = config(SEVEN);
    // A walks Mon→Tue→Wed→Thu→Fri over five weeks...
    expect(generatedDuty(c, '2026-12-07')).toBe('A'); // wk0 Mon
    expect(generatedDuty(c, '2026-12-15')).toBe('A'); // wk1 Tue
    expect(generatedDuty(c, '2026-12-23')).toBe('A'); // wk2 Wed
    expect(generatedDuty(c, '2026-12-31')).toBe('A'); // wk3 Thu
    expect(generatedDuty(c, '2027-01-08')).toBe('A'); // wk4 Fri
    // ...then is off entirely for weeks 5 and 6...
    const wk5 = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15'];
    const wk6 = ['2027-01-18', '2027-01-19', '2027-01-20', '2027-01-21', '2027-01-22'];
    expect(wk5.map((d) => generatedDuty(c, d))).not.toContain('A');
    expect(wk6.map((d) => generatedDuty(c, d))).not.toContain('A');
    // ...and comes back on Monday of week 7.
    expect(generatedDuty(c, '2027-01-25')).toBe('A');
  });

  it('never leaves a weekday uncovered, whatever the roster size', () => {
    const week = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
    for (const size of [1, 2, 3, 4, 5, 6, 7, 8, 11]) {
      const order = Array.from({ length: size }, (_, i) => `P${i}`);
      for (let w = 0; w < 9; w++) {
        const names = week.map((d) => generatedDuty(config(order), shiftIsoDays(d, w * 7)));
        expect(names.every((n) => n !== null)).toBe(true);
      }
    }
  });

  it('covers five days with fewer than five people by repeating them', () => {
    // Unavoidable and correct: 3 people cannot cover 5 days once each.
    const c = config(['A', 'B', 'C']);
    expect(
      ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'].map((d) =>
        generatedDuty(c, d),
      ),
    ).toEqual(['A', 'B', 'C', 'A', 'B']);
  });

  it('puts nobody on duty when the roster is empty', () => {
    expect(generatedDuty(config([]), '2026-12-07')).toBeNull();
  });
});

describe('generatedDuty — start date', () => {
  it('reads a mid-week start date as its own Monday', () => {
    // An admin picking Wednesday must not shift the whole cycle by two days.
    const monday = config(FIVE, '2026-12-07');
    for (const start of ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']) {
      const c = config(FIVE, start);
      expect(generatedDuty(c, '2026-12-09')).toBe(generatedDuty(monday, '2026-12-09'));
      expect(generatedDuty(c, '2027-01-19')).toBe(generatedDuty(monday, '2027-01-19'));
    }
  });

  it('extends backwards before the start date by the same rule', () => {
    const c = config(FIVE);
    // The week before week 0 is week -1, so everyone sits one day earlier.
    expect(generatedDuty(c, '2026-12-01')).toBe('Anas'); // Tue, wk-1
    expect(generatedDuty(c, '2026-12-02')).toBe('Lozi'); // Wed, wk-1
  });
});

// ---- Overrides ------------------------------------------------------------

function override(id: string, person: string, extra: Partial<RotationOverride> = {}): RotationOverride {
  return { id, person, updatedAt: '2026-12-09T10:00:00.000Z', updatedBy: 'aboudyousef', ...extra };
}

describe('liveOverrides', () => {
  it('drops tombstoned overrides', () => {
    const rows = [
      override('2026-12-09', 'Lozi'),
      override('2026-12-10', 'Anas', { deletedAt: '2026-12-09T11:00:00.000Z' }),
    ];
    expect(liveOverrides(rows).map((o) => o.id)).toEqual(['2026-12-09']);
  });

  it('tolerates an absent list', () => {
    expect(liveOverrides(undefined)).toEqual([]);
  });
});

describe('dutyFor — overrides', () => {
  const c = config(FIVE);

  it('replaces the generated name on that date only', () => {
    const rows = [override('2026-12-09', 'Lozi', { note: 'Anas out sick' })];
    expect(dutyFor(c, rows, '2026-12-09')).toEqual({
      iso: '2026-12-09',
      person: 'Lozi',
      overridden: true,
      note: 'Anas out sick',
    });
    // The day either side is untouched.
    expect(dutyFor(c, rows, '2026-12-08').person).toBe('Hisham');
    expect(dutyFor(c, rows, '2026-12-10').person).toBe('Lozi');
    expect(dutyFor(c, rows, '2026-12-10').overridden).toBe(false);
  });

  it('lets an override clear the day to nobody', () => {
    const rows = [override('2026-12-09', '', { note: 'public holiday' })];
    expect(dutyFor(c, rows, '2026-12-09').person).toBeNull();
    expect(dutyFor(c, rows, '2026-12-09').overridden).toBe(true);
  });

  it('falls back to the generated name once an override is tombstoned', () => {
    const rows = [override('2026-12-09', 'Lozi', { deletedAt: '2026-12-09T12:00:00.000Z' })];
    expect(dutyFor(c, rows, '2026-12-09').person).toBe('Anas');
    expect(dutyFor(c, rows, '2026-12-09').overridden).toBe(false);
  });

  it('keeps the weekend empty even if an override names someone', () => {
    // The table and the banner only model weekdays, so a weekend duty would be
    // invisible — worse than none. The date picker offers weekdays only.
    const rows = [override('2026-12-12', 'Lozi')];
    expect(dutyFor(c, rows, '2026-12-12').person).toBeNull();
  });
});

describe('nextDutyDay', () => {
  it('skips the weekend from a Friday', () => {
    const c = config(FIVE);
    expect(nextDutyDay(c, [], '2026-12-11')?.iso).toBe('2026-12-14'); // Fri → Mon
    expect(nextDutyDay(c, [], '2026-12-11')?.person).toBe('Sanad');
  });

  it('returns the next weekday mid-week', () => {
    const c = config(FIVE);
    expect(nextDutyDay(c, [], '2026-12-09')?.iso).toBe('2026-12-10');
  });

  it('returns null when nobody is ever on duty', () => {
    expect(nextDutyDay(config([]), [], '2026-12-09')).toBeNull();
  });
});

describe('rotationWeeks', () => {
  it('starts at the Monday of the given date and returns five weekdays a week', () => {
    const weeks = rotationWeeks(config(FIVE), [], '2026-12-09', 2);
    expect(weeks).toHaveLength(2);
    expect(weeks[0].monday).toBe('2026-12-07');
    expect(weeks[0].days.map((d) => d.iso)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
    ]);
    expect(weeks[0].days.map((d) => d.person)).toEqual(FIVE);
    expect(weeks[1].monday).toBe('2026-12-14');
    expect(weeks[1].days[0].person).toBe('Sanad');
  });

  it('carries overrides into the grid', () => {
    const weeks = rotationWeeks(config(FIVE), [override('2026-12-10', 'Aboud')], '2026-12-07', 1);
    expect(weeks[0].days[3]).toMatchObject({ person: 'Aboud', overridden: true });
  });
});

describe('rotationText', () => {
  it('emits the Mardi .txt format — one ISO line a day, blank line between weeks', () => {
    expect(rotationText(config(FIVE), [], '2026-12-07', 2)).toBe(
      [
        '2026-12-07: Aboud',
        '2026-12-08: Hisham',
        '2026-12-09: Anas',
        '2026-12-10: Lozi',
        '2026-12-11: Sanad',
        '',
        '2026-12-14: Sanad',
        '2026-12-15: Aboud',
        '2026-12-16: Hisham',
        '2026-12-17: Anas',
        '2026-12-18: Lozi',
      ].join('\n'),
    );
  });

  it('omits days with nobody on duty', () => {
    const text = rotationText(config(FIVE), [override('2026-12-09', '')], '2026-12-07', 1);
    expect(text).not.toContain('2026-12-09');
    expect(text.split('\n')).toHaveLength(4);
  });
});

// ---- Seeding the order from real accounts ---------------------------------

describe('seedOrderFrom', () => {
  const ROSTER = ['Aboud Yousef', 'Omar Rajab', 'Anas Yaghmour', 'Yarob Alnabelsi', 'Hisham Refai', 'Khaled Mattar'];

  it('resolves the names Aboud gave to full display names, in his order', () => {
    const { order, unresolved } = seedOrderFrom(REQUESTED_ROTATION, ROSTER);
    expect(order).toEqual([
      'Anas Yaghmour',
      'Aboud Yousef',
      'Yarob Alnabelsi',
      'Omar Rajab',
      'Hisham Refai',
    ]);
    expect(unresolved).toEqual([]);
  });

  it('refuses to guess between two people with the same first name', () => {
    // There are two Anases on the real roster. Picking one silently would put
    // the wrong person on the channel every fifth week.
    const { order, unresolved } = seedOrderFrom(['Anas'], [...ROSTER, 'Anas Jaber']);
    expect(order).toEqual([]);
    expect(unresolved).toEqual(['Anas']);
  });

  it('reports a name with no account rather than dropping it', () => {
    const { order, unresolved } = seedOrderFrom(['Aboud', 'Nobody'], ROSTER);
    expect(order).toEqual(['Aboud Yousef']);
    expect(unresolved).toEqual(['Nobody']);
  });

  it('matches whole words only', () => {
    expect(seedOrderFrom(['Ana'], ROSTER).unresolved).toEqual(['Ana']);
    expect(seedOrderFrom(['Yaro'], ROSTER).unresolved).toEqual(['Yaro']);
  });

  it('ignores case', () => {
    expect(seedOrderFrom(['aBOUd'], ROSTER).order).toEqual(['Aboud Yousef']);
  });

  it('never lists the same person twice', () => {
    const { order } = seedOrderFrom(['Aboud', 'Yousef'], ROSTER);
    expect(order).toEqual(['Aboud Yousef']);
  });

  it('matches a full display name given verbatim', () => {
    expect(seedOrderFrom(['Omar Rajab'], ROSTER).order).toEqual(['Omar Rajab']);
  });
});

describe('hourWindow', () => {
  it('renders the one-hour slot', () => {
    expect(hourWindow('10:00')).toBe('10:00–11:00');
    expect(hourWindow('09:30')).toBe('09:30–10:30');
  });

  it('wraps past midnight', () => {
    expect(hourWindow('23:30')).toBe('23:30–00:30');
  });

  it('falls back to the raw value when it is not a time', () => {
    expect(hourWindow('')).toBe('');
    expect(hourWindow('whenever')).toBe('whenever');
  });
});

// ---- "You are on the channel today" --------------------------------------

describe('dutyNotice', () => {
  const c = config(FIVE); // Wed 2026-12-09 is Anas

  it('tells the person whose day it is', () => {
    expect(dutyNotice(c, [], 'Anas', '2026-12-09', null)).toMatch(/SVT_SOW_Collab/);
    expect(dutyNotice(c, [], 'Anas', '2026-12-09', null)).toContain('10:00–11:00');
  });

  it('stays quiet once that person has already been told today', () => {
    expect(dutyNotice(c, [], 'Anas', '2026-12-09', '2026-12-09')).toBeNull();
  });

  it('speaks again the next time their turn comes round', () => {
    // Anas was told on the 9th; his next turn is Thursday of the following week.
    expect(dutyNotice(c, [], 'Anas', '2026-12-17', '2026-12-09')).not.toBeNull();
  });

  it('says nothing to someone whose day it is not', () => {
    expect(dutyNotice(c, [], 'Lozi', '2026-12-09', null)).toBeNull();
  });

  it('says nothing at the weekend or with no config', () => {
    expect(dutyNotice(c, [], 'Anas', '2026-12-12', null)).toBeNull();
    expect(dutyNotice(undefined, [], 'Anas', '2026-12-09', null)).toBeNull();
  });

  it('tells the stand-in, not the person they replaced', () => {
    const rows = [override('2026-12-09', 'Lozi', { note: 'Anas out sick' })];
    expect(dutyNotice(c, rows, 'Lozi', '2026-12-09', null)).not.toBeNull();
    expect(dutyNotice(c, rows, 'Anas', '2026-12-09', null)).toBeNull();
  });

  it('says nothing to a session with no display name', () => {
    // '' must never match an empty or missing duty — the same trap as
    // teamPerms.canEditProject.
    expect(dutyNotice(c, [], '', '2026-12-09', null)).toBeNull();
    expect(dutyNotice(c, [override('2026-12-09', '')], '', '2026-12-09', null)).toBeNull();
  });
});

// ---- putOverride (Phase 2.6) ------------------------------------------------
import { putOverride } from './rotation';

describe('putOverride', () => {
  const NOW = '2026-12-18T09:00:00.000Z';
  const ovr = (id: string, person: string): RotationOverride => ({ id, person, updatedAt: '2026-12-10T00:00:00.000Z', updatedBy: 'x' });
  const board = { name: 'b', rotationOverrides: [ovr('2026-12-08', 'A'), ovr('2026-12-09', 'B')] };

  it('adds a stamped row and leaves everything else alone', () => {
    const out = putOverride(board, { id: '2026-12-10', person: 'C', note: 'sick' }, 'Aboud', NOW);
    expect(out.name).toBe('b');
    expect(out.rotationOverrides).toEqual([...board.rotationOverrides, { id: '2026-12-10', person: 'C', note: 'sick', updatedAt: NOW, updatedBy: 'Aboud' }]);
  });
  it('replaces the same day instead of duplicating it', () => {
    const out = putOverride(board, { id: '2026-12-08', person: 'Z' }, 'Aboud', NOW);
    expect(out.rotationOverrides!.filter((o) => o.id === '2026-12-08')).toEqual([{ id: '2026-12-08', person: 'Z', updatedAt: NOW, updatedBy: 'Aboud' }]);
    expect(out.rotationOverrides).toHaveLength(2);
  });
  it('a removal keeps the row as a tombstone', () => {
    const out = putOverride(board, { ...board.rotationOverrides[0], deletedAt: NOW }, 'Aboud', NOW);
    const row = out.rotationOverrides!.find((o) => o.id === '2026-12-08')!;
    expect(row).toMatchObject({ person: 'A', deletedAt: NOW, updatedAt: NOW, updatedBy: 'Aboud' });
    expect(liveOverrides(out.rotationOverrides).map((o) => o.id)).toEqual(['2026-12-09']);
  });
  it('works on a board with no overrides and does not mutate its input', () => {
    const empty: { rotationOverrides?: RotationOverride[] } = {};
    const out = putOverride(empty, { id: '2026-12-08', person: '' }, '', NOW);
    expect(out.rotationOverrides).toEqual([{ id: '2026-12-08', person: '', updatedAt: NOW, updatedBy: '' }]);
    expect(empty.rotationOverrides).toBeUndefined();
    expect(board.rotationOverrides).toHaveLength(2);
  });
});
