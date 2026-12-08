// Which team may touch what (Aboud 2026-12-07) — the SVT/Pre-Design collab.
// Pure logic, no DOM, same shape and threat model as columnPerms.ts: this is
// scoping for an honest team, not hard security. Nothing here replaces the
// existing admin/member gates or the per-column rules — every caller applies
// those too, and the narrowest answer wins.
//
// The ONE rule that matters: `undefined` team reads as 'sow'. Every account
// that existed before this date has no `team` key, and the tool must behave
// for them exactly as it did yesterday — so 'sow' is "the people who already
// had the board", and only an explicitly ticked 'svt' is restricted.

import type { BoardProject } from '../board/types';
import { TEAMS, type Session, type Team } from '../types';

/** Team → how it reads on screen (Admin › Users, and the chips in stage B). */
export const TEAM_OPTIONS: { key: Team; label: string }[] = [
  { key: 'sow', label: 'SOW' },
  { key: 'svt', label: 'SVT' },
  { key: 'designer', label: 'Designer' },
  { key: 'lead', label: 'Lead' },
];

export function teamLabel(team: Team | undefined): string {
  return TEAM_OPTIONS.find((t) => t.key === teamOf({ team }))!.label;
}

/**
 * Which board section a row currently sits in — the ONE union, as of stage C
 * (2026-12-08). It used to be duplicated by a private `Section` in
 * board/BoardTab.tsx; that copy is gone, and the function that derives it from
 * a status label now lives in lib/boardViews (`sectionOf` /
 * `sectionForProject`), which the desktop board, the mobile board and every
 * caller of the functions below all read.
 *
 * It lives HERE rather than in boardViews because it is the vocabulary these
 * permission rules are written in; boardViews imports it, not the reverse.
 * netlify/functions/lib/botBoard.ts keeps a deliberate server-side mirror
 * (its 'completed' is this 'done') — a server file cannot import src/.
 */
export type BoardSection = 'active' | 'predesign' | 'review' | 'scope' | 'done';

/**
 * The team someone is on. Absent/unknown = 'sow' — see the file header: this
 * default IS the no-migration contract, so do not "tighten" it.
 */
export function teamOf(session: { team?: string } | null | undefined): Team {
  const raw = session?.team;
  return (TEAMS as readonly string[]).includes(raw ?? '') ? (raw as Team) : 'sow';
}

export function isSvt(session: { team?: string } | null | undefined): boolean {
  return teamOf(session) === 'svt';
}

/**
 * The only fields an SVT member may write, on a project they may edit at all.
 * Deliberately tiny: SVT is a guest on the SOW board, there to record the
 * pre-design analysis, not to run the project. Notably NOT here: `statusId`
 * (moving a row out of Pre-Design ends their own access), `coordinator`,
 * `name`, `rating`, `designedDate`, and every team-defined `f_…` column.
 */
export const editableFieldsForSvt: readonly string[] = ['preDesignStatusId', 'flagReasons', 'svtPartner'];

/**
 * May this person edit this row at all?
 *
 * Every team but SVT answers true: they are the people who already had the
 * board, and the existing admin/member and per-column gates elsewhere are
 * still what narrows them. SVT answers true only for a Pre-Design row that is
 * THEIRS — paired to them by display name, the same roster-display-name
 * convention as `coordinator`/`reviewer`/`svtPartner`.
 *
 * The section check is what makes the access end by itself: when the SOW
 * coordinator moves the row on to Working on it, the row leaves 'predesign'
 * and the SVT member loses the edit with no second action by anyone.
 */
export function canEditProject(
  session: Session | null | undefined,
  project: Pick<BoardProject, 'svtPartner'>,
  section: BoardSection,
): boolean {
  if (!isSvt(session)) return true;
  if (section !== 'predesign') return false;
  const mine = (session?.displayName ?? '').trim();
  // '' = unclaimed, and an unclaimed row is nobody's to edit. Never let an
  // empty display name match an empty partner — that would open every
  // unclaimed row to a session with no name at all.
  return !!mine && (project.svtPartner ?? '').trim() === mine;
}

