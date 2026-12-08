// Ctrl+Z on the Board tab (Aboud 2026-12-04) — the session undo stack.
//
// Why a stack at all, when the activity log already has a per-entry "↩ Undo"
// (item 7, 2026-11-23): that one costs four clicks (row menu → Activity →
// find the line → Undo) and you have to know which row you touched. The
// reflex after a mis-click is Ctrl+Z, so the keystroke undoes YOUR last board
// edit of this session, wherever on the board it was.
//
// Session-local and in-memory ON PURPOSE. Nothing here is written to the
// board, to localStorage or to the server:
//   - an undo stack is a property of one person's hands, not of the shared
//     board — persisting it would let a reload or another tab undo an edit
//     whose context is long gone, and syncing it would let one person's Ctrl+Z
//     be another person's surprise;
//   - the durable record of every change is the activity log, which is where
//     an older change is still undoable from.
//
// The conflict rule is NOT a new invention: it is the one `reversePatch` in
// lib/board.ts already enforces for the activity-log undo — a field someone
// has changed since is SKIPPED, never clobbered. The difference is only what
// it compares. reversePatch reads the logged DISPLAY strings (all it has), so
// a label renamed since makes a field unresolvable; the stack holds the raw
// values it set, so the probe is an exact value compare and a rename cannot
// confuse it. Same promise, sharper instrument.

import { fieldLabel, labelById, type ProjectPatch } from './board';
import { formatValue, readValue, type BoardField } from './boardFields';
import type { BoardLabel, BoardProject } from '../board/types';

/**
 * 50 edits of history. Enough to walk back a whole mis-click run, small enough
 * that the stack can never be a memory question (one entry is a handful of
 * strings). Oldest falls off the bottom.
 */
export const UNDO_CAP = 50;

const DASH = '—'; // same empty-value glyph the activity log and the cells use

/**
 * Fields Ctrl+Z is allowed to put back — the board cells a person edits by
 * hand, and nothing else. Deliberately NOT here:
 *   - `position`: drag reorders are noisy and low-value to undo (the activity
 *     log does not even record them), and a stack full of them would bury the
 *     field edit you actually wanted back;
 *   - `deletedAt`: a permanent delete has a confirm modal as its safety and no
 *     Undo anywhere else in the board — a stray keystroke must not resurrect
 *     rows, and must not be the thing that deletes them either;
 *   - `sfNotes`/`sfNotesAt`: owned by the Salesforce import and SOW Bot, not
 *     typed by a person; the import run has its own toast Undo;
 *   - `sourceUrl`/`requestedBy`: panel text inputs, where the browser's own
 *     text undo is the right Ctrl+Z.
 *   - `flagReasons`: a LIST, and the only route back from a toast line is the
 *     labels — which are not the ids (lib/flagReasons freezes the ids and
 *     renames the labels freely), so "Flag reasons back to '≥15 kW'" could not
 *     be trusted to mean the value that was actually there. Stage A's call,
 *     kept deliberately when the column shipped (2026-12-08).
 * `svtPartner` IS here: it is one display-name string, the exact shape as
 * `coordinator` and `reviewer`, so every line above works on it unchanged.
 * `archivedAt` is undoable in ONE direction only — see `inverseOf`.
 */
const UNDOABLE: readonly string[] = [
  'name',
  'coordinator',
  'reviewer',
  'svtPartner',
  'statusId',
  'phaseId',
  'preDesignStatusId',
  'designedDate',
  'rating',
  'archivedAt',
  // Written by the reason prompt in the SAME write as the status it explains
  // (2026-12-09), so one Ctrl+Z has to take them back with it.
  'waitingOn',
  'waitingSince',
];

/** Ride-along fields: put back with the status, never what the toast names. */
const QUIET: readonly string[] = ['waitingOn', 'waitingSince'];

function isUndoableKey(key: string): boolean {
  // Team-defined columns (`f_…`, 2026-12-01) are ordinary hand-edited cells.
  return UNDOABLE.includes(key) || key.startsWith('f_');
}

