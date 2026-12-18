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
import { installDateOf, sectionForProject, sortByStatus, splitSections } from '../lib/boardViews';
import { matchesSearch } from '../lib/boardSearch';
import { liveFields } from '../lib/boardFields';
import { canEditColumn, MANAGEABLE_COLUMNS } from '../lib/columnPerms';
import {
  clampWidths,
  dropStalePrefs,
  loadMobileBoardPrefs,
  saveMobileBoardPrefs,
  type MobileBoardPrefs,
  type MobileSectionKey,
} from '../lib/mobilePrefs';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import MobileProjectDetail from './MobileProjectDetail';
import MobileUpdatesThread from './MobileUpdatesThread';
import MobileActivityLog from './MobileActivityLog';
import { canEditField, isSvt } from '../lib/teamPerms';
import type { Session, Team } from '../types';
import { isoToUs, relativeTime } from '../lib/dates';
import {
  newUpdate,
  putUpdate,
  statusGate,
  MIN_REASON_CHARS,
  isMeaningfulReason,
  waitingPatch,
  updateCounts,
} from '../lib/updates';
import type { BoardActivity, NoteGate, ProjectUpdate, UpdateKind } from '../board/types';
import BottomSheet from './BottomSheet';
import MobileAccountButton from './MobileAccount';
import { mentionRoster } from '../lib/mentions';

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
   * The board has not arrived yet (2026-12-18, CLAUDE.md skeleton rule). The
   * phone board reads the store synchronously today, so nothing sets this
   * yet; when it is true the archived list and the detail sheet show their
   * skeletons instead of an empty (misleading) answer. Default false.
   */
  loading?: boolean;
}

