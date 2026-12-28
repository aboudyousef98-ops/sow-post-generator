// Project Board data model — 10-project-board.md §5, re-based onto the app's
// existing architecture by Aboud's decision (2026-10-02): NO Supabase, no new
// login. The board lives in the same Netlify Blobs + localStorage-cache +
// merge-by-updatedAt world as records/ahjs, and identity is the Phase 9
// session. "Live updates" are polling, which is plenty for 3 users.

import type { SfNotes } from '../lib/sfNotes';
import type { SowBotEvent } from '../lib/sowBotEvents';

/** Structured AHJ on a board project — see BoardProject.ahj. */
export interface ProjectAhj {
  name: string;
  type: 'CITY' | 'COUNTY';
  /** "AE", "X", "pending", "not checked". */
  floodZone?: string;
  /** "Census", "AHJ Registry", "AHJ helper". */
  source?: string;
  sourceUrl?: string;
  /** ISO date or date-time of the lookup. */
  checkedAt?: string;
}

/**
 * 'predesign' added 2026-11-15: the per-project sub-status shown only in the
 * Pre-Design section (the SVT collab taskforce) — Working on it / Done /
 * Pending Additional Information / Pending Updates. Same label machinery as
 * status and phase; readers written before this date simply never see the
 * column, because no row they render carries a preDesignStatusId.
 */
export type LabelColumnKey = 'status' | 'phase' | 'predesign';

/** A status / Design-Schedule option — data, not an enum (D6: custom labels). */
export interface BoardLabel {
  id: string;
  columnKey: LabelColumnKey;
  name: string;
  color: string; // '#RRGGBB' from the 16-swatch palette
  sortOrder: number;
  /** Applied to new rows (one non-archived default per column). */
  isDefault: boolean;
  /** "Finished" meaning, for automations and filters (status only). */
  isDone: boolean;
  /**
   * "Not our pipeline" meaning (status only) — the row leaves the active table
   * for the "Out of SOW scope" section, which sits between active and
   * Completed (Aboud 2026-10-19: Hold / Sonnen / ENPHASE "are not on our
   * pipeline but we need to have them there").
   *
   * OPTIONAL on purpose: every label written before 2026-10-19 has no such
   * field, and a board must not need a migration to behave. `undefined` falls
   * back to the by-name default in lib/board.isOutOfScopeLabel.
   */
  outOfScope?: boolean;
  /**
   * "Waiting on an installation review" meaning (status only) — the row leaves
   * the active table for its own "Installation Review" section, which sits
   * directly under it (Aboud 2026-11-03).
   *
   * OPTIONAL, same contract as `outOfScope`: boards written before this date
   * have no such field, so `undefined` falls back to the by-name default in
   * lib/board.isReviewLabel. That is what makes the existing
   * "Installation Review" status work with no migration and no re-tick.
   */
  review?: boolean;
  /**
   * "Pre-design analysis in progress" meaning (status only) — the row leaves
   * the active table for its own "Pre-Design" section, directly above
   * Installation Review (Aboud 2026-11-15, the SVT collab taskforce).
   *
   * OPTIONAL, same contract as `review`: an explicit tick wins and
   * `undefined` falls back to the by-name default in
   * lib/board.isPredesignLabel, which is what makes the seeded "Pre-Design"
   * status work with no migration and no re-tick.
   */
  predesign?: boolean;
  /**
   * "Moving a row to this status obliges an explanation" (status only) —
   * Aboud 2026-11-05: "the 'Pending Update' label, I want to force the user to
   * write an update when it is pending updates".
   *
   * Same OPTIONAL contract as `outOfScope` and `review`: an explicit tick wins
   * and `undefined` falls back to the by-name default in
   * lib/updates.labelRequiresNote, which is what makes both "Pending
   * Additional Information" (gated since 2026-10-17) and "Pending Update" work
   * with no migration and no re-tick.
   *
   * Unlike the three section flags this one is NOT mutually exclusive with
   * them: a label can demand a note and still be out of scope.
   */
  requiresNote?: boolean;
  /** Seeded label: rename/recolor OK, archive not allowed. */
  isSystem: boolean;
  archived: boolean;
  /** Merge key — newer wins, same contract as PostRecord. */
  updatedAt: string;
}

