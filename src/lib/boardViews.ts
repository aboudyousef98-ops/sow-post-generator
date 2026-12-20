// Board view logic — grouping, aging, install-date mirroring and view presets
// (_STUDY_board_benchmark.md Tier 1). Pure functions only: BoardTab owns the
// state, this file owns the rules so they can be tested without a DOM.

import type { BoardActivity, BoardLabel, BoardProject, LabelColumnKey } from '../board/types';
import type { InstallFeedback } from '../types';
import {
  isOutOfScopeLabel,
  isPredesignLabel,
  isReviewLabel,
  labelById,
  labelsFor,
  outOfScopeStatusIds,
  positionForMove,
  predesignStatusIds,
  reviewStatusIds,
  type LinkedPosts,
} from './board';
import type { BoardSection } from './teamPerms';

// ---- filters ----------------------------------------------------------------
// Lives here (not in BoardTab) so the presets below can be unit-tested.

export interface Filters {
  search: string;
  coordinators: string[];
  statusIds: string[];
  phaseIds: string[];
  mine: boolean;
  showArchived: boolean;
  /** Designed-date range, ISO 'YYYY-MM-DD' ('' = no bound). */
  dateFrom: string;
  dateTo: string;
  /** Only rows the aging rule flags — pairs with the Needs-attention preset. */
  staleOnly: boolean;
  /**
   * Only rows that are unrated AND install within the next INSTALL_SOON_DAYS
   * (Aboud 2026-11-23) — the "a job is about to install and nobody has sized
   * the SOW effort" risk.
   */
  unratedInstallSoon: boolean;
  /**
   * Drop cancelled projects from the board entirely (Aboud 2026-11-24). They
   * only surface in Out of SOW scope, so this clears them from that section.
   * Default off.
   */
  hideCancelled: boolean;
  /** Only rows with `redesign === 'confirmed'` (Aboud 2026-11-29). */
  redesignConfirmed: boolean;
  /**
   * Widens the `redesignConfirmed` filter to also show 'possible' rows
   * (Aboud 2026-11-30). Inert on its own — only matters while
   * `redesignConfirmed` is on, same as unchecking a sub-filter would be.
   */
  redesignIncludePossible: boolean;
}

export const NO_FILTERS: Filters = {
  search: '',
  coordinators: [],
  statusIds: [],
  phaseIds: [],
  mine: false,
  showArchived: false,
  dateFrom: '',
  dateTo: '',
  staleOnly: false,
  unratedInstallSoon: false,
  hideCancelled: false,
  redesignConfirmed: false,
  redesignIncludePossible: false,
};

/** True when any filter is narrowing the board — drives the "Filter on" chip. */
export function anyFilterActive(f: Filters): boolean {
  return (
    f.search.trim() !== '' ||
    f.mine ||
    f.showArchived ||
    f.staleOnly ||
    f.unratedInstallSoon ||
    f.hideCancelled ||
    f.redesignConfirmed ||
    f.redesignIncludePossible ||
    f.dateFrom !== '' ||
    f.dateTo !== '' ||
    f.coordinators.length > 0 ||
    f.statusIds.length > 0 ||
    f.phaseIds.length > 0
  );
}

/**
 * Is this person ON this row — as the SOW coordinator, or as the SVT partner
 * paired with them (Aboud 2026-12-07)?
 *
 * The one rule behind BOTH people filters, which is why it lives here rather
 * than inline twice: "My projects" asks it about the signed-in name, and the
 * Person filter asks it about a picked one. A pre-design project has two
 * owners now, and a filter that only knew about the coordinator hid half of
 * each pair's work from the other half.
 *
 * Matched on the TRIMMED display name, the same roster-display-name convention
 * `coordinator`/`reviewer`/`svtPartner` all use. An empty name matches nothing
 * — otherwise "nobody" would select every unassigned row.
 */
export function matchesPerson(
  project: Pick<BoardProject, 'coordinator' | 'svtPartner'>,
  name: string,
): boolean {
  const who = name.trim();
  if (!who) return false;
  return project.coordinator.trim() === who || (project.svtPartner ?? '').trim() === who;
}