type SheetKind =
  | 'status' | 'phase' | 'person' | 'rating' | 'date' | 'menu'
  | 'filterStatus' | 'filterCoord' | 'filterPhase' | 'updates'
  // Phase 1 (2026-12-18): the project detail sheet (1.3) and the activity
  // log's entry point (1.5 — MobileActivityLog mounts on it).
  | 'detail' | 'activity';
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
    });
  }, [meUsername, mine, statusFilter, coordFilter, phaseFilter, open, colWidths, resizing]);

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
   * Column permissions (2026-11-15) key on USERNAME; `f_…` team columns are
   * their own key, as on the desktop cell. The TEAM gate (lib/teamPerms,
   * 2026-12-08): nothing this screen edits is on the SVT whitelist, so an SVT
   * session is refused everywhere here — the pre-design analysis has no
   * phone editor yet (Phase 2), and the phone must not be the one surface
   * where a guest team can move a SOW row. Archived rows are read-only until
   * restored; restoring (and the archive/delete undo) is the exception.
   */
  const blockedReason = (project: BoardProject, field: string): string | null => {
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
    if (svt && !canEditField(meSession, project, sectionForProject(boardRef.current.labels, project), field)) {
      return 'View only — SVT edits the Pre-Design analysis on the desktop board.';
    }
    return null;
  };
  const refuseIfBlocked = (project: BoardProject, patch: ProjectPatch): boolean => {
    for (const field of Object.keys(patch)) {
      const why = blockedReason(project, field);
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
   * The gates, identical in effect AND order to the desktop board — the order
   * lives in lib/boardEdit.editGate, shared since 2026-12-18. Rating and
   * "needs a note" were added here 2026-11 (#3, #6); team-written "require an
   * update first" rules joined 2026-12-18, so a rule cannot be slipped from a
   * phone either.
   *
   * The column / SVT guard runs FIRST, on the user's own patch: someone who
   * may not make the change should not be asked to write a reason for it.
   */
  const guardedPatch = (project: BoardProject, patch: ProjectPatch, activity?: BoardActivity) => {
    if (refuseIfBlocked(project, patch)) return;
    const g = editGate(boardRef.current, project, patch, me);
    if (!g) {
      applyWithAutomations(project, patch, activity);
      return;
    }
    switch (g.type) {
      case 'rating':
        setGate({ project, patch, kind: 'rating', rating: g.stars, rules: g.rules, copy: ratingGateCopy(g.stars), activity });
        return;
      case 'requests':
        // The Slack-requests hard gate holds on a phone too (2026-11-15), but
        // the resolve UI is desktop-only — so the move is refused with a
        // pointer rather than silently slipping the gate.
        toast('Open Slack requests on this project — resolve them on the desktop board first (amber chip).');
        return;
      case 'status-note':
        // Reads the same label flag the desktop board reads, so a status the
        // team gates is gated on a phone too — "Pending Update" included.
        setGate({ project, patch, kind: g.kind, rules: g.rules, waiting: true, copy: statusGate(g.label), activity });
        return;
      case 'rule':
        setGate({
          project,
          patch,
          kind: g.kind,
          rules: g.rules,
          copy: ruleGateCopy(g.rule, board.labels),
          why: describeRule(g.rule, board.labels),
          activity,
        });
        return;
    }
  };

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
  const filtered = useMemo(
    () =>
      board.projects
        .filter((p) => !p.deletedAt)
        .filter((p) => matchesSearch(p, search))
        .filter((p) => !mine || p.coordinator === me)
        .filter((p) => !coordFilter || p.coordinator === coordFilter)
        .filter((p) => !statusFilter || p.statusId === statusFilter)
        .filter((p) => !phaseFilter || p.phaseId === phaseFilter)
        .sort((a, b) => b.position - a.position),
    [board.projects, search, mine, me, coordFilter, statusFilter, phaseFilter],
  );
  const visible = useMemo(() => liveProjects(filtered), [filtered]);
  /**
   * Archived rows (Phase 1 item 1.6). The web's "Show archived" widens the
   * table; a phone has no room for that, so they get their own collapsed
   * card at the bottom — read-only, with Restore — and never appear in the
   * live sections.
   */
  const archivedRows = useMemo(() => filtered.filter((p) => p.archivedAt), [filtered]);
  const filtersOn = mine || !!statusFilter || !!coordFilter || !!phaseFilter;
  // Same sections as the desktop board, same rules (lib/boardViews), every
  // one of them listed: Pre-Design joined 2026-11-15 and Installation Review
  // 2026-12-18 — before that a row moved to review vanished from the phone.
  const {
    active: activeUnsorted,
    preDesign,
    installReview,
    outOfScope,
    completed,
  } = useMemo(() => splitSections(visible, board.labels), [visible, board.labels]);

  /**
   * Auto-sort is TEAM state, so a phone reads the same ordered board as a
   * laptop (Aboud 2026-11-05). There is no column sort here to defer to, and
   * no drag to reorder, so it simply applies when it is on.
   */
  const active = useMemo(
    () => (autoSortOn(board) ? sortByStatus(activeUnsorted, board.labels) : activeUnsorted),
    [board, activeUnsorted],
  );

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
        <div className="m-chips">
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
        {active.length === 0 && <p className="m-empty">Nothing matches the filters.</p>}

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
                  const partner = (c.svtPartner ?? '').trim();
                  return (
                    <div key={c.id} className="m-done-item">
                      {/* Opens the detail sheet (phone-parity 1.3, 2026-12-18) so
                          Reviewer / Install date / team columns / source are
                          readable for Pre-Design rows too. Its per-field guard
                          is blockedReason — the web's column rules, plus the
                          SVT refusal; no inline cell editing on this card. */}
                      <button type="button" className="m-done-name m-done-open" onClick={() => setSheet({ kind: 'detail', id: c.id })}>
                        {c.name}
                      </button>
                      {/* BOTH names on a pre-design card (Aboud 2026-12-07):
                          a pre-design project has two owners, and a card that
                          showed only the coordinator was the half of the pair
                          the SVT member could not find themselves in.
                          Read-only here — the pairing is picked up on the
                          desktop board, where the one-click "Pick up" lives.
                          "+ <name>" rather than a second plain column: it is
                          one line, and the + says these two are a pair. */}
                      <span className="m-done-coord">
                        {c.coordinator || 'Unassigned'}
                        {partner ? ` + ${partner}` : ''}
                      </span>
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
                      {c.name}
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
                      {c.name}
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
                      {c.name}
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
                        {c.name}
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
                    if (key === 'statusId') guardedPatch(target, { statusId: next });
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
          <div className="m-sheet-list">
            <button
              className="m-sheet-item strong"
              onClick={() => {
                applyPatch(target, { coordinator: me });
                close();
              }}
            >
              Assign to me
            </button>
            {/* Same as the web PersonCell: a coordinator no longer on the roster
                stays visible and selectable. */}
            {(target.coordinator && !authors.includes(target.coordinator)
              ? [target.coordinator, ...authors]
              : authors
            ).map((a) => (
              <button
                key={a}
                className={`m-sheet-item ${target.coordinator === a ? 'current' : ''}`}
                onClick={() => {
                  applyPatch(target, { coordinator: a });
                  close();
                }}
              >
                <span className="m-avatar tiny">{initials(a)}</span>
                {a}
              </button>
            ))}
            <button
              className="m-sheet-item muted"
              onClick={() => {
                applyPatch(target, { coordinator: '' });
                close();
              }}
            >
              Unassigned
            </button>
          </div>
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
          blockedReason={(field) => (target ? blockedReason(target, field) : 'Loading…')}
          // Every write through guardedPatch: lib/boardEdit's gates, then its
          // automation path — the desktop's order, the desktop's rules.
          onEdit={(patch, activity) => target && guardedPatch(target, patch, activity)}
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