// ---- Redesign (Aboud 2026-11-29/30) -----------------------------------------
// Bot-set only — mirrored server-side in netlify/functions/lib/botBoard.ts,
// which keeps its own copy of these exact string lists rather than importing
// this file (the established client/server mirror pattern in this repo).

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

/** One snapshot of the redesign status at the moment it changed (item 6). */
export interface RedesignHistoryEntry {
  value: 'confirmed' | 'possible' | null;
  note: string | null;
  source: string | null;
  at: string;
  by: string;
}

/** One board row. */
export interface BoardProject {
  id: string; // uuid
  name: string;
  /**
   * Team-defined column values (Aboud 2026-12-01), keyed by the field's
   * `f_…` id. The template-literal index means ONLY f_ keys are open — every
   * built-in key stays strictly typed. Values are narrow on purpose
   * (string | number | boolean | string[]): they must survive JSON, the LWW
   * row merge, a .csv cell and the bot API without a second convention.
   */
  [key: `f_${string}`]: string | number | boolean | string[] | null | undefined;
  /**
   * SOW coordinator as a roster display name ('' = unassigned) — the same
   * convention as PostRecord.author. // SPEC-GAP: a rename in Admin → Users
   * does not retag old rows; acceptable for a 3-person roster.
   */
  coordinator: string;
  /**
   * Who is reviewing the installation (Aboud 2026-11-03). Same contract as
   * `coordinator` — a roster display name, '' = unassigned — but OPTIONAL,
   * because rows written before this date have no such field. Read with
   * `?? ''`. Salesforce has no reviewer column, so this is only ever set by
   * hand on the board; an import never touches it.
   */
  reviewer?: string;
  statusId: string | null;
  phaseId: string | null;
  /**
   * Pre-Design sub-status (Aboud 2026-11-15) — a 'predesign'-column label id.
   * OPTIONAL, same contract as `reviewer`: rows written before this date have
   * no such field. Only meaningful while the row sits in the Pre-Design
   * section; it keeps its last value when the row moves on, like `reviewer`.
   */
  preDesignStatusId?: string | null;
  /**
   * The SVT member paired with the SOW coordinator on this pre-design project
   * (Aboud 2026-12-07). EXACTLY the `coordinator`/`reviewer` contract — a
   * roster display name, '' = nobody — and OPTIONAL, because rows written
   * before this date have no such field. Read with `?? ''`.
   *
   * It is the pairing that gives an SVT member their edit on the row
   * (lib/teamPerms), so '' is not cosmetic: an unclaimed row is nobody's.
   * Salesforce has no SVT column, so an import never touches it.
   */
  svtPartner?: string;
  /**
   * Why the project was flagged for pre-design analysis — FLAG_REASONS ids
   * from lib/flagReasons (`'kw15'`, `'multi_story'`, …), never labels, because
   * SOW Bot sends these ids verbatim. OPTIONAL, same no-migration contract as
   * `svtPartner`: absent and [] both mean "no reasons recorded". A reader MUST
   * tolerate an unknown id from a newer client or bot — flagReasonLabel()
   * echoes it back rather than dropping it.
   */
  flagReasons?: string[];
  designedDate: string | null; // 'YYYY-MM-DD' — parse with lib/dates only
  rating: 1 | 2 | 3 | 4 | 5 | null; // null = not rated
  /** Manual order key; defaults to creation epoch ms → newest on top. */
  position: number;
  /**
   * Where the project came from — a Slack permalink to the CLR's request
   * (Aboud 2026-11-23). OPTIONAL, same no-migration contract as `reviewer`:
   * rows written before this date have no such field. Set by hand, by the
   * bot's "+ New project from Slack" flow, or by the API's POST /projects.
   */
  sourceUrl?: string;
  /**
   * Who asked for the project (Aboud 2026-11-23) — free text (a CLR name), not
   * a roster handle, so it is never resolved against Users. OPTIONAL, same
   * contract as `sourceUrl`.
   */
  requestedBy?: string;
  /**
   * Who or what the project is waiting on, and since when (Aboud 2026-12-09).
   * Written together with the status and the reason note when someone moves a
   * row into a status that requires a reason (lib/updates.labelRequiresNote);
   * both are cleared when the row moves to a status that does not. `waitingOn`
   * is free text (a roster name is offered, not required); `waitingSince` is
   * an ISO timestamp. OPTIONAL, same no-migration contract as `sourceUrl`.
   */
  waitingOn?: string;
  waitingSince?: string;
  /**
   * Salesforce notes (Scheduling Alerts! + AHJ/utility requirements), mirrored
   * from the .xlsx export by Import from Salesforce and shown read-only on
   * Compose (Aboud 2026-10-21). OPTIONAL on purpose — rows written before this
   * date have no such field and must not need a migration, same contract as
   * BoardLabel.outOfScope.
   */
  sfNotes?: SfNotes;
  /** When sfNotes was last mirrored — the banner's "as of" line. */
  sfNotesAt?: string;
  /**
   * Structured AHJ (2026-12-09), written ONLY by the bot API's PATCH/POST
   * /projects and shown read-only by the Compose AHJ banner, which prefers it
   * over the SOW Bot note's "• *AHJ*:" bullet. OPTIONAL, same no-migration
   * contract as `sfNotes`; a write replaces the whole object. Server copy of
   * the shape: netlify/functions/lib/botAhj.ts.
   */
  ahj?: ProjectAhj;
  /**
   * Likely/confirmed scope change surfaced after design was already underway
   * (Aboud 2026-11-29). OPTIONAL, same no-migration contract as `sourceUrl`:
   * absent means "none". Set EXCLUSIVELY via the bot API's
   * `PATCH /api/bot/v1/projects/:id` — there is no board UI control to set
   * it by hand, by design.
   */
  redesign?: 'confirmed' | 'possible';
  /** Which kind(s) of redesign (Aboud 2026-11-30) — drives the chip text. */
  redesignTypes?: RedesignType[];
  /** Who/what is driving the change. */
  redesignDriver?: RedesignDriver;
  /** One-line summary — what changed, why, last action + date (~150 chars). */
  redesignNote?: string;
  /** Slack permalink backing the note. */
  redesignSource?: string;
  /** Whose action unblocks this next. */
  redesignWaitingOn?: RedesignWaitingOn;
  /** Has the homeowner change-order (HCO) been signed? */
  redesignHcoSigned?: RedesignHcoSigned;
  /**
   * SOW Bot's own note that it saw conflicting information and deliberately
   * did NOT overwrite the current redesign value — surfaced as a warning icon
   * on the chip rather than silently losing one side of the conflict.
   */
  redesignConflict?: string;
  /** Append-only audit trail — one entry per PATCH that touches any field
   *  above, oldest first, capped (see bot.mts). */
  redesignHistory?: RedesignHistoryEntry[];
  /** Server-stamped whenever any field above changes. */
  redesignUpdatedAt?: string;
  /**
   * The card's main address as written through the bot API (2026-12-20) —
   * written ONLY by `POST`/`PATCH /api/bot/v1/projects`; people type the
   * address in Compose. A Compose draft linked to this row adopts it as its
   * Site address by the rule in lib/botAddress (fill when empty, never over a
   * typed address unless the bot sent `overwriteAddress`). OPTIONAL, same
   * no-migration contract as `sourceUrl`.
   */
  address?: string;
  /** Set by the bot's `overwriteAddress: true` over a typed address; a linked
   *  draft takes each stamp once (lib/botAddress). */
  addressOverwriteAt?: string;
  archivedAt?: string;
  /** Admin "Delete permanently" tombstone — hidden everywhere, wins merges. */
  deletedAt?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  schemaVersion: 1;
}