/**
 * Is this row one of MY projects — the "Mine" view / "My projects" toggle,
 * web AND phone (Aboud 2026-12-20)?
 *
 * Everything `matchesPerson` counts (SOW coordinator, SVT partner) PLUS the
 * Reviewer: a project I review is my work too, and Mine used to hide it from
 * me. Deliberately a separate function — the Person filter keeps asking
 * `matchesPerson` alone, so picking a name still means "coordinator or SVT
 * partner", unchanged.
 *
 * Same matching as `matchesPerson`: trimmed roster display name, an empty
 * name matches nothing. One row, one boolean — someone who is coordinator
 * AND reviewer is simply a match, never counted twice.
 */
export function isMine(
  project: Pick<BoardProject, 'coordinator' | 'svtPartner' | 'reviewer'>,
  name: string,
): boolean {
  const who = name.trim();
  if (!who) return false;
  return matchesPerson(project, who) || (project.reviewer ?? '').trim() === who;
}

// ---- install date (READ-ONLY mirror of the linked post) ---------------------

/**
 * The install date the board SHOWS for a project, mirrored from its linked
 * post — posted beats draft, exactly the precedence Daily Progress uses
 * (lib/dailyProgress.ts).
 *
 * The board never writes this back: "the board controls Compose, never the
 * opposite" is Aboud's locked rule (2026-10-02), so the column is display-only.
 */
export function installDateOf(lp: LinkedPosts | undefined): string | null {
  // `sf?.` on purpose — old/partial records in the wild may not carry it.
  const iso = lp?.posted?.sf?.installScheduledDate || lp?.draft?.sf?.installScheduledDate || '';
  return iso || null;
}

/** Same posted-beats-draft precedence as `installDateOf` (Aboud / SOW Bot, 2026-11-27). */
export function installFeedbackOf(lp: LinkedPosts | undefined): InstallFeedback | null {
  return lp?.posted?.installFeedback ?? lp?.draft?.installFeedback ?? null;
}

// ---- aging ------------------------------------------------------------------

export type AgingState = 'none' | 'stale' | 'overdue';

export const STALE_DAYS = 14;

/** Whole days from an ISO date (or timestamp) to `todayIso`. Negative = future. */
export function daysSince(iso: string, todayIso: string): number {
  const then = Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
  const now = Date.parse(todayIso.slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(then) || Number.isNaN(now)) return 0;
  return Math.round((now - then) / 86_400_000);
}

/**
 * Why a row deserves a second look.
 * - `overdue`: its install date has already passed and it is still active.
 * - `stale`: nobody has touched it in STALE_DAYS.
 * `overdue` wins — a missed install is the louder problem.
 */
export function agingState(
  project: BoardProject,
  installIso: string | null,
  todayIso: string,
  staleDays: number = STALE_DAYS,
): AgingState {
  if (installIso && daysSince(installIso, todayIso) > 0) return 'overdue';
  if (daysSince(project.updatedAt, todayIso) >= staleDays) return 'stale';
  return 'none';
}

/**
 * The "Needs attention" filter (`Filters.staleOnly`) for one row: aging says
 * stale or overdue, and the row is not cancelled — a cancelled project is
 * parked and never flagged (Aboud 2026-11-24). Extracted from BoardTab's
 * filter chain on 2026-12-18 (Phase 2.3) so the phone board's preset asks the
 * very same question; `installIso` is the linked post's date (installDateOf).
 */
export function needsAttention(
  project: BoardProject,
  installIso: string | null,
  todayIso: string,
  cancelledIds: Set<string>,
): boolean {
  return !(project.statusId && cancelledIds.has(project.statusId)) && agingState(project, installIso, todayIso) !== 'none';
}

/**
 * Soonest install first, rows with no install date LAST, the incoming order
 * kept among equals — the web's "Scheduled" preset sort (the Install date
 * column's `sortUndefined: 'last'`, a stable sort), for lists that have no
 * TanStack table behind them (the phone board, Phase 2.3). Copies; never
 * sorts the caller's array in place.
 */
export function sortByInstallDate(
  projects: BoardProject[],
  installOf: (p: BoardProject) => string | null | undefined,
): BoardProject[] {
  return projects
    .map((p, i) => ({ p, i, d: installOf(p) || '' }))
    .sort((a, b) => (a.d && b.d ? a.d.localeCompare(b.d) : a.d ? -1 : b.d ? 1 : 0) || a.i - b.i)
    .map((x) => x.p);
}

