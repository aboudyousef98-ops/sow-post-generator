// SVT_SOW_Collab channel duty rotation — _PLAN_rotation.md.
//
// One SOW person watches the channel for one hour each weekday, and the duty
// moves ONE WEEKDAY LATER per person per week (Mon this week → Tue next week),
// wrapping Friday back to Monday. The whole schedule is GENERATED from
// (order, startDate), which is why nothing per-day is stored: the board blob
// holds only the config and the one-off overrides.
//
// Replaces the hand-run `days_assignment.py` + monthly .txt files in
// `02 Work/Mardi Engineering/Rotation`. Note the rule differs from those
// files: rotating the worker LIST forward each week (what the Python did)
// moves each person one day EARLIER. Aboud chose one day later (2026-12-09).

import { shiftIsoDays } from './dates';

export interface RotationConfig {
  /** Roster display names, in rotation order. */
  order: string[];
  /** ISO date the cycle counts from; read through `cycleStart` (its Monday). */
  startDate: string;
  /** 'HH:MM' 24h — the start of the one-hour window. */
  hour: string;
  updatedAt: string;
  updatedBy: string;
}

/** Weekday slots the rotation covers: Mon…Fri. */
export const SLOTS_PER_WEEK = 5;

/** The default hour, used when an admin first sets the rotation up. */
export const DEFAULT_HOUR = '10:00';

/**
 * 'HH:MM' → 'HH:MM–HH:MM', the one-hour window as the banner shows it.
 * Returns the input untouched when it is not a time, so a hand-edited value
 * degrades to being displayed rather than to 'NaN:NaN'.
 */
export function hourWindow(hour: string): string {
  const m = hour.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return hour;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return hour;
  const end = (h + 1) % 24;
  return `${String(h).padStart(2, '0')}:${m[2]}–${String(end).padStart(2, '0')}:${m[2]}`;
}

/**
 * Days since the epoch for an ISO calendar date, via `Date.UTC` so the answer
 * is exact. Deliberately NOT a local-midnight subtraction: Palestine observes
 * DST, so a 23- or 25-hour day would make a ms/86400000 division drift.
 */
function dayNumber(iso: string): number | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/**
 * Monday-based weekday index: Mon=0 … Sun=6. Epoch day 0 (1970-01-01) was a
 * Thursday, which is index 3 — hence the +3.
 */
function weekdayIndex(iso: string): number | null {
  const n = dayNumber(iso);
  if (n === null) return null;
  return ((n + 3) % 7 + 7) % 7;
}

/**
 * The weekday slot a date occupies, or null at the weekend (nobody is on duty
 * Saturday or Sunday — same rule as the Mardi `is_weekday` check).
 */
export function weekdaySlot(iso: string): number | null {
  const w = weekdayIndex(iso);
  if (w === null || w >= SLOTS_PER_WEEK) return null;
  return w;
}

/** The Monday of a date's own week. */
export function mondayOf(iso: string): string {
  const w = weekdayIndex(iso);
  if (w === null) return iso;
  return shiftIsoDays(iso, -w);
}

/**
 * Whole weeks from the cycle start to this date's week. Negative for dates
 * before the start, which is harmless: the rotation extends backwards by the
 * same rule.
 */
export function weekIndex(startDate: string, iso: string): number | null {
  const from = dayNumber(mondayOf(startDate));
  const to = dayNumber(mondayOf(iso));
  if (from === null || to === null) return null;
  return (to - from) / 7;
}

/**
 * Who the rule puts on duty, ignoring overrides. null = nobody (weekend, an
 * empty roster, or an unparseable date).
 *
 * Person `p` is on slot `(p + weekIndex) % N`, so every passing week adds one
 * to their slot — the "one day later" rule. When that value lands past Friday
 * (only possible with more than 5 people) they are off that week, which is
 * what gives a 7-person roster its 5-weeks-on / 2-weeks-off rhythm.
 */
export function generatedDuty(config: RotationConfig, iso: string): string | null {
  const n = config.order.length;
  if (n === 0) return null;
  const slot = weekdaySlot(iso);
  if (slot === null) return null;
  const week = weekIndex(config.startDate, iso);
  if (week === null) return null;
  return config.order[((slot - week) % n + n) % n] ?? null;
}