/** Field-level change history, written by the client alongside each edit. */
export interface BoardActivity {
  id: string; // uuid — merge/dedup key
  projectId: string;
  actor: string;
  /**
   * `update` is a FIELD change (the original meaning). The `update-*` actions
   * are posts on the Updates thread — added 2026-10-17 for Aboud's #5, "I want
   * detailed activity log, whatever action we take on a project it must be
   * recorded". Readers must tolerate an unknown action from a newer client.
   */
  action:
    | 'create' | 'update' | 'archive' | 'restore' | 'delete' | 'update-post' | 'update-edit' | 'update-delete'
    // Server-written (item 10): a comment asked @bot, and SOW Bot answered it.
    | 'bot-request' | 'bot-answered';
  /** `bot-request` / `bot-answered`: the comment concerned. */
  updateId?: string;
  /** `bot-request` / `bot-answered`: the bot's handle (absent = `sowbot`). */
  bot?: string;
  /** key → old/new. Label/person values are stored as display strings. */
  changes?: Record<string, { old: string; new: string }>;
  /**
   * Groups every row touched by one bulk action (import, bulk Set status, an
   * API batch) under a single id (Aboud 2026-11-23). OPTIONAL — a single-cell
   * edit has none. Shown in the "done" toast and the key `POST
   * /changes/:batchId/revert` (API checkpoint) reverses. Element schemas are
   * `.loose()`, so this passes the strict top-level board schema untouched.
   */
  batchId?: string;
  /** How the change was made: a hand edit (absent), a bulk UI action, or the API. */
  source?: 'bulk' | 'import' | 'api';
  at: string;
}