export function agingTitle(state: AgingState, project: BoardProject, installIso: string | null, todayIso: string): string {
  if (state === 'overdue') return `Install date passed ${daysSince(installIso ?? '', todayIso)} day(s) ago`;
  if (state === 'stale') return `No change in ${daysSince(project.updatedAt, todayIso)} days`;
  return '';
}

// ---- unrated + installing soon (Aboud 2026-11-23, item 6) -------------------

export const INSTALL_SOON_DAYS = 7;

/**
 * A row that has no rating yet AND whose install date is today or within the
 * next `withinDays` days. `daysSince(install, today)` is negative for a future
 * install, so "soon" is the band `[-withinDays, 0]` — an install already in the
 * past is `overdue`, a different (louder) problem, and is not flagged here.
 */
export function isUnratedInstallSoon(
  project: BoardProject,
  installIso: string | null,
  todayIso: string,
  withinDays: number = INSTALL_SOON_DAYS,
): boolean {
  if (project.rating != null) return false;
  if (!installIso) return false;
  const d = daysSince(installIso, todayIso);
  return d <= 0 && d >= -withinDays;
}

// ---- Redesign staleness (Aboud 2026-11-30) -----------------------------------

export const REDESIGN_STALE_DAYS = 7;

/**
 * A "Possible" redesign nobody has touched in `REDESIGN_STALE_DAYS` — dims the
 * chip rather than hiding it, since it is still a live flag, just an aging
 * one. Confirmed never goes stale (it is a settled fact, not a lead to chase).
 */
export function isRedesignStale(
  project: Pick<BoardProject, 'redesign' | 'redesignUpdatedAt'>,
  todayIso: string,
  staleDays: number = REDESIGN_STALE_DAYS,
): boolean {
  if (project.redesign !== 'possible' || !project.redesignUpdatedAt) return false;
  return daysSince(project.redesignUpdatedAt, todayIso) >= staleDays;
}

