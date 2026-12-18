// One edit path for every board surface (Phase 0 item 0.10, 2026-12-18).
//
// WHY THIS FILE EXISTS. The desktop board ran the team's own automation rules
// on every single-row edit and on project creation; the phone board did not
// import lib/automations at all. The same tap therefore gave a different
// board depending on the device: follow-up fields were not set, "post an
// update" rules did not post, "require an update first" rules were skipped and
// "when a project is added" rules never fired. Each board had copied the
// write steps by hand, and the copy drifted.
//
// So the STEPS live here, once, as pure functions — board in, board out, no
// React, no toasts, no undo stack. Each board keeps what is genuinely its own:
// the permission guards (they toast), the gate UI (modal vs bottom sheet), the
// desktop's Ctrl+Z stack and its `boardRef`. A rule kind added later is added
// here and reaches both screens without anyone remembering the second one.

import type {
  AutomationRule,
  BoardActivity,
  BoardLabel,
  BoardProject,
  BoardState,
  NoteGate,
  ProjectRequest,
  ProjectUpdate,
  UpdateKind,
} from '../board/types';
import { autoUpdates, describeRule, followUpPatch, gatingRules, matchingRules } from './automations';
import {
  activityEntry,
  activityForPatch,
  labelById,
  newProject,
  patchProject,
  withPredesignDefault,
  type ProjectPatch,
} from './board';
import { isReadyOrDoneLabel, openRequestsFor } from './requests';
import {
  isPendingInfoLabel,
  labelRequiresNote,
  needsRatingReason,
  putUpdate,
  withWaitingCleared,
} from './updates';

// ---- single-row edit --------------------------------------------------------

export interface ProjectEditOptions {
  /**
   * The automation rules this edit fires.
   *   - omitted: matched now, against `board.automations`;
   *   - a list: rules a gate captured when it opened (re-matching on confirm
   *     could answer differently if a teammate edited a rule in between);
   *   - `[]`: a plain write that must NOT fire rules — an undo, a revert, an
   *     archive, a rename. Say it explicitly; the default is to run them.
   */
  rules?: AutomationRule[];
  /** Write the rules' "post an update" actions too. Default true. */
  postRuleUpdates?: boolean;
  /** The explanation a gate collected, written to Updates with the patch. */
  withUpdate?: ProjectUpdate;
  /** Replaces the computed field-change entry (archive / restore / delete). */
  activity?: BoardActivity;
  /** A second entry logged right after the field change (the gate's post). */
  alsoLog?: BoardActivity;
  now?: string;
}

export interface ProjectEditResult {
  board: BoardState;
  /** The row as written. */
  patched: BoardProject;
  /** The patch actually written: user's + rule follow-ups + built-in side effects. */
  merged: ProjectPatch;
  /** Updates the rules posted (already on `board`). */
  posts: ProjectUpdate[];
  /** The rules that fired. */
  rules: AutomationRule[];
}

/**
 * The patch a single-row edit really writes. Rule follow-ups merge into the
 * user's patch first, so the built-in side effects see the whole change: a
 * rule that moves the row into Pre-Design still gets the sub-status seeded,
 * and one that moves it out of a waiting status still clears the wait.
 */
export function mergedEditPatch(
  labels: BoardLabel[],
  project: BoardProject,
  patch: ProjectPatch,
  actor: string,
  rules: AutomationRule[],
): ProjectPatch {
  return withWaitingCleared(
    project,
    withPredesignDefault(project, { ...patch, ...followUpPatch(rules, actor) }, labels),
    labels,
  );
}

/**
 * One row, one write: field change + rule follow-ups in the SAME patch, its
 * activity entry, then any rule posts and their entries.
 *
 * Activity order (newest first) is [field change, alsoLog, rule posts…] —
 * exactly what the desktop wrote before this file existed. Permission guards
 * are NOT here: they toast, so each board runs its own before calling.
 */
export function applyProjectEdit(
  board: BoardState,
  project: BoardProject,
  patch: ProjectPatch,
  actor: string,
  opts: ProjectEditOptions = {},
): ProjectEditResult {
  const rules = opts.rules ?? matchingRules(board.automations, project, patch, actor);
  const merged = mergedEditPatch(board.labels, project, patch, actor, rules);
  const patched = patchProject(project, merged, actor, opts.now);
  const entry = opts.activity ?? activityForPatch(project, merged, actor, board.labels, opts.now);
  const posts = opts.postRuleUpdates === false ? [] : autoUpdates(rules, project.id, actor, opts.now);
  const added = [
    entry,
    opts.alsoLog,
    ...posts.map((u) => activityEntry(u.projectId, actor, 'update-post', undefined, opts.now)),
  ].filter((e): e is BoardActivity => Boolean(e));
  let updates = opts.withUpdate ? putUpdate(board.updates, opts.withUpdate) : (board.updates ?? []);
  for (const u of posts) updates = putUpdate(updates, u);
  return {
    board: {
      ...board,
      projects: board.projects.map((p) => (p.id === project.id ? patched : p)),
      activity: added.length ? [...added, ...board.activity] : board.activity,
      updates,
    },
    patched,
    merged,
    posts,
    rules,
  };
}

