// Admin › Insights — every number the tab shows, derived from the board the
// app ALREADY holds in the browser (projects + labels + activity + updates).
//
// Ported from the standalone boardroom prototype
// (`SOW-Insights-Boardroom.html` + `_insights-proto/aggregate.mjs`, Aboud
// 2026-12-03), with one deliberate difference: the prototype read a
// pre-aggregated snapshot of the v60 backup, this reads the live `BoardState`.
// So there is no "generatedAt" to trust and no second source of truth — every
// figure recomputes from the same objects the Board tab renders, on every poll
// tick, with zero extra network traffic.
//
// Pure functions only. Nothing here touches storage, the clock (except through
// the `now` argument) or the DOM, so the whole surface is unit-testable.
//
// THREE RULES WORTH KNOWING BEFORE READING:
//
//  1. ACTIVE BOARD ONLY. Archived rows are excluded from every count. The
//     2026-11-30 bulk import landed ~321 rows that were never touched and are
//     archived; counting them would swamp every chart.
//  2. DAYS ARE LOCAL DAYS. Activity is stamped in UTC, so a 20:00 edit in
//     Texas is the NEXT day in UTC — bucketing by `at.slice(0, 10)` would file
//     it under the wrong date (see lib/dates.localDateOf, same reason the
//     activity search uses it).
//  3. THE ACTIVITY LOG IS A WINDOW, NOT A HISTORY. It is capped at 5,000
//     entries and began evicting on 2026-12-01, so anything measured FROM the
//     log (→Done moves, days in status, average stay) is "inside the window"
//     and says so in the UI. Counts taken from the rows themselves (stage,
//     status, createdAt) are complete.

import type { BoardLabel, BoardProject, BoardState } from '../board/types';
import {
  isCancelledLabel,
  isOutOfScopeLabel,
  isPredesignLabel,
  isReviewLabel,
} from './board';
import { localDateOf, parseIsoLocal, shiftIsoDays } from './dates';
import { LEGACY_NAMES } from './renames';
import { isSowBotAuthor, isSowBotNote, parseSowBotNotes, prefixState, stripPrefix } from './sowBotNotes';

/** Mirrors ACTIVITY_CAP in lib/board.ts — shown as context, never used to cut. */
export const ACTIVITY_CAP = 5000;

/**
 * Pipeline stages. Groups the team's own status labels into the eight buckets
 * the prototype charts, in pipeline order. NOT a new concept: it is the same
 * section split BoardTab already draws (active / Pre-Design / Installation
 * Review / Out of SOW scope / Completed), named for a chart legend.
 */
export const STAGES = [
  'New project',
  'Working on it',
  'Pre-Design',
  'Installation Review',
  'Other pending',
  'Hold / Scope',
  'Done',
  'Cancelled',
] as const;
export type Stage = (typeof STAGES)[number];

/** Parked, not stuck — hidden from the needs-attention lists by default. */
export const SCOPE_STAGE: Stage = 'Hold / Scope';
export const UNASSIGNED = '(unassigned)';
export const SOW_BOT = 'SOW Bot';
export const NO_STATUS = '(no status)';

const nameKey = (n: string | undefined) => (n ?? '').trim().toLowerCase();

/**
 * Which stage a status label belongs to. Reads the label's section flags
 * through lib/board (`isCancelledLabel`, `isOutOfScopeLabel`, …) rather than
 * re-deriving them, so a label ticked "out of scope" in Edit labels lands here
 * too — the name tests are only the by-name fallbacks those helpers already
 * document.
 *
 * Order matters and mirrors the prototype: cancelled wins over done (a
 * cancelled row is not throughput), done wins over parked, and the specific
 * sections win over the generic "something pending".
 */
export function stageOf(label: BoardLabel | undefined): Stage | 'Other' {
  if (!label) return 'Other';
  const k = nameKey(label.name);
  if (!k) return 'Other';
  if (isCancelledLabel(label)) return 'Cancelled';
  // 'installed' is a team label that means finished but was never ticked done.
  if (label.isDone || k === 'done' || k === 'installed') return 'Done';
  if (isOutOfScopeLabel(label)) return 'Hold / Scope';
  if (isReviewLabel(label)) return 'Installation Review';
  if (isPredesignLabel(label)) return 'Pre-Design';
  if (k === 'working on it') return 'Working on it';
  if (k === 'new project') return 'New project';
  return 'Other pending';
}

