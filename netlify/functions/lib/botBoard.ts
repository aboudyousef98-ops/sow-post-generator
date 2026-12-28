// Pure board helpers for the bot API (Aboud 2026-11-23, items 15–17).
//
// The merge layer is already duplicated server/client in this repo on purpose
// (boardMerge.ts mirrors src/lib/board.mergeBoard). These helpers follow the
// same pattern: a small, self-contained server copy of the label/section/aging
// rules the API needs, so the function bundle never has to import the whole
// client tree. They operate on the loose blob shapes.

import { flagReasonsSummary } from './botFlagReasons';
import { type ProjectAhj, ahjSummary } from './botAhj';
import { type SfNotes, sfNotesSummary } from './botSfNotes';
import { type AddressSource, type BotAddressRow, effectiveAddress, humanSiteAddress, normAddress, sameAddress } from '../../../src/lib/botAddress';

export interface Label {
  id: string;
  columnKey: string;
  name: string;
  sortOrder?: number;
  isDefault?: boolean;
  isDone?: boolean;
  archived?: boolean;
  outOfScope?: boolean;
  review?: boolean;
  predesign?: boolean;
  /** Explicit "needs a reason" tick from Edit labels; absent = name default. */
  requiresNote?: boolean;
}

/**
 * Does moving a row INTO this status require a reason in the app? Server copy
 * of src/lib/updates.labelRequiresNote (keep the two in step): an explicit
 * tick wins; otherwise every status whose name starts with "Pending", plus
 * "Check with design team"; never a Done status. The bot API is NOT held to
 * the prompt — it reads this only to know when a wait is over.
 */
export function labelRequiresReason(label: Label | undefined): boolean {
  if (!label || label.columnKey !== 'status' || label.isDone) return false;
  if (typeof label.requiresNote === 'boolean') return label.requiresNote;
  const n = label.name.trim().toLowerCase();
  return n.startsWith('pending') || n === 'check with design team';
}

// ---- Redesign (Aboud 2026-11-29/30) -----------------------------------------
// Own copy of src/board/types.ts's string lists — the established
// client/server mirror pattern in this file (see the header comment).

export const REDESIGN_TYPES = [
  'Battery move',
  'Panel add/remove',
  'Existing-system removal',
  'Electrical (MPU/main breaker)',
  'HCO only',
  'AHJ-driven',
] as const;
export type RedesignType = (typeof REDESIGN_TYPES)[number];

export const REDESIGN_DRIVERS = ['homeowner', 'site', 'AHJ'] as const;
export type RedesignDriver = (typeof REDESIGN_DRIVERS)[number];

export const REDESIGN_WAITING_ON = ['homeowner', 'CLR', 'designer', 'AHJ', 'Solrite'] as const;
export type RedesignWaitingOn = (typeof REDESIGN_WAITING_ON)[number];

export const REDESIGN_HCO_SIGNED = ['yes', 'no', 'not-seen'] as const;
export type RedesignHcoSigned = (typeof REDESIGN_HCO_SIGNED)[number];

export interface RedesignHistoryEntry {
  value: 'confirmed' | 'possible' | null;
  note: string | null;
  source: string | null;
  at: string;
  by: string;
}

export interface Project {
  id: string;
  name: string;
  coordinator?: string;
  reviewer?: string;
  statusId?: string | null;
  phaseId?: string | null;
  preDesignStatusId?: string | null;
  /**
   * The SVT member paired with the SOW coordinator on this pre-design project
   * (Aboud 2026-12-07) — EXACTLY the `coordinator`/`reviewer` contract: a
   * roster display name, `''` = nobody, and OPTIONAL, because every row
   * written before that date has no such field. Read with `?? ''`.
   */
  svtPartner?: string;
  /**
   * Why the project was flagged for pre-design analysis — FLAG_REASONS ids
   * from lib/botFlagReasons, never labels. OPTIONAL: absent and `[]` both mean
   * "no reasons recorded". A READER must tolerate an unknown id from a newer
   * client or bot; a WRITER on this API may not send one.
   */
  flagReasons?: string[];
  rating?: number | null;
  position?: number;
  sourceUrl?: string;
  /**
   * The site address as SALESFORCE has it (item 8, 2026-12-09) — bot-owned,
   * written only through the bot API. Distinct from the Compose-joined
   * `address` on a row, which humans own; the two are compared, never merged.
   */
  sfAddress?: string;
  /**
   * The card's main address written through the bot API (2026-12-20) — the
   * value a linked Compose draft adopts as its Site address by the rule in
   * src/lib/botAddress (fill when empty, never over a typed address unless
   * the bot asked). Humans never write it; they type in Compose.
   */
  address?: string;
  /** Set when the bot used `overwriteAddress: true` over a typed address — a
   *  linked draft takes each stamp once (src/lib/botAddress). */
  addressOverwriteAt?: string;
  /**
   * Who/what the project is waiting on and since when — written by the app's
   * reason prompt (src/lib/updates), cleared when the status moves to one
   * that does not require a reason. Read-only through the bot API.
   */
  waitingOn?: string;
  waitingSince?: string;
  requestedBy?: string;
  /**
   * Likely/confirmed scope change surfaced after design was already underway
   * (Aboud 2026-11-29) — absent means "none". Set exclusively via
   * `PATCH /projects/:id`; there is no board UI control for it.
   */
  redesign?: 'confirmed' | 'possible';
  redesignTypes?: RedesignType[];
  redesignDriver?: RedesignDriver;
  /** What changed — free text, shown on the board chip's hover. */
  redesignNote?: string;
  /** Slack permalink backing the note. */
  redesignSource?: string;
  redesignWaitingOn?: RedesignWaitingOn;
  redesignHcoSigned?: RedesignHcoSigned;
  /** SOW Bot's own "saw a conflict, did not overwrite" note. */
  redesignConflict?: string;
  /** Append-only, oldest first, capped — see applyRedesignPatch in bot.mts. */
  redesignHistory?: RedesignHistoryEntry[];
  /** Server-stamped whenever any field above changes. */
  redesignUpdatedAt?: string;
  /**
   * The five Salesforce note fields the Compose banner reads (SOW Bot
   * request, 2026-12-04). Two writers now: the board tab's "Import from
   * Salesforce" .xlsx flow, which may overwrite and clear, and
   * `PATCH`/`POST /projects` on this API, which may only FILL AN EMPTY
   * SECTION — see lib/botSfNotes for the whole rule.
   */
  sfNotes?: SfNotes;
  /** When sfNotes was last mirrored — the banner's "as of" line. */
  sfNotesAt?: string;
  /**
   * Structured AHJ (2026-12-09) — written only by this API's PATCH/POST
   * /projects, read by the Compose banner. Optional, no migration; replaced
   * whole on write, never merged. See lib/botAhj.
   */
  ahj?: ProjectAhj;
  createdAt?: string;
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  archivedAt?: string;
  schemaVersion?: number;
  [k: string]: unknown;
}

export interface Activity {
  id: string;
  projectId: string;
  actor?: string;
  action?: string;
  changes?: Record<string, { old: string; new: string }>;
  batchId?: string;
  source?: string;
  /** The caller's `X-Bot-Run-Id` — groups every write of one bot run. */
  runId?: string;
  /** `bot-request` / `bot-answered`: the comment that asked a bot. */
  updateId?: string;
  /** `bot-request` / `bot-answered`: that bot's handle (absent = `sowbot`, from before handles). */
  bot?: string;
  at: string;
}