/** `canEditProject`, narrowed to one field by the SVT whitelist. */
export function canEditField(
  session: Session | null | undefined,
  project: Pick<BoardProject, 'svtPartner'>,
  section: BoardSection,
  field: string,
): boolean {
  if (!isSvt(session)) return true;
  if (!canEditProject(session, project, section)) return false;
  return editableFieldsForSvt.includes(field);
}

/**
 * May this person change the SVT pairing on this row?
 *
 * SOW / designer / lead may pair anyone with anyone — they own the board.
 * An SVT member may only pick the row up when it is free, or put their own
 * claim down again: `canSetPartner` below holds the value half of that rule,
 * because "may change it" and "may change it to THAT" are different questions
 * and a caller needs both (the picker is enabled by one and validated by the
 * other).
 */
export function canClaim(
  session: Session | null | undefined,
  project: Pick<BoardProject, 'svtPartner'>,
  section: BoardSection,
): boolean {
  if (!isSvt(session)) return true;
  if (section !== 'predesign') return false;
  const mine = (session?.displayName ?? '').trim();
  if (!mine) return false;
  const held = (project.svtPartner ?? '').trim();
  return held === '' || held === mine;
}

/**
 * May this person set the pairing to `next` ('' = clear it)? The value half of
 * `canClaim`: an SVT member can only ever write their OWN name, or clear a
 * claim that is already theirs.
 */
export function canSetPartner(
  session: Session | null | undefined,
  project: Pick<BoardProject, 'svtPartner'>,
  section: BoardSection,
  next: string,
): boolean {
  if (!isSvt(session)) return true;
  if (!canClaim(session, project, section)) return false;
  const mine = (session?.displayName ?? '').trim();
  const want = next.trim();
  if (want === '') return (project.svtPartner ?? '').trim() === mine; // clearing: only your own
  return want === mine;
}

/**
 * "Delete permanently" — admin-only, exactly as it is today (BoardTab gates
 * the button on `isAdmin`), with SVT excluded outright. An SVT admin is not a
 * thing anyone has asked for, and a guest team must not be able to erase a
 * SOW row even if someone ticks admin on their account by mistake.
 */
export function canDeleteProject(session: Session | null | undefined): boolean {
  if (isSvt(session)) return false;
  return session?.role === 'admin';
}

/**
 * May this person see Extra Work (the hours tab) at all?
 *
 * TEAM-based, deliberately NOT role-based — same shape as `canDeleteProject`'s
 * svt-even-if-admin carve-out, and for the same reason: Extra Work is SOW-team
 * hours, not an admin concern, so ticking admin on an svt/designer/lead
 * account must not open it. Owner's words (2026-12-07): "SVT team and
 * designers don't have extra work criteria, only the SOW team… designers
 * don't need to see the extra work at all and the SVT don't need to see it."
 *
 * Only `teamOf(session) === 'sow'` answers true — which is also why every
 * account with no `team` key (the no-migration default) keeps seeing the tab
 * exactly as it did before this rule existed.
 */
export function canSeeExtraWork(session: Session | null | undefined): boolean {
  return teamOf(session) === 'sow';
}

/**
 * May this person edit that note / update post? Own-posts-only, which is what
 * UpdatesPanel already does for EVERYONE (`mayEdit = u.by === me`), so SVT is
 * no stricter than the rest of the team here — this function exists so the
 * rule has one home once SVT members start posting on pre-design rows.
 *
 * Deliberately NOT about DELETING a post: that rule is `own || isAdmin`, which
 * is a different question and still lives with the panel.
 */
export function canEditNote(session: Session | null | undefined, noteBy: string): boolean {
  const mine = (session?.displayName ?? '').trim();
  return !!mine && noteBy.trim() === mine;
}
