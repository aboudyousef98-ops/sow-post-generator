// Mobile Board (iPhone design handoff 2026-10-06): sideways-scrolling table
// with a sticky Project column, drag-resizable columns (double-tap a grip to
// reset one, "Reset columns" chip for all), filter chips, and a bottom sheet
// for EVERY cell edit. Mutations go through the same tested funnel as the
// desktop board — lib/boardEdit since 2026-12-18, so the team's automation
// rules (follow-ups, auto-posts, "require an update first", "when a project
// is added") run here exactly as they do on a laptop.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { AutomationRule, BoardProject, BoardState } from '../board/types';
import type { PostRecord } from '../types';
import {
  activityEntry,
  autoSortOn,
  cancelledStatusIds,
  cleanName,
  findDuplicate,
  labelById,
  labelsFor,
  labelTextColor,
  linkedPosts,
  liveProjects,
  type ProjectPatch,
} from '../lib/board';
import { describeRule } from '../lib/automations';
import {
  applyProjectEdit,
  createProjectOnBoard,
  editGate,
  gatedEditPatch,
  ratingGateCopy,
  ruleGateCopy,
} from '../lib/boardEdit';
import {
  installDateOf,
  isPresetActive,
  isMine,
  matchesPerson,
  needsAttention,
  NO_FILTERS,
  sectionForProject,
  sortByInstallDate,
  sortByStatus,
  splitSections,
  viewPresets,
  type Filters,
  type ViewPreset,
} from '../lib/boardViews';
import { isWorkingLabel, liveRequests, openRequestsFor, resolveOpenFromLive } from '../lib/requests';
import { matchesSearch } from '../lib/boardSearch';
import { liveFields } from '../lib/boardFields';
import { canEditColumn, isColumnHidden, MANAGEABLE_COLUMNS } from '../lib/columnPerms';
import {
  clampWidths,
  dropStalePrefs,
  loadMobileBoardPrefs,
  saveMobileBoardPrefs,
  type MobileBoardPrefs,
  type MobileSectionKey,
  type MobileSortKey,
} from '../lib/mobilePrefs';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import MobileProjectDetail from './MobileProjectDetail';
import MobileUpdatesThread from './MobileUpdatesThread';
import MobileActivityLog from './MobileActivityLog';
import { canClaim, canEditField, canSetPartner, isSvt } from '../lib/teamPerms';
import type { Session, Team } from '../types';
import { isoToUs, relativeTime, todayIso } from '../lib/dates';
import {
  newUpdate,
  putUpdate,
  statusGate,
  MIN_REASON_CHARS,
  isMeaningfulReason,
  waitingPatch,
  updateCounts,
} from '../lib/updates';
import type { BoardActivity, NoteGate, ProjectRequest, ProjectUpdate, UpdateKind } from '../board/types';
import BottomSheet from './BottomSheet';
import MobilePersonList from './MobilePersonList';
import MobileAccountButton from './MobileAccount';
import { mentionRoster } from '../lib/mentions';
import FloodWave from '../board/FloodWave';
import { projectIsFloodZoneAE } from '../lib/floodZoneAE';

interface Props {
  board: BoardState;
  setBoard: (b: BoardState) => void;
  records: PostRecord[];
  me: string;
  /** Signed-in USERNAME — what column permissions key on. */
  meUsername: string;
  isAdmin: boolean;
  /**
   * Signed-in team (lib/teamPerms), 2026-12-08. Absent = 'sow', so a phone
   * behaves exactly as it did for every account that existed before teams.
   */
  team?: Team;
  authors: string[];
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
  /** Open the linked draft in the mobile Drafts review. */
  onOpenDraft: (recordId: string) => void;
  /** A tapped notification: open that project's thread, or its activity log. */
  openRequest?: { id: string; target: 'thread' | 'activity' } | null;
  onOpenHandled?: () => void;
  /**
   * The board has not arrived yet (2026-12-18, CLAUDE.md skeleton rule):
   * App sets it on a cold start — the store is empty and its first sync has
   * not answered (review S1). The active table, the archived list, the
   * requests and the detail sheet then show skeletons instead of an empty
   * (misleading) answer. Default false.
   */
  loading?: boolean;
}

type SheetKind =
  | 'status' | 'phase' | 'person' | 'rating' | 'date' | 'menu'
  | 'filterStatus' | 'filterCoord' | 'filterPhase' | 'updates'
  // Phase 1 (2026-12-18): the project detail sheet (1.3) and the activity
  // log's entry point (1.5 — MobileActivityLog mounts on it).
  | 'detail' | 'activity'
  // Phase 2.2 (2026-12-18): one project's Slack requests — the web's amber
  // chip / project-panel block, read + resolve.
  | 'requests';
interface Sheet {
  kind: SheetKind;
  id?: string;
}

const COL_DEFS: [string, string][] = [
  ['name', 'Project'],
  ['coordinator', 'Coordinator'],
  ['status', 'Status'],
  ['date', 'Designed'],
  ['phase', 'Design/Schedule'],
  ['rating', 'Rating'],
  ['post', 'Post'],
];
const DEFAULT_WIDTHS: Record<string, number> = {
  name: 150, coordinator: 140, status: 130, date: 120, phase: 120, rating: 120, post: 130,
};
const MIN_WIDTHS: Record<string, number> = {
  name: 110, coordinator: 90, status: 90, date: 90, phase: 90, rating: 110, post: 90,
};

/**
 * The Archived card while the board is still arriving (CLAUDE.md skeleton
 * rule) — the same row geometry as `.m-done-item`: name, coordinator, Restore.
 */
// A section-list name (Pre-Design, Installation Review, Out of SOW scope,
// Completed, Archived) with the flood-zone-AE 🌊 after it — display only, the
// stored name is untouched. Non-AE rows render the plain name as before.
function MDoneName({ project }: { project: BoardProject }) {
  if (!projectIsFloodZoneAE(project)) return <>{project.name}</>;
  return (
    <>
      <span className="m-done-name-text">{project.name}</span>
      <FloodWave project={project} />
    </>
  );
}

function ArchivedSkeleton() {
  return (
    <div className="m-done-list">
      <SkeletonStatus message="Loading archived projects…">
        {[0, 1, 2].map((i) => (
          <div key={i} className="m-done-item m-skel-row">
            <Bone style={{ inlineSize: i === 1 ? '40%' : '55%', blockSize: '0.9rem' }} />
            <Bone style={{ inlineSize: '4.5rem', blockSize: '0.75rem' }} />
            <Bone style={{ inlineSize: '4rem', blockSize: '1.6rem', borderRadius: '100px' }} />
          </div>
        ))}
      </SkeletonStatus>
    </div>
  );
}

/**
 * The active table while the board is still arriving on a cold start
 * (CLAUDE.md skeleton rule; review S1) — instead of "Nothing matches the
 * filters." Row geometry of the table: name, coordinator, status pill.
 */
function BoardRowsSkeleton() {
  return (
    <div className="m-board-skel">
      <SkeletonStatus message="Loading the board…">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="m-done-item m-skel-row">
            <Bone style={{ inlineSize: i % 2 ? '38%' : '52%', blockSize: '0.9rem' }} />
            <Bone style={{ inlineSize: '5rem', blockSize: '0.75rem' }} />
            <Bone style={{ inlineSize: '4.5rem', blockSize: '1.4rem', borderRadius: '6px' }} />
          </div>
        ))}
      </SkeletonStatus>
    </div>
  );
}

/**
 * The Slack-requests sheet while the board is still arriving (CLAUDE.md
 * skeleton rule, Phase 2.2) — the `.m-req-item` geometry: text, then meta.
 */