export type Section = 'active' | 'predesign' | 'review' | 'scope' | 'completed';

const OUT_OF_SCOPE_NAMES = new Set(['hold', 'sonnen', 'enphase']);
const REVIEW_NAMES = new Set(['installation review']);
const PREDESIGN_NAMES = new Set(['pre-design', 'predesign', 'pre design']);

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Strict `YYYY-MM-DD`, the ONLY shape `BoardProject.designedDate` may hold
 * ("parse with lib/dates only" — src/board/types.ts). Rejects a real-looking
 * but impossible date: `2026-02-31` passes the regex and must not pass this,
 * or the board's date-range filter and chronological sort inherit a value
 * that no date picker could ever have produced.
 */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function labelById(labels: Label[], id: string | null | undefined): Label | undefined {
  return id ? labels.find((l) => l.id === id) : undefined;
}

export function labelName(labels: Label[], id: string | null | undefined): string | null {
  return labelById(labels, id)?.name ?? null;
}

/** Resolve a label by NAME within a column (case-insensitive) → id, or null. */
export function resolveLabelName(labels: Label[], columnKey: string, name: string): string | null {
  const want = norm(name);
  const hit = labels.find((l) => l.columnKey === columnKey && !l.archived && norm(l.name) === want);
  return hit?.id ?? null;
}

// Exported — run-sow-bot.mts reuses these exact two checks (its own
// "not Completed/Cancelled" project validation, 2026-11-27) rather than
// re-deriving a second definition of what those statuses mean.
export function isDone(l: Label | undefined): boolean {
  return !!l && l.columnKey === 'status' && !!l.isDone;
}
function isReview(l: Label | undefined): boolean {
  if (!l || l.columnKey !== 'status' || l.isDone) return false;
  if (typeof l.review === 'boolean') return l.review;
  return REVIEW_NAMES.has(norm(l.name));
}
function isPredesign(l: Label | undefined): boolean {
  if (!l || l.columnKey !== 'status' || l.isDone) return false;
  if (typeof l.predesign === 'boolean') return l.predesign;
  return PREDESIGN_NAMES.has(norm(l.name));
}
/** Mirror of board.ts isCancelledLabel — hardened, see isOutOfScope below. */
export function isCancelled(l: Label | undefined): boolean {
  return !!l && l.columnKey === 'status' && norm(l.name).startsWith('cancel');
}
function isOutOfScope(l: Label | undefined): boolean {
  if (!l || l.columnKey !== 'status' || l.isDone) return false;
  // Cancelled wins unconditionally, like isDone — see board.ts for why.
  if (isCancelled(l)) return true;
  if (typeof l.outOfScope === 'boolean') return l.outOfScope;
  return OUT_OF_SCOPE_NAMES.has(norm(l.name));
}

/** Mirror of splitSections' precedence: done → review → predesign → scope → active. */
export function sectionOf(labels: Label[], statusId: string | null | undefined): Section {
  const l = labelById(labels, statusId);
  if (isDone(l)) return 'completed';
  if (isReview(l)) return 'review';
  if (isPredesign(l)) return 'predesign';
  if (isOutOfScope(l)) return 'scope';
  return 'active';
}

/** Whole days from an ISO date/timestamp to `nowIso`. Negative = future. */
export function daysSince(iso: string, nowIso: string): number {
  const then = Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
  const now = Date.parse(nowIso.slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(then) || Number.isNaN(now)) return 0;
  return Math.round((now - then) / 86_400_000);
}

export interface DaysInStatus {
  days: number | null;
  /** 'activity' when read from a logged status change, 'created' on fallback. */
  source: 'activity' | 'created' | null;
}

/** Days the project has sat in its current status — newest logged status change,
 * creation date as the documented fallback (the log is capped at 5,000). */
export function daysInStatus(activity: Activity[], project: Project, nowIso: string): DaysInStatus {
  let at: string | null = null;
  for (const a of activity) {
    if (a.projectId !== project.id) continue;
    if (a.action === 'update' && a.changes && 'statusId' in a.changes && (!at || a.at > at)) at = a.at;
  }
  if (at) return { days: daysSince(at, nowIso), source: 'activity' };
  if (project.createdAt) return { days: daysSince(project.createdAt, nowIso), source: 'created' };
  return { days: null, source: null };
}

// ---- activity index (who set the status, when a HUMAN last touched the row) --

/** A note on the Updates thread, as far as the index needs to read one. */
export interface NoteLike {
  projectId?: string;
  by?: string;
  at?: string;
  editedAt?: string;
  editedBy?: string;
  deleted?: unknown;
}

export interface StatusSet {
  at: string | null;
  by: string | null;
  /** 'activity' = a logged status change, 'created' = the creation fallback. */
  source: 'activity' | 'created' | null;
}

export interface HumanActivity {
  at: string | null;
  by: string | null;
  /** Where the newest human touch was read from. */
  source: 'activity' | 'note' | 'row' | 'created' | null;
}

/**
 * Everything `serializeRow` needs from the activity log and the Updates
 * thread, gathered in ONE pass over each (item 5, 2026-12-09). `GET /board`
 * used to scan the whole 5,000-entry log once PER ROW for `daysInStatus`;
 * this is built once per request and each row is then a map lookup.
 */
export interface ActivityIndex {
  /** Newest logged status change per project. */
  statusSet: Map<string, { at: string; by: string | null }>;
  /** Newest human activity entry or human note per project. */
  human: Map<string, { at: string; by: string; source: 'activity' | 'note' }>;
  /** Lower-cased names that are a bot, not a person — see `botNameSet`. */
  botNames: ReadonlySet<string>;
}

const nameKey = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/**
 * Who counts as "the bot": every user that owns a LIVE (non-revoked) API
 * token, under both their display name and their username — rows and log
 * entries are stamped with the display name, but nothing here should break
 * if an older writer stamped the username instead.
 */
export function botNameSet(
  tokens: { username: string; revokedAt?: string }[],
  users: { username: string; displayName?: string }[],
): Set<string> {
  const owners = new Set(tokens.filter((t) => !t.revokedAt).map((t) => nameKey(t.username)));
  const out = new Set<string>();
  for (const u of users) {
    if (!owners.has(nameKey(u.username))) continue;
    out.add(nameKey(u.username));
    if (nameKey(u.displayName)) out.add(nameKey(u.displayName));
  }
  // A token whose user row is gone still names a bot.
  for (const o of owners) if (o) out.add(o);
  return out;
}

/**
 * Is this log entry something a PERSON did? No when the actor is a bot name,
 * and no for anything stamped `source: 'api'` — every bearer-lane write
 * carries it (so a since-revoked token's old entries stay "bot"), and so does
 * the "Run SOW Bot" button's `sow-bot-run` entry, which names the human who
 * clicked but is a request for the bot to work, not work on the row (Aboud).
 */
export function isHumanEntry(a: Activity, botNames: ReadonlySet<string>): boolean {
  if (a.source === 'api' || a.action === 'sow-bot-run') return false;
  const actor = nameKey(a.actor);
  return !!actor && !botNames.has(actor);
}