/**
 * Why an update was written. `note` is someone typing; the rest are written by
 * a gate that REQUIRES an explanation before an edit is allowed, and are
 * tagged so they can be found later without reading every thread.
 *
 * `pending-info` was the only status gate until 2026-11-05, when any status
 * label could be told to require a note (BoardLabel.requiresNote) — `status`
 * covers those. The old value stays valid: updates already on the live board
 * carry it, and readers must tolerate an unknown kind from a newer client.
 */
export type UpdateKind = 'note' | 'rating' | 'pending-info' | 'status';

/**
 * The copy for one "you cannot do this without explaining it" modal. Lives
 * here rather than in RequireNoteModal so lib/ can build a gate without a
 * component importing backwards into it.
 */
export interface NoteGate {
  title: string;
  prompt: string;
  placeholder: string;
  confirmLabel: string;
}

/**
 * One post on a project's Updates thread (Aboud 2026-10-17 #2: "I want to have
 * notes or updates tab for each project where I can post as much updates as I
 * want like Monday.com").
 *
 * Separate from BoardActivity on purpose: activity is machine-written field
 * history, this is human prose. Both are merged the same way.
 */
/** Someone named with "@" in a comment; `label` is what the text says, so a rename keeps highlighting. */
export interface Mention {
  username: string;
  label: string;
}

export interface ProjectUpdate {
  mentions?: Mention[];
  id: string; // uuid — merge/dedup key
  projectId: string;
  /**
   * Threaded replies (Aboud 2026-11-15, "like monday.com"): a reply is an
   * ordinary update pointing at its parent post. OPTIONAL — every update
   * written before this date has no such field and renders as a root post,
   * which is exactly what it is. One level deep by design: replies to
   * replies become noise. Read through lib/updates.threadRoots.
   */
  parentId?: string;
  /** Slack-native light markup, same format as the notes composers. */
  text: string;
  by: string;
  at: string;
  kind: UpdateKind;
  /** For kind 'rating', the star count that forced the note. */
  rating?: 1 | 2 | 3 | 4 | 5;
  editedAt?: string;
  editedBy?: string;
  deleted?: { at: string; by: string };
  /**
   * SOW Bot timeline (Aboud 2026-12-04, timeline approval on the _PROPOSAL
   * mockup). Both OPTIONAL and bot-written only — no human composer sets
   * either, and every update written before this date has neither, which is
   * exactly what makes the old SowBotCard path the default.
   *
   * `headline` is the red line at the top of the card; `events` is the
   * timeline. They ride through the board merge for free: `updates` is unioned
   * by `id` with whole-element last-writer-wins (`mergeStamped`, mirrored in
   * src/lib/board.ts and netlify/functions/lib/boardMerge.ts), and the strict
   * top-level `PutSchema` on the browser PUT lane validates each element with
   * the LOOSE `Stamped` schema (`{id, updatedAt}` + `.loose()`,
   * boardMerge.ts:12) — so a new optional element field needs no server
   * schema change at all. See src/lib/sowBotEvents.ts for the shape.
   */
  headline?: string;
  events?: SowBotEvent[];
  /** Merge key — newer wins, same contract as everything else here. */
  updatedAt: string;
}