function RequestsSkeleton() {
  return (
    <div className="m-req-list">
      <SkeletonStatus message="Loading Slack requests…">
        {[0, 1].map((i) => (
          <div key={i} className="m-req-item m-skel-row">
            <Bone style={{ inlineSize: i ? '70%' : '90%', blockSize: '0.9rem' }} />
            <Bone style={{ inlineSize: '8rem', blockSize: '0.75rem' }} />
          </div>
        ))}
      </SkeletonStatus>
    </div>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

/** The resize maximum (startResize) — also the clamp for remembered widths. */
const MAX_WIDTH = 400;

/**
 * Every patch field the desktop guards with a column permission — the
 * desktop's PATCH_COLUMN, mirrored in full on 2026-12-18 (the phone had only
 * five of its ten, so e.g. a restricted Designed date was still writable
 * here). Team-defined `f_…` columns are keyed by their own id.
 * ⚠ Mirrors BoardTab.PATCH_COLUMN / columnPerms.MANAGEABLE_COLUMNS.
 */
const PATCH_COLUMN: [string, string][] = [
  ['name', 'name'],
  ['coordinator', 'coordinator'],
  ['reviewer', 'reviewer'],
  ['svtPartner', 'svtPartner'],
  ['statusId', 'status'],
  ['phaseId', 'phase'],
  ['preDesignStatusId', 'predesignStatus'],
  ['flagReasons', 'flagReasons'],
  ['designedDate', 'designedDate'],
  ['rating', 'rating'],
];
const COLUMN_OF = new Map(PATCH_COLUMN);

export default function MobileBoard({ board, setBoard, records, me, meUsername, isAdmin, team, authors, toast, onOpenDraft, openRequest, onOpenHandled, loading = false }: Props) {
  // The same synthetic session the desktop board builds, for the same reason
  // (2026-12-08): lib/teamPerms speaks Session, and these three props ARE the
  // session as far as this screen is concerned.
  const meSession: Session = useMemo(
    () => ({ username: meUsername, displayName: me, role: isAdmin ? 'admin' : 'member', ...(team ? { team } : {}) }),
    [meUsername, me, isAdmin, team],
  );
  const svt = isSvt(meSession);

  /**
   * The remembered view (Phase 1 item 1.6, 2026-12-18): filters, open cards
   * and column widths survive leaving the screen, a reload and a re-login —
   * per person, per device (lib/mobilePrefs). Validated on the way in, so a
   * remembered status / coordinator that no longer exists is dropped instead
   * of leaving an invisible filter. The search box is deliberately not kept.
   */
  const rememberedFor = (username: string): MobileBoardPrefs =>
    dropStalePrefs(loadMobileBoardPrefs(username), {
      statusIds: labelsFor(board.labels, 'status').map((l) => l.id),
      phaseIds: labelsFor(board.labels, 'phase').map((l) => l.id),
      coordinators: [...authors, ...board.projects.map((p) => p.coordinator).filter(Boolean)],
    });
  const [initial] = useState(() => rememberedFor(meUsername));
  const prefsOwner = useRef(meUsername);
  const [search, setSearch] = useState('');
  const [mine, setMine] = useState(initial.mine);
  const [statusFilter, setStatusFilter] = useState<string | null>(initial.statusId);
  const [phaseFilter, setPhaseFilter] = useState<string | null>(initial.phaseId);
  const [coordFilter, setCoordFilter] = useState<string | null>(initial.coordinator);
  // Phase 2.3 (2026-12-18): "Needs attention" (the web's `staleOnly`) and the
  // "Scheduled" preset's install-date order — both remembered like the rest.
  const [staleOnly, setStaleOnly] = useState(initial.staleOnly);
  const [sort, setSort] = useState<MobileSortKey | null>(initial.sort);
  // Installation Review opens expanded by default, as on the desktop (Aboud
  // 2026-11-03: "live work waiting on someone, not a parking space") — the
  // default lives in lib/mobilePrefs.DEFAULT_OPEN now.
  const [open, setOpen] = useState<Record<MobileSectionKey, boolean>>(initial.open);
  const toggleOpen = (k: MobileSectionKey) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const [addName, setAddName] = useState('');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>(() =>
    clampWidths(initial.widths, DEFAULT_WIDTHS, MIN_WIDTHS, MAX_WIDTH),
  );
  const [resizing, setResizing] = useState<string | null>(null);

  // A different person on the same mounted screen: load THEIR view, and never
  // write the previous person's view under the new name.
  useEffect(() => {
    if (prefsOwner.current === meUsername) return;
    prefsOwner.current = meUsername;
    const p = rememberedFor(meUsername);
    setMine(p.mine);
    setStatusFilter(p.statusId);
    setPhaseFilter(p.phaseId);
    setCoordFilter(p.coordinator);
    setStaleOnly(p.staleOnly);
    setSort(p.sort);
    setOpen(p.open);
    setColWidths(clampWidths(p.widths, DEFAULT_WIDTHS, MIN_WIDTHS, MAX_WIDTH));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meUsername]);

  useEffect(() => {
    // Not mid-drag: one write when the finger lifts, not one per pixel.
    if (resizing || prefsOwner.current !== meUsername) return;
    saveMobileBoardPrefs(meUsername, {
      mine,
      statusId: statusFilter,
      coordinator: coordFilter,
      phaseId: phaseFilter,
      open,
      widths: colWidths,
      staleOnly,
      sort,
    });
  }, [meUsername, mine, statusFilter, coordFilter, phaseFilter, open, colWidths, resizing, staleOnly, sort]);

  // A label archived by a teammate while the filter was on: drop the filter
  // rather than keep a list filtered by something no chip can show.
  useEffect(() => {
    const statusIds = labelsFor(board.labels, 'status').map((l) => l.id);
    const phaseIds = labelsFor(board.labels, 'phase').map((l) => l.id);
    if (statusFilter && statusIds.length && !statusIds.includes(statusFilter)) setStatusFilter(null);
    if (phaseFilter && phaseIds.length && !phaseIds.includes(phaseFilter)) setPhaseFilter(null);
  }, [board.labels, statusFilter, phaseFilter]);

  useEffect(() => {
    if (!openRequest) return;
    // "activity" notifications open the activity log (Phase 1.5) — before,
    // with no log on the phone, they fell back to the row menu.
    setSheet({ kind: openRequest.target === 'thread' ? 'updates' : 'activity', id: openRequest.id });
    onOpenHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);
  const [gate, setGate] = useState<{
    project: BoardProject;
    patch: ProjectPatch;
    kind: UpdateKind;
    rating?: 1 | 2 | 3 | 4 | 5;
    /** Copy for the sheet — built by lib so it matches the desktop word for word. */
    copy: NoteGate;
    /**
     * Automations the change matched, captured when the gate opened — the
     * desktop's reason (2026-12-18): their follow-ups land WITH the held
     * patch, and re-matching on confirm could answer differently.
     */
    rules: AutomationRule[];
    /** "Needs a note" status gates also ask who it is waiting on (not a rule gate). */
    waiting?: boolean;
    /** A team rule's gate says which rule, in the rule list's own words. */
    why?: string;
    /** A team column's own "Label: old → new" entry, carried through the gate. */
    activity?: BoardActivity;
  } | null>(null);
  const [gateText, setGateText] = useState('');
  const [gateWaitingOn, setGateWaitingOn] = useState('');
  const closeGate = () => {
    setGate(null);
    setGateText('');
    setGateWaitingOn('');
  };
  /**
   * The Slack-requests HARD gate (Phase 2.2, 2026-12-18) — the web's
   * RequestsGateModal as a bottom sheet. The status change is HELD here until
   * every open request is ticked; `projectId`, never a row snapshot: confirm
   * re-reads the LIVE row from boardRef.
   */
  const [reqGate, setReqGate] = useState<{
    projectId: string;
    projectName: string;
    patch: ProjectPatch;
    activity?: BoardActivity;
    open: ProjectRequest[];
    targetName: string;
  } | null>(null);
  const [reqTicked, setReqTicked] = useState<Record<string, boolean>>({});
  const closeReqGate = () => {
    setReqGate(null);
    setReqTicked({});
  };
  const addRef = useRef<HTMLInputElement>(null);

  const updateCountById = useMemo(() => updateCounts(board.updates), [board.updates]);

  const statusLabels = labelsFor(board.labels, 'status');
  const phaseLabels = labelsFor(board.labels, 'phase');

  /**
   * The live board for writes. A toast's Undo runs seconds later, and reading
   * the render-time `board` there wrote the board AS IT WAS when the toast was
   * raised — undoing every edit made in between (found 2026-12-18). Writes
   * read this and advance it, so two writes in one tick also compose.
   */
  const boardRef = useRef(board);
  boardRef.current = board;
  const commit = (next: BoardState) => {
    boardRef.current = next;
    setBoard(next);
  };

  /**
   * Why this person may not write `field` on this row, or null — the ONE
   * answer both the write guard below and the detail sheet's up-front
   * refusal read, so the two can never disagree (2026-12-18).
   *
   * Order: archived → column permission → team rule, as on the web.
   * Column permissions (2026-11-15) key on USERNAME; `f_…` team columns are
   * their own key, as on the desktop cell. Archived rows are read-only until
   * restored; restoring (and the archive/delete undo) is the exception.
   *
   * The TEAM gate (lib/teamPerms) is the web's `refuseIfTeamBlocked`
   * (BoardTab ~1458), word for word since Phase 2.4 (2026-12-18), when the
   * phone gained its Pre-Design editors: an SVT member may write
   * `preDesignStatusId` / `flagReasons` only on a Pre-Design row paired to
   * them (`canEditField`), and `svtPartner` is checked BY VALUE
   * (`canSetPartner`) — their own name on a free row, or clearing their own
   * claim; never someone else's. Everything else stays refused for SVT, so
   * the phone is still not a surface where a guest team can move a SOW row.
   *
   * `patch` carries the value for the by-value check. Asked WITHOUT it (a
   * sheet deciding whether to open the partner picker at all), `svtPartner`
   * answers with `canClaim` — the web's PersonCell `canEdit` (~2739).
   */
  const blockedReason = (project: BoardProject, field: string, patch?: ProjectPatch): string | null => {
    if (project.archivedAt && field !== 'archivedAt' && field !== 'deletedAt') {
      return 'Archived — restore it to edit.';
    }
    const col = field.startsWith('f_') ? field : COLUMN_OF.get(field);
    if (col && !canEditColumn(boardRef.current.columnPerms, col, meUsername, isAdmin)) {
      const label = field.startsWith('f_')
        ? (liveFields(boardRef.current.fields).find((f) => f.id === field)?.label ?? field)
        : (MANAGEABLE_COLUMNS.find((c) => c.key === col)?.label ?? col);
      return `View only — the ${label} column is restricted to specific editors. Ask an admin.`;
    }
    if (!svt) return null;
    const section = sectionForProject(boardRef.current.labels, project);
    if (field === 'svtPartner') {
      const ok =
        patch && 'svtPartner' in patch
          ? canSetPartner(meSession, project, section, String(patch.svtPartner ?? ''))
          : canClaim(meSession, project, section);
      return ok ? null : 'You can pick up a free Pre-Design project, or drop your own — not reassign someone else’s.';
    }
    if (!canEditField(meSession, project, section, field)) {
      return 'View only — SVT edits the Pre-Design analysis on projects you are paired on.';
    }
    return null;
  };
  /**
   * The web's one-click "Pick up" condition (BoardTab ~2716): an SVT member,
   * a free row, and `canSetPartner(me)` — which is only true in Pre-Design.
   * Archived rows never offer it (they are read-only on the phone).
   */
  const canPickUp = (p: BoardProject): boolean =>
    svt &&
    !p.archivedAt &&
    // A hidden SVT partner column offers nothing to pick up — the detail
    // sheet and the web both respect it.
    !isColumnHidden(boardRef.current.columnPerms, 'svtPartner', meUsername, isAdmin) &&
    !(p.svtPartner ?? '').trim() &&
    canSetPartner(meSession, p, sectionForProject(boardRef.current.labels, p), me);
  const refuseIfBlocked = (project: BoardProject, patch: ProjectPatch): boolean => {
    for (const field of Object.keys(patch)) {
      const why = blockedReason(project, field, patch);
      if (why) {
        toast(why);
        return true;
      }
    }
    return false;
  };

  // Same mutation funnel as BoardTab.applyPatch — one row, one activity entry.
  // Entering Pre-Design seeds the sub-status default and leaving a waiting
  // status clears the wait, inside lib/boardEdit. `rules: []`: a plain write
  // never fires automations — applyWithAutomations below does that.
  // `activity` replaces the computed entry (archive / restore / a team
  // column's labelled entry), exactly as the desktop's `extraActivity`.
  const applyPatch = (
    project: BoardProject,
    rawPatch: ProjectPatch,
    opts: { withUpdate?: ProjectUpdate; activity?: BoardActivity } = {},
  ) => {
    // The LIVE row, never a sheet's or toast's snapshot — spreading a stale
    // copy would revert whatever a teammate changed since (BoardTab's rule).
    const live = boardRef.current.projects.find((p) => p.id === project.id) ?? project;
    if (refuseIfBlocked(live, rawPatch)) return;
    commit(
      applyProjectEdit(boardRef.current, live, rawPatch, me, {
        rules: [],
        withUpdate: opts.withUpdate,
        activity: opts.activity,
        alsoLog: opts.withUpdate ? activityEntry(project.id, me, 'update-post') : undefined,
      }).board,
    );
  };

  /**
   * applyPatch plus the team's automations — follow-up fields in the SAME
   * write, "post an update" actions on the thread (BoardTab's
   * applyWithAutomations, 2026-12-18).
   *
   * Permissions: only the user's own patch is checked, never the fields a
   * rule writes. That is what the desktop does on this path — the rule's
   * author set it up, and refusing a permitted status change because a rule
   * touches a column this person cannot edit would make the rule a trap.
   * (A CONFIRMED GATE goes through applyPatch with the follow-ups merged, so
   * there they ARE checked — again exactly as the desktop's resolveGate.)
   */
  const applyWithAutomations = (project: BoardProject, patch: ProjectPatch, activity?: BoardActivity) => {
    const live = boardRef.current.projects.find((p) => p.id === project.id) ?? project;
    if (refuseIfBlocked(live, patch)) return;
    commit(applyProjectEdit(boardRef.current, live, patch, me, activity ? { activity } : {}).board);
  };

  /** Upsert one update on its own, logged — mirrors BoardTab.putUpdateOnBoard. */
  const putUpdateHere = (u: ProjectUpdate) => {
    // boardRef, like BoardTab.putUpdateOnBoard: a second write in the same
    // tick (post then edit) must build on the first, not on the render's board.
    const cur = boardRef.current;
    const existed = (cur.updates ?? []).some((x) => x.id === u.id);
    const action = u.deleted ? 'update-delete' : existed ? 'update-edit' : 'update-post';
    commit({
      ...cur,
      updates: putUpdate(cur.updates, u),
      activity: [activityEntry(u.projectId, me, action), ...cur.activity],
    });
  };

  /**
   * Upsert Slack requests in ONE board write — BoardTab.putRequests (~1384)
   * mirrored exactly: no activity entry (the web writes none), built on
   * boardRef and advancing it synchronously, because the requests gate's
   * confirm writes the resolutions and then immediately re-dispatches the
   * held status change, and that second write must see them or the gate
   * re-pops forever.
   */
  const putRequestsHere = (items: ProjectRequest[]) => {
    if (!items.length) return;
    const cur = boardRef.current;
    const byId = new Map((cur.requests ?? []).map((r) => [r.id, r]));
    for (const r of items) byId.set(r.id, r);
    commit({ ...cur, requests: [...byId.values()] });
  };

  /**
   * The gates, identical in effect AND order to the desktop board — the order
   * lives in lib/boardEdit.editGate, shared since 2026-12-18. Rating and
   * "needs a note" were added here 2026-11 (#3, #6); team-written "require an
   * update first" rules joined 2026-12-18, so a rule cannot be slipped from a
   * phone either.
   *
   * The column / SVT guard runs FIRST, on the user's own patch: someone who
   * may not make the change should not be asked to write a reason for it —
   * nor shown the open Slack requests it would have to resolve.
   *
   * Returns true when the change LANDED, false when it was refused or a gate
   * is now holding it — the web's guardedPatch contract (BoardTab ~1585), so
   * callers can follow up (the requests confirm's toast, the "Working on it"
   * requests sheet) only when something actually happened.
   */
  const guardedPatch = (project: BoardProject, patch: ProjectPatch, activity?: BoardActivity): boolean => {
    if (refuseIfBlocked(project, patch)) return false;
    const g = editGate(boardRef.current, project, patch, me);
    if (!g) {
      applyWithAutomations(project, patch, activity);
      return true;
    }
    switch (g.type) {
      case 'rating':
        setGate({ project, patch, kind: 'rating', rating: g.stars, rules: g.rules, copy: ratingGateCopy(g.stars), activity });
        break;
      case 'requests':
        // Hard gate (Aboud 2026-11-06): open Slack requests must be resolved
        // before "Ready to submit"/"Done". Since Phase 2.2 (2026-12-18) the
        // phone resolves them in a sheet, as the web does in its modal; the
        // confirm re-dispatches this guard, so a needs-a-note or team-rule
        // gate still runs after it.
        setReqTicked({});
        setReqGate({ projectId: project.id, projectName: project.name, patch, activity, open: g.open, targetName: g.target.name });
        break;
      case 'status-note':
        // Reads the same label flag the desktop board reads, so a status the
        // team gates is gated on a phone too — "Pending Update" included.
        setGate({ project, patch, kind: g.kind, rules: g.rules, waiting: true, copy: statusGate(g.label), activity });
        break;
      case 'rule':
        setGate({
          project,
          patch,
          kind: g.kind,
          rules: g.rules,
          copy: ruleGateCopy(g.rule, boardRef.current.labels),
          why: describeRule(g.rule, boardRef.current.labels),
          activity,
        });
        break;
    }
    return false;
  };

  /**
   * A status pick from the Status sheet — guardedPatch, then the web's SOFT
   * trigger (BoardTab ~2777): the change landed on a "Working on it" label
   * and the row has open Slack requests → show them once (the web opens its
   * project panel with the requests on top). Nothing is blocked.
   */
  const pickStatus = (project: BoardProject, statusId: string | null) => {
    if (!guardedPatch(project, { statusId })) return;
    const landed = labelById(boardRef.current.labels, statusId);
    if (isWorkingLabel(landed) && openRequestsFor(boardRef.current.requests, project.id).length > 0) {
      setSheet({ kind: 'requests', id: project.id });
    }
  };

  /**
   * The pre-design analysis writes (Phase 2.4, 2026-12-18): SVT partner,
   * Pre-Design status and Flag reasons all go through applyPatch on the web
   * (BoardTab ~2720 / ~2740 / ~2817 / ~2850) — a plain write, no gates, no
   * automations — so they do here too. applyPatch reads the LIVE row and
   * runs the guard (archived → column → team, partner by value).
   */
  const preDesignEdit = (project: BoardProject, patch: ProjectPatch) => applyPatch(project, patch);
  const pickUp = (project: BoardProject) => applyPatch(project, { svtPartner: me });

  /** The desktop's restore, step for step: its own 'restore' entry, `rules: []` (applyPatch). */
  const restore = (project: BoardProject) => {
    applyPatch(project, { archivedAt: undefined }, { activity: activityEntry(project.id, me, 'restore') });
    toast(`Restored — ${project.name}.`);
  };

  // The rows the filters allow — shared by the live sections and the
  // Archived card, so "My projects" or a status filter narrows both alike.
  // Search is the desktop's own predicate since 2026-12-18 (lib/boardSearch:
  // name AND coordinator, punctuation-folded, every term required) — the
  // phone matched the name only, so "yarob" found nothing here (audit §3.2).
  //
  // Phase 2.3 (2026-12-18): "My projects" is the web's predicate — since
  // 2026-12-20 `isMine`: coordinator, SVT partner OR Reviewer — so "Mine" means the same on
  // both boards, and "Needs attention" is the web's `staleOnly` predicate,
  // shared through lib/boardViews.needsAttention (install date from the
  // linked post, cancelled rows never flagged).
  const today = todayIso();
  /** projectId → install date, from the linked post (read-only, as on the web). */
  const installByProject = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const r of records) {
      if (!r.projectId || r.deletedAt || map.has(r.projectId)) continue;
      map.set(r.projectId, installDateOf(linkedPosts(records, r.projectId)));
    }
    return map;
  }, [records]);
  const cancelledIds = useMemo(() => cancelledStatusIds(board.labels), [board.labels]);
  const filtered = useMemo(
    () =>
      board.projects
        .filter((p) => !p.deletedAt)
        .filter((p) => matchesSearch(p, search))
        .filter((p) => !mine || isMine(p, me))
        // The web's coordinator filter is matchesPerson too (coordinator OR
        // SVT partner) — the same person picked must find the same rows.
        .filter((p) => !coordFilter || matchesPerson(p, coordFilter))
        .filter((p) => !statusFilter || p.statusId === statusFilter)
        .filter((p) => !phaseFilter || p.phaseId === phaseFilter)
        .filter((p) => !staleOnly || needsAttention(p, installByProject.get(p.id) ?? null, today, cancelledIds))
        .sort((a, b) => b.position - a.position),
    [board.projects, search, mine, me, coordFilter, statusFilter, phaseFilter, staleOnly, installByProject, today, cancelledIds],
  );
  const visible = useMemo(() => liveProjects(filtered), [filtered]);

  /**
   * The phone's filter state as the web's `Filters` (Phase 2.3), so the view
   * presets are lit by the SAME `isPresetActive` — the preset definitions are
   * never re-implemented here. The phone holds one status / coordinator /
   * Design-Schedule at a time; everything it has no control for is NO_FILTERS.
   */
  const asFilters: Filters = {
    ...NO_FILTERS,
    search,
    mine,
    staleOnly,
    coordinators: coordFilter ? [coordFilter] : [],
    statusIds: statusFilter ? [statusFilter] : [],
    phaseIds: phaseFilter ? [phaseFilter] : [],
  };
  const presets = useMemo(() => viewPresets(board.labels), [board.labels]);
  /** The web's preset click (BoardTab ~3276): a clean slate + the patch, and the sort only when it carries one. */
  const applyPreset = (v: ViewPreset) => {
    const f: Filters = { ...NO_FILTERS, ...v.patch };
    setSearch(f.search);
    setMine(f.mine);
    setStaleOnly(f.staleOnly);
    setCoordFilter(f.coordinators[0] ?? null);
    setStatusFilter(f.statusIds[0] ?? null);
    setPhaseFilter(f.phaseIds[0] ?? null);
    if (v.sort) setSort(v.sort[0]?.id === 'installDate' ? 'installDate' : null);
  };
  /**
   * Archived rows (Phase 1 item 1.6). The web's "Show archived" widens the
   * table; a phone has no room for that, so they get their own collapsed
   * card at the bottom — read-only, with Restore — and never appear in the
   * live sections (`archivedRows` below).
   *
   * The "Scheduled" preset's order (Phase 2.3): soonest install first, rows
   * with no install date last. Like the web's shared column sort it applies
   * to every list on the board, and while it is on, auto-sort steps aside
   * (the web's `autoSort && sorting.length === 0`, BoardTab ~2277).
   */
  const filtersOn = mine || !!statusFilter || !!coordFilter || !!phaseFilter || staleOnly;
  // Same sections as the desktop board, same rules (lib/boardViews), every
  // one of them listed: Pre-Design joined 2026-11-15 and Installation Review
  // 2026-12-18 — before that a row moved to review vanished from the phone.
  //
  // Auto-sort is TEAM state, so a phone reads the same ordered board as a
  // laptop (Aboud 2026-11-05). There is no drag to reorder here; the only
  // sort that outranks it is a view preset's, exactly as a column sort
  // outranks it on the web.
  const { active, preDesign, installReview, outOfScope, completed, archivedRows } = useMemo(() => {
    const s = splitSections(visible, board.labels);
    const bySort = (rows: BoardProject[]) =>
      sort === 'installDate' ? sortByInstallDate(rows, (p) => installByProject.get(p.id) ?? null) : rows;
    return {
      active: sort ? bySort(s.active) : autoSortOn(board) ? sortByStatus(s.active, board.labels) : s.active,
      preDesign: bySort(s.preDesign),
      installReview: bySort(s.installReview),
      outOfScope: bySort(s.outOfScope),
      completed: bySort(s.completed),
      archivedRows: bySort(filtered.filter((p) => p.archivedAt)),
    };
  }, [visible, filtered, board, sort, installByProject]);

  /** Open Slack requests per row — the web's openReqCountById (BoardTab ~1371). */
  const openReqCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of board.requests ?? []) {
      if (r.deleted || r.resolvedAt || !r.projectId) continue;
      map.set(r.projectId, (map.get(r.projectId) ?? 0) + 1);
    }
    return map;
  }, [board.requests]);

  const startResize = (key: string, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colWidths[key];
    const min = MIN_WIDTHS[key];
    const onMove = (ev: PointerEvent) =>
      setColWidths((w) => ({ ...w, [key]: Math.max(min, Math.min(MAX_WIDTH, startW + ev.clientX - startX)) }));
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setResizing(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    setResizing(key);
  };

  const create = () => {
    const name = cleanName(addName);
    if (!name) return;
    // Same rule as the desktop board: SVT is invited onto a row, not the team
    // that opens one. The add row is hidden; this is the guard under it.
    if (svt) return;
    const dup = findDuplicate(board.projects, name);
    if (dup) {
      const label = labelById(board.labels, dup.statusId)?.name ?? '—';
      toast(`Already on the board · ${label} · ${dup.coordinator || 'unassigned'}`);
      return;
    }
    // "When a project is added to the board" rules fire here too (2026-12-18)
    // — lib/boardEdit, the same function the desktop's add row calls.
    commit(createProjectOnBoard(boardRef.current, name, me).board);
    setAddName('');
    toast(`Added ${name}.`);
  };

  const target = sheet?.id ? board.projects.find((p) => p.id === sheet.id) : undefined;
  const close = () => setSheet(null);

  const tableWidth = COL_DEFS.reduce((n, [k]) => n + colWidths[k], 0);

  const postCell = (p: BoardProject) => {
    const lp = linkedPosts(records, p.id);
    if (lp.posted) {
      return {
        text: `Posted ${lp.posted.postedAt ? isoToUs(lp.posted.postedAt.slice(0, 10)) : ''} ✓`,
        cls: 'm-post-posted',
        onTap: () => toast(`${p.name} is posted — it lives in History.`),
      };
    }
    if (lp.draft) {
      return {
        text: `Draft · ${initials(lp.draft.author)} · ${relativeTime(lp.draft.updatedAt)}`,
        cls: 'm-post-draft',
        onTap: () => onOpenDraft(lp.draft!.id),
      };
    }
    return { text: '—', cls: '', onTap: () => toast(`Start a post for ${p.name} on desktop Compose.`) };
  };

  return (
    <div className="m-screen">
      <header className="m-head">
        <div className="m-head-row">
          <img src="/dyn-logo.png" alt="Dynamic EcoHome" className="m-logo" />
          <span className="m-spacer" />
          <MobileAccountButton />
        </div>
        <div className="m-head-row">
          <h1>Board</h1>
          <span className="m-head-sub">{active.length} active</span>
          <span className="m-spacer" />
          {!svt && (
            <button className="m-btn-orange small" onClick={() => addRef.current?.focus()}>
              + New
            </button>
          )}
        </div>
        <input
          type="search"
          className="m-search"
          placeholder="Search projects or coordinators…"
          aria-label="Search projects"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {/* The web's view presets (Phase 2.3, BoardTab ~3264): ONE control,
            one visible selection, from lib/boardViews.viewPresets and lit by
            isPresetActive over the phone's filters — a filter state matching
            no preset lights nothing. One line, scrolls sideways. */}
        <div className="m-views" role="group" aria-label="View">
          {presets.map((v) => (
            <button
              key={v.id}
              type="button"
              className="m-view"
              aria-pressed={isPresetActive(asFilters, v)}
              title={v.title}
              onClick={() => applyPreset(v)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div className="m-chips">
          {/* "Needs attention" and the preset's sort are never invisible:
              each shows as its own lit chip, one tap to remove. */}
          {staleOnly && (
            <button
              type="button"
              className="m-chip on"
              aria-label="Needs attention — remove this filter"
              onClick={() => setStaleOnly(false)}
            >
              Needs attention ✕
            </button>
          )}
          {sort === 'installDate' && (
            <button
              type="button"
              className="m-chip on"
              aria-label="Soonest install first — remove this sort"
              onClick={() => setSort(null)}
            >
              Soonest install first ✕
            </button>
          )}
          <button className={`m-chip ${mine ? 'on' : ''}`} onClick={() => setMine(!mine)}>
            My projects
          </button>
          <button className={`m-chip ${statusFilter ? 'on' : ''}`} onClick={() => setSheet({ kind: 'filterStatus' })}>
            {statusFilter ? labelById(board.labels, statusFilter)?.name : 'Status'} ▾
          </button>
          <button className={`m-chip ${coordFilter ? 'on' : ''}`} onClick={() => setSheet({ kind: 'filterCoord' })}>
            {coordFilter ?? 'Coordinator'} ▾
          </button>
          <button className={`m-chip ${phaseFilter ? 'on' : ''}`} onClick={() => setSheet({ kind: 'filterPhase' })}>
            {phaseFilter ? labelById(board.labels, phaseFilter)?.name : 'Design/Schedule'} ▾
          </button>
          {/* Filters are remembered now (2026-12-18), so someone coming back
              to a narrowed list gets a one-tap way out next to the lit chips. */}
          {filtersOn && (
            <button
              className="m-chip muted"
              onClick={() => {
                setMine(false);
                setStatusFilter(null);
                setCoordFilter(null);
                setPhaseFilter(null);
                setStaleOnly(false);
              }}
            >
              Clear filters
            </button>
          )}
          <button
            className="m-chip muted"
            onClick={() => {
              setColWidths({ ...DEFAULT_WIDTHS });
              toast('Column widths reset.');
            }}
          >
            Reset columns
          </button>
        </div>
      </header>

      <div className="m-board-scroll">
        <table
          className="m-board-table"
          style={{ width: tableWidth, userSelect: resizing ? 'none' : undefined }}
        >
          <thead>
            <tr>
              {COL_DEFS.map(([key, label], i) => (
                <th key={key} className={i === 0 ? 'm-col-sticky' : ''} style={{ width: colWidths[key] }}>
                  {label}
                  <div
                    className="m-col-grip"
                    title="Drag to resize · double-tap to reset"
                    onPointerDown={(e) => startResize(key, e)}
                    onDoubleClick={() => setColWidths((w) => ({ ...w, [key]: DEFAULT_WIDTHS[key] }))}
                  >
                    <span className={resizing === key ? 'on' : ''} />
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.map((p) => {
              const st = labelById(board.labels, p.statusId);
              const ph = labelById(board.labels, p.phaseId);
              const post = postCell(p);
              return (
                <tr key={p.id}>
                  <td className="m-col-sticky m-cell-name" onClick={() => setSheet({ kind: 'menu', id: p.id })}>
                    <span className="m-cell-name-text">{p.name}</span>
                    <FloodWave project={p} />
                    {/* The web's amber chip (BoardTab ~2561): designers'
                        requests still open on this row. The row menu lists
                        them (Phase 2.2). */}
                    {(openReqCountById.get(p.id) ?? 0) > 0 && (
                      <span
                        className="m-req-dot"
                        title={`${openReqCountById.get(p.id)} open Slack request${openReqCountById.get(p.id) === 1 ? '' : 's'} from the designers — resolve before Done`}
                      >
                        ● {openReqCountById.get(p.id)}
                      </span>
                    )}
                    <span className="m-cell-dots">⋯</span>
                  </td>
                  <td onClick={() => setSheet({ kind: 'person', id: p.id })}>
                    <span className="m-cell-person">
                      {p.coordinator ? (
                        <>
                          <span className="m-avatar tiny">{initials(p.coordinator)}</span>
                          <span className="m-cell-person-name">{p.coordinator}</span>
                        </>
                      ) : (
                        <span className="m-cell-muted">Unassigned</span>
                      )}
                    </span>
                  </td>
                  <td
                    className="m-cell-label"
                    style={st ? { background: st.color, color: labelTextColor(st.color) } : undefined}
                    onClick={() => setSheet({ kind: 'status', id: p.id })}
                  >
                    {st?.name ?? '—'}
                  </td>
                  <td
                    className={p.designedDate ? '' : 'm-cell-muted'}
                    onClick={() => setSheet({ kind: 'date', id: p.id })}
                  >
                    {p.designedDate ? isoToUs(p.designedDate) : '—'}
                  </td>
                  <td
                    className="m-cell-label"
                    style={ph ? { background: ph.color, color: labelTextColor(ph.color) } : undefined}
                    onClick={() => setSheet({ kind: 'phase', id: p.id })}
                  >
                    {ph?.name ?? '—'}
                  </td>
                  <td className="m-cell-stars" onClick={() => setSheet({ kind: 'rating', id: p.id })}>
                    <span className="on">{'★'.repeat(p.rating ?? 0)}</span>
                    <span className="off">{'★'.repeat(5 - (p.rating ?? 0))}</span>
                  </td>
                  <td className={`m-cell-post ${post.cls}`} onClick={post.onTap}>
                    {post.text}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {active.length === 0 &&
          (loading ? (
            <BoardRowsSkeleton />
          ) : (
            <p className="m-empty">Nothing matches the filters.</p>
          ))}

        {!svt && (
        <div className="m-add-row">
          <span className="m-add-plus">+</span>
          <input
            ref={addRef}
            placeholder="Add project"
            value={addName}
            onChange={(e) => setAddName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create();
            }}
          />
          <button className="m-btn-orange small" disabled={!addName.trim()} onClick={create}>
            Add
          </button>
        </div>
        )}

        {/* Pre-Design, Installation Review, Out of SOW scope, Completed —
            the desktop order, so the two boards read the same way (Aboud
            2026-10-19 / 2026-11-15; review added 2026-12-18). */}
        <div className="m-done-wrap">
          <div className="m-card m-predesign">
            <button className="m-done-toggle" onClick={() => toggleOpen('predesign')}>
              <span className={`m-caret ${open.predesign ? 'open' : ''}`}>▸</span>
              Pre-Design
              <span className="m-done-count">{preDesign.length}</span>
            </button>
            {open.predesign && (
              <div className="m-done-list">
                {preDesign.map((c) => {
                  // A hidden SVT partner column hides the name here too.
                  const partner = isColumnHidden(board.columnPerms, 'svtPartner', meUsername, isAdmin)
                    ? ''
                    : (c.svtPartner ?? '').trim();
                  return (
                    <div key={c.id} className="m-done-item">
                      {/* Opens the detail sheet (phone-parity 1.3, 2026-12-18) —
                          which, for a Pre-Design row, also carries the
                          pre-design analysis editors (Phase 2.4): SVT partner,
                          Pre-Design status, Flag reasons. Its per-field guard
                          is blockedReason — the web's column rules, then the
                          web's team rule. No other inline editing here. */}
                      <button type="button" className="m-done-name m-done-open" onClick={() => setSheet({ kind: 'detail', id: c.id })}>
                        <MDoneName project={c} />
                      </button>
                      {/* BOTH names on a pre-design card (Aboud 2026-12-07):
                          a pre-design project has two owners, and a card that
                          showed only the coordinator was the half of the pair
                          the SVT member could not find themselves in.
                          "+ <name>" rather than a second plain column: it is
                          one line, and the + says these two are a pair. */}
                      <span className="m-done-coord">
                        {c.coordinator || 'Unassigned'}
                        {partner ? ` + ${partner}` : ''}
                      </span>
                      {/* The web's ONE-tap "Pick up" (BoardTab ~2716) for an
                          SVT member on a free row — same condition, same
                          write (applyPatch, no automations). */}
                      {canPickUp(c) && (
                        <button
                          type="button"
                          className="m-pickup"
                          title="Pair yourself with this project"
                          aria-label={`Pick up ${c.name}`}
                          onClick={() => pickUp(c)}
                        >
                          Pick up
                        </button>
                      )}
                      <span className="m-done-pill">
                        {labelById(board.labels, c.preDesignStatusId ?? null)?.name ?? 'Pre-Design'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {/* Installation Review — styled like Out of SOW scope (no new CSS).
              The pill is the status, as there: the review label is the
              team's own and may be renamed. */}
          <div className="m-card m-review">
            <button className="m-done-toggle" onClick={() => toggleOpen('review')}>
              <span className={`m-caret ${open.review ? 'open' : ''}`}>▸</span>
              Installation Review
              <span className="m-done-count">{installReview.length}</span>
            </button>
            {open.review && (
              <div className="m-done-list">
                {installReview.map((c) => (
                  <div key={c.id} className="m-done-item">
                    <button type="button" className="m-done-name m-done-open" onClick={() => setSheet({ kind: 'detail', id: c.id })}>
                      <MDoneName project={c} />
                    </button>
                    <span className="m-done-coord">{c.coordinator}</span>
                    <span className="m-done-pill">{labelById(board.labels, c.statusId)?.name ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="m-card m-scope">
            <button className="m-done-toggle" onClick={() => toggleOpen('scope')}>
              <span className={`m-caret ${open.scope ? 'open' : ''}`}>▸</span>
              Out of SOW scope
              <span className="m-done-count">{outOfScope.length}</span>
            </button>
            {open.scope && (
              <div className="m-done-list">
                {outOfScope.map((c) => (
                  <div key={c.id} className="m-done-item">
                    <button type="button" className="m-done-name m-done-open" onClick={() => setSheet({ kind: 'detail', id: c.id })}>
                      <MDoneName project={c} />
                    </button>
                    <span className="m-done-coord">{c.coordinator}</span>
                    <span className="m-done-pill">{labelById(board.labels, c.statusId)?.name ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="m-card">
            <button className="m-done-toggle" onClick={() => toggleOpen('done')}>
              <span className={`m-caret ${open.done ? 'open' : ''}`}>▸</span>
              Completed projects
              <span className="m-done-count">{completed.length}</span>
            </button>
            {open.done && (
              <div className="m-done-list">
                {completed.map((c) => (
                  <div key={c.id} className="m-done-item">
                    <button type="button" className="m-done-name m-done-open" onClick={() => setSheet({ kind: 'detail', id: c.id })}>
                      <MDoneName project={c} />
                    </button>
                    <span className="m-done-coord">{c.coordinator}</span>
                    <span className="m-done-pill">Done</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* Archived (Phase 1 item 1.6, 2026-12-18) — the web's "Show
              archived", as the last card. Read-only rows; Restore is the
              desktop's restore (same 'restore' entry, no rules) and, as
              there, is not offered to an SVT session. Tapping a name opens
              the detail sheet, read-only, with Restore at its top. */}
          <div className="m-card m-archived">
            <button className="m-done-toggle" onClick={() => toggleOpen('archived')}>
              <span className={`m-caret ${open.archived ? 'open' : ''}`}>▸</span>
              Archived
              <span className="m-done-count">{loading ? '…' : archivedRows.length}</span>
            </button>
            {open.archived &&
              (loading ? (
                <ArchivedSkeleton />
              ) : (
                <div className="m-done-list">
                  {archivedRows.length === 0 && <p className="m-sheet-hint m-archived-empty">No archived projects.</p>}
                  {archivedRows.map((c) => (
                    <div key={c.id} className="m-done-item">
                      <button type="button" className="m-done-name m-done-open" onClick={() => setSheet({ kind: 'detail', id: c.id })}>
                        <MDoneName project={c} />
                      </button>
                      <span className="m-done-coord">{c.coordinator}</span>
                      {!blockedReason(c, 'archivedAt') && (
                        <button
                          type="button"
                          className="m-archived-restore"
                          aria-label={`Restore ${c.name}`}
                          onClick={() => restore(c)}
                        >
                          Restore
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
          </div>
        </div>
      </div>

      {sheet && (sheet.kind === 'status' || sheet.kind === 'phase') && target && (
        <BottomSheet
          title={sheet.kind === 'status' ? 'Status' : 'Design/Schedule'}
          sub={target.name}
          onClose={close}
        >
          <div className="m-label-grid">
            {(sheet.kind === 'status' ? statusLabels : phaseLabels).map((l) => {
              const key = sheet.kind === 'status' ? 'statusId' : 'phaseId';
              const cur = target[key];
              return (
                <button
                  key={l.id}
                  className={cur === l.id ? 'selected' : ''}
                  style={{ background: l.color, color: labelTextColor(l.color) }}
                  onClick={() => {
                    const next = cur === l.id ? null : l.id;
                    close();
                    if (key === 'statusId') pickStatus(target, next);
                    else applyPatch(target, { phaseId: next });
                  }}
                >
                  {l.name}
                </button>
              );
            })}
          </div>
          <button
            className="m-sheet-clear"
            onClick={() => {
              applyPatch(target, { [sheet.kind === 'status' ? 'statusId' : 'phaseId']: null });
              close();
            }}
          >
            Clear
          </button>
        </BottomSheet>
      )}

      {sheet?.kind === 'person' && target && (
        <BottomSheet title="SOW coordinator" sub={target.name} onClose={close}>
          {/* Search on top (2026-12-19), as on the web. Same as the web
              PersonCell: a coordinator no longer on the roster stays visible
              and selectable. */}
          <MobilePersonList
            label="SOW coordinator"
            people={
              target.coordinator && !authors.includes(target.coordinator)
                ? [target.coordinator, ...authors]
                : authors
            }
            current={target.coordinator}
            onPick={(a) => {
              applyPatch(target, { coordinator: a });
              close();
            }}
            onAssignMe={() => {
              applyPatch(target, { coordinator: me });
              close();
            }}
            clearLabel="Unassigned"
            onClear={() => {
              applyPatch(target, { coordinator: '' });
              close();
            }}
          />
        </BottomSheet>
      )}

      {sheet?.kind === 'rating' && target && (
        <BottomSheet title="Rating" sub={target.name} onClose={close}>
          <div className="m-rating-row">
            {([1, 2, 3, 4, 5] as const).map((n) => (
              <button
                key={n}
                aria-label={`${n} star${n === 1 ? '' : 's'}`}
                className={target.rating != null && n <= target.rating ? 'on' : ''}
                onClick={() => {
                  const next = target.rating === n ? null : n;
                  close();
                  guardedPatch(target, { rating: next });
                }}
              >
                ★
              </button>
            ))}
          </div>
          <p className="m-sheet-hint">Tap the current star again to clear</p>
        </BottomSheet>
      )}

      {sheet?.kind === 'date' && target && (
        <BottomSheet title="Designed date" sub={target.name} onClose={close}>
          <input
            type="date"
            className="m-sheet-date"
            aria-label="Designed date"
            value={target.designedDate ?? ''}
            onChange={(e) => {
              applyPatch(target, { designedDate: e.target.value || null });
              if (e.target.value) close();
            }}
          />
          <div className="m-sheet-btn-row">
            <button
              onClick={() => {
                const d = new Date();
                const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                applyPatch(target, { designedDate: iso });
                close();
              }}
            >
              Today
            </button>
            <button
              onClick={() => {
                applyPatch(target, { designedDate: null });
                close();
              }}
            >
              Clear
            </button>
          </div>
        </BottomSheet>
      )}

      {sheet?.kind === 'updates' && target && (
        <BottomSheet title="Updates" sub={target.name} onClose={close}>
          {/* Edit / reply / delete / formatting live in MobileUpdatesThread
              (phone-parity 1.4, 2026-12-18). NOT readOnly for archived rows:
              the web's thread does not block them either. All writes come
              back through putUpdateHere, which logs update-post / -edit /
              -delete exactly as BoardTab.putUpdateOnBoard does. */}
          <MobileUpdatesThread
            project={target}
            board={board}
            onPutUpdate={putUpdateHere}
            me={me}
            isAdmin={isAdmin}
            mentionRoster={mentionRoster()}
            toast={toast}
          />
        </BottomSheet>
      )}

      {/* The gates (#3, #6). The patch is held until a reason is written;
          dismissing the sheet abandons the change entirely. */}
      {gate && (
        <BottomSheet
          title={gate.copy.title}
          sub={gate.project.name}
          onClose={closeGate}
        >
          <div className="m-upd-composer">
            {gate.why && <p className="m-sheet-hint">{gate.why}</p>}
            <textarea
              value={gateText}
              aria-label="Reason"
              aria-required="true"
              rows={4}
              placeholder={gate.copy.placeholder}
              onChange={(e) => setGateText(e.target.value)}
            />
            <p className="m-sheet-hint">
              {gateText.trim() && !isMeaningfulReason(gateText)
                ? `A few more words — the reason needs at least ${MIN_REASON_CHARS} letters or numbers.`
                : "Required. Posted to this project's Updates, so it can be searched later."}
            </p>
            {/* Status gates also ask, optionally, who the project is waiting
                on (2026-12-09) — same field, same write, as the desktop. */}
            {gate.waiting && (
              <>
                <input
                  type="text"
                  value={gateWaitingOn}
                  list="m-gate-waiting-on"
                  maxLength={80}
                  aria-label="Waiting on"
                  placeholder="Waiting on (optional)"
                  onChange={(e) => setGateWaitingOn(e.target.value)}
                />
                <datalist id="m-gate-waiting-on">
                  {authors.map((a) => (
                    <option key={a} value={a} />
                  ))}
                </datalist>
              </>
            )}
            <button
              className="m-sheet-primary"
              disabled={!isMeaningfulReason(gateText)}
              onClick={() => {
                const u = newUpdate(
                  gate.project.id,
                  gateText,
                  me,
                  gate.kind,
                  gate.rating ? { rating: gate.rating } : {},
                );
                // Status + reason note + rule follow-ups + wait fields, one
                // write — lib/boardEdit.gatedEditPatch, as the desktop's
                // resolveGate. Through applyPatch, so the guard re-checks the
                // merged patch, follow-ups included (desktop does the same).
                const patch = gatedEditPatch(
                  gate.patch,
                  gate.rules,
                  me,
                  gate.waiting ? waitingPatch(gateWaitingOn) : undefined,
                );
                applyPatch(gate.project, patch, { withUpdate: u, activity: gate.activity });
                closeGate();
                toast('Update posted.');
              }}
            >
              {gate.copy.confirmLabel}
            </button>
          </div>
        </BottomSheet>
      )}

      {/* The Slack-requests hard gate (Phase 2.2) — the web's
          RequestsGateModal (board/RequestsModal.tsx), same words. Held until
          every request is ticked; dismissing writes nothing. */}
      {reqGate && (
        <BottomSheet title="Open Slack requests" sub={reqGate.projectName} onClose={closeReqGate}>
          <div className="m-req-gate">
            <p className="m-req-head">
              {reqGate.open.length} open Slack request{reqGate.open.length === 1 ? '' : 's'} on {reqGate.projectName}
            </p>
            <p className="m-sheet-hint">
              The designers asked for these. Confirm each one is actually DONE — the wire ordered, the call made —
              before the project moves to “{reqGate.targetName}”.
            </p>
            <div className="m-req-list">
              {reqGate.open.map((r) => (
                <div key={r.id} className={`m-req-item ${reqTicked[r.id] ? 'done' : ''}`}>
                  <div className="m-req-text">{r.text}</div>
                  <label className="m-req-tick">
                    <input
                      type="checkbox"
                      checked={reqTicked[r.id] ?? false}
                      onChange={(e) => setReqTicked((t) => ({ ...t, [r.id]: e.target.checked }))}
                    />
                    Resolved — this is done
                  </label>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="m-sheet-primary"
              disabled={!reqGate.open.every((r) => reqTicked[r.id])}
              onClick={() => {
                // The web's onConfirm (BoardTab ~4128): write the
                // resolutions, then re-dispatch the HELD change through the
                // guard on the LIVE row, so a needs-a-note or team-rule gate
                // still gets its say behind this one.
                const held = reqGate;
                // From the LIVE requests (lib/requests.resolveOpenFromLive): a
                // request a teammate deleted, moved to another project or
                // already resolved while this sheet was open is left alone.
                putRequestsHere(
                  resolveOpenFromLive(boardRef.current.requests, held.projectId, held.open.map((r) => r.id), me),
                );
                closeReqGate();
                const cur = boardRef.current.projects.find((p) => p.id === held.projectId);
                if (cur && guardedPatch(cur, held.patch, held.activity)) {
                  toast(`${held.projectName} → ${held.targetName}.`);
                }
              }}
            >
              Resolve {reqGate.open.length === 1 ? 'it' : 'all'} and set “{reqGate.targetName}”
            </button>
            <button type="button" className="m-sheet-clear" onClick={closeReqGate}>
              Cancel
            </button>
          </div>
        </BottomSheet>
      )}

      {/* One project's Slack requests (Phase 2.2) — the web's project-panel
          block (UpdatesPanel ~388): open ones with "Mark resolved", resolved
          ones with who resolved them. Reached from the row menu, the detail
          sheet, and — once — when a row moves to "Working on it" with
          requests open (the web's soft trigger). Resolving is open to anyone
          who can see the row, exactly as in the web panel. Capturing new
          requests ("Paste from Slack" / "Add request") stays on the desktop. */}
      {sheet?.kind === 'requests' && (target || loading) && (
        <BottomSheet title="Slack requests" sub={target?.name} onClose={close}>
          {loading || !target ? (
            <RequestsSkeleton />
          ) : (
            (() => {
              const rows = liveRequests(board.requests).filter((r) => r.projectId === target.id);
              const openReqs = rows.filter((r) => !r.resolvedAt);
              const resolved = rows.filter((r) => r.resolvedAt);
              return (
                <div className="m-req-list">
                  {rows.length === 0 && <p className="m-sheet-hint">No Slack requests on this project.</p>}
                  {openReqs.map((r) => (
                    <div key={r.id} className="m-req-item">
                      <div className="m-req-text">{r.text}</div>
                      <div className="m-req-meta">
                        <span>added by {r.addedBy}</span>
                        <button
                          type="button"
                          className="m-req-resolve"
                          onClick={() => putRequestsHere(resolveOpenFromLive(boardRef.current.requests, target.id, [r.id], me))}
                        >
                          Mark resolved
                        </button>
                      </div>
                    </div>
                  ))}
                  {resolved.map((r) => (
                    <div key={r.id} className="m-req-item done">
                      <div className="m-req-text">{r.text}</div>
                      <div className="m-req-meta">✓ resolved by {r.resolvedBy}</div>
                    </div>
                  ))}
                </div>
              );
            })()
          )}
        </BottomSheet>
      )}

      {sheet?.kind === 'detail' && (target || loading) && (
        <MobileProjectDetail
          project={target}
          loading={loading}
          board={board}
          installDate={target ? installDateOf(linkedPosts(records, target.id)) : null}
          authors={authors}
          me={me}
          meUsername={meUsername}
          isAdmin={isAdmin}
          blockedReason={(field, patch) => (target ? blockedReason(target, field, patch) : 'Loading…')}
          // Every write through guardedPatch: lib/boardEdit's gates, then its
          // automation path — the desktop's order, the desktop's rules.
          onEdit={(patch, activity) => {
            if (target) guardedPatch(target, patch, activity);
          }}
          // Phase 2.4: the pre-design analysis, offered only for a row in the
          // Pre-Design section (the web scopes these columns to that table),
          // written through applyPatch as the web does.
          preDesign={
            target && sectionForProject(board.labels, target) === 'predesign'
              ? {
                  svt,
                  canPickUp: canPickUp(target),
                  onPickUp: () => pickUp(target),
                  onEdit: (patch) => preDesignEdit(target, patch),
                }
              : undefined
          }
          // Phase 2.2: the web's amber chip, as a row of the sheet.
          openRequests={target ? (openReqCountById.get(target.id) ?? 0) : 0}
          totalRequests={target ? liveRequests(board.requests).filter((r) => r.projectId === target.id).length : 0}
          onOpenRequests={() => target && setSheet({ kind: 'requests', id: target.id })}
          onRefuse={(why) => toast(why)}
          onOpenSheet={(kind) => target && setSheet({ kind, id: target.id })}
          onOpenActivity={() => target && setSheet({ kind: 'activity', id: target.id })}
          onRestore={target?.archivedAt && !blockedReason(target, 'archivedAt') ? () => restore(target) : undefined}
          onClose={close}
        />
      )}

      {sheet?.kind === 'activity' && target && (
        <BottomSheet title="Activity" sub={target.name} onClose={close}>
          <MobileActivityLog project={target} board={board} />
        </BottomSheet>
      )}

      {sheet?.kind === 'menu' && target && (
        <BottomSheet title={target.name} onClose={close}>
          <div className="m-sheet-list">
            <button
              className="m-sheet-item strong"
              onClick={() => {
                close();
                const lp = linkedPosts(records, target.id);
                if (lp.draft) onOpenDraft(lp.draft.id);
                else if (lp.posted) toast(`${target.name} is posted — it lives in History.`);
                else toast(`Compose opens on desktop — no draft linked to ${target.name} yet.`);
              }}
            >
              Open draft
            </button>
            {/* Reviewer, Install date, the team's own columns, Requested by
                and Source (Phase 1 item 1.3, 2026-12-18). */}
            <button className="m-sheet-item" onClick={() => setSheet({ kind: 'detail', id: target.id })}>
              Project details
            </button>
            <button
              className="m-sheet-item"
              onClick={() => {
                close();
                void navigator.clipboard.writeText(target.name).then(
                  () => toast('Name copied.'),
                  () => toast('Could not copy.'),
                );
              }}
            >
              Copy name
            </button>
            <button
              className="m-sheet-item"
              onClick={() => setSheet({ kind: 'updates', id: target.id })}
            >
              Updates ({updateCountById.get(target.id) ?? 0})
            </button>
            {/* The web's amber chip (Phase 2.2): the designers' requests. */}
            <button className="m-sheet-item" onClick={() => setSheet({ kind: 'requests', id: target.id })}>
              {(openReqCountById.get(target.id) ?? 0) > 0
                ? `Slack requests (${openReqCountById.get(target.id)} open)`
                : 'Slack requests'}
            </button>
            <button className="m-sheet-item" onClick={() => setSheet({ kind: 'activity', id: target.id })}>
              Activity log
            </button>
            {/* Hidden, not refused, for an SVT session — the same two items
                the desktop row menu hides (`canDeleteProject`, and
                `archivedAt` is off the SVT whitelist). */}
            {!svt && (
            <button
              className="m-sheet-item"
              onClick={() => {
                close();
                // Logged as 'archive' / 'restore', as the desktop logs them —
                // activityForPatch skips archivedAt, so before 2026-12-18 a
                // phone archive left no trace in the activity log at all.
                applyPatch(target, { archivedAt: new Date().toISOString() }, { activity: activityEntry(target.id, me, 'archive') });
                toast(`Archived — ${target.name}.`, {
                  label: 'Undo',
                  fn: () =>
                    applyPatch(target, { archivedAt: undefined }, { activity: activityEntry(target.id, me, 'restore') }),
                });
              }}
            >
              Archive
            </button>
            )}
            {/* `!svt`, not `canDeleteProject(meSession)`: for everyone else
                this item has always been rendered and refused non-admins with
                an explanatory toast, and that is still the right answer —
                `canDeleteProject` would hide it from members too. For SVT it
                is gone, which is what that function says about them. */}
            {!svt && (
            <button
              className="m-sheet-item danger"
              onClick={() => {
                close();
                if (!isAdmin) {
                  toast('Deleting is admin-only; archive is usually enough.');
                  return;
                }
                applyPatch(target, { deletedAt: new Date().toISOString() }, { activity: activityEntry(target.id, me, 'delete') });
                toast(`Deleted permanently — ${target.name}.`, {
                  label: 'Undo',
                  // applyPatch reads the LIVE row, so no snapshot is spread.
                  fn: () => applyPatch(target, { deletedAt: undefined }),
                });
              }}
            >
              Delete permanently
            </button>
            )}
          </div>
        </BottomSheet>
      )}

      {sheet?.kind === 'filterStatus' && (
        <BottomSheet title="Filter by status" onClose={close}>
          <div className="m-sheet-list">
            {statusLabels.map((l) => (
              <button
                key={l.id}
                className="m-sheet-item"
                onClick={() => {
                  setStatusFilter(statusFilter === l.id ? null : l.id);
                  close();
                }}
              >
                <span className="m-swatch" style={{ background: l.color }} />
                <span className="m-sheet-item-label">{l.name}</span>
                {statusFilter === l.id && <span className="m-tick">✓</span>}
              </button>
            ))}
          </div>
        </BottomSheet>
      )}

      {sheet?.kind === 'filterPhase' && (
        <BottomSheet title="Filter by Design/Schedule" onClose={close}>
          <div className="m-sheet-list">
            {phaseLabels.map((l) => (
              <button
                key={l.id}
                className="m-sheet-item"
                onClick={() => {
                  setPhaseFilter(phaseFilter === l.id ? null : l.id);
                  close();
                }}
              >
                <span className="m-swatch" style={{ background: l.color }} />
                <span className="m-sheet-item-label">{l.name}</span>
                {phaseFilter === l.id && <span className="m-tick">✓</span>}
              </button>
            ))}
          </div>
        </BottomSheet>
      )}

      {sheet?.kind === 'filterCoord' && (
        <BottomSheet title="Coordinator" onClose={close}>
          <div className="m-sheet-list">
            {authors.map((a) => (
              <button
                key={a}
                className="m-sheet-item"
                onClick={() => {
                  setCoordFilter(coordFilter === a ? null : a);
                  close();
                }}
              >
                <span className="m-avatar tiny">{initials(a)}</span>
                <span className="m-sheet-item-label">{a}</span>
                {coordFilter === a && <span className="m-tick">✓</span>}
              </button>
            ))}
            <button
              className="m-sheet-item muted"
              onClick={() => {
                setCoordFilter(null);
                close();
              }}
            >
              Everyone
            </button>
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