export function buildActivityIndex(
  activity: Activity[],
  updates: NoteLike[] = [],
  botNames: ReadonlySet<string> = new Set(),
): ActivityIndex {
  const statusSet: ActivityIndex['statusSet'] = new Map();
  const human: ActivityIndex['human'] = new Map();
  const seeHuman = (projectId: string, at: string, by: string, source: 'activity' | 'note') => {
    const cur = human.get(projectId);
    if (!cur || at > cur.at) human.set(projectId, { at, by, source });
  };
  for (const a of activity) {
    if (!a.projectId || !a.at) continue;
    if (a.action === 'update' && a.changes && 'statusId' in a.changes) {
      const cur = statusSet.get(a.projectId);
      if (!cur || a.at > cur.at) statusSet.set(a.projectId, { at: a.at, by: a.actor?.trim() || null });
    }
    if (isHumanEntry(a, botNames)) seeHuman(a.projectId, a.at, (a.actor ?? '').trim(), 'activity');
  }
  for (const u of updates) {
    // A deleted note is not counted here; the delete itself is in the log.
    if (!u.projectId || u.deleted) continue;
    if (u.at && nameKey(u.by) && !botNames.has(nameKey(u.by))) seeHuman(u.projectId, u.at, (u.by ?? '').trim(), 'note');
    if (u.editedAt && nameKey(u.editedBy) && !botNames.has(nameKey(u.editedBy))) {
      seeHuman(u.projectId, u.editedAt, (u.editedBy ?? '').trim(), 'note');
    }
  }
  return { statusSet, human, botNames };
}

/** Who put the row in its current status, and when — creation as fallback. */
export function statusSetOf(index: ActivityIndex, project: Project): StatusSet {
  const hit = index.statusSet.get(project.id);
  if (hit) return { at: hit.at, by: hit.by, source: 'activity' };
  if (project.createdAt) return { at: project.createdAt, by: project.createdBy?.trim() || null, source: 'created' };
  return { at: null, by: null, source: null };
}

/**
 * The newest thing a person did to the row: a human log entry, a human note,
 * the row's own `updatedAt` when a human wrote it last, and — only when none
 * of those exist (the log is capped) — its creation by a human.
 */
export function lastHumanActivityOf(index: ActivityIndex, project: Project): HumanActivity {
  let best: HumanActivity = { at: null, by: null, source: null };
  const hit = index.human.get(project.id);
  if (hit) best = { ...hit };
  const isHuman = (name: string | undefined) => !!nameKey(name) && !index.botNames.has(nameKey(name));
  if (project.updatedAt && isHuman(project.updatedBy) && (!best.at || project.updatedAt > best.at)) {
    best = { at: project.updatedAt, by: (project.updatedBy ?? '').trim(), source: 'row' };
  }
  if (!best.at && project.createdAt && isHuman(project.createdBy)) {
    best = { at: project.createdAt, by: (project.createdBy ?? '').trim(), source: 'created' };
  }
  return best;
}

// ---- Compose records join (install date + address are NOT on board rows) ----

interface RecordInstallFeedback {
  outcome?: string;
  whatChanged?: string[];
  notes?: string;
  link?: string;
  editedBy?: string;
  editedAt?: string;
}

interface RecordLike {
  projectId?: string | null;
  deletedAt?: string;
  status?: string;
  postedAt?: string;
  updatedAt?: string;
  sf?: { installScheduledDate?: string; siteAddress?: string; jurisdiction?: string; utility?: string };
  /** The bot address this record last adopted, and the overwrite stamp it
   *  last took (src/lib/botAddress) — read to tell typed from adopted. */
  botAddress?: string;
  botAddressAt?: string;
  /** Install feedback (Aboud / SOW Bot, 2026-11-27) — human-authored in
   *  Compose only. Read-only everywhere in the bot API; there is no PATCH
   *  surface for it anywhere in bot.mts, and it must never be added to one —
   *  SOW Bot's own request, enforced here by omission rather than a
   *  bypassable permission check. */
  installFeedback?: RecordInstallFeedback;
}

/** Same draft/posted resolution `linkFromRecords` and `installFeedbackOf`
 *  both need — written once so the precedence rule can't drift between them. */
function resolveRecord(records: RecordLike[], projectId: string): { draft?: RecordLike; posted?: RecordLike } {
  let draft: RecordLike | undefined;
  let posted: RecordLike | undefined;
  for (const r of records) {
    if (r.projectId !== projectId || r.deletedAt) continue;
    if (r.status === 'draft') {
      if (!draft || (r.updatedAt ?? '') > (draft.updatedAt ?? '')) draft = r;
    } else if (!posted || (r.postedAt ?? '') > (posted.postedAt ?? '')) {
      posted = r;
    }
  }
  return { draft, posted };
}

export interface RecordLink {
  installDate: string | null;
  /** The card's address as Compose shows it (or will) — see effectiveAddress. */
  address: string | null;
  /** `compose` = typed by a person, `bot` = written through this API. */
  addressSource?: AddressSource | null;
  /** The AHJ (city/county) SOW Bot's own note already surfaces as text — read
   *  here instead of re-deriving it from its own AHJ Registry lookup (Slack
   *  brainstorm 2026-11-26/27, idea #2). `null` when nothing is stored, the
   *  signal to fall back to that lookup. */
  jurisdiction: string | null;
  /** Electric utility (CenterPoint, Oncor, TNMP…) from the same `sf` record. */
  utility: string | null;
  /** Outcome only — the light field for every `GET /board` row. The full
   *  object (whatChanged/notes/link/editedBy/editedAt) is only ever returned
   *  one project at a time, via `installFeedbackOf` on `GET /projects/:id`. */
  installFeedbackOutcome: string | null;
}

/**
 * `row` (2026-12-20) — the board row, so the bot-written `address` counts: a
 * card with no Compose record yet, or a draft that has not adopted it yet,
 * reports what Compose will show. Without it, the Compose value alone.
 */
export function linkFromRecords(records: RecordLike[], projectId: string, row?: BotAddressRow): RecordLink {
  const { draft, posted } = resolveRecord(records, projectId);
  const installDate = posted?.sf?.installScheduledDate || draft?.sf?.installScheduledDate || null;
  const eff = effectiveAddress(posted, draft, row);
  const address = eff.address;
  const addressSource = eff.source;
  const jurisdiction = posted?.sf?.jurisdiction || draft?.sf?.jurisdiction || null;
  const utility = posted?.sf?.utility || draft?.sf?.utility || null;
  const installFeedbackOutcome = posted?.installFeedback?.outcome || draft?.installFeedback?.outcome || null;
  return { installDate, address, addressSource, jurisdiction, utility, installFeedbackOutcome };
}

/**
 * Where a bot address write stands against the linked Compose records
 * (2026-12-20): the address a PERSON typed (or the frozen one of a posted
 * record), '' when there is none, and whether it is frozen by a post.
 */
export function composeAddressOf(records: RecordLike[], projectId: string): { human: string; posted: boolean } {
  const { draft, posted } = resolveRecord(records, projectId);
  const postedSite = normAddress(posted?.sf?.siteAddress);
  if (postedSite) return { human: postedSite, posted: true };
  return { human: humanSiteAddress(draft), posted: false };
}

export interface InstallFeedbackApi {
  outcome: string;
  whatChanged: string[];
  notes: string | null;
  link: string | null;
  editedBy: string | null;
  editedAt: string | null;
}

/** The full install-feedback object for one project, `GET /projects/:id`
 *  only — `null` when nobody has picked an outcome yet, same "hidden until
 *  filled in" rule the card itself uses. */