/** How one restored field reads in the toast. */
export interface UndoField {
  /** "Status", "Rating", or a team column's own label. */
  name: string;
  /** The value it goes back to, already display-formatted ("Working on it"). */
  value: string;
}

export interface UndoEntry {
  projectId: string;
  /** Snapshot of the row's name — the toast says WHICH project moved back. */
  projectName: string;
  /** The inverse: field → the value it held before the edit. */
  patch: ProjectPatch;
  /**
   * The forward values the edit SET. This is the "changed since" probe: a
   * field is only put back while the row still holds what you left there, so
   * an undo can never clobber a teammate's later edit (or a poll merge).
   */
  forward: ProjectPatch;
  /** Per-field display text for the toast, keyed like the patch. */
  fields: Record<string, UndoField>;
  /** The whole-entry toast line, for reference and for tests. */
  label: string;
  /**
   * The reason note a status prompt posted in the same write (2026-12-09).
   * When the status itself is put back, the caller withdraws this note too —
   * the status, the wait and its explanation went in together and come out
   * together. Absent for every other kind of edit.
   */
  updateId?: string;
  at: string;
}

/**
 * Empty is empty, whichever empty a column happens to store: a cleared
 * coordinator is '', a cleared status is null, an absent team-column value is
 * undefined. Treating those as different values would report a false conflict
 * and refuse a perfectly safe undo.
 */
function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '';
}

/** Value compare for the conflict probe — arrays (multiSelect) by contents. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const xs = Array.isArray(a) ? a : [];
    const ys = Array.isArray(b) ? b : [];
    return xs.length === ys.length && xs.every((x, i) => x === ys[i]);
  }
  if (isEmpty(a) && isEmpty(b)) return true;
  return a === b;
}

function rowValue(project: BoardProject, key: string): unknown {
  return (project as unknown as Record<string, unknown>)[key];
}

/**
 * Display text for one restored value — the same readings the activity log
 * uses, so the toast and the log never describe one change two ways.
 */
function display(key: string, value: unknown, labels: BoardLabel[], fields: BoardField[]): string {
  if (key.startsWith('f_')) {
    const field = fields.find((f) => f.id === key);
    const text = field ? formatValue(field, readValue(field, value)) : '';
    return text || DASH;
  }
  if (isEmpty(value)) return DASH;
  if (key === 'statusId' || key === 'phaseId' || key === 'preDesignStatusId') {
    return labelById(labels, value as string)?.name ?? DASH;
  }
  if (key === 'rating') return `${value} star${value === 1 ? '' : 's'}`;
  return String(value);
}

function nameOf(key: string, fields: BoardField[]): string {
  if (key === 'archivedAt') return 'Archived';
  if (key.startsWith('f_')) return fields.find((f) => f.id === key)?.label ?? key;
  return fieldLabel(key);
}

/**
 * The toast line for the fields an undo actually put back. Named fields are
 * listed one-by-one only when there is ONE: beyond that the line stops being
 * readable at a glance, and the count plus the project name is the fact that
 * matters (Aboud hates a toast that restates the obvious).
 */
export function describeUndo(entry: UndoEntry, allKeys: string[]): string {
  // A status that came back with its wait fields is still "Status back to …".
  const loud = allKeys.filter((k) => !QUIET.includes(k));
  const keys = loud.length ? loud : allKeys;
  if (keys.length === 1) {
    const key = keys[0];
    if (key === 'archivedAt') return `Archive undone — ${entry.projectName}`;
    const f = entry.fields[key];
    return `${f?.name ?? fieldLabel(key)} back to “${f?.value ?? DASH}” — ${entry.projectName}`;
  }
  return `${keys.length} fields back — ${entry.projectName}`;
}

/**
 * Build the stack entry for one write, or null when there is nothing worth
 * undoing. Called with the patch that is actually being written (after
 * withPredesignDefault), so undoing a move into Pre-Design also takes the
 * sub-status default back out — one keystroke reverses one write, whole.
 */
