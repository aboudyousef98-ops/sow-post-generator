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
import { sectionForProject, sortByStatus, splitSections } from '../lib/boardViews';
import { canEditColumn, MANAGEABLE_COLUMNS } from '../lib/columnPerms';
import { canEditField, isSvt } from '../lib/teamPerms';
import type { Session, Team } from '../types';
import { isoToUs, relativeTime } from '../lib/dates';
import {
  deleteUpdate,
  newUpdate,
  putUpdate,
  statusGate,
  MIN_REASON_CHARS,
  isMeaningfulReason,
  waitingPatch,
  updateCounts,
  updatesFor,
} from '../lib/updates';
import { isSowBotAuthor } from '../lib/sowBotNotes';
import SowBotAvatar from '../board/SowBotAvatar';
import type { NoteGate, ProjectUpdate, UpdateKind } from '../board/types';
import RichText from '../components/RichText';
import BottomSheet from './BottomSheet';
import MobileAccountButton from './MobileAccount';
import MentionTextarea from '../components/MentionTextarea';
import { botRequestStates, mentionRoster, mentionsIn, withMentions } from '../lib/mentions';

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
  /** A tapped notification: open that project's thread (or its row sheet — the phone has no activity log). */
  openRequest?: { id: string; target: 'thread' | 'activity' } | null;
  onOpenHandled?: () => void;
}

type SheetKind = 'status' | 'phase' | 'person' | 'rating' | 'date' | 'menu' | 'filterStatus' | 'filterCoord' | 'filterPhase' | 'updates';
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

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