export function installFeedbackOf(records: RecordLike[], projectId: string): InstallFeedbackApi | null {
  const { draft, posted } = resolveRecord(records, projectId);
  // Atomic, not per-field like linkFromRecords' install date/AHJ fallback —
  // outcome/whatChanged/notes/link describe ONE feedback entry, so posted
  // wins whole, never mixed field-by-field with draft's separate entry.
  const fb = posted?.installFeedback?.outcome ? posted.installFeedback : draft?.installFeedback;
  if (!fb?.outcome) return null;
  return {
    outcome: fb.outcome,
    whatChanged: fb.whatChanged ?? [],
    notes: fb.notes ?? null,
    link: fb.link ?? null,
    editedBy: fb.editedBy ?? null,
    editedAt: fb.editedAt ?? null,
  };
}

// ---- aging (server mirror of src/lib/boardViews.agingState) -----------------
//
// SOW Bot asked for this on the row itself (brainstorm 2026-11-26, idea #4) so
// it can filter `GET /board` directly instead of inferring staleness from
// daysInStatus, which answers a different question (time in THIS status, not
// time since any touch).

export type AgingState = 'none' | 'stale' | 'overdue';

export const STALE_DAYS = 14;

/** `overdue` wins over `stale` — a missed install is the louder problem. */
export function agingState(project: Project, installIso: string | null, nowIso: string, staleDays = STALE_DAYS): AgingState {
  if (installIso && daysSince(installIso, nowIso) > 0) return 'overdue';
  if (project.updatedAt && daysSince(project.updatedAt, nowIso) >= staleDays) return 'stale';
  return 'none';
}

export const REDESIGN_STALE_DAYS = 7;

/** Server mirror of src/lib/boardViews.isRedesignStale. */
export function isRedesignStale(project: Project, nowIso: string, staleDays = REDESIGN_STALE_DAYS): boolean {
  if (project.redesign !== 'possible' || !project.redesignUpdatedAt) return false;
  return daysSince(project.redesignUpdatedAt, nowIso) >= staleDays;
}

// ---- coordinator load (server mirror of src/lib/boardViews.coordinatorLoads) -
//
// SOW Bot asked for this on the row itself too (idea #1) rather than a
// separate endpoint, since it already pulls `GET /board` once per run.

export interface CoordinatorLoad {
  load: number;
  cap: number;
}

export const COORDINATOR_DAILY_CAP = 3;

function predesignDoneIds(labels: Label[]): Set<string> {
  return new Set(
    labels
      .filter((l) => l.columnKey === 'predesign' && (l.id === 'predesign-done' || l.name.trim().toLowerCase() === 'done'))
      .map((l) => l.id),
  );
}

/**
 * Per-coordinator workload across the WHOLE board — active rows plus
 * Pre-Design rows not yet Done — same rule the browser board uses for its
 * "Anas 2/3" chip. Always computed from the full project list, never the
 * filtered/paginated subset `GET /board` may be returning, so a `?status=`
 * or `?coordinator=` query never skews another coordinator's number.
 */
export function coordinatorLoads(projects: Project[], labels: Label[], cap: number = COORDINATOR_DAILY_CAP): Map<string, CoordinatorLoad> {
  const live = projects.filter((p) => !p.deletedAt && !p.archivedAt);
  const doneIds = predesignDoneIds(labels);
  const counts = new Map<string, number>();
  const bump = (name: string | undefined) => {
    const n = (name ?? '').trim();
    if (!n) return;
    counts.set(n, (counts.get(n) ?? 0) + 1);
  };
  for (const p of live) {
    const section = sectionOf(labels, p.statusId);
    if (section === 'active') bump(p.coordinator);
    else if (section === 'predesign' && !(p.preDesignStatusId && doneIds.has(p.preDesignStatusId))) bump(p.coordinator);
  }
  const out = new Map<string, CoordinatorLoad>();
  for (const [name, load] of counts) out.set(name, { load, cap });
  return out;
}

// ---- row serialization (the shape the bot reads) ----------------------------

export interface BoardRow {
  id: string;
  name: string;
  /** Joined read-only from the Compose record (human-owned). */
  address: string | null;
  /**
   * Where `address` came from (2026-12-20): `compose` = a person typed it in
   * Compose, `bot` = written through this API (`address` on POST/PATCH),
   * null when there is no address.
   */
  addressSource: AddressSource | null;
  /** The address as Salesforce has it — bot-owned, set through this API. */
  sfAddress: string | null;
  /** True when both addresses exist and disagree — see `addressMismatch`. */
  addressMismatch: boolean;
  section: Section;
  status: string | null;
  preDesignStatus: string | null;
  /**
   * The ONE status a reader should act on (item 6, 2026-12-09): the
   * Pre-Design sub-status label when `section` is `predesign` (falling back
   * to `status` if the row has none), otherwise `status`. A Pre-Design "Done"
   * here means the pre-design work is done — NOT that the project is
   * complete; only `section: "completed"` means that.
   */
  effectiveStatus: string | null;
  /**
   * Who or what the project is waiting on, and since when (item 9,
   * 2026-12-09) — set by a person in the app when they move a row into a
   * status that requires a reason; both null otherwise. `waitingOn` is free
   * text and may be null while `waitingSince` is set (they left it blank).
   */
  waitingOn: string | null;
  waitingSince: string | null;
  /**
   * Which half of the pipeline the row sits in — the label NAME, "Design" or
   * "Schedule", or null for a row nobody has placed yet (SOW Bot request,
   * 2026-12-04). Same story as `designedDate`: the board has had `phaseId` all
   * along, it was simply never serialized onto an API row, so until now the
   * bot could not tell a design job from a scheduled one. The NAME, never the
   * raw `phase-design`/`phase-schedule` id, so this row reads the same way as
   * `status`/`preDesignStatus` and a renamed label needs no client change.
   */
  phase: string | null;
  stars: number | null;
  coordinator: string;
  /**
   * Who is reviewing the installation (2026-12-20 on this API) — a roster
   * display name, `''` when unassigned. Same string-never-null shape as
   * `coordinator`; the board's Reviewer picker writes the same field.
   */
  reviewer: string;
  /**
   * The SVT member paired on this pre-design project, `''` when unclaimed
   * (Aboud 2026-12-07). A STRING, never null — the same shape `coordinator`
   * has always had on this row, because it is the same contract: a roster
   * display name, and the empty string is the real value for "nobody".
   */
  svtPartner: string;
  /**
   * Why the project was flagged for pre-design analysis — FLAG_REASONS ids
   * (`'kw15'`, `'multi_story'`, …), `[]` when none. An ARRAY, never null, same
   * shape as `redesignTypes`: a caller can iterate it without a guard, and
   * "no reasons" and "never set" are the same statement.
   */
  flagReasons: string[];
  /**
   * Design completion date, `YYYY-MM-DD` or null (SOW Bot, 2026-12-01). The
   * board has had this column all along; it was simply never serialized onto
   * an API row, so until now the bot could neither read nor write it.
   * Distinct from `installDate`, which is joined read-only from Compose.
   */
  designedDate: string | null;
  installDate: string | null;
  jurisdiction: string | null;
  utility: string | null;
  /** Light field only — outcome string or null. The full object is
   *  `GET /projects/:id`-only (see `installFeedbackOf`). Read-only
   *  everywhere; never patchable via this API. */
  installFeedbackOutcome: string | null;
  daysInStatus: number | null;
  daysInStatusSource: 'activity' | 'created' | null;
  /**
   * Who put the row in its current status and when (item 5, 2026-12-09) —
   * the newest logged status change, creation as the fallback, and
   * `statusSetSource` says which, exactly like `daysInStatusSource`.
   */
  statusSetBy: string | null;
  statusSetAt: string | null;
  statusSetSource: 'activity' | 'created' | null;
  /**
   * The newest thing a PERSON did to the row — never the bot, never a "Run
   * SOW Bot" click. `null` when no human touch is on record. See
   * `lastHumanActivityOf` for the four sources.
   */
  lastHumanActivityAt: string | null;
  lastHumanActivityBy: string | null;
  lastHumanActivitySource: 'activity' | 'note' | 'row' | 'created' | null;
  stale: AgingState;
  coordinatorLoad: number | null;
  coordinatorCap: number | null;
  sourceUrl: string | null;
  requestedBy: string | null;
  lastUpdatedBy: string | null;
  lastUpdatedAt: string | null;
  redesign: 'confirmed' | 'possible' | null;
  redesignTypes: RedesignType[];
  redesignDriver: RedesignDriver | null;
  redesignNote: string | null;
  redesignSource: string | null;
  redesignWaitingOn: RedesignWaitingOn | null;
  redesignHcoSigned: RedesignHcoSigned | null;
  redesignConflict: string | null;
  /** Count only — the full array is `GET /projects/:id`-only, same
   *  "light row, full object on request" rule as installFeedback. */
  redesignHistoryCount: number;
  redesignUpdatedAt: string | null;
  /** 'possible' untouched for REDESIGN_STALE_DAYS — mirrors
   *  src/lib/boardViews.isRedesignStale, same client/server split as `stale`. */
  redesignStale: boolean;
  /**
   * When the Salesforce notes were last mirrored onto this row, or null
   * (SOW Bot request, 2026-12-04). A SCALAR, deliberately: the five note
   * bodies are `GET /projects/:id`-only, same "light row, full object on
   * request" rule as installFeedback. This one timestamp is what lets the
   * morning run see which of 61 rows still need notes from ONE `GET /board`
   * call, instead of 61 full per-project fetches.
   */
  sfNotesAt: string | null;
  /** Structured AHJ, or null when unset — same null-for-absent rule as every
   *  other optional field on this row. Small (six short strings), so it rides
   *  on the light row rather than being per-project-only like sfNotes. */
  ahj: ProjectAhj | null;
}