export function undoEntryFor(
  project: BoardProject,
  patch: ProjectPatch,
  labels: BoardLabel[],
  fields: BoardField[],
  now: string = new Date().toISOString(),
): UndoEntry | null {
  const inverse: ProjectPatch = {};
  const forward: ProjectPatch = {};
  const shown: Record<string, UndoField> = {};
  for (const [key, next] of Object.entries(patch)) {
    if (!isUndoableKey(key)) continue;
    const before = rowValue(project, key);
    if (sameValue(before, next)) continue; // a write that changed nothing
    // An archive is undoable; a RESTORE is not. Restoring already has its own
    // toast Undo, and "Ctrl+Z puts the row back in the archive" is a surprise
    // nobody asked for.
    if (key === 'archivedAt' && isEmpty(next)) continue;
    (inverse as Record<string, unknown>)[key] = before;
    (forward as Record<string, unknown>)[key] = next;
    shown[key] = { name: nameOf(key, fields), value: display(key, before, labels, fields) };
  }
  const keys = Object.keys(inverse);
  if (keys.length === 0) return null;
  const entry: UndoEntry = {
    projectId: project.id,
    projectName: project.name,
    patch: inverse,
    forward,
    fields: shown,
    label: '',
    at: now,
  };
  return { ...entry, label: describeUndo(entry, keys) };
}

/** Newest last. Never mutates — the caller swaps its ref for the result. */
export function pushUndo(stack: UndoEntry[], entry: UndoEntry): UndoEntry[] {
  return [...stack, entry].slice(-UNDO_CAP);
}

export type UndoOutcome =
  /** Nothing on the stack — this session has made no undoable edit yet. */
  | { kind: 'empty'; stack: UndoEntry[] }
  /** Every field still holds what you left there: apply `patch`. */
  | { kind: 'apply'; stack: UndoEntry[]; entry: UndoEntry; patch: ProjectPatch; label: string }
  /** Some fields moved on since — apply `patch`, and say what was skipped. */
  | {
      kind: 'partial';
      stack: UndoEntry[];
      entry: UndoEntry;
      patch: ProjectPatch;
      label: string;
      /** Display NAMES of the skipped fields, for the toast. */
      skipped: string[];
    }
  /** Nothing is left to put back — the row moved on, or is gone. */
  | { kind: 'conflict'; stack: UndoEntry[]; entry: UndoEntry; skipped: string[] };

/**
 * Take the newest entry off the stack and work out what can still be undone.
 *
 * Field by field, exactly like reversePatch: a field whose current value is
 * no longer the one the edit set belongs to someone else's later change (or to
 * a poll merge that landed in between), and is left alone.
 *
 * The entry is popped either way, conflict included: a Ctrl+Z that found
 * nothing must not leave the same dead entry on top to swallow the next one.
 */
export function popUndo(stack: UndoEntry[], projects: BoardProject[]): UndoOutcome {
  if (stack.length === 0) return { kind: 'empty', stack };
  const entry = stack[stack.length - 1];
  const rest = stack.slice(0, -1);
  const keys = Object.keys(entry.patch);
  const live = projects.find((p) => p.id === entry.projectId);
  // Row deleted (or never merged in) — there is nothing to write to.
  if (!live) {
    return { kind: 'conflict', stack: rest, entry, skipped: keys.map((k) => entry.fields[k]?.name ?? k) };
  }
  const patch: ProjectPatch = {};
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const key of keys) {
    if (!sameValue(rowValue(live, key), (entry.forward as Record<string, unknown>)[key])) {
      skipped.push(entry.fields[key]?.name ?? key);
      continue;
    }
    (patch as Record<string, unknown>)[key] = (entry.patch as Record<string, unknown>)[key];
    applied.push(key);
  }
  if (applied.length === 0) return { kind: 'conflict', stack: rest, entry, skipped };
  const label = describeUndo(entry, applied);
  if (skipped.length) return { kind: 'partial', stack: rest, entry, patch, label, skipped };
  return { kind: 'apply', stack: rest, entry, patch, label };
}