// ---- Seeding the order from real accounts ---------------------------------

/**
 * The five Aboud named for the channel rotation (2026-12-09), as he wrote
 * them. First names only on purpose — the real display names come from the
 * account roster, so this list does not rot when somebody's name is corrected.
 *
 * Five is also the size that makes the cycle never-off: everyone walks
 * Mon→Tue→Wed→Thu→Fri→Mon with no week out. See _PLAN_rotation.md §2.
 */
export const REQUESTED_ROTATION: readonly string[] = ['Anas', 'Aboud', 'Yarob', 'Rajab', 'Refai'];

export interface SeedOrder {
  /** Full display names, in the order asked for. */
  order: string[];
  /** Names that matched no account, or more than one. Never guessed. */
  unresolved: string[];
}

/**
 * Resolve a list of first names (or full names) against the live account
 * roster, for seeding the rotation order.
 *
 * Deliberately refuses to guess. A name that matches NO account, or more than
 * one, comes back in `unresolved` for the admin to pick by hand — there are
 * two Anases on the real roster, and silently taking the first would put the
 * wrong person on the channel every fifth week.
 */
export function seedOrderFrom(wanted: readonly string[], roster: readonly string[]): SeedOrder {
  const order: string[] = [];
  const unresolved: string[] = [];
  for (const name of wanted) {
    const hits = roster.filter((full) => nameMatches(full, name) && !order.includes(full));
    if (hits.length === 1) order.push(hits[0]);
    else unresolved.push(name);
  }
  return { order, unresolved };
}