export function serializeRow(
  p: Project,
  labels: Label[],
  /** A prebuilt index (every route that serializes more than one row should
   *  pass one), or a raw log, indexed here with no bot names known. */
  activity: Activity[] | ActivityIndex,
  link: Partial<RecordLink> & { installDate: string | null; address: string | null },
  nowIso: string,
  load?: CoordinatorLoad,
): BoardRow {
  const index = Array.isArray(activity) ? buildActivityIndex(activity) : activity;
  const set = statusSetOf(index, p);
  const dis: DaysInStatus = { days: set.at ? daysSince(set.at, nowIso) : null, source: set.source };
  const human = lastHumanActivityOf(index, p);
  const section = sectionOf(labels, p.statusId);
  // SOW Bot asked (Slack 2026-11-27) that stale/overdue read 'none' once a
  // row is Done or out-of-scope (Hold/Sonnen/ENPHASE/Cancelled all land in
  // 'scope' — see isOutOfScope) — an old install date on a finished or
  // parked job is noise, not a signal. Deliberately broader than the
  // browser's own "gate Cancelled only" rule (Aboud 2026-10-24): that rule is
  // the UI's own call for its "Needs attention" view; this is the bot's.
  const staleEligible = section !== 'completed' && section !== 'scope';
  return {
    id: p.id,
    name: p.name,
    address: link.address,
    addressSource: link.addressSource ?? (link.address ? 'compose' : null),
    sfAddress: p.sfAddress || null,
    addressMismatch: addressMismatch(link.address, p.sfAddress),
    section,
    status: labelName(labels, p.statusId),
    preDesignStatus: labelName(labels, p.preDesignStatusId),
    effectiveStatus:
      (section === 'predesign' ? labelName(labels, p.preDesignStatusId) : null) ?? labelName(labels, p.statusId),
    waitingOn: p.waitingOn || null,
    waitingSince: p.waitingSince || null,
    // labelName already answers null for a missing/absent/dangling id, so a
    // label a human deleted from the board never leaks its id onto a row.
    phase: labelName(labels, p.phaseId),
    stars: (p.rating as number | null | undefined) ?? null,
    coordinator: p.coordinator ?? '',
    reviewer: p.reviewer ?? '',
    svtPartner: p.svtPartner ?? '',
    // Pass-through, NOT filtered against the known ids: a reader must survive
    // an id a newer client stored (see flagReasonLabel) — dropping it here
    // would be data loss that nobody notices.
    flagReasons: p.flagReasons ?? [],
    designedDate: (p.designedDate as string | null | undefined) ?? null,
    installDate: link.installDate,
    jurisdiction: link.jurisdiction ?? null,
    utility: link.utility ?? null,
    installFeedbackOutcome: link.installFeedbackOutcome ?? null,
    daysInStatus: dis.days,
    daysInStatusSource: dis.source,
    statusSetBy: set.by,
    statusSetAt: set.at,
    statusSetSource: set.source,
    lastHumanActivityAt: human.at,
    lastHumanActivityBy: human.by,
    lastHumanActivitySource: human.source,
    stale: staleEligible ? agingState(p, link.installDate, nowIso) : 'none',
    coordinatorLoad: load?.load ?? null,
    coordinatorCap: load?.cap ?? null,
    sourceUrl: p.sourceUrl ?? null,
    requestedBy: p.requestedBy ?? null,
    lastUpdatedBy: p.updatedBy ?? null,
    lastUpdatedAt: p.updatedAt ?? null,
    redesign: (p.redesign as 'confirmed' | 'possible' | undefined) ?? null,
    redesignTypes: p.redesignTypes ?? [],
    redesignDriver: p.redesignDriver ?? null,
    redesignNote: p.redesignNote ?? null,
    redesignSource: p.redesignSource ?? null,
    redesignWaitingOn: p.redesignWaitingOn ?? null,
    redesignHcoSigned: p.redesignHcoSigned ?? null,
    redesignConflict: p.redesignConflict ?? null,
    redesignHistoryCount: (p.redesignHistory ?? []).length,
    redesignUpdatedAt: p.redesignUpdatedAt ?? null,
    redesignStale: isRedesignStale(p, nowIso),
    sfNotesAt: p.sfNotesAt ?? null,
    ahj: p.ahj ?? null,
  };
}

// ---- fuzzy duplicate (server copy of src/lib/board.nameSimilarity) ----------

function normalizeName(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}
function nameTokens(s: string): string[] {
  return normalizeName(s).split(' ').filter(Boolean);
}
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let cur = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
function tokenSim(a: string, b: string): number {
  const len = Math.max(a.length, b.length);
  return len ? 1 - editDistance(a, b) / len : 1;
}
export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (!ta.length || !tb.length) return 0;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  let sum = 0;
  for (const t of short) {
    let best = 0;
    for (const u of long) best = Math.max(best, tokenSim(t, u));
    sum += best;
  }
  return sum / short.length;
}

export const DUPLICATE_THRESHOLD = 0.82;

// ---- sourceUrl (2026-12-09) -------------------------------------------------
//
// The link back to where a project came from — for SOW Bot, the Slack message
// or Salesforce record it parsed. It is rendered as an href on the board, so
// the SAME rule as a timeline event's `url` (lib/botEvents): https:// only,
// checked on the STORED value, so `javascript:` / `data:` never reach the blob.