/**
 * One designer request captured from Slack (Aboud 2026-11-06 design, built
 * 2026-11-15): "for rebecca post we will need to special order cu ser wires",
 * "call me before you start this one". Pasted in batch from
 * #design-sow-team, matched to a board row, surfaced as an amber chip, shown
 * at "Working on it" and REQUIRED resolved at "Ready to submit"/"Done".
 *
 * Not a ProjectUpdate on purpose: an update is prose with no lifecycle; a
 * request has state (open → resolved), an external author, and a resolution.
 * Merged by id/updatedAt with a delete tombstone — the `automations` contract.
 */
export interface ProjectRequest {
  id: string; // uuid — merge key
  /** null = parked in the inbox: the message names a project whose row does
   * not exist yet (it happened — Maria M Acevedo). Attached later by hand
   * from the Paste from Slack screen. */
  projectId: string | null;
  /** The pasted Slack message, verbatim — the designer's words, never reworded. */
  text: string;
  addedBy: string;
  addedAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
  deleted?: { at: string; by: string };
  /** Merge key — newer wins, same contract as everything else here. */
  updatedAt: string;
}

/**
 * What a user-written automation fires on. CHANGE triggers only — this site
 * has no server that can run a job, so a time-based trigger could only fire
 * when somebody happened to have the board open. See lib/automations.ts.
 */
export type TriggerKind = 'status-to' | 'rating-at-least' | 'project-created';

/** What a user-written automation does. */
export type ActionKind =
  | 'require-note'
  | 'set-status'
  | 'set-phase'
  | 'set-coordinator'
  | 'set-reviewer'
  | 'post-update';

/**
 * One team-written rule (Aboud 2026-11-05: "why I can't create my own
 * automations inside the website for the board?").
 *
 * Shared data in the same blob as everything else, merged by id/updatedAt like
 * labels and updates — including the `deletedAt` tombstone, because a hard
 * delete would be resurrected by the next sync from a stale cache.
 */