export default function MobileBoard({ board, setBoard, records, me, meUsername, isAdmin, team, authors, toast, onOpenDraft, openRequest, onOpenHandled }: Props) {
  // The same synthetic session the desktop board builds, for the same reason
  // (2026-12-08): lib/teamPerms speaks Session, and these three props ARE the
  // session as far as this screen is concerned.
  const meSession: Session = useMemo(
    () => ({ username: meUsername, displayName: me, role: isAdmin ? 'admin' : 'member', ...(team ? { team } : {}) }),
    [meUsername, me, isAdmin, team],
  );
  const svt = isSvt(meSession);
  const [search, setSearch] = useState('');
  const [mine, setMine] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [phaseFilter, setPhaseFilter] = useState<string | null>(null);
  const [coordFilter, setCoordFilter] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [predesignOpen, setPredesignOpen] = useState(false);
  // Installation Review opens expanded, as on the desktop (Aboud 2026-11-03:
  // "live work waiting on someone, not a parking space").
  const [reviewOpen, setReviewOpen] = useState(true);
  const [addName, setAddName] = useState('');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({ ...DEFAULT_WIDTHS });
  const [resizing, setResizing] = useState<string | null>(null);

  useEffect(() => {
    if (!openRequest) return;
    setSheet({ kind: openRequest.target === 'thread' ? 'updates' : 'menu', id: openRequest.id });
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
  } | null>(null);
  const [gateText, setGateText] = useState('');
  const [gateWaitingOn, setGateWaitingOn] = useState('');
  const closeGate = () => {
    setGate(null);
    setGateText('');
    setGateWaitingOn('');
  };
  const [updDraft, setUpdDraft] = useState('');
  const addRef = useRef<HTMLInputElement>(null);

  const updateCountById = useMemo(() => updateCounts(board.updates), [board.updates]);

  const statusLabels = labelsFor(board.labels, 'status');
  const phaseLabels = labelsFor(board.labels, 'phase');

  /** The column-permissions guard holds on a phone too (2026-11-15). */
  const PATCH_COLUMN: [string, string][] = [
    ['name', 'name'],
    ['coordinator', 'coordinator'],
    ['statusId', 'status'],
    ['phaseId', 'phase'],
    ['rating', 'rating'],
  ];
  const refuseIfBlocked = (project: BoardProject, patch: ProjectPatch): boolean => {
    for (const [field, col] of PATCH_COLUMN) {
      if (field in patch && !canEditColumn(board.columnPerms, col, meUsername, isAdmin)) {
        const label = MANAGEABLE_COLUMNS.find((c) => c.key === col)?.label ?? col;
        toast(`View only — the ${label} column is restricted to specific editors. Ask an admin.`);
        return true;
      }
    }
    /**
     * The TEAM gate (lib/teamPerms), 2026-12-08 — read-only unless paired.
     *
     * This screen edits status, coordinator, phase, rating and the designed
     * date, and not one of them is on the SVT whitelist, so for an SVT session
     * every cell here refuses. That is the intended answer: the pre-design
     * analysis (sub-status, flag reasons, the pairing) has no mobile editor
     * yet, and the phone must not be the one surface where a guest team can
     * move a SOW row. Honest refusal with a reason beats a silent write.
     */
    if (svt) {
      const section = sectionForProject(board.labels, project);
      for (const field of Object.keys(patch)) {
        if (canEditField(meSession, project, section, field)) continue;
        toast('View only — SVT edits the Pre-Design analysis on the desktop board.');
        return true;
      }
    }
    return false;
  };

  // Same mutation funnel as BoardTab.applyPatch — one row, one activity entry.
  // Entering Pre-Design seeds the sub-status default and leaving a waiting
  // status clears the wait, inside lib/boardEdit. `rules: []`: a plain write
  // never fires automations — applyWithAutomations below does that.
  const applyPatch = (project: BoardProject, rawPatch: ProjectPatch, withUpdate?: ProjectUpdate) => {
    if (refuseIfBlocked(project, rawPatch)) return;
    setBoard(
      applyProjectEdit(board, project, rawPatch, me, {
        rules: [],
        withUpdate,
        alsoLog: withUpdate ? activityEntry(project.id, me, 'update-post') : undefined,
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
  const applyWithAutomations = (project: BoardProject, patch: ProjectPatch) => {
    if (refuseIfBlocked(project, patch)) return;
    setBoard(applyProjectEdit(board, project, patch, me).board);
  };

  /** Upsert one update on its own, logged — mirrors BoardTab.putUpdateOnBoard. */
  const putUpdateHere = (u: ProjectUpdate) => {
    const existed = (board.updates ?? []).some((x) => x.id === u.id);
    const action = u.deleted ? 'update-delete' : existed ? 'update-edit' : 'update-post';
    setBoard({
      ...board,
      updates: putUpdate(board.updates, u),
      activity: [activityEntry(u.projectId, me, action), ...board.activity],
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
  const guardedPatch = (project: BoardProject, patch: ProjectPatch) => {
    if (refuseIfBlocked(project, patch)) return;
    const g = editGate(board, project, patch, me);
    if (!g) {
      applyWithAutomations(project, patch);
      return;
    }
    switch (g.type) {
      case 'rating':
        setGate({ project, patch, kind: 'rating', rating: g.stars, rules: g.rules, copy: ratingGateCopy(g.stars) });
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
        setGate({ project, patch, kind: g.kind, rules: g.rules, waiting: true, copy: statusGate(g.label) });
        return;
      case 'rule':
        setGate({
          project,
          patch,
          kind: g.kind,
          rules: g.rules,
          copy: ruleGateCopy(g.rule, board.labels),
          why: describeRule(g.rule, board.labels),
        });
        return;
    }
  };

  const needle = search.trim().toLowerCase();
  const visible = useMemo(
    () =>
      liveProjects(board.projects)
        .filter((p) => !needle || p.name.toLowerCase().includes(needle))
        .filter((p) => !mine || p.coordinator === me)
        .filter((p) => !coordFilter || p.coordinator === coordFilter)
        .filter((p) => !statusFilter || p.statusId === statusFilter)
        .filter((p) => !phaseFilter || p.phaseId === phaseFilter)
        .sort((a, b) => b.position - a.position),
    [board.projects, needle, mine, me, coordFilter, statusFilter, phaseFilter],
  );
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
      setColWidths((w) => ({ ...w, [key]: Math.max(min, Math.min(400, startW + ev.clientX - startX)) }));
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
    setBoard(createProjectOnBoard(board, name, me).board);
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
          placeholder="Search projects…"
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
            <button className="m-done-toggle" onClick={() => setPredesignOpen(!predesignOpen)}>
              <span className={`m-caret ${predesignOpen ? 'open' : ''}`}>▸</span>
              Pre-Design
              <span className="m-done-count">{preDesign.length}</span>
            </button>
            {predesignOpen && (
              <div className="m-done-list">
                {preDesign.map((c) => {
                  const partner = (c.svtPartner ?? '').trim();
                  return (
                    <div key={c.id} className="m-done-item">
                      <span className="m-done-name">{c.name}</span>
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
            <button className="m-done-toggle" onClick={() => setReviewOpen(!reviewOpen)}>
              <span className={`m-caret ${reviewOpen ? 'open' : ''}`}>▸</span>
              Installation Review
              <span className="m-done-count">{installReview.length}</span>
            </button>
            {reviewOpen && (
              <div className="m-done-list">
                {installReview.map((c) => (
                  <div key={c.id} className="m-done-item">
                    <span className="m-done-name">{c.name}</span>
                    <span className="m-done-coord">{c.coordinator}</span>
                    <span className="m-done-pill">{labelById(board.labels, c.statusId)?.name ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="m-card m-scope">
            <button className="m-done-toggle" onClick={() => setScopeOpen(!scopeOpen)}>
              <span className={`m-caret ${scopeOpen ? 'open' : ''}`}>▸</span>
              Out of SOW scope
              <span className="m-done-count">{outOfScope.length}</span>
            </button>
            {scopeOpen && (
              <div className="m-done-list">
                {outOfScope.map((c) => (
                  <div key={c.id} className="m-done-item">
                    <span className="m-done-name">{c.name}</span>
                    <span className="m-done-coord">{c.coordinator}</span>
                    <span className="m-done-pill">{labelById(board.labels, c.statusId)?.name ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="m-card">
            <button className="m-done-toggle" onClick={() => setDoneOpen(!doneOpen)}>
              <span className={`m-caret ${doneOpen ? 'open' : ''}`}>▸</span>
              Completed projects
              <span className="m-done-count">{completed.length}</span>
            </button>
            {doneOpen && (
              <div className="m-done-list">
                {completed.map((c) => (
                  <div key={c.id} className="m-done-item">
                    <span className="m-done-name">{c.name}</span>
                    <span className="m-done-coord">{c.coordinator}</span>
                    <span className="m-done-pill">Done</span>
                  </div>
                ))}
              </div>
            )}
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
          <div className="m-upd-composer">
            <MentionTextarea
              value={updDraft}
              aria-label="New update"
              rows={3}
              placeholder="Post an update for the team…  (@ to mention)"
              onValue={setUpdDraft}
            />
            <button
              className="m-sheet-primary"
              disabled={!updDraft.trim()}
              onClick={() => {
                putUpdateHere(withMentions(newUpdate(target.id, updDraft, me), mentionsIn(updDraft, mentionRoster())));
                setUpdDraft('');
                toast('Update posted.');
              }}
            >
              Post update
            </button>
          </div>
          <div className="m-upd-thread">
            {updatesFor(board.updates, target.id).length === 0 && (
              <p className="m-sheet-hint">No updates yet.</p>
            )}
            {updatesFor(board.updates, target.id).map((u) => (
              <div key={u.id} className="m-upd-item">
                <div className="m-upd-head">
                  {/* Mobile never had an initials bubble here, so the bot's
                      face is ADDED rather than swapped in — the one surface
                      where a human author still shows name-only. */}
                  {isSowBotAuthor(u.by) && <SowBotAvatar className="m-sb-avatar" />}
                  <strong>{u.by}</strong>
                  <span className="m-upd-when">{relativeTime(u.at)}</span>
                  {u.kind !== 'note' && (
                    <span className={`upd-badge upd-badge-${u.kind}`}>
                      {u.kind === 'rating'
                        ? `Rating${u.rating ? ` · ${u.rating}★` : ''}`
                        : u.kind === 'pending-info'
                          ? 'Missing info'
                          : 'Status reason'}
                    </span>
                  )}
                </div>
                <RichText text={u.text} mentions={u.mentions?.map((m) => m.label)} />
                {botRequestStates(u, board.activity).map(({ bot, state }) => (
                  <p key={bot.handle} className={`mention-chip${state === 'answered' ? ' answered' : ''}`}>
                    {state === 'answered' ? `Answered · see ${bot.name} note` : `Waiting for ${bot.name}`}
                  </p>
                ))}
                {(u.by === me || isAdmin) && (
                  <button
                    className="m-upd-del"
                    onClick={() => {
                      putUpdateHere(deleteUpdate(u, me));
                      toast('Update deleted.');
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            ))}
          </div>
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
                applyPatch(gate.project, patch, u);
                closeGate();
                toast('Update posted.');
              }}
            >
              {gate.copy.confirmLabel}
            </button>
          </div>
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
            <button
              className="m-sheet-item"
              onClick={() => {
                close();
                const act = board.activity.find((a) => a.projectId === target.id);
                toast(act ? `Latest: ${act.actor} · ${act.action} · ${relativeTime(act.at)}` : 'No activity yet.');
              }}
            >
              View activity
            </button>
            {/* Hidden, not refused, for an SVT session — the same two items
                the desktop row menu hides (`canDeleteProject`, and
                `archivedAt` is off the SVT whitelist). */}
            {!svt && (
            <button
              className="m-sheet-item"
              onClick={() => {
                close();
                applyPatch(target, { archivedAt: new Date().toISOString() });
                toast(`Archived — ${target.name}.`, {
                  label: 'Undo',
                  fn: () => applyPatch({ ...target, archivedAt: new Date().toISOString() }, { archivedAt: undefined }),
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
                applyPatch(target, { deletedAt: new Date().toISOString() });
                toast(`Deleted permanently — ${target.name}.`, {
                  label: 'Undo',
                  fn: () => applyPatch({ ...target, deletedAt: new Date().toISOString() }, { deletedAt: undefined }),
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