export const SOURCE_URL_MAX = 500;

/**
 * Validate a `sourceUrl` body value. `null` and `''` both mean CLEAR and come
 * back as `url: ''`; anything else must be an https:// link within the cap.
 */
export function parseSourceUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (raw === null) return { ok: true, url: '' };
  if (typeof raw !== 'string') return { ok: false, error: 'sourceUrl must be a string (an https:// link), or null to clear it' };
  const url = raw.trim();
  if (!url) return { ok: true, url: '' };
  if (!/^https:\/\//i.test(url)) return { ok: false, error: 'sourceUrl must be an https:// link' };
  if (url.length > SOURCE_URL_MAX) {
    return { ok: false, error: `sourceUrl is ${url.length} characters — the cap is ${SOURCE_URL_MAX}` };
  }
  return { ok: true, url };
}

/**
 * The form two source links are compared in: scheme + host lowercased, the
 * fragment and one trailing slash dropped. The query STAYS — on a Slack
 * permalink it is what tells a thread reply from its parent.
 */
export function sourceUrlKey(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/$/, '')}${u.search}`;
  } catch {
    return s.replace(/\/$/, '');
  }
}

// ---- the card address, bot-written (2026-12-20) ------------------------------

export type AddressResult = 'filled' | 'updated' | 'unchanged' | 'skipped' | 'overwritten' | 'cleared';

export interface AddressPlan {
  ok: true;
  result: AddressResult;
  /** Row fields to write (empty when nothing is written). */
  patch: Partial<Pick<Project, 'address' | 'addressOverwriteAt'>>;
  /** The logged change, absent when nothing is written. `old` is the address
   *  the card SHOWED — a person's Compose value on an overwrite. */
  change?: { old: string; new: string };
}

/**
 * Decide a bot `address` write against the row and its Compose records
 * (src/lib/botAddress has the adoption half of the same rule):
 *  - `''` (from `null`/`''`) clears the BOT value only → `cleared`, or
 *    `unchanged` when there is none. A person's Compose address is never
 *    touched by a clear.
 *  - a person typed an address in Compose (or the project is posted, which
 *    freezes it): the same address → `unchanged`; a different one →
 *    `skipped` (nothing written), unless `overwrite` → `overwritten`, which
 *    stamps `addressOverwriteAt` so the linked draft replaces it once. A
 *    POSTED project refuses the overwrite: 409 `address_posted`.
 *  - otherwise → `filled` (the card showed none) or `updated` (it showed an
 *    earlier bot value), or `unchanged`.
 */
export function planAddressWrite(
  before: Project,
  records: RecordLike[],
  value: string,
  overwrite: boolean,
  nowIso: string,
): AddressPlan | { ok: false; code: 'address_posted'; error: string } {
  const show = (s: string) => normAddress(s) || DASH_ADDR;
  const own = normAddress(before.address);
  if (!value) {
    if (!own) return { ok: true, result: 'unchanged', patch: {} };
    return {
      ok: true,
      result: 'cleared',
      patch: { address: undefined, addressOverwriteAt: undefined },
      change: { old: show(own), new: DASH_ADDR },
    };
  }
  const compose = composeAddressOf(records, before.id);
  if (compose.human) {
    if (sameAddress(compose.human, value)) return { ok: true, result: 'unchanged', patch: {} };
    if (!overwrite) return { ok: true, result: 'skipped', patch: {} };
    if (compose.posted) {
      return {
        ok: false,
        code: 'address_posted',
        error: 'this project is already posted — its address is frozen in History and cannot be overwritten through the API',
      };
    }
    return {
      ok: true,
      result: 'overwritten',
      patch: { address: value, addressOverwriteAt: nowIso },
      change: { old: show(compose.human), new: value },
    };
  }
  if (own === value) return { ok: true, result: 'unchanged', patch: {} };
  const shown = linkFromRecords(records, before.id, before).address ?? '';
  return {
    ok: true,
    result: shown ? 'updated' : 'filled',
    patch: { address: value },
    change: { old: show(shown), new: value },
  };
}

const DASH_ADDR = '—';

// ---- sfAddress + addressMismatch (item 8, 2026-12-09) ------------------------

export const SF_ADDRESS_MAX = 300;

/**
 * Validate an `sfAddress` body value. `null` and `''` both mean CLEAR and come
 * back as `address: ''`; anything else is one line of text within the cap
 * (line breaks and runs of spaces are collapsed to single spaces).
 */
export function parseSfAddress(raw: unknown, field = 'sfAddress'): { ok: true; address: string } | { ok: false; error: string } {
  if (raw === null) return { ok: true, address: '' };
  if (typeof raw !== 'string') return { ok: false, error: `${field} must be a string, or null to clear it` };
  const address = raw.replace(/\s+/g, ' ').trim();
  if (address.length > SF_ADDRESS_MAX) {
    return { ok: false, error: `${field} is ${address.length} characters — the cap is ${SF_ADDRESS_MAX}` };
  }
  return { ok: true, address };
}

/** Street-suffix, direction and unit words → one spelling each. */
const ADDRESS_WORDS: Record<string, string> = {
  street: 'st', str: 'st',
  avenue: 'ave', av: 'ave',
  drive: 'dr', drv: 'dr',
  road: 'rd',
  lane: 'ln',
  boulevard: 'blvd', boul: 'blvd',
  court: 'ct',
  circle: 'cir', circ: 'cir',
  place: 'pl',
  terrace: 'ter', terr: 'ter',
  trail: 'trl', tr: 'trl',
  parkway: 'pkwy', pky: 'pkwy', pkway: 'pkwy',
  highway: 'hwy', hiway: 'hwy',
  way: 'wy',
  square: 'sq',
  cove: 'cv',
  crossing: 'xing',
  point: 'pt',
  north: 'n', south: 's', east: 'e', west: 'w',
  northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  apartment: 'apt', suite: 'ste', unit: 'apt',
};

function addressTokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/#/g, ' apt ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => ADDRESS_WORDS[t] ?? t);
}

/**
 * The comparable form of an address's STREET LINE (everything before the
 * first comma): lower-cased, punctuation dropped, whitespace collapsed, and
 * suffix/direction words reduced to one spelling — "123 North Main Street."
 * and "123 n main st" are the same key.
 */
export function streetLineKey(raw: string | null | undefined): string {
  return addressTokens((raw ?? '').split(',')[0]).join(' ');
}

/** The last 5-digit ZIP after the street line (after the house number when
 *  the address has no commas), or null. */
function zipOf(s: string): string | null {
  const comma = s.indexOf(',');
  const tail = comma >= 0 ? s.slice(comma + 1) : s.replace(/^\s*\S+/, '');
  const all = tail.match(/\b\d{5}(?:-\d{4})?\b/g);
  return all ? all[all.length - 1].slice(0, 5) : null;
}

/**
 * Do two addresses for the same project DISAGREE? False unless both exist.
 * Compared on the street line; when both also carry a 5-digit ZIP after the
 * street line, a different ZIP is a mismatch too. City/state spelling is
 * deliberately not compared — it varies too much to be a signal. An address
 * written without commas matches one whose street line it starts with.
 */
export function addressMismatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const sa = (a ?? '').trim();
  const sb = (b ?? '').trim();
  if (!sa || !sb) return false;
  const ka = streetLineKey(sa);
  const kb = streetLineKey(sb);
  if (!ka || !kb) return false;
  const startsWith = (long: string, short: string) => long === short || long.startsWith(`${short} `);
  const sameStreet =
    ka === kb || (!sa.includes(',') && startsWith(ka, kb)) || (!sb.includes(',') && startsWith(kb, ka));
  if (!sameStreet) return true;
  const za = zipOf(sa);
  const zb = zipOf(sb);
  return !!za && !!zb && za !== zb;
}

/** One entry of the 409 `duplicates` list on `POST /projects`. */
export interface DuplicateMatch {
  id: string;
  name: string;
  /** Name similarity, 0–1 — reported on a sourceUrl match too, where it may be low. */
  score: number;
  /**
   * WHY it matched. `sourceUrl` = the same source link, a CERTAIN duplicate
   * whatever the names say; `name` = a fuzzy name match, a POSSIBLE one.
   */
  matchedOn: 'sourceUrl' | 'name';
  sourceUrl: string | null;
  /** From the Compose record, when the caller supplies `addressOf`; else null. */
  address: string | null;
  /** The bot-owned Salesforce address stored on the row, or null. */
  sfAddress: string | null;
}

export interface FindSimilarOptions {
  /** The new project's source link — an exact match is a certain duplicate. */
  sourceUrl?: string | null;
  /** Site-address lookup (the address lives on the Compose record, not the row). */
  addressOf?: (projectId: string) => string | null;
}

/**
 * Live rows that look like the project about to be created. Source-link
 * matches first (certain), then fuzzy name matches by score. Archived and
 * deleted rows never count — re-creating something the bot archived as a
 * mis-parse, from the same message, is the legitimate retry.
 */
export function findSimilar(
  projects: Project[],
  name: string,
  threshold = DUPLICATE_THRESHOLD,
  opts: FindSimilarOptions = {},
): DuplicateMatch[] {
  const wantUrl = sourceUrlKey(opts.sourceUrl);
  const hasName = nameTokens(name).length > 0;
  if (!hasName && !wantUrl) return [];
  const out: DuplicateMatch[] = [];
  for (const p of projects) {
    if (p.deletedAt || p.archivedAt) continue;
    const score = hasName ? Number(nameSimilarity(name, p.name).toFixed(3)) : 0;
    const sameUrl = !!wantUrl && sourceUrlKey(p.sourceUrl) === wantUrl;
    if (!sameUrl && !(hasName && score >= threshold)) continue;
    out.push({
      id: p.id,
      name: p.name,
      score,
      matchedOn: sameUrl ? 'sourceUrl' : 'name',
      sourceUrl: p.sourceUrl || null,
      address: opts.addressOf?.(p.id) ?? null,
      sfAddress: p.sfAddress || null,
    });
  }
  return out.sort((a, b) => Number(b.matchedOn === 'sourceUrl') - Number(a.matchedOn === 'sourceUrl') || b.score - a.score);
}

// ---- removal eligibility (Aboud 2026-11-30) ---------------------------------
//
// "Allowed ONLY when the project was created by the bot via the bot API and
// has no updates from anyone else; otherwise 403."
//
// ONE definition, shared by BOTH callers in bot.mts — `DELETE /projects/:id`
// and the revert of a `create` batch. They must never drift: if revert were
// laxer, the guard on DELETE would be theatre, because the same bot could
// reach the identical outcome by reverting its own create batch instead.
//
// Fail-CLOSED on missing evidence. The proof that the bot created a row is a
// `create` activity entry with `source: 'api'`, and the activity log is capped
// at ACTIVITY_CAP — so a bot-created row old enough for its create entry to
// have fallen off the tail becomes un-removable rather than removable-by-
// default. For a destructive operation that is the right direction to fail,
// and a human can always archive the row in the browser.

// ---- row-state guard: what a bot may still write to (2026-12-09) -----------
//
// ONE rule for every write route in bot.mts, decided on the row as it is
// BEFORE the write:
//
//   permanently deleted (`deletedAt`)  → gone. 404 on every route.
//   archived (`archivedAt`)            → locked for everything: fields, DELETE,
//                                        revert, and notes.
//   Done (status label has isDone)     → locked for fields, DELETE and revert.
//                                        Notes are still allowed — the thread
//                                        on a finished job stays open.
//
// There is NO override flag (Aboud, 2026-12-09): a bot that needs to write to
// a closed row asks a human to reopen it. Because the check is on the
// pre-write state, moving a card INTO Done is an ordinary allowed write; it is
// the NEXT field write that is refused.
//
// Why it exists: the bot patches by project id from its own cache, so a row a
// human archived or completed in the meantime kept being silently rewritten —
// statuses flipped on finished jobs, archived rows quietly collecting edits
// nobody could see.

/** `field` = PATCH /projects/:id, DELETE, revert. `note` = POST/PATCH updates. */
export type RowWriteKind = 'field' | 'note';

/** Which lock applies — returned to the client as `rowState`. */
export type RowLockState = 'archived' | 'done';

export type RowWriteVerdict =
  | { ok: true }
  | { ok: false; status: 404; error: string }
  | { ok: false; status: 409; code: 'row_locked'; rowState: RowLockState; error: string };

/** The stable `code` on the 409 — clients branch on this, never on the text. */
export const ROW_LOCKED = 'row_locked';

export function rowWriteGuard(project: Project | undefined, labels: Label[], kind: RowWriteKind): RowWriteVerdict {
  if (!project || project.deletedAt) return { ok: false, status: 404, error: 'no such project' };
  // Archived is checked first: an archived Done row is locked for notes too.
  if (project.archivedAt) {
    return {
      ok: false,
      status: 409,
      code: ROW_LOCKED,
      rowState: 'archived',
      error: 'this project is archived — it is read-only through the API until someone restores it on the board',
    };
  }
  if (kind === 'field' && isDone(labelById(labels, project.statusId))) {
    return {
      ok: false,
      status: 409,
      code: ROW_LOCKED,
      rowState: 'done',
      error: 'this project is Done — its fields are read-only through the API (notes can still be posted); ask a coordinator to reopen it on the board',
    };
  }
  return { ok: true };
}

/** The `updates` thread rows this check reads — only the fields it needs. */
export interface UpdateLike {
  projectId?: string;
  by?: string;
  deleted?: { at: string; by: string };
}

/**
 * Why a removal was refused — STABLE, branch-on-able strings, same contract as
 * the API's `code` field. `not_own_action` is only ever produced by the revert
 * path (see bot.mts), never by this function.
 */
export type RemovalBlock = 'not_bot_created' | 'not_via_api' | 'touched_by_others';

export type Removable = { ok: true } | { ok: false; reason: RemovalBlock; detail: string };

export function botRemovable(project: Project, activity: Activity[], updates: UpdateLike[], actor: string): Removable {
  const acts = activity.filter((a) => a.projectId === project.id);

  const creates = acts.filter((a) => a.action === 'create');
  if (creates.length === 0) {
    return {
      ok: false,
      reason: 'not_bot_created',
      detail:
        'no create entry in the activity log for this project — it was created before the log, has aged off the capped log, or was not created through this API',
    };
  }
  const own = creates.find((a) => a.actor === actor && a.source === 'api');
  if (!own) {
    const other = creates.find((a) => a.actor !== actor);
    if (other) return { ok: false, reason: 'not_bot_created', detail: `created by ${other.actor ?? 'someone else'}` };
    // Same actor, but not through this API — a human logged into the app as
    // the bot's own user and added the row in the browser.
    return { ok: false, reason: 'not_via_api', detail: 'created in the browser, not through the bot API' };
  }
  // Belt and braces: the stored row must agree with the log.
  if (project.createdBy && project.createdBy !== actor) {
    return { ok: false, reason: 'not_bot_created', detail: `the project records createdBy "${project.createdBy}"` };
  }

  const foreignAct = acts.find((a) => a.actor && a.actor !== actor);
  if (foreignAct) {
    return { ok: false, reason: 'touched_by_others', detail: `${foreignAct.actor} ${foreignAct.action ?? 'changed'}d it` };
  }
  const foreignUpdate = updates.find((u) => u.projectId === project.id && !u.deleted && u.by && u.by !== actor);
  if (foreignUpdate) {
    return { ok: false, reason: 'touched_by_others', detail: `${foreignUpdate.by} posted an update on it` };
  }
  // The last line of defence, and not redundant: a drag-reorder writes
  // `position` + `updatedBy` and logs NO activity at all (deliberately — see
  // activityForPatch in src/lib/board.ts), so the two checks above cannot see
  // a human who only moved the row.
  if (project.updatedBy && project.updatedBy !== actor) {
    return { ok: false, reason: 'touched_by_others', detail: `last edited by ${project.updatedBy}` };
  }

  return { ok: true };
}

// ---- revert one logged change (server copy of src/lib/board.reversePatch) ---

const DASH = '—';

function displayOf(project: Project, labels: Label[], key: string): string {
  const v = (project as Record<string, unknown>)[key];
  if (key === 'redesignTypes') {
    const arr = Array.isArray(v) ? (v as string[]) : [];
    return arr.length ? arr.join(', ') : DASH;
  }
  // flagReasons is an ARRAY OF IDS, and the log carries the LABELS (the same
  // words the board's own edit of this field writes) — `String(v)` would
  // compare "kw15,detached" against "≥15 kW, Detached structure" and turn
  // every entry into a phantom conflict, exactly the sfNotes bug below.
  if (key === 'flagReasons') return flagReasonsSummary(Array.isArray(v) ? (v as string[]) : []);
  // sfNotes is an OBJECT, so it must be rendered the SAME way the log wrote
  // it (section labels, never the text) — `String(v)` would compare the stored
  // notes as "[object Object]", which matches no logged value and would turn
  // every sfNotes entry into a phantom conflict (2026-12-04).
  if (key === 'sfNotes') return sfNotesSummary(v as SfNotes | undefined);
  // ahj is an OBJECT too — rendered exactly as bot.mts's displayValue logged it.
  if (key === 'ahj') return ahjSummary(v as ProjectAhj | undefined);
  if (v === null || v === undefined || v === '') return DASH;
  if (key === 'statusId' || key === 'phaseId' || key === 'preDesignStatusId') return labelName(labels, v as string) ?? DASH;
  if (key === 'rating') return `${v} star${v === 1 ? '' : 's'}`;
  return String(v);
}

function resolveOld(key: string, display: string, labels: Label[]): { value: unknown } | undefined {
  if (key === 'statusId' || key === 'phaseId' || key === 'preDesignStatusId') {
    if (display === DASH) return { value: null };
    const col = key === 'statusId' ? 'status' : key === 'phaseId' ? 'phase' : 'predesign';
    const id = resolveLabelName(labels, col, display);
    return id ? { value: id } : undefined;
  }
  if (key === 'rating') {
    if (display === DASH) return { value: null };
    const n = parseInt(display, 10);
    return n >= 1 && n <= 5 ? { value: n } : undefined;
  }
  // svtPartner reverses exactly like coordinator/reviewer — a display name is
  // the stored value, and '—' is the empty string (src/lib/board.ts groups the
  // three on one line for the same reason).
  if (key === 'coordinator' || key === 'reviewer' || key === 'svtPartner') {
    return { value: display === DASH ? '' : display };
  }
  // `address` (2026-12-20) reverses to the address the card showed before —
  // the logged `old` — written back as the bot value, so a draft that took an
  // overwrite follows it back (src/lib/botAddress). The revert routes also drop
  // `addressOverwriteAt`, so a reverted overwrite can never fire later.
  if (key === 'name' || key === 'requestedBy' || key === 'sourceUrl' || key === 'sfAddress' || key === 'address') return { value: display === DASH ? '' : display };
  if (key === 'redesignTypes') {
    if (display === DASH) return { value: undefined };
    return { value: display.split(',').map((s) => s.trim()).filter(Boolean) };
  }
  if (
    key === 'redesign' ||
    key === 'redesignNote' ||
    key === 'redesignSource' ||
    key === 'redesignDriver' ||
    key === 'redesignWaitingOn' ||
    key === 'redesignHcoSigned' ||
    key === 'redesignConflict' ||
    key === 'waitingOn'
  ) {
    return { value: display === DASH ? undefined : display };
  }
  if (key === 'designedDate') return { value: display === DASH ? null : display };
  // sfNotes is NOT REVERSIBLE, on purpose (2026-12-04). The log stores the
  // section LABELS ("Scheduling alerts · AHJ — design requirements"), never
  // the note bodies — there is no function from that string back to five
  // paragraphs of AHJ prose. Returning `undefined` lands the key in
  // `skipped`, which the revert route reports; the alternative (guessing, or
  // writing `{}`) would delete text the API never saw. A human undoes a notes
  // mistake by re-running the Salesforce .xlsx import, which is the only
  // writer allowed to overwrite them anyway.
  if (key === 'sfNotes') return undefined;
  // flagReasons is NOT REVERSIBLE either, and for the same shape of reason
  // (2026-12-07): the log stores the LABELS ("≥15 kW, Multi-story"), and a
  // label is not a reliable way back to an id once a later build renames one —
  // the ids are frozen, the labels explicitly are not. The client's own
  // resolveFieldValue refuses it for exactly this reason. Returning
  // `undefined` lands the key in `skipped`, which the revert route reports;
  // guessing would write reasons the API never saw onto a human's row.
  if (key === 'flagReasons') return undefined;
  // ahj is NOT REVERSIBLE (2026-12-09): the log holds the one-line summary,
  // which drops source/sourceUrl/checkedAt — there is no way back to the
  // object. Skipped, reported by the revert route; the bot re-PATCHes instead.
  if (key === 'ahj') return undefined;
  return undefined;
}

export interface Reverse {
  patch: Record<string, unknown>;
  conflicts: string[];
  skipped: string[];
}

/** Build the conflict-safe reverse patch for one logged `update` entry. */
export function reverseFromActivity(entry: Activity, project: Project, labels: Label[]): Reverse {
  const patch: Record<string, unknown> = {};
  const conflicts: string[] = [];
  const skipped: string[] = [];
  if (entry.action !== 'update' || !entry.changes) return { patch, conflicts, skipped };
  for (const [key, { old, new: nw }] of Object.entries(entry.changes)) {
    if (displayOf(project, labels, key) !== nw) {
      conflicts.push(key);
      continue;
    }
    const resolved = resolveOld(key, old, labels);
    if (!resolved) {
      skipped.push(key);
      continue;
    }
    patch[key] = resolved.value;
  }
  // A reverted bot address must never carry a pending overwrite stamp: the
  // value it restores is the one the card showed, not a fresh overwrite.
  if ('address' in patch) patch.addressOverwriteAt = undefined;
  return { patch, conflicts, skipped };
}