// ---- creation ---------------------------------------------------------------

export interface CreateResult {
  board: BoardState;
  project: BoardProject;
  posts: ProjectUpdate[];
  rules: AutomationRule[];
}

/**
 * Add a project, firing the "when a project is added to the board" rules.
 * `null` for `before` is what marks it as a creation, and the follow-ups are
 * folded into the row before it is ever written, so a new project is born
 * already correct instead of flickering. Duplicate checks and the SVT guard
 * stay with the caller — they are UI decisions (fuzzy warning vs toast).
 */
export function createProjectOnBoard(
  board: BoardState,
  name: string,
  actor: string,
  now?: string,
): CreateResult {
  const base = newProject(name, actor, board.labels, now);
  const rules = matchingRules(board.automations, null, base, actor);
  const project = { ...base, ...followUpPatch(rules, actor) };
  const posts = autoUpdates(rules, project.id, actor, now);
  let updates = board.updates ?? [];
  for (const u of posts) updates = putUpdate(updates, u);
  return {
    board: {
      ...board,
      projects: [...board.projects, project],
      activity: [
        activityEntry(project.id, actor, 'create', { name: { old: '—', new: project.name } }, now),
        ...posts.map((u) => activityEntry(u.projectId, actor, 'update-post', undefined, now)),
        ...board.activity,
      ],
      updates,
    },
    project,
    posts,
    rules,
  };
}

// ---- gates ------------------------------------------------------------------

/**
 * What, if anything, must happen before this edit may land. Data only — each
 * board renders its own modal or sheet. Every variant carries the rules the
 * edit matched, so confirming applies their follow-ups with the held patch.
 */
export type EditGate =
  | { type: 'rating'; stars: 1 | 2 | 3 | 4 | 5; kind: 'rating'; rules: AutomationRule[] }
  /** The Slack-requests HARD gate: desktop resolves in a dialog, phone refuses. */
  | { type: 'requests'; target: BoardLabel; open: ProjectRequest[]; rules: AutomationRule[] }
  /** A status ticked "needs a note" — also asks who it is waiting on. */
  | { type: 'status-note'; label: BoardLabel; kind: UpdateKind; rules: AutomationRule[] }
  /** A team-written "require an update first" rule. */
  | { type: 'rule'; rule: AutomationRule; kind: UpdateKind; rules: AutomationRule[] };

/**
 * The gates in their one order: rating reason → open Slack requests → status
 * needs a note → team "require an update first" rules. Only the first that
 * applies is returned. The desktop's requests dialog re-runs this after the
 * requests are resolved, which is how the later gates still hold behind it.
 */
export function editGate(
  board: BoardState,
  project: BoardProject,
  patch: ProjectPatch,
  actor: string,
): EditGate | null {
  const rules = matchingRules(board.automations, project, patch, actor);

  if ('rating' in patch && needsRatingReason(patch.rating as number | null)) {
    return { type: 'rating', stars: patch.rating as 1 | 2 | 3 | 4 | 5, kind: 'rating', rules };
  }

  if ('statusId' in patch) {
    const target = labelById(board.labels, (patch.statusId as string) ?? null);
    if (isReadyOrDoneLabel(target)) {
      const open = openRequestsFor(board.requests, project.id);
      if (open.length) return { type: 'requests', target: target!, open, rules };
    }
    if (target && labelRequiresNote(target)) {
      return {
        type: 'status-note',
        label: target,
        kind: isPendingInfoLabel(target.name) ? 'pending-info' : 'status',
        rules,
      };
    }
  }

  const custom = gatingRules(rules);
  if (custom.length) return { type: 'rule', rule: custom[0], kind: 'status', rules };
  return null;
}

/** Copy for the rating gate — shared so both screens say the same thing. */
export function ratingGateCopy(stars: number): NoteGate {
  return {
    title: `Why is this ${stars} stars?`,
    prompt: `A ${stars}-star rating needs a reason, so it can be found later. Rating`,
    placeholder: 'e.g. this project has trench and external long run',
    confirmLabel: `Rate ${stars}★ and post`,
  };
}

/**
 * Copy for a team-written gate. The prompt ends in "Project" because the
 * desktop modal appends the bolded project name after it.
 */
export function ruleGateCopy(rule: AutomationRule, labels: BoardLabel[]): NoteGate {
  return {
    title: 'This change needs an update',
    prompt: `${describeRule(rule, labels)} Project`,
    placeholder: 'e.g. engineering sent the revised set, waiting on the AHJ',
    confirmLabel: 'Save and post',
  };
}

/**
 * The raw patch a confirmed gate writes: the held patch, the captured rules'
 * follow-ups and (status-note gates only) the wait fields — one write, so
 * one undo.
 *
 * Rule "post an update" actions are NOT posted on this path: that is what the
 * desktop has always done (its gate confirm merged follow-ups only), and both
 * boards keep that until someone decides otherwise. Flagged 2026-12-18.
 */
export function gatedEditPatch(
  held: ProjectPatch,
  rules: AutomationRule[],
  actor: string,
  waiting?: ProjectPatch,
): ProjectPatch {
  return { ...held, ...followUpPatch(rules, actor), ...(waiting ?? {}) };
}