/** Whole-word, case-insensitive: 'Aboud' matches 'Aboud Yousef', 'Ana' does not match 'Anas'. */
function nameMatches(fullName: string, wanted: string): boolean {
  const want = wanted.trim().toLowerCase();
  if (!want) return false;
  if (fullName.trim().toLowerCase() === want) return true;
  return fullName
    .toLowerCase()
    .split(/[\s'’-]+/)
    .includes(want);
}

// ---- Overrides ------------------------------------------------------------

/**
 * A one-off swap or a cleared day. Keyed by the ISO date itself, so there is
 * one override per day by construction and two people editing the same day
 * resolve by `updatedAt` through the board's normal LWW merge.
 *
 * A removal is a `deletedAt` tombstone, never a hard delete — a hard delete
 * would be resurrected by the next sync from a cache that still has the row.
 */
export interface RotationOverride {
  /** The ISO date this override covers. */
  id: string;
  /** Who covers it. '' means nobody is on duty that day (a holiday). */
  person: string;
  note?: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

/**
 * Add or replace ONE day's override on a board, stamped with who and when.
 * A removal is a row carrying `deletedAt` (a tombstone), never a splice — the
 * row is kept. Shared by the web RotationTab and the phone day editor so the
 * two cannot drift. Everything else on the board is returned untouched.
 */
export function putOverride<B extends { rotationOverrides?: RotationOverride[] }>(
  board: B,
  row: Omit<RotationOverride, 'updatedAt' | 'updatedBy'>,
  by: string,
  now: string,
): B {
  const stamped: RotationOverride = { ...row, updatedAt: now, updatedBy: by };
  const rest = (board.rotationOverrides ?? []).filter((o) => o.id !== row.id);
  return { ...board, rotationOverrides: [...rest, stamped] };
}

/** One day's answer, whether generated or overridden. */
export interface Duty {
  iso: string;
  /** null = nobody on duty (weekend, empty roster, or a cleared day). */
  person: string | null;
  overridden: boolean;
  note?: string;
}

export interface RotationWeek {
  /** The Monday the week starts on. */
  monday: string;
  /** Monday…Friday, always five entries. */
  days: Duty[];
}

/** The overrides that still count — tombstones dropped. */
export function liveOverrides(rows: RotationOverride[] | null | undefined): RotationOverride[] {
  return (rows ?? []).filter((o) => !o.deletedAt);
}

/**
 * Who is on duty on a date, overrides included.
 *
 * The weekend is checked FIRST, so an override can never put somebody on duty
 * on a Saturday: the banner and the table only model weekdays, and a duty
 * nobody can see is worse than no duty at all. The override date picker offers
 * weekdays only.
 */
export function dutyFor(
  config: RotationConfig,
  overrides: RotationOverride[] | null | undefined,
  iso: string,
): Duty {
  if (weekdaySlot(iso) === null) return { iso, person: null, overridden: false };
  const hit = liveOverrides(overrides).find((o) => o.id === iso);
  if (hit) {
    const person = hit.person.trim();
    return { iso, person: person || null, overridden: true, ...(hit.note ? { note: hit.note } : {}) };
  }
  return { iso, person: generatedDuty(config, iso), overridden: false };
}

/**
 * The next day after `fromIso` that somebody is actually on duty — what the
 * banner shows as "next". Skips the weekend, and skips cleared days. Looks two
 * weeks ahead, which is enough to clear any weekend or holiday run; null means
 * nobody is on duty at all (an empty roster).
 */
export function nextDutyDay(
  config: RotationConfig,
  overrides: RotationOverride[] | null | undefined,
  fromIso: string,
): Duty | null {
  for (let i = 1; i <= 14; i++) {
    const duty = dutyFor(config, overrides, shiftIsoDays(fromIso, i));
    if (duty.person) return duty;
  }
  return null;
}

/**
 * The one-line reminder for whoever is on duty today, or null if there is
 * nothing to say.
 *
 * Pure, and the caller owns `lastTold` (a device-local 'YYYY-MM-DD') so the
 * same person is told once a day and not once a render. Deliberately NOT built
 * on the inbox: a NotifyType would have to be threaded through notify prefs,
 * itemText, the settings screen and the server mirror, all for one reminder
 * that is derivable from data already in the browser.
 *
 * Fires when the tool is OPEN, not at the hour — a true morning push needs a
 * daily scheduled function, deferred on purpose (_PLAN_rotation.md §7).
 */
export function dutyNotice(
  config: RotationConfig | undefined,
  overrides: RotationOverride[] | null | undefined,
  me: string,
  today: string,
  lastTold: string | null,
): string | null {
  if (!config) return null;
  if (lastTold === today) return null;
  const mine = me.trim();
  // '' must never match an empty or absent duty, or a session with no display
  // name would be told it is on the channel every day.
  if (!mine) return null;
  const duty = dutyFor(config, overrides, today);
  if (!duty.person || duty.person.trim() !== mine) return null;
  return `You are on the SVT_SOW_Collab channel today, ${hourWindow(config.hour)}.`;
}

/** `weeks` weeks of Mon–Fri duties, starting at the Monday of `fromIso`. */
export function rotationWeeks(
  config: RotationConfig,
  overrides: RotationOverride[] | null | undefined,
  fromIso: string,
  weeks: number,
): RotationWeek[] {
  const first = mondayOf(fromIso);
  return Array.from({ length: Math.max(0, weeks) }, (_, w) => {
    const monday = shiftIsoDays(first, w * 7);
    return {
      monday,
      days: Array.from({ length: SLOTS_PER_WEEK }, (_, slot) =>
        dutyFor(config, overrides, shiftIsoDays(monday, slot)),
      ),
    };
  });
}

/**
 * The schedule as plain text, in the exact shape of the Mardi monthly .txt
 * files — `YYYY-MM-DD: Name` a line, a blank line between weeks — so it pastes
 * straight into Slack. Days with nobody on duty are omitted rather than
 * printed empty, which is what those files did.
 */
export function rotationText(
  config: RotationConfig,
  overrides: RotationOverride[] | null | undefined,
  fromIso: string,
  weeks: number,
): string {
  return rotationWeeks(config, overrides, fromIso, weeks)
    .map((week) =>
      week.days
        .filter((d) => d.person)
        .map((d) => `${d.iso}: ${d.person}`)
        .join('\n'),
    )
    .filter((block) => block !== '')
    .join('\n\n');
}
