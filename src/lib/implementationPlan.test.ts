// Implementation Plan (WOLIS timeline) — pure logic tests.
// Spec: docs/superpowers/specs/2026-12-28-implementation-plan-design.md
import { describe, expect, it } from 'vitest';
import type { ImplPlanItem } from '../types';
import {
  DEFAULT_DAY_START_MIN,
  DEFAULT_WORKDAY_HOURS,
  STARTER_WOLIS,
  WOLIS_CATEGORIES,
  fmtClockAmPm,
  fmtDur,
  layoutDays,
  planTotals,
} from './implementationPlan';

const item = (label: string, hours: number, cat: ImplPlanItem['cat'] = 'elec'): ImplPlanItem => ({
  id: label,
  label,
  cat,
  hours,
});

const WD = 480; // 8 h day

describe('STARTER_WOLIS', () => {
  it('seeds 17 items with unique ids across all four categories', () => {
    expect(STARTER_WOLIS).toHaveLength(17);
    expect(new Set(STARTER_WOLIS.map((w) => w.id)).size).toBe(17);
    const cats = new Set(STARTER_WOLIS.map((w) => w.cat));
    expect([...cats].sort()).toEqual(['close', 'elec', 'mount', 'site']);
  });

  it('every item carries positive hours and a difficulty grade', () => {
    for (const w of STARTER_WOLIS) {
      expect(w.hours).toBeGreaterThan(0);
      expect(['E', 'M', 'H']).toContain(w.diff);
      expect(w.name.trim()).not.toBe('');
    }
  });

  it('category display names cover exactly the four categories', () => {
    expect(Object.keys(WOLIS_CATEGORIES).sort()).toEqual(['close', 'elec', 'mount', 'site']);
  });
});

describe('layoutDays', () => {
  it('empty plan -> no days', () => {
    expect(layoutDays([], WD)).toEqual([]);
  });

  it('a single 2 h task sits at the start of day 1', () => {
    const days = layoutDays([item('A', 2)], WD);
    expect(days).toHaveLength(1);
    expect(days[0]).toHaveLength(1);
    expect(days[0][0]).toMatchObject({ startMin: 0, lenMin: 120, contd: false, tobecontd: false });
  });

  it('tasks that exactly fill the day do not spill', () => {
    const days = layoutDays([item('A', 4), item('B', 4)], WD);
    expect(days).toHaveLength(1);
    expect(days[0][1]).toMatchObject({ startMin: 240, lenMin: 240, tobecontd: false });
  });

  it('a task crossing end-of-day splits and continues next morning', () => {
    const days = layoutDays([item('A', 7), item('B', 3)], WD);
    expect(days).toHaveLength(2);
    // B: 60 min at the end of day 1, 120 min at the start of day 2
    expect(days[0][1]).toMatchObject({ startMin: 420, lenMin: 60, contd: false, tobecontd: true });
    expect(days[1][0]).toMatchObject({ startMin: 0, lenMin: 120, contd: true, tobecontd: false });
  });

  it('a task longer than a whole workday spans it', () => {
    const days = layoutDays([item('A', 10)], WD);
    expect(days).toHaveLength(2);
    expect(days[0][0]).toMatchObject({ startMin: 0, lenMin: 480, tobecontd: true });
    expect(days[1][0]).toMatchObject({ startMin: 0, lenMin: 120, contd: true });
  });
});

describe('planTotals', () => {
  it('empty plan -> null', () => {
    expect(planTotals([], WD)).toBeNull();
  });

  it('the Venable-shaped 23.25 h plan: 3 days, 2.9 crew-days, finish 435 min into day 3', () => {
    const hours = [0.75, 2, 3, 1.5, 6, 4, 2.5, 1, 1, 1, 0.5]; // 23.25 h
    const items = hours.map((h, i) => item('t' + i, h));
    const t = planTotals(items, WD);
    expect(t).not.toBeNull();
    expect(t!.totalMin).toBe(1395);
    expect(t!.crewDays).toBe(2.9);
    expect(t!.days).toBe(3);
    expect(t!.finishMin).toBe(1395 - 2 * 480); // 435 → 3:45 PM with an 8:30 start
    expect(fmtClockAmPm(DEFAULT_DAY_START_MIN + t!.finishMin)).toBe('3:45 PM');
  });

  it('defaults are 8:30 AM and an 8 h day', () => {
    expect(DEFAULT_DAY_START_MIN).toBe(510);
    expect(DEFAULT_WORKDAY_HOURS).toBe(8);
  });
});

describe('formatters', () => {
  it('fmtDur', () => {
    expect(fmtDur(0.75)).toBe('45 min');
    expect(fmtDur(2)).toBe('2 h');
    expect(fmtDur(2.5)).toBe('2 h 30 m');
    expect(fmtDur(1 / 60)).toBe('1 min');
  });

  it('fmtClockAmPm', () => {
    expect(fmtClockAmPm(510)).toBe('8:30 AM');
    expect(fmtClockAmPm(765)).toBe('12:45 PM');
    expect(fmtClockAmPm(0)).toBe('12:00 AM');
    expect(fmtClockAmPm(720)).toBe('12:00 PM');
  });
});