export interface AutomationRule {
  id: string; // uuid — merge key
  enabled: boolean;
  trigger: {
    kind: TriggerKind;
    /** For 'status-to'. */
    statusId?: string;
    /** For 'rating-at-least'. */
    rating?: number;
  };
  /** Optional extra test, ANDed with the trigger. */
  condition?: {
    coordinator?: string;
    phaseId?: string;
  };
  /**
   * Actors this rule ignores — roster names, matched exactly.
   *
   * Added 2026-11-17: `sow_bot` adding a project fired the "make whoever
   * added it the SOW coordinator" rule, so every bot-added row came back
   * assigned to the bot, and setting it to Unassigned by hand was undone the
   * next time the bot touched the row. Suppressing the rule for the bot is
   * the fix; chasing the un-persisting value was chasing the symptom.
   *
   * Per-rule rather than one global "bots never fire automations" switch, so
   * a future rule can still deliberately fire on a bot's changes. Absent on
   * every rule written before this date, and an empty list means the same as
   * absent — the rule fires for everyone.
   */
  exceptActors?: string[];
  action: {
    kind: ActionKind;
    statusId?: string;
    phaseId?: string;
    /** A roster name, or ACTOR for "whoever made the change". */
    person?: string;
    /** For 'post-update'. */
    text?: string;
  };
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

/**
 * Per-column board permissions (Aboud 2026-11-15: "refai to edit the stars
 * column but khaled mattar view only … hide columns from some users").
 *
 * Keyed by USERNAME (the login handle — display names rename). Absent rule,
 * absent `editors`, or a tombstone all mean today's behavior (everyone
 * edits, nobody loses a column) — the no-migration contract. Admins always
 * edit and always see everything. Enforcement is client-side, the same
 * honest-team threat model as the Phase 9 login itself.
 */
export interface ColumnPerm {
  /** === columnKey — doubles as the merge key (id/updatedAt contract). */
  id: string;
  columnKey: string;
  /** Usernames allowed to edit; ABSENT = everyone. */
  editors?: string[];
  /** Usernames the column is hidden from; absent = nobody. */
  hiddenFor?: string[];
  updatedAt: string;
  updatedBy: string;
  /** Tombstone — the rule is reset to the defaults. */
  deletedAt?: string;
}

/**
 * Team-wide view rules — shared, not per-browser.
 *
 * Aboud 2026-11-05, on the always-ordered board: "yess auto-sort, but when it
 * is on it is on for everybody not only the user using it." Column widths,
 * visibility and grouping stay in localStorage because they are one person's
 * preference; this is a decision about how the board reads for the whole team,
 * so it lives in the blob with the data.
 *
 * Merged newer-`updatedAt`-wins as a single object, NOT by id — see mergeBoard.
 */
export interface BoardPrefs {
  /**
   * Order the active table by status (the team's own label order), with manual
   * drag position as the tie-break inside each status. Absent means ON: it is
   * the new default, and a board written before 2026-11-05 must not need a
   * migration to get it.
   */
  autoSortByStatus: boolean;
  updatedAt: string;
  updatedBy: string;
}

/** What the shared store holds (Blobs key "board") and the client caches. */
export interface BoardState {
  projects: BoardProject[];
  labels: BoardLabel[];
  activity: BoardActivity[];
  /**
   * Team-defined column definitions (Aboud 2026-12-01). Absent on every board
   * written before that date; merged by id, removals are tombstones. The
   * VALUES live on each project row under the field's `f_…` id — see
   * lib/boardFields.
   */
  fields?: import('../lib/boardFields').BoardField[];
  /**
   * Added 2026-11-05. Absent in every board written before that date, so every
   * reader must tolerate `undefined` — read it through lib/board.autoSortOn.
   */
  prefs?: BoardPrefs;
  /**
   * Team-written automations, added 2026-11-05. Same contract as `updates`:
   * absent on older boards, merged by id with newer updatedAt winning, and
   * read through lib/automations.liveRules which drops the tombstones.
   */
  automations?: AutomationRule[];
  /**
   * Added 2026-10-17. Absent in every board written before that date, so every
   * reader must tolerate `undefined` — mergeBoard normalises it to [].
   */
  updates: ProjectUpdate[];
  /**
   * Slack-captured designer requests, added 2026-11-15. Same contract as
   * `automations`: absent on older boards, merged by id with newer updatedAt
   * winning (tombstones included), read through lib/requests.liveRequests.
   */
  requests?: ProjectRequest[];
  /**
   * Per-column permissions, added 2026-11-15. Same contract again; read
   * through lib/columnPerms (absent = everyone edits, nothing hidden).
   */
  columnPerms?: ColumnPerm[];
  /**
   * SVT_SOW_Collab channel duty rotation, added 2026-12-09
   * (_PLAN_rotation.md). TWO keys on purpose — the schedule itself is
   * GENERATED from the config, so nothing per-day is stored:
   *
   *   • `rotation` is ONE object (roster order, cycle start, the hour), merged
   *     by `updatedAt` alone — the `prefs` contract.
   *   • `rotationOverrides` is an id-keyed list (id = the ISO date) with
   *     tombstones — the `columnPerms` contract. Kept SEPARATE because folding
   *     it into the config object would resolve two people's one-off swaps by
   *     whole-object last-write-wins and silently drop one of them.
   *
   * Both absent on every board written before that date, so every reader must
   * tolerate `undefined`; read the overrides through lib/rotation.liveOverrides
   * which drops the tombstones.
   */
  rotation?: import('../lib/rotation').RotationConfig;
  rotationOverrides?: import('../lib/rotation').RotationOverride[];
}