/** Stages that are neither finished nor cancelled — the open pipeline. */
export function isOpenStage(stage: Stage | 'Other'): boolean {
  return stage !== 'Done' && stage !== 'Cancelled';
}

// ---- people -----------------------------------------------------------------

// LEGACY_NAMES is keyed on the exact stored spelling (lib/renames.ts), and
// mergeBoard already normalises everything that passes through it. The activity
// log still carries hand-typed variants, so match apostrophe-insensitively:
// "Ya'rob Alnabelsi", "Ya’rob Alnabelsi" and "Yarob Alnabelsi" are one person
// in every rollup on this tab.
const looseName = (s: string) => s.replace(/['’]/g, '').toLowerCase();
const LEGACY_LOOSE = new Map<string, string>(
  Object.entries(LEGACY_NAMES).map(([from, to]) => [looseName(from), to]),
);

/**
 * One canonical display name for an actor/coordinator string. Every SOW Bot
 * token spelling ("sow_bot", "SOW Bot - Aboud") collapses to `SOW Bot`, which
 * is listed separately everywhere — it must never be ranked against humans.
 */
export function normActor(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return 'Unknown';
  if (isSowBotAuthor(s)) return SOW_BOT;
  return LEGACY_LOOSE.get(looseName(s)) ?? s;
}

// ---- shapes -----------------------------------------------------------------

export interface StuckRow {
  id: string;
  name: string;
  /** '—' when nobody is assigned (a board gap, not a person). */
  coordinator: string;
  status: string;
  stage: Stage | 'Other';
  days: number;
  /** The last status change predates the log, so `days` counts from
   *  createdAt and is a LOWER BOUND — rendered as "≥ n". */
  approx: boolean;
}

export interface ActorDay {
  statusMoves: number;
  toDone: number;
  creates: number;
  updates: number;
  edits: number;
  total: number;
}

export interface AvgDaysRow {
  status: string;
  n: number;
  avg: number;
  median: number;
}

export interface CoordLoad {
  open: number;
  done: number;
  total: number;
}

export interface BlockerStats {
  counts: Record<string, number>;
  /** Blockers bullet present and explicitly clear ("None", "Done: none"). */
  ok: number;
  /** Present, not clear, matched no category. */
  other: number;
  /** No Blockers bullet at all — NOT an all-clear (Aboud 2026-11-27). */
  unknown: number;
  examples: Record<string, string[]>;
}

export interface Insights {
  /** The clock this was computed against (ISO). */
  nowIso: string;
  /** Local calendar day of `nowIso` — what the Today view means by "today". */
  today: string;
  activityWindow: { from: string | null; entries: number; cap: number };
  totals: {
    projects: number;
    archived: number;
    unassigned: number;
    updates: number;
    botNotes: number;
    botNoteProjects: number;
    editedNotes: number;
  };
  stageCounts: Record<string, number>;
  statusCounts: Record<string, number>;
  archivedByStatus: Record<string, number>;
  predesignSub: Record<string, number>;
  /** createdAt per LOCAL day, every non-deleted row (archived included). */
  newPerDay: Record<string, number>;
  /** Of those, the bulk-import artifacts — see `isBulkImportRow`. */
  importPerDay: Record<string, number>;
  importTotal: number;
  notesPerDay: Record<string, number>;
  /** Open rows, longest in their current status first. */
  stuck: StuckRow[];
  stuckSummary: { open: number; over7: number; over14: number; over30: number };
  avgDaysInStatus: AvgDaysRow[];
  dayActor: Record<string, Record<string, ActorDay>>;
  coordLoad: Record<string, CoordLoad>;
  blockers: BlockerStats;
  /** Real people seen on the board or in the log — bot and unassigned excluded. */
  humans: string[];
  /** 'YYYY-MM' keys with any data, oldest first (the Month filter). */
  months: string[];
}

/**
 * A bulk-import artifact: a row the BOT created that is archived and still
 * sitting in "New project" — i.e. nobody ever worked it.
 *
 * This is the import discriminator, derived rather than hardcoded (the
 * prototype pinned `IMPORT_DAY = '2026-11-30'` and `min(newPerDay,
 * archivedByStatus['New project'])`; on the live board those three conditions
 * select exactly the same rows). Counting them as "received" would read as a
 * 300-project day of intake that never happened, so they are subtracted from
 * the Received figures — and ONLY from those: they are still archived rows in
 * the archived backlog KPI, which is where they belong.
 */
export function isBulkImportRow(p: BoardProject, label: BoardLabel | undefined): boolean {
  return Boolean(p.archivedAt) && isSowBotAuthor(p.createdBy ?? '') && stageOf(label) === 'New project';
}

/** Keyword classification of a bot note's Blockers bullet. Heuristic on
 *  purpose — one project can hit several categories. */
export const BLOCKER_CATS: [string, RegExp][] = [
  ['Roof', /\broof/i],
  ['Tree / shading', /\btree|shade|shading\b/i],
  ['AHJ / permit', /\bahj\b|permit|jurisdiction/i],
  ['Utility', /\butility|utilities\b/i],
  ['HOA', /\bhoa\b/i],
  ['Survey / photos', /survey|bird|polycam|photo|svt/i],
  ['Customer / CLR', /customer|clr|homeowner|response/i],
];

const CLEAR_RE = /^(none|not found|no blockers|no issues|n\/a)\b/i;

const daysBetween = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000;

// ---- the one pass -----------------------------------------------------------

export function computeInsights(
  board: BoardState,
  opts: { now?: Date; roster?: string[] } = {},
): Insights {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const today = localDateOf(nowIso);

  const statusLabels = (board.labels ?? []).filter((l) => (l.columnKey || 'status') === 'status');
  const labelById = new Map(statusLabels.map((l) => [l.id, l]));
  const labelOf = (p: BoardProject) => (p.statusId ? labelById.get(p.statusId) : undefined);
  const statusNameOf = (p: BoardProject) => labelOf(p)?.name ?? NO_STATUS;

  // Deleted rows are tombstones — they are gone everywhere else, so they are
  // gone here too. Archived rows are kept and split out per figure.
  const projects = (board.projects ?? []).filter((p) => !p.deletedAt);

  const stageCounts: Record<string, number> = Object.fromEntries(STAGES.map((s) => [s, 0]));
  const statusCounts: Record<string, number> = {};
  const archivedByStatus: Record<string, number> = {};
  const newPerDay: Record<string, number> = {};
  const importPerDay: Record<string, number> = {};
  let archived = 0;
  let unassigned = 0;
  let importTotal = 0;

  for (const p of projects) {
    const label = labelOf(p);
    const name = statusNameOf(p);

    // createdAt survives archiving, so intake is counted over every row.
    const day = localDateOf(p.createdAt);
    if (day) {
      newPerDay[day] = (newPerDay[day] ?? 0) + 1;
      if (isBulkImportRow(p, label)) {
        importPerDay[day] = (importPerDay[day] ?? 0) + 1;
        importTotal++;
      }
    }

    if (p.archivedAt) {
      archived++;
      archivedByStatus[name] = (archivedByStatus[name] ?? 0) + 1;
      continue;
    }
    statusCounts[name] = (statusCounts[name] ?? 0) + 1;
    const stage = stageOf(label);
    stageCounts[stage] = (stageCounts[stage] ?? 0) + 1;
    if (!p.coordinator) unassigned++;
  }

  // Pre-Design sub-statuses (the SVT taskforce column).
  const pdById = new Map(
    (board.labels ?? []).filter((l) => l.columnKey === 'predesign').map((l) => [l.id, l.name]),
  );
  const predesignSub: Record<string, number> = {};
  for (const p of projects) {
    if (!p.preDesignStatusId) continue;
    const n = pdById.get(p.preDesignStatusId) ?? '(unknown)';
    predesignSub[n] = (predesignSub[n] ?? 0) + 1;
  }

  // ---- activity-derived ----------------------------------------------------
  const activity = board.activity ?? [];
  const doneNames = new Set(
    statusLabels.filter((l) => l.isDone || nameKey(l.name) === 'done').map((l) => l.name),
  );

  /** projectId → its status-change timeline (display names), oldest first. */
  const changesByProject = new Map<string, { at: string; to: string }[]>();
  const dayActor: Record<string, Record<string, ActorDay>> = {};
  let from: string | null = null;

  for (const a of activity) {
    if (!from || a.at < from) from = a.at;
    const day = localDateOf(a.at);
    const actor = normActor(a.actor);
    const byDay = (dayActor[day] ??= {});
    const cell = (byDay[actor] ??= {
      statusMoves: 0,
      toDone: 0,
      creates: 0,
      updates: 0,
      edits: 0,
      total: 0,
    });
    cell.total++;
    if (a.action === 'create') cell.creates++;
    else if (a.action === 'update-post') cell.updates++;
    else if (a.action === 'update-edit' || a.action === 'update-delete') cell.edits++;
    else if (a.action === 'update' && a.changes?.statusId) {
      cell.statusMoves++;
      // A "finish" is a MOVE INTO a done status, logged with display names.
      if (doneNames.has(a.changes.statusId.new)) cell.toDone++;
      const list = changesByProject.get(a.projectId) ?? [];
      list.push({ at: a.at, to: a.changes.statusId.new });
      changesByProject.set(a.projectId, list);
    }
  }
  for (const list of changesByProject.values()) list.sort((x, y) => x.at.localeCompare(y.at));

  // Days in current status + the stuck list.
  const stuck: StuckRow[] = [];
  for (const p of projects) {
    if (p.archivedAt) continue;
    const label = labelOf(p);
    const stage = stageOf(label);
    if (!isOpenStage(stage)) continue;
    const list = changesByProject.get(p.id) ?? [];
    const last = list.length ? list[list.length - 1].at : null;
    const since = last ?? p.createdAt;
    stuck.push({
      id: p.id,
      name: p.name,
      coordinator: p.coordinator ? normActor(p.coordinator) : '—',
      status: label?.name ?? NO_STATUS,
      stage,
      days: Math.max(0, Math.floor(daysBetween(since, nowIso))),
      approx: !last,
    });
  }
  stuck.sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));

  // Average days spent in a status — COMPLETED stays only (we saw the row
  // arrive and leave), so a stay longer than the activity window is invisible
  // here by construction. 90 days is a sanity ceiling on clock-skew garbage.
  const durations: Record<string, number[]> = {};
  for (const list of changesByProject.values()) {
    for (let i = 0; i < list.length - 1; i++) {
      const d = daysBetween(list[i].at, list[i + 1].at);
      if (d < 0 || d > 90) continue;
      (durations[list[i].to] ??= []).push(d);
    }
  }
  const round1 = (n: number) => Math.round(n * 10) / 10;
  const avgDaysInStatus = Object.entries(durations)
    // n ≥ 5: three stays is a coincidence, not an average.
    .filter(([, arr]) => arr.length >= 5)
    .map(([status, arr]) => {
      const sorted = [...arr].sort((a, b) => a - b);
      return {
        status,
        n: arr.length,
        avg: round1(arr.reduce((s, x) => s + x, 0) / arr.length),
        median: round1(sorted[Math.floor(sorted.length / 2)]),
      };
    })
    .sort((a, b) => b.avg - a.avg);

  // Coordinator workload — today's ACTIVE board, not the log.
  const coordLoad: Record<string, CoordLoad> = {};
  for (const p of projects) {
    if (p.archivedAt) continue;
    const stage = stageOf(labelOf(p));
    const who = p.coordinator ? normActor(p.coordinator) : UNASSIGNED;
    const cell = (coordLoad[who] ??= { open: 0, done: 0, total: 0 });
    cell.total++;
    if (stage === 'Done') cell.done++;
    else if (stage !== 'Cancelled') cell.open++;
  }

  // ---- SOW Bot notes + blockers -------------------------------------------
  const liveUpdates = (board.updates ?? []).filter((u) => !u.deleted);
  const botNotes = liveUpdates.filter((u) => isSowBotAuthor(u.by) && isSowBotNote(u.text));
  const latestNote = new Map<string, (typeof botNotes)[number]>();
  for (const u of botNotes) {
    const prev = latestNote.get(u.projectId);
    if (!prev || u.at > prev.at) latestNote.set(u.projectId, u);
  }
  const notesPerDay: Record<string, number> = {};
  for (const u of botNotes) {
    const d = localDateOf(u.at);
    if (d) notesPerDay[d] = (notesPerDay[d] ?? 0) + 1;
  }

  const projById = new Map(projects.map((p) => [p.id, p]));
  const counts: Record<string, number> = Object.fromEntries(BLOCKER_CATS.map(([c]) => [c, 0]));
  const examples: Record<string, string[]> = {};
  let ok = 0;
  let other = 0;
  let unknown = 0;
  for (const [pid, u] of latestNote) {
    // Parsed with the app's own bot-note parser, not a second regex.
    const field = parseSowBotNotes(u.text)?.fields.find((f) => f.key === 'blockers');
    if (!field?.present) {
      unknown++;
      continue;
    }
    const value = stripPrefix(field.value).trim();
    if (value === '' || CLEAR_RE.test(value) || prefixState(field.value) === 'ok') {
      ok++;
      continue;
    }
    let hit = false;
    for (const [cat, re] of BLOCKER_CATS) {
      if (!re.test(value)) continue;
      counts[cat]++;
      hit = true;
      const name = projById.get(pid)?.name;
      const list = (examples[cat] ??= []);
      if (name && list.length < 4) list.push(name);
    }
    if (!hit) other++;
  }

  // ---- people + months ----------------------------------------------------
  const humanSet = new Set<string>();
  for (const name of opts.roster ?? []) humanSet.add(normActor(name));
  for (const byActor of Object.values(dayActor)) for (const a of Object.keys(byActor)) humanSet.add(a);
  for (const who of Object.keys(coordLoad)) humanSet.add(who);
  humanSet.delete(SOW_BOT);
  humanSet.delete(UNASSIGNED);
  humanSet.delete('Unknown');
  const humans = [...humanSet].sort((a, b) => a.localeCompare(b));

  const months = [...new Set([...Object.keys(newPerDay), ...Object.keys(dayActor)].map((d) => d.slice(0, 7)))]
    .filter(Boolean)
    .sort();

  return {
    nowIso,
    today,
    activityWindow: { from, entries: activity.length, cap: ACTIVITY_CAP },
    totals: {
      projects: projects.length,
      archived,
      unassigned,
      updates: liveUpdates.length,
      botNotes: botNotes.length,
      botNoteProjects: latestNote.size,
      editedNotes: botNotes.filter((u) => u.editedAt).length,
    },
    stageCounts,
    statusCounts,
    archivedByStatus,
    predesignSub,
    newPerDay,
    importPerDay,
    importTotal,
    notesPerDay,
    stuck,
    stuckSummary: {
      open: stuck.length,
      over7: stuck.filter((s) => s.days > 7).length,
      over14: stuck.filter((s) => s.days > 14).length,
      over30: stuck.filter((s) => s.days > 30).length,
    },
    avgDaysInStatus,
    dayActor,
    coordLoad,
    blockers: { counts, ok, other, unknown, examples },
    humans,
    months,
  };
}

