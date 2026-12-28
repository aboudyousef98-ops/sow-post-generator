// Implementation Plan — WOLIS timeline (Aboud 2026-12-29, from the Dec 28
// SOW meeting: per-item hour estimates on a 2-person crew standard, compared
// against Salesforce timesheet actuals after install).
//
// Pure logic only: the WOLIS starter seed, the day-splitting layout and the
// totals. The catalog itself LIVES IN TEAM SETTINGS (settings.wolis) — this
// file's STARTER_WOLIS is the one-time seed, never read directly by the UI.
// Proven in the standalone prototype (Project submission notes/
// SOW-Implementation-Plan.html) before being ported here.

import type { ImplPlanItem, WolisCategory, WolisItem } from '../types';

export const WOLIS_CATEGORIES: Record<WolisCategory, string> = {
  site: 'Site & staging',
  mount: 'Mounting',
  elec: 'Electrical',
  close: 'Inspection & closeout',
};

/** 8:30 AM — the crews' standard morning arrival. */
export const DEFAULT_DAY_START_MIN = 510;
export const DEFAULT_WORKDAY_HOURS = 8;

/**
 * The one-time seed for settings.wolis — electrical-first, per the meeting.
 * Hours and E/M/H grades are PLACEHOLDERS pending Issam's graded WOLIS list
 * and the SDI baseline averages; admins correct them in Settings, not here.
 * Ids are stable and persist in records as provenance (ImplPlanItem.wolisId).
 */
export const STARTER_WOLIS: WolisItem[] = [
  { id: 'unload', cat: 'site', name: 'Unloading & staging', hours: 0.75, diff: 'E' },
  { id: 'protect', cat: 'site', name: 'Site protection & prep', hours: 0.5, diff: 'E' },
  { id: 'layout', cat: 'mount', name: 'Roof layout & attachments', hours: 2, diff: 'M' },
  { id: 'modules', cat: 'mount', name: 'Solar module install', hours: 2.5, diff: 'M' },
  { id: 'atticrun', cat: 'mount', name: 'Attic run', hours: 1.5, diff: 'H' },
  { id: 'mpu', cat: 'elec', name: 'MPU', hours: 4, diff: 'H' },
  { id: 'fsu', cat: 'elec', name: 'FSU', hours: 3, diff: 'M' },
  { id: 'battery', cat: 'elec', name: 'Battery install (per unit)', hours: 2.5, diff: 'H' },
  { id: 'inverter', cat: 'elec', name: 'Inverter & PV electrical', hours: 2, diff: 'M' },
  { id: 'derate', cat: 'elec', name: 'Derate', hours: 1, diff: 'E' },
  { id: 'solarrun', cat: 'elec', name: 'Solar wire run', hours: 1, diff: 'M' },
  { id: 'battrun', cat: 'elec', name: 'Battery wire run', hours: 1, diff: 'M' },
  { id: 'loadrun', cat: 'elec', name: 'Load run', hours: 1.5, diff: 'M' },
  { id: 'trench', cat: 'elec', name: 'Trenching (per 40 ft)', hours: 3, diff: 'H' },
  { id: 'commiss', cat: 'elec', name: 'Commissioning & system test', hours: 1, diff: 'M' },
  { id: 'insprep', cat: 'close', name: 'City inspection prep', hours: 0.75, diff: 'E' },
  { id: 'cleanup', cat: 'close', name: 'Cleanup & HO walkthrough', hours: 0.5, diff: 'E' },
];

export interface DaySegment {
  item: ImplPlanItem;
  /** Minutes into the workday this segment starts. */
  startMin: number;
  lenMin: number;
  /** This segment continues a task begun the previous day. */
  contd: boolean;
  /** This task continues into the next day. */
  tobecontd: boolean;
}

/**
 * Sequential layout: tasks run in plan order from the start of the workday;
 * a task that crosses the end of the day SPLITS and continues the next
 * morning (crews split tasks — moving it whole would hide real hours).
 * Returns one array of segments per day. Parallel work, breaks and crew-size
 * variability are deliberately out of v1 (meeting 2026-12-28).
 */
export function layoutDays(items: ImplPlanItem[], workdayMin: number): DaySegment[][] {
  const days: DaySegment[][] = [];
  if (workdayMin <= 0) return days;
  let day = 0;
  let cursor = 0;
  for (const item of items) {
    let remain = Math.round(item.hours * 60);
    if (remain <= 0) continue;
    let first = true;
    while (remain > 0) {
      if (cursor >= workdayMin) {
        day += 1;
        cursor = 0;
      }
      const span = Math.min(remain, workdayMin - cursor);
      (days[day] ??= []).push({
        item,
        startMin: cursor,
        lenMin: span,
        contd: !first,
        tobecontd: remain > span,
      });
      cursor += span;
      remain -= span;
      first = false;
    }
  }
  return days;
}

export interface PlanTotals {
  totalMin: number;
  /** total / workday, one decimal — the 2-person crew-days figure. */
  crewDays: number;
  days: number;
  /** Minutes into the LAST day work ends (add dayStartMin for the clock time). */
  finishMin: number;
}

export function planTotals(items: ImplPlanItem[], workdayMin: number): PlanTotals | null {
  const days = layoutDays(items, workdayMin);
  if (!days.length) return null;
  const totalMin = items.reduce((a, b) => a + Math.round(b.hours * 60), 0);
  const last = days[days.length - 1];
  const end = last[last.length - 1];
  return {
    totalMin,
    crewDays: Math.round((totalMin / workdayMin) * 10) / 10,
    days: days.length,
    finishMin: end.startMin + end.lenMin,
  };
}

/** 0.75 → '45 min' · 2 → '2 h' · 2.5 → '2 h 30 m' */
export function fmtDur(hours: number): string {
  const m = Math.round(hours * 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h} h ${rem} m` : `${h} h`;
}

/** Minutes after midnight → '8:30 AM'. */
export function fmtClockAmPm(min: number): string {
  const h24 = Math.floor(min / 60) % 24;
  const m = min % 60;
  const ap = h24 >= 12 ? 'PM' : 'AM';
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}