export function installSoonTitle(installIso: string | null, todayIso: string): string {
  if (!installIso) return '';
  const d = -daysSince(installIso, todayIso); // days until install
  const when = d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`;
  return `Not rated — installs ${when}`;
}

// ---- days in status (Aboud 2026-11-23, item 9) ------------------------------

/**
 * When a project last entered its current status, read from the activity log
 * (the newest `update` entry whose changes touched `statusId`). Null when the
 * log has no status change for it — the row has been in one status since it was
 * created, or the entry was evicted past the 5,000-entry cap.
 */
export function statusChangedAt(activity: BoardActivity[], projectId: string): string | null {
  let best: string | null = null;
  for (const a of activity) {
    if (a.projectId !== projectId) continue;
    if (a.action === 'update' && a.changes && 'statusId' in a.changes && (!best || a.at > best)) best = a.at;
  }
  return best;
}

/**
 * Whole days the project has sat in its current status. Falls back to the
 * creation date when the log has no status change (documented as a fallback so
 * a number is always shown). Null only when neither date is parseable.
 */
export function daysInStatus(activity: BoardActivity[], project: BoardProject, todayIso: string): number | null {
  const at = statusChangedAt(activity, project.id) ?? project.createdAt;
  if (!at) return null;
  return daysSince(at, todayIso);
}

// ---- coordinator load (Aboud 2026-11-23, item 8) ----------------------------

export interface CoordinatorLoad {
  /** Active rows + Pre-Design rows that are not Done, assigned to this person. */
  load: number;
  /** The daily assignment ceiling (the bot's "max 3 per coordinator"). */
  cap: number;
}

/** The bot assigns at most this many projects per coordinator per day. */
export const COORDINATOR_DAILY_CAP = 3;

/** Pre-Design sub-status ids that count as finished (by id or by the name "Done"). */
function predesignDoneIds(labels: BoardLabel[]): Set<string> {
  return new Set(
    labels
      .filter((l) => l.columnKey === 'predesign' && (l.id === 'predesign-done' || l.name.trim().toLowerCase() === 'done'))
      .map((l) => l.id),
  );
}

/**
 * Per-coordinator workload: active rows plus Pre-Design rows that are not yet
 * Done. Unassigned ('') is skipped. Deleted/archived rows are excluded. The
 * cap is the same on every entry; the UI shows it as "Anas 2/3".
 */
export function coordinatorLoads(
  projects: BoardProject[],
  labels: BoardLabel[],
  cap: number = COORDINATOR_DAILY_CAP,
): Map<string, CoordinatorLoad> {
  const live = projects.filter((p) => !p.deletedAt && !p.archivedAt);
  const sections = splitSections(live, labels);
  const doneIds = predesignDoneIds(labels);
  const counts = new Map<string, number>();
  const bump = (name: string) => {
    const n = name.trim();
    if (!n) return;
    counts.set(n, (counts.get(n) ?? 0) + 1);
  };
  for (const p of sections.active) bump(p.coordinator);
  for (const p of sections.preDesign) {
    if (!(p.preDesignStatusId && doneIds.has(p.preDesignStatusId))) bump(p.coordinator);
  }
  const out = new Map<string, CoordinatorLoad>();
  for (const [name, load] of counts) out.set(name, { load, cap });
  return out;
}

// ---- board sections ---------------------------------------------------------

export interface BoardSections {
  /** The pipeline — the main table, in the order it came in. */
  active: BoardProject[];
  /**
   * Parked, not our scope (Hold / Sonnen / ENPHASE by default). Its own
   * section between active and Completed: on the board, but out of the way.
   */
  outOfScope: BoardProject[];
  /**
   * Waiting on an installation review — its own section directly under the
   * active table, so work in review stays close to work in progress
   * (Aboud 2026-11-03).
   */
  installReview: BoardProject[];
  /**
   * Pre-design analysis in progress (Aboud 2026-11-15, the SVT collab
   * taskforce) — its own section between the active table and Installation
   * Review, carrying the per-project sub-status column.
   */
  preDesign: BoardProject[];
  /** Status counts as done. */
  completed: BoardProject[];
}

/**
 * Which section ONE status label puts a row in — the single-row answer to the
 * question `splitSections` answers for a whole list, in the SAME precedence
 * (done, review, pre-design, out-of-scope).
 *
 * Moved here from a private copy in board/BoardTab.tsx on 2026-12-08 (stage C
 * of the SVT collab), which is what closes the SPEC-GAP flagged in
 * lib/teamPerms: the permission functions are all asked "which section?", and
 * two files answering that from two unions is exactly how an access rule
 * drifts from the table it is meant to describe. `BoardSection` lives in
 * teamPerms, this derives it, and the desktop board, the mobile board and the
 * permission checks now all read the one answer.
 *
 * ⚠ netlify/functions/lib/botBoard.ts keeps its own `Section` — the
 * established client/server mirror (its 'completed' is this 'done'). That one
 * is deliberate; a server file cannot import src/.
 */
export function sectionOf(label: BoardLabel | undefined): BoardSection {
  if (label?.isDone) return 'done';
  if (isReviewLabel(label)) return 'review';
  if (isPredesignLabel(label)) return 'predesign';
  if (isOutOfScopeLabel(label)) return 'scope';
  return 'active';
}

/** `sectionOf` for a row — the form every permission check actually wants. */
export function sectionForProject(
  labels: BoardLabel[],
  project: Pick<BoardProject, 'statusId'>,
): BoardSection {
  return sectionOf(labelById(labels, project.statusId));
}

/**
 * Split the visible rows into the board's three sections (Aboud 2026-10-19:
 * the out-of-scope statuses "are disturbing our board").
 *
 * `active` keeps the incoming order — whatever sort or manual drag produced it.
 * The other two sections are most-recently-touched first, because `updatedAt`
 * moves when the status flips, so the row that just left the pipeline is on top.
 */
export function splitSections(projects: BoardProject[], labels: BoardLabel[]): BoardSections {
  const doneIds = new Set(labels.filter((l) => l.isDone).map((l) => l.id));
  const scopeIds = outOfScopeStatusIds(labels);
  const reviewIds = reviewStatusIds(labels);
  const predesignIds = predesignStatusIds(labels);
  const active: BoardProject[] = [];
  const outOfScope: BoardProject[] = [];
  const installReview: BoardProject[] = [];
  const preDesign: BoardProject[] = [];
  const completed: BoardProject[] = [];
  for (const p of projects) {
    // Done is checked first — see isOutOfScopeLabel for why it wins. Review
    // then beats pre-design, and both beat out-of-scope: each is the more
    // specific statement about a row.
    if (p.statusId && doneIds.has(p.statusId)) completed.push(p);
    else if (p.statusId && reviewIds.has(p.statusId)) installReview.push(p);
    else if (p.statusId && predesignIds.has(p.statusId)) preDesign.push(p);
    else if (p.statusId && scopeIds.has(p.statusId)) outOfScope.push(p);
    else active.push(p);
  }
  const recentFirst = (a: BoardProject, b: BoardProject) => b.updatedAt.localeCompare(a.updatedAt);
  completed.sort(recentFirst);
  outOfScope.sort(recentFirst);
  installReview.sort(recentFirst);
  // Pre-Design is NOT sorted most-recent-first any more (Aboud 2026-11-17):
  // it is a table the team works in rather than an archive they look things up
  // in, so it keeps the caller's `position` order and is ranked by sub-status
  // in BoardTab, exactly like the active table. Rows that reshuffle on every
  // edit cannot be dragged into an order that means anything.
  return { active, installReview, preDesign, outOfScope, completed };
}

// ---- always-ordered board ---------------------------------------------------

/**
 * Order rows by status, newest-manual-order first inside each status.
 *
 * Aboud 2026-11-05: "I know I can sort them by clicking on the sort feature on
 * the status column, but my coworkers wanted a always ordered board." So the
 * board arrives ordered rather than waiting for a click.
 *
 * The rank is the team's OWN label order (`sortOrder`, editable with the ↑/↓
 * in Edit labels) — not a list hardcoded here. Putting "Working on it" at the
 * top and "New project" at the bottom is therefore a thing Aboud does once in
 * the UI, and Group-by-Status inherits the same order for free.
 *
 * `position` descending is the tie-break, so the manual drag order still
 * decides WITHIN a status band — the same value the ungrouped board uses.
 * A row with no status, or one carrying an archived/unknown label, sorts last:
 * it cannot be ranked, and silently ranking it first would be a lie.
 */
export function sortByStatus(projects: BoardProject[], labels: BoardLabel[]): BoardProject[] {
  return sortByLabelRank(projects, labels, 'status', (p) => p.statusId);
}

/**
 * The same rule for the Pre-Design section, ranked by its sub-status (Aboud
 * 2026-11-17: the Pre-Design table behaves like the Active one, "same same").
 *
 * It has to be the SUB-status: every row in that section shares the Pre-Design
 * status, so ranking by status would leave one flat band and the drag order
 * would be the only thing saying anything — which is not what the team reads
 * the table for. Working on it / Pending / Done is.
 */
export function sortByPreDesignStatus(projects: BoardProject[], labels: BoardLabel[]): BoardProject[] {
  return sortByLabelRank(projects, labels, 'predesign', (p) => p.preDesignStatusId ?? null);
}

/** Rank by a label column's own sortOrder, manual drag order as the tie-break. */
function sortByLabelRank(
  projects: BoardProject[],
  labels: BoardLabel[],
  columnKey: LabelColumnKey,
  idOf: BandOf,
): BoardProject[] {
  const rank = new Map(labels.filter((l) => l.columnKey === columnKey).map((l) => [l.id, l.sortOrder]));
  const rankOf = (p: BoardProject) => {
    const id = idOf(p);
    return id && rank.has(id) ? (rank.get(id) as number) : Number.POSITIVE_INFINITY;
  };
  // Copy first: this is handed straight to the table, and sorting the caller's
  // array in place would mutate a memo's input.
  return [...projects].sort((a, b) => rankOf(a) - rankOf(b) || b.position - a.position);
}

// ---- grouping ---------------------------------------------------------------

export type GroupKey = 'none' | 'status' | 'coordinator' | 'reviewer' | 'phase';

export const GROUP_OPTIONS: { key: GroupKey; label: string }[] = [
  { key: 'none', label: 'No grouping' },
  { key: 'status', label: 'Status' },
  { key: 'coordinator', label: 'SOW coordinator' },
  { key: 'reviewer', label: 'Reviewer' },
  { key: 'phase', label: 'Design/Schedule' },
];

export interface BoardGroup {
  /** Stable key for React and for the collapse set. */
  key: string;
  title: string;
  /** Label swatch colour, for status/phase groups. */
  color?: string;
  rows: BoardProject[];
}

const UNSET = '__unset__';

/**
 * Split rows into ordered groups. Row order WITHIN a group is preserved, so
 * whatever sort or manual order came in still holds.
 *
 * Label groups follow the label sortOrder; coordinator groups are alphabetical.
 * The "not set" bucket is always last, and empty groups are dropped.
 */
export function groupProjects(projects: BoardProject[], by: GroupKey, labels: BoardLabel[]): BoardGroup[] {
  if (by === 'none') return [{ key: 'all', title: '', rows: projects }];

  const buckets = new Map<string, BoardProject[]>();
  const push = (k: string, p: BoardProject) => {
    const cur = buckets.get(k);
    if (cur) cur.push(p);
    else buckets.set(k, [p]);
  };

  // The two people columns group the same way: by display name, Unassigned last.
  const isPerson = by === 'coordinator' || by === 'reviewer';
  for (const p of projects) {
    if (isPerson) push((by === 'coordinator' ? p.coordinator : (p.reviewer ?? '')).trim() || UNSET, p);
    else push((by === 'status' ? p.statusId : p.phaseId) || UNSET, p);
  }

  const out: BoardGroup[] = [];
  if (isPerson) {
    for (const name of [...buckets.keys()].filter((k) => k !== UNSET).sort((a, b) => a.localeCompare(b))) {
      out.push({ key: name, title: name, rows: buckets.get(name)! });
    }
    const none = buckets.get(UNSET);
    if (none) out.push({ key: UNSET, title: 'Unassigned', rows: none });
    return out;
  }

  // status / phase — in the team's own label order, archived labels included
  // (a row can still carry one) but ordered after the live ones.
  const columnKey = by === 'status' ? 'status' : 'phase';
  const ordered = labelsFor(labels, columnKey).map((l) => l.id);
  const extras = [...buckets.keys()].filter((k) => k !== UNSET && !ordered.includes(k));
  for (const id of [...ordered, ...extras]) {
    const rows = buckets.get(id);
    if (!rows) continue;
    const label = labelById(labels, id);
    out.push({ key: id, title: label?.name ?? 'Unknown', color: label?.color, rows });
  }
  const none = buckets.get(UNSET);
  if (none) out.push({ key: UNSET, title: 'Not set', rows: none });
  return out;
}

// ---- view presets -----------------------------------------------------------

export interface ViewPreset {
  id: string;
  label: string;
  title: string;
  /** Applied on top of NO_FILTERS — a preset always starts from a clean slate. */
  patch: Partial<Filters>;
  /**
   * Column sort to apply alongside the filters (TanStack SortingState shape).
   * Presets without one leave whatever sort is already on the table alone.
   */
  sort?: { id: string; desc: boolean }[];
}

/**
 * The handful of one-click views worth having. Deliberately NOT a saved-views
 * engine — Aboud's standing preference is simple and manual
 * (see memory `aboud-prefers-simple-ui`).
 */
export function viewPresets(labels: BoardLabel[]): ViewPreset[] {
  const presets: ViewPreset[] = [
    { id: 'all', label: 'All active', title: 'Clear every filter', patch: {} },
    // "or am paired on" since 2026-12-07, "review" since 2026-12-20: `mine`
    // matches `isMine` (coordinator, SVT partner or Reviewer).
    { id: 'mine', label: 'Mine', title: 'Projects I coordinate, review or am paired on', patch: { mine: true } },
  ];
  const design = labelsFor(labels, 'phase').find((l) => l.id === 'phase-design');
  if (design) {
    presets.push({
      id: 'needs-schedule',
      label: `Needs scheduling`,
      title: `Still in ${design.name} — no schedule yet`,
      patch: { phaseIds: [design.id] },
    });
  }
  const schedule = labelsFor(labels, 'phase').find((l) => l.id === 'phase-schedule');
  if (schedule) {
    presets.push({
      id: 'scheduled',
      label: 'Scheduled',
      title: `In ${schedule.name} — soonest install first`,
      patch: { phaseIds: [schedule.id] },
      // Rows with no install date yet sort last (the column's sortUndefined).
      sort: [{ id: 'installDate', desc: false }],
    });
  }
  presets.push({
    id: 'attention',
    label: 'Needs attention',
    title: `Install date passed, or untouched for ${STALE_DAYS} days`,
    patch: { staleOnly: true },
  });
  return presets;
}

/** True when the current filters are exactly this preset — drives the "on" pill. */
export function isPresetActive(filters: Filters, preset: ViewPreset): boolean {
  const target: Filters = { ...NO_FILTERS, ...preset.patch };
  return (
    filters.search.trim() === target.search &&
    filters.mine === target.mine &&
    filters.showArchived === target.showArchived &&
    filters.staleOnly === target.staleOnly &&
    filters.unratedInstallSoon === target.unratedInstallSoon &&
    filters.hideCancelled === target.hideCancelled &&
    filters.redesignConfirmed === target.redesignConfirmed &&
    filters.redesignIncludePossible === target.redesignIncludePossible &&
    filters.dateFrom === target.dateFrom &&
    filters.dateTo === target.dateTo &&
    same(filters.coordinators, target.coordinators) &&
    same(filters.statusIds, target.statusIds) &&
    same(filters.phaseIds, target.phaseIds)
  );
}

function same(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
}

// ---- bulk edit --------------------------------------------------------------

/** Rows a bulk action will touch: selected ids that are still on screen. */
export function selectedRows(rows: BoardProject[], selected: Record<string, boolean>): BoardProject[] {
  return rows.filter((p) => selected[p.id]);
}

/**
 * The ids from `anchorId` to `targetId` inclusive, in DISPLAYED order — what
 * Shift-click selects (Aboud 2026-11-05).
 *
 * Order-agnostic: clicking above the anchor selects upwards just as clicking
 * below selects downwards, which is what every file list does.
 *
 * Returns just the target when there is no anchor yet (the first click of a
 * session) or when the anchor has since scrolled out of the filtered set —
 * a Shift-click that silently selects nothing would read as broken.
 */
export function idsBetween(rows: BoardProject[], anchorId: string | null, targetId: string): string[] {
  const to = rows.findIndex((p) => p.id === targetId);
  if (to < 0) return [];
  const from = anchorId ? rows.findIndex((p) => p.id === anchorId) : -1;
  if (from < 0) return [targetId];
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  return rows.slice(lo, hi + 1).map((p) => p.id);
}

/**
 * Rows sharing one status, in displayed order — the band a drag is allowed to
 * move within while auto-sort is on (Aboud 2026-11-05: keep auto-sort, drag
 * inside the band).
 *
 * Auto-sort groups by status rank first, so a band is always contiguous; this
 * returns the slice rather than a filter so the caller can reason about
 * neighbours without re-deriving the order.
 */
export function statusBand(rows: BoardProject[], statusId: string | null): BoardProject[] {
  return rows.filter((p) => p.statusId === statusId);
}

/**
 * What a row is ranked by — its status, by default.
 *
 * The Pre-Design section passes the sub-status instead (Aboud 2026-11-17):
 * every row in that section shares one status, so banding by status there
 * would be one undifferentiated band, and the sub-status is what actually
 * orders the table.
 */
export type BandOf = (p: BoardProject) => string | null;

const BY_STATUS: BandOf = (p) => p.statusId;

/**
 * The new `position` for a row dragged onto another row, or null when the move
 * is not allowed.
 *
 * Auto-sort ranks by status first, so a row can only be reordered WITHIN its
 * own status. A drop onto a different band is refused outright rather than
 * approximated — dnd-kit then springs the row back, which is the honest
 * outcome: the status decides where it lives, and dragging does not change
 * the status.
 *
 * The midpoint is computed against the BAND, not the whole table. Measuring
 * against the full list would put the row between neighbours from other
 * status groups, whose positions say nothing about this one.
 *
 * `bandOf` says what a band IS — the status by default, the Pre-Design
 * sub-status for that section (2026-11-17). Everything above holds either
 * way: whatever ranks the table is what a drag may not cross.
 */
export function bandMove(
  rows: BoardProject[],
  activeId: string,
  overId: string,
  bandOf: BandOf = BY_STATUS,
): number | null {
  const from = rows.find((p) => p.id === activeId);
  const to = rows.find((p) => p.id === overId);
  if (!from || !to || from.id === to.id) return null;
  if (bandOf(from) !== bandOf(to)) return null;
  const band = rows.filter((p) => bandOf(p) === bandOf(from));
  const oldIndex = band.indexOf(from);
  const newIndex = band.indexOf(to);
  // positionForMove takes an INSERT-BEFORE index ("the drop line sits here"),
  // which is what the old hand-rolled pointer drag produced. dnd-kit's
  // sortable instead reports the row you are hovering, i.e. arrayMove
  // semantics: the dragged row ends up AT that index. Dragging downwards
  // therefore needs one more, or the row lands a slot short of where it was
  // dropped.
  return positionForMove(band, oldIndex, newIndex > oldIndex ? newIndex + 1 : newIndex);
}

// ---- active-filter chips (Aboud 2026-12-01, toolbar phase 2) ----------------
//
// The ten filter controls moved behind one Filter button; what IS set shows as
// removable chips under the toolbar. Each chip carries the patch that clears
// exactly itself — so removing "Coordinator: Omar" cannot also clear the date
// range, which is what a single "Filter on — clear" button forced before.
// `search` is deliberately NOT a chip: the search box is its own visible,
// clearable control right next to these.

export interface FilterChip {
  key: string;
  label: string;
  /** Applied over the current filters to remove just this chip. */
  patch: Partial<Filters>;
}

export function filterChips(filters: Filters, labels: BoardLabel[]): FilterChip[] {
  const chips: FilterChip[] = [];
  const name = (id: string) => labelById(labels, id)?.name ?? id;

  for (const c of filters.coordinators) {
    chips.push({
      key: `coord:${c}`,
      // "Person", not "Coordinator", since 2026-12-07: the filter matches the
      // SOW coordinator OR the SVT partner (`matchesPerson`), and a chip that
      // still said "Coordinator" while showing a partner's pre-design rows
      // would be describing a filter the board no longer has.
      label: `Person: ${c}`,
      patch: { coordinators: filters.coordinators.filter((x) => x !== c) },
    });
  }
  for (const id of filters.statusIds) {
    chips.push({
      key: `status:${id}`,
      label: `Status: ${name(id)}`,
      patch: { statusIds: filters.statusIds.filter((x) => x !== id) },
    });
  }
  for (const id of filters.phaseIds) {
    chips.push({
      key: `phase:${id}`,
      label: `Design/Schedule: ${name(id)}`,
      patch: { phaseIds: filters.phaseIds.filter((x) => x !== id) },
    });
  }
  if (filters.mine) chips.push({ key: 'mine', label: 'My projects', patch: { mine: false } });
  if (filters.unratedInstallSoon)
    chips.push({ key: 'unrated-soon', label: 'Unrated + install soon', patch: { unratedInstallSoon: false } });
  if (filters.showArchived) chips.push({ key: 'archived', label: 'Showing archived', patch: { showArchived: false } });
  if (filters.hideCancelled)
    chips.push({ key: 'hide-cancelled', label: 'Hiding cancelled', patch: { hideCancelled: false } });
  if (filters.redesignConfirmed) {
    chips.push({
      key: 'redesign',
      // "+ Possible" only matters while Confirmed is on, so it reads as one
      // chip and clears as one chip — exactly how the pair behaves.
      label: filters.redesignIncludePossible ? 'Redesign: Confirmed + Possible' : 'Redesign: Confirmed',
      patch: { redesignConfirmed: false, redesignIncludePossible: false },
    });
  }
  if (filters.dateFrom || filters.dateTo) {
    chips.push({
      key: 'designed',
      label:
        filters.dateFrom && filters.dateTo
          ? `Designed ${filters.dateFrom} – ${filters.dateTo}`
          : filters.dateFrom
            ? `Designed from ${filters.dateFrom}`
            : `Designed until ${filters.dateTo}`,
      patch: { dateFrom: '', dateTo: '' },
    });
  }
  return chips;
}