// ---- windows ----------------------------------------------------------------

/** A half-open day range, `[from, to)`, both 'YYYY-MM-DD'. */
export interface Win {
  from: string;
  to: string;
}

export type RangeKey = 'all' | '7' | '14' | '30';

export const inWin = (day: string, w: Win): boolean => day >= w.from && day < w.to;

/**
 * The selected window. A month focus beats the range segment (same precedence
 * as the prototype's filter bar). "7d" is SEVEN days including today, not
 * today-minus-7 — the prototype's off-by-one made "7d" an 8-day window.
 */
export function rangeWin(range: RangeKey, month: string | null, today: string): Win {
  if (month) {
    const start = parseIsoLocal(`${month}-01`);
    if (start) {
      const next = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      const to = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-01`;
      return { from: `${month}-01`, to };
    }
  }
  if (range === 'all') return { from: '0000-00-00', to: '9999-99-99' };
  return { from: shiftIsoDays(today, -(Number(range) - 1)), to: '9999-99-99' };
}

/** Monday of the week a day falls in. */
export function weekStartOf(day: string): string {
  const d = parseIsoLocal(day);
  if (!d) return day;
  return shiftIsoDays(day, -((d.getDay() + 6) % 7));
}

/** `n` day keys ending at (and including) `endDay`, oldest first. */
export function lastNDays(endDay: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => shiftIsoDays(endDay, -(n - 1 - i)));
}

export interface ActorAgg extends ActorDay {
  perDay: Record<string, number>;
}

/**
 * Per-actor totals over a window, plus the day keys in it. EVERY throughput
 * number on the tab comes through here, so a "Finished" total in one card can
 * never disagree with the same total in another.
 */
export function teamAgg(ins: Insights, w: Win): { agg: Record<string, ActorAgg>; dayKeys: string[] } {
  const agg: Record<string, ActorAgg> = {};
  const dayKeys: string[] = [];
  for (const [day, actors] of Object.entries(ins.dayActor)) {
    if (!inWin(day, w)) continue;
    dayKeys.push(day);
    for (const [actor, c] of Object.entries(actors)) {
      const a = (agg[actor] ??= {
        statusMoves: 0,
        toDone: 0,
        creates: 0,
        updates: 0,
        edits: 0,
        total: 0,
        perDay: {},
      });
      a.statusMoves += c.statusMoves;
      a.toDone += c.toDone;
      a.creates += c.creates;
      a.updates += c.updates;
      a.edits += c.edits;
      a.total += c.total;
      a.perDay[day] = (a.perDay[day] ?? 0) + c.total;
    }
  }
  dayKeys.sort();
  return { agg, dayKeys };
}

/** Projects received in the window — bulk-import rows excluded. */
export function receivedInWin(ins: Insights, w: Win): number {
  let sum = 0;
  for (const [day, n] of Object.entries(ins.newPerDay)) {
    if (!inWin(day, w)) continue;
    sum += Math.max(0, n - (ins.importPerDay[day] ?? 0));
  }
  return sum;
}

/** Received on one day — bulk-import rows excluded. */
export function receivedOn(ins: Insights, day: string): number {
  return Math.max(0, (ins.newPerDay[day] ?? 0) - (ins.importPerDay[day] ?? 0));
}

/** →Done moves in the window, team-wide or for one person. */
export function finishedInWin(ins: Insights, w: Win, person?: string | null): number {
  const { agg } = teamAgg(ins, w);
  if (person && person !== 'all') return agg[person]?.toDone ?? 0;
  return Object.values(agg).reduce((s, a) => s + a.toDone, 0);
}

/** One field summed across every actor on a single day. */
export function sumOn(ins: Insights, day: string, field: keyof ActorDay): number {
  const actors = ins.dayActor[day] ?? {};
  return Object.values(actors).reduce((s, a) => s + (a[field] ?? 0), 0);
}

/** How many of `humans` did anything at all on `day`. */
export function activeHumansOn(ins: Insights, day: string): number {
  const actors = ins.dayActor[day] ?? {};
  return ins.humans.filter((h) => (actors[h]?.total ?? 0) > 0).length;
}

export interface FlowWeek {
  weekStart: string;
  received: number;
  finished: number;
}

/** Received vs finished per ISO week inside the window, oldest first. */
export function weeklyFlow(ins: Insights, w: Win, person?: string | null): FlowWeek[] {
  const weeks = new Map<string, FlowWeek>();
  const cell = (day: string) => {
    const wk = weekStartOf(day);
    const found = weeks.get(wk) ?? { weekStart: wk, received: 0, finished: 0 };
    weeks.set(wk, found);
    return found;
  };
  for (const day of Object.keys(ins.newPerDay)) {
    if (!inWin(day, w)) continue;
    cell(day).received += receivedOn(ins, day);
  }
  for (const [day, actors] of Object.entries(ins.dayActor)) {
    if (!inWin(day, w)) continue;
    cell(day).finished +=
      person && person !== 'all'
        ? (actors[person]?.toDone ?? 0)
        : Object.values(actors).reduce((s, c) => s + c.toDone, 0);
  }
  return [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

/** The needs-attention list: parked rows are not stuck rows. */
export function attentionList(ins: Insights, limit: number): StuckRow[] {
  return ins.stuck.filter((r) => r.stage !== SCOPE_STAGE).slice(0, limit);
}
