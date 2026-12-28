// Board tab — the Monday-style shared project table (spec §6).
// Data flows one way: cell editors emit a single-field patch → applyPatch
// writes it optimistically through setBoard (localStorage + debounced push)
// and appends the activity entry. Sync/merge live in App + lib/board.

import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type Table as TanTable,
  type VisibilityState,
} from '@tanstack/react-table';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { restrictToHorizontalAxis, restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  activityEntry,
  activityForPatch,
  autoSortOn,
  cancelledStatusIds,
  cleanName,
  fieldLabel,
  findSimilarProjects,
  isOutOfScopeLabel,
  isReviewLabel,
  labelById,
  linkedPosts,
  newProject,
  nextPrefs,
  patchProject,
  reversePatch,
  withPredesignDefault,
  type LinkedPosts,
  type ProjectPatch,
} from '../lib/board';
import { popUndo, pushUndo, undoEntryFor, type UndoEntry } from '../lib/boardUndo';
import {
  PINNED_COLUMNS,
  UNFILTERABLE_COLUMNS,
  distinctColumnValues,
  hasColumnFilters,
  matchesColumnFilters,
  moveColumn,
  normalizeColumnOrder,
} from '../lib/boardColumns';
import {
  GROUP_OPTIONS,
  NO_FILTERS,
  agingState,
  agingTitle,
  filterChips,
  bandMove,
  groupProjects,
  installDateOf,
  installFeedbackOf,
  installSoonTitle,
  isPresetActive,
  isRedesignStale,
  isUnratedInstallSoon,
  idsBetween,
  isMine,
  matchesPerson,
  needsAttention,
  sectionOf,
  sectionForProject,
  selectedRows,
  sortByPreDesignStatus,
  sortByStatus,
  splitSections,
  viewPresets,
  type AgingState,
  type Filters,
  type GroupKey,
} from '../lib/boardViews';
import {
  canClaim,
  canDeleteProject,
  canEditField,
  canSetPartner,
  isSvt,
  type BoardSection,
} from '../lib/teamPerms';
import { flagReasonLabels } from '../lib/flagReasons';
import { relativeTime, isoToUs, todayIso } from '../lib/dates';
import { hasSfNotes, type SfNotes } from '../lib/sfNotes';
import { matchesSearch } from '../lib/boardSearch';
import { downloadBoardCsv, downloadBoardXlsx } from '../lib/boardExport';
import {
  isPendingInfoLabel,
  labelRequiresNote,
  newUpdate,
  putUpdate,
  statusGate,
  isStatusGateKind,
  waitingPatch,
  withWaitingCleared,
  updateCounts,
} from '../lib/updates';
import type { PostRecord, Session, Team } from '../types';
import type { Toast } from '../components/Toast';
import type {
  AutomationRule,
  BoardActivity,
  BoardLabel,
  BoardProject,
  BoardState,
  LabelColumnKey,
  ProjectRequest,
  ProjectUpdate,
  UpdateKind,
} from './types';
import { matchingRules } from '../lib/automations';
import {
  applyProjectEdit,
  createProjectOnBoard,
  editGate,
  gatedEditPatch,
  ratingGateCopy,
  ruleGateCopy,
} from '../lib/boardEdit';
import ActivityModal from './ActivityModal';
import AddColumnPanel from './AddColumnPanel';
import AutomationsModal from './AutomationsModal';
import FieldCell from './FieldCell';
import UpdatesPanel from './UpdatesPanel';
import UpdateSearchModal from './UpdateSearchModal';
import RequireNoteModal, { type NoteGate } from './RequireNoteModal';
import { PasteFromSlackModal, RequestsGateModal } from './RequestsModal';
import PermissionsModal, { type TeamMember } from './PermissionsModal';
import { canEditColumn, HIDEABLE_COLUMNS, isColumnHidden, MANAGEABLE_COLUMNS, setPerm } from '../lib/columnPerms';
import { isReadyOrDoneLabel, isWorkingLabel, resolveOpenFromLive } from '../lib/requests';
import { runSowBot } from '../lib/api';
import {
  createField,
  formatValue,
  liveFields,
  readValue,
  sortValue,
  type FieldDraft,
} from '../lib/boardFields';
import SowBotAvatar from './SowBotAvatar';
import EditLabelsModal from './EditLabelsModal';
import ImportModal, { type ImportRequest } from './ImportModal';
import PersonPicker, { personPickerFocus } from './PersonPicker';
import Popover from './Popover';
import {
  DateCell,
  FlagReasonsCell,
  LabelCell,
  NameCell,
  PersonCell,
  RatingCell,
  UpdatedCell,
  initialsOf,
} from './cells';

const KEY_WIDTHS = 'sowpost.board.colWidths.v1';
const KEY_VISIBILITY = 'sowpost.board.colVisibility.v2'; // v2: Last update now defaults visible
const KEY_FILTERS = 'sowpost.board.filters.v1';
const KEY_DONE_OPEN = 'sowpost.board.doneOpen.v1';
const KEY_SCOPE_OPEN = 'sowpost.board.scopeOpen.v1';
const KEY_REVIEW_OPEN = 'sowpost.board.reviewOpen.v1';
const KEY_PREDESIGN_OPEN = 'sowpost.board.predesignOpen.v1';
const KEY_ACTIVE_OPEN = 'sowpost.board.activeOpen.v1';
const KEY_GROUP_BY = 'sowpost.board.groupBy.v1';
const KEY_ORDER = 'sowpost.board.colOrder.v1';

// Filters / NO_FILTERS now live in lib/boardViews so the view presets can be
// unit-tested without a DOM.

/**
 * Section titles. The UNION and the function that derives it moved out on
 * 2026-12-08: `BoardSection` lives in lib/teamPerms (the permission rules are
 * written in it) and `sectionOf`/`sectionForProject` in lib/boardViews. This
 * file used to declare its own copy of both, which is the SPEC-GAP stage A
 * flagged — a permission rule and the table it describes must not be able to
 * disagree about what a section is. Only the on-screen words stay here.
 */
const SECTION_TITLE: Record<BoardSection, string> = {
  active: 'Active Projects',
  predesign: 'Pre-Design',
  review: 'Installation Review',
  scope: 'Out of SOW scope',
  done: 'Completed projects',
};

/**
 * "…but 3 out-of-scope and 25 completed ones do" — the tail of the empty-table
 * message. Counting the rows that ARE matching, section by section, is what
 * stops an empty table from reading as missing data.
 */
function matchesBelow(scope: number, done: number): string {
  const parts: string[] = [];
  if (scope) parts.push(`${scope} out-of-scope`);
  if (done) parts.push(`${done} completed`);
  const total = scope + done;
  return `${parts.join(' and ')} ${total === 1 ? 'one does' : 'ones do'}`;
}

/**
 * Columns that exist in the Pre-Design section and nowhere else.
 *
 * Forced per table rather than stored, and kept OFF the Columns ▾ menu — a
 * checkbox the section overrides either way is a lying checkbox (Aboud
 * 2026-11-05, about Pre-Design status; `svtPartner` and `flagReasons` joined
 * on the same terms 2026-12-07).
 */
const PREDESIGN_ONLY: readonly string[] = ['predesignStatus', 'svtPartner', 'flagReasons'];
const PREDESIGN_OFF: VisibilityState = Object.fromEntries(PREDESIGN_ONLY.map((c) => [c, false]));
const PREDESIGN_ON: VisibilityState = Object.fromEntries(PREDESIGN_ONLY.map((c) => [c, true]));

/**
 * Patch field → the board column it belongs to, for the permissions guard.
 *
 * ⚠ MIRRORED by `FIELD_COLUMN` in netlify/functions/bot.mts and by
 * `MANAGEABLE_COLUMNS` in lib/columnPerms — a field one of the three omits is
 * a field somebody can write past a restriction the other two enforce. All
 * three or none. `svtPartner`/`flagReasons` joined on 2026-12-08, the same
 * change that gave them board columns to restrict.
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

/**
 * Is this keystroke someone's TEXT undo? (Ctrl+Z, Aboud 2026-12-04.)
 *
 * The hard guard on the board shortcut. Inside a field — or anywhere inside a
 * modal or the project panel, where focus drifts off the input between
 * keystrokes — Ctrl+Z belongs to what is being typed, and the handler must not
 * even preventDefault: the browser's own text undo has to keep working
 * everywhere, or the shortcut has made the board worse than it was.
 */
function isTextEntry(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.closest('.modal, .modal-overlay, .upd-panel, [contenteditable="true"]'));
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...(JSON.parse(raw) as T) } : fallback;
  } catch {
    return fallback;
  }
}

interface Props {
  board: BoardState;
  setBoard: (next: BoardState) => void;
  /** Signed-in display name — actor for every edit, Q4 default coordinator. */
  me: string;
  /** Signed-in USERNAME — what column permissions key on (renames can't flip access). */
  meUsername: string;
  isAdmin: boolean;
  /**
   * The signed-in team (lib/teamPerms), 2026-12-08. OPTIONAL and absent means
   * 'sow' — the no-migration contract: every account that existed before teams
   * did has no team, and the board must behave for them exactly as it did
   * yesterday. Only an explicitly ticked 'svt' is narrowed.
   */
  team?: Team;
  authors: string[];
  /** The team roster for the permissions pickers. */
  members: TeamMember[];
  toast: (text: string, action?: Toast['action']) => void;
  /** Team records — READ ONLY here, to render the Post column. */
  records: PostRecord[];
  /** Board → Compose: open (or create) this project's post. */
  onOpenCompose: (project: BoardProject) => void;
  /** Row to highlight/scroll to when arriving from a Compose chip. */
  focusId?: string | null;
  /** With focusId: also open the row's updates thread or activity log. */
  focusTarget?: 'thread' | 'activity' | null;
  onFocusHandled?: () => void;
}

/**
 * Sort affordance on a column header. Columns were always sortable, but the
 * arrow only appeared AFTER you had already clicked — so nobody knew (Aboud
 * 2026-10-17 #1: "these column needs ... a small arrow at the header to sort").
 * A dimmed ↕ sits there permanently and resolves to ↑ / ↓ once sorted.
 */
function SortArrow({ dir }: { dir: false | 'asc' | 'desc' }) {
  return (
    <span className={`board-sort${dir ? ' on' : ''}`} aria-hidden="true">
      {dir === 'asc' ? '↑' : dir === 'desc' ? '↓' : '↕'}
    </span>
  );
}

/**
 * Multi-select checkbox filter in a popover (coordinator / status / phase).
 * `single` turns it into a pick-one-and-close menu, which is what the bulk
 * action bar needs — one tap applies, no "Apply" button to hunt for.
 */
function FilterSelect({
  label,
  options,
  selected,
  onChange,
  single = false,
  people = false,
}: {
  label: string;
  options: { id: string; name: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
  single?: boolean;
  /**
   * A single-pick list of PEOPLE that ASSIGNS (the bulk bar's "Set
   * coordinator"): rendered as the cells' person picker, search box on top
   * (Aboud 2026-12-19). Option ids are the names.
   */
  people?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      initialFocus={single && people ? personPickerFocus() : undefined}
      trigger={
        <button type="button" className={`btn small secondary ${selected.length ? 'board-filter-on' : ''}`}>
          {label}
          {selected.length > 0 && ` (${selected.length})`} ▾
        </button>
      }
    >
      {single && people ? (
        <PersonPicker
          label={label}
          people={options.map((o) => o.id)}
          current=""
          onPick={(id) => {
            setOpen(false);
            onChange([id]);
          }}
        />
      ) : (
      <div className="board-menu">
        {options.length === 0 && <span className="board-menu-item muted">Nothing to pick</span>}
        {options.map((o) =>
          single ? (
            <button
              key={o.id}
              type="button"
              className="board-menu-item"
              onClick={() => {
                setOpen(false);
                onChange([o.id]);
              }}
            >
              {o.name}
            </button>
          ) : (
            <label key={o.id} className="board-menu-item">
              <input
                type="checkbox"
                checked={selected.includes(o.id)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...selected, o.id] : selected.filter((x) => x !== o.id))
                }
              />
              {o.name}
            </label>
          ),
        )}
        {!single && selected.length > 0 && (
          <button type="button" className="board-menu-item muted" onClick={() => onChange([])}>
            Clear
          </button>
        )}
      </div>
      )}
    </Popover>
  );
}

/**
 * Per-column value filter (Aboud 2026-10-18: "can we have a filter for each
 * column? to filter everything by that value?").
 *
 * Lists the values actually present in that column and filters to the ticked
 * ones. Values come from lib/boardColumns, not from the table's accessors —
 * those are sort keys and would show lowercased names and internal label ids.
 */
function ColumnFilter({
  columnId,
  label,
  values,
  selected,
  open,
  onOpenChange,
  onChange,
}: {
  columnId: string;
  label: string;
  values: string[];
  selected: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (values: string[]) => void;
}) {
  const on = selected.length > 0;
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <button
          type="button"
          className={`board-col-filter${on ? ' on' : ''}`}
          aria-label={`Filter ${label}`}
          title={on ? `${label}: ${selected.join(', ')}` : `Filter by ${label}`}
        >
          ▼{on ? <span className="board-col-filter-count">{selected.length}</span> : null}
        </button>
      }
    >
      <div className="board-menu board-col-menu">
        {values.length === 0 && <span className="board-menu-item muted">Nothing to filter</span>}
        {values.map((v) => (
          <label key={`${columnId}:${v}`} className="board-menu-item">
            <input
              type="checkbox"
              checked={selected.includes(v)}
              onChange={(e) => onChange(e.target.checked ? [...selected, v] : selected.filter((x) => x !== v))}
            />
            {v}
          </label>
        ))}
        {on && (
          <button type="button" className="board-menu-item muted" onClick={() => onChange([])}>
            Clear
          </button>
        )}
      </div>
    </Popover>
  );
}

function RowMenu({
  project,
  canArchive,
  canDelete,
  onOpenCompose,
  onCopyName,
  onActivity,
  onUpdates,
  onArchive,
  onRestore,
  onDelete,
}: {
  project: BoardProject;
  /**
   * Archive/Restore used to be open to everyone. It is now gated too, because
   * an SVT guest moving a SOW row out of sight is the same kind of act as
   * deleting it (lib/teamPerms: `archivedAt` is not on their whitelist).
   */
  canArchive: boolean;
  /** `canDeleteProject` — admin, and never an SVT account. */
  canDelete: boolean;
  onOpenCompose: () => void;
  onCopyName: () => void;
  onActivity: () => void;
  onUpdates: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" className="board-row-menu" aria-label="Row actions" title="Actions">
          ⋯
        </button>
      }
    >
      <div className="board-menu" role="menu">
        <button type="button" role="menuitem" className="board-menu-item strong" onClick={act(onOpenCompose)}>
          Open in Compose
        </button>
        <button type="button" role="menuitem" className="board-menu-item" onClick={act(onCopyName)}>
          Copy name
        </button>
        <button type="button" role="menuitem" className="board-menu-item" onClick={act(onUpdates)}>
          Updates
        </button>
        <button type="button" role="menuitem" className="board-menu-item" onClick={act(onActivity)}>
          View activity
        </button>
        {canArchive &&
          (project.archivedAt ? (
            <button type="button" role="menuitem" className="board-menu-item" onClick={act(onRestore)}>
              Restore
            </button>
          ) : (
            <button type="button" role="menuitem" className="board-menu-item" onClick={act(onArchive)}>
              Archive
            </button>
          ))}
        {canDelete && (
          <button type="button" role="menuitem" className="board-menu-item danger" onClick={act(onDelete)}>
            Delete permanently
          </button>
        )}
      </div>
    </Popover>
  );
}

/** Row drag in flight: the held project + where the drop line sits. */
/**
 * A pointer sensor that ignores a press that started inside a text field.
 *
 * The whole row is the drag handle — Aboud asked to "hold the row", not to
 * aim at a grip — so without this, typing in the inline name editor would
 * begin a drag. Buttons are deliberately NOT excluded: the status chip, the
 * rating and the name are most of the row's surface, and the 8px activation
 * distance below is what separates a click on them from a drag.
 */
class RowPointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: e }: { nativeEvent: PointerEvent }) =>
        !(e.target as HTMLElement | null)?.closest?.('input, textarea, select'),
    },
  ];
}

/** One draggable body row. */
function SortableRow({
  id,
  className,
  children,
}: {
  id: string;
  className: string;
  children: React.ReactNode;
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    data: { type: 'row' },
  });
  return (
    <tr
      ref={setNodeRef}
      data-project-id={id}
      className={`${className}${isDragging ? ' board-row-dragging' : ''}`}
      // Transform, not a re-render: the rows below slide out of the way with
      // the GPU rather than React re-ordering 400 rows per frame.
      style={{ transform: CSS.Transform.toString(transform), transition }}
      // `listeners` only — NOT dnd-kit's `attributes`. Those put
      // role="button" + tabindex on the <tr>, so every row announced itself
      // as a button whose name is the whole row's text ("button, Martha
      // Thompson Aboud Yousef Working on it 10/16/2026 …"), and broke
      // getByRole queries that look for real buttons inside the row. The row
      // stays a row; the pointer sensor is what starts a drag.
      //
      // The cost is that keyboard dragging is unreachable, same as the
      // hand-rolled version it replaces — reaching it needs a visible grip
      // in the select column, which is a look change to agree first.
      {...listeners}
      // …and it must stay unreachable from INSIDE the row (2026-12-19).
      // dnd-kit's keyboard sensor starts a drag on Space / Enter from any
      // descendant, and a popover is a React child of its row even though it
      // is portalled: a Space typed in the person search box ("sara al")
      // picked the row up and swallowed the space; the same for a name being
      // edited in place. Only a key pressed on the row itself gets through —
      // which, with no tabindex on the row, is the "unreachable" above.
      onKeyDown={(e) => {
        if (e.target === e.currentTarget) (listeners?.onKeyDown as ((ev: typeof e) => void) | undefined)?.(e);
      }}
    >
      {children}
    </tr>
  );
}

/** One draggable column header. */
function SortableHeader({
  id,
  className,
  style,
  children,
}: {
  id: string;
  className: string;
  style: React.CSSProperties;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    data: { type: 'column' },
  });
  return (
    <th
      ref={setNodeRef}
      className={`${className}${isDragging ? ' board-th-dragging' : ''}`}
      style={{ ...style, transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
    >
      {children}
    </th>
  );
}

// Body split out so it can be memoized while a column is being resized —
// the "Performant Column Resizing" pattern: widths move via CSS variables,
// rows do not re-render during the drag.
function BodyInner({
  table,
  highlightId,
  sortableRows,
  onRowClickCapture,
  groupBy = 'none',
  labels = [],
  collapsed = {},
  onToggleGroup,
  agingOf,
  selectedIds,
}: {
  table: TanTable<BoardProject>;
  highlightId: string | null;
  /** Main table only — the three sections below keep their own order. */
  sortableRows?: boolean;
  onRowClickCapture?: (e: ReactMouseEvent<HTMLTableSectionElement>) => void;
  groupBy?: GroupKey;
  labels?: BoardLabel[];
  collapsed?: Record<string, boolean>;
  onToggleGroup?: (key: string) => void;
  agingOf?: (p: BoardProject) => AgingState;
  selectedIds?: Record<string, boolean>;
}) {
  const rows = table.getRowModel().rows;

  const rowClass = (row: (typeof rows)[number]) =>
    [
      row.original.archivedAt ? 'board-row-archived' : '',
      row.original.id === highlightId ? 'board-row-highlight' : '',
      selectedIds?.[row.original.id] ? 'board-row-selected' : '',
      agingOf ? `board-row-aging-${agingOf(row.original)}` : '',
    ]
      .filter(Boolean)
      .join(' ');

  const cells = (row: (typeof rows)[number]) =>
    row.getVisibleCells().map((cell) => (
      <td
        key={cell.id}
        className={cell.column.id === 'name' ? 'board-sticky' : ''}
        style={{ width: `calc(var(--col-${cell.column.id}-size) * 1px)` }}
        // Stable hook for the browser-driven bot (item 19) — the cell it needs
        // to read/click is `td[data-column-id="status"]` inside the row.
        data-column-id={cell.column.id}
      >
        {flexRender(cell.column.columnDef.cell, cell.getContext())}
      </td>
    ));

  if (groupBy === 'none') {
    return (
      <tbody onClickCapture={onRowClickCapture}>
        {rows.map((row) =>
          sortableRows ? (
            <SortableRow key={row.id} id={row.original.id} className={rowClass(row)}>
              {cells(row)}
            </SortableRow>
          ) : (
            <tr key={row.id} data-project-id={row.original.id} className={rowClass(row)}>
              {cells(row)}
            </tr>
          ),
        )}
      </tbody>
    );
  }

  // Group the rows the table already sorted, so sort order survives grouping.
  const byId = new Map(rows.map((r) => [r.original.id, r]));
  const groups = groupProjects(
    rows.map((r) => r.original),
    groupBy,
    labels,
  );
  const colSpan = table.getVisibleLeafColumns().length;

  return (
    <>
      {groups.map((g) => {
        const shut = Boolean(collapsed[g.key]);
        return (
          <tbody key={g.key} className="board-group" onClickCapture={onRowClickCapture}>
            <tr className="board-group-row">
              <td colSpan={colSpan}>
                <button
                  type="button"
                  className="board-group-head"
                  aria-expanded={!shut}
                  onClick={() => onToggleGroup?.(g.key)}
                >
                  <span className={`board-done-caret ${shut ? '' : 'open'}`}>▸</span>
                  {g.color && <span className="board-group-swatch" style={{ background: g.color }} />}
                  <span className="board-group-title">{g.title}</span>
                  <span className="board-done-count">{g.rows.length}</span>
                </button>
              </td>
            </tr>
            {!shut &&
              g.rows.map((p) => {
                const row = byId.get(p.id);
                if (!row) return null;
                // Grouped rows are never sortable: grouping rearranges them,
                // so a drop would land somewhere the user did not point at.
                return (
                  <tr key={row.id} data-project-id={p.id} className={rowClass(row)}>
                    {cells(row)}
                  </tr>
                );
              })}
          </tbody>
        );
      })}
    </>
  );
}
/**
 * Column widths as CSS variables for one table — cells read them with
 * `calc(var(--col-x-size) * 1px)` so a resize drag never re-renders the rows.
 *
 * Per TABLE, not shared: the Installation Review section shows the Reviewer
 * column and the other three do not, so they no longer have the same set of
 * headers or the same total width. The widths themselves still agree, because
 * every table reads the one `columnSizing` state.
 */
function sizeVarsFor(table: TanTable<BoardProject>): Record<string, number> {
  const vars: Record<string, number> = {};
  for (const header of table.getFlatHeaders()) {
    vars[`--header-${header.id}-size`] = header.getSize();
    vars[`--col-${header.column.id}-size`] = header.column.getSize();
  }
  return vars;
}

/**
 * A collapsible section below the main table — "Installation Review",
 * "Out of SOW scope" and "Completed projects". Same columns and sorting state
 * as the main table; the rows differ, and Installation Review also carries the
 * Reviewer column. Headers here sort but do not resize: resizing lives on the
 * main header alone, so there is one source of width.
 */
function SectionCard({
  variant,
  title,
  emptyText,
  open,
  onToggle,
  table,
  highlightId,
  agingOf,
  selectedIds,
  full,
}: {
  /** Drives the accent colour only — see `.board-done` / `.board-scope`. */
  variant: 'done' | 'scope' | 'review' | 'predesign';
  title: string;
  emptyText: string;
  open: boolean;
  onToggle: () => void;
  table: TanTable<BoardProject>;
  highlightId: string | null;
  agingOf?: (p: BoardProject) => AgingState;
  selectedIds?: Record<string, boolean>;
  /**
   * Present = this section renders the FULL table (drag, resize, filter,
   * group) instead of the light read-mostly one. Pre-Design passes it; the
   * three archive sections below do not — see FullTable's own comment.
   */
  full?: Omit<Parameters<typeof FullTable>[0], 'table' | 'rows' | 'empty'>;
}) {
  const rows = table.options.data.length;
  return (
    <div className={`card list-card board-done board-${variant}`}>
      <button type="button" className="board-done-toggle" aria-expanded={open} onClick={onToggle}>
        <span className={`board-done-caret ${open ? 'open' : ''}`}>▸</span>
        {title}
        <span className="board-done-count">{rows}</span>
      </button>
      {open &&
        (rows === 0 ? (
          <p className="muted board-empty">{emptyText}</p>
        ) : full ? (
          <FullTable {...full} table={table} rows={table.options.data} />
        ) : (
          <div className="board-scroll">
            <table className="board-table" style={{ ...sizeVarsFor(table), width: table.getTotalSize() }}>
              <thead>
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((header) => (
                      <th
                        key={header.id}
                        className={header.column.id === 'name' ? 'board-sticky' : ''}
                        style={{ width: `calc(var(--header-${header.id}-size) * 1px)` }}
                      >
                        {header.column.id === 'select' ? null : (
                          <button
                            type="button"
                            className="board-th"
                            onClick={header.column.getToggleSortingHandler()}
                            title="Sort"
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            <SortArrow dir={header.column.getIsSorted()} />
                          </button>
                        )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <BodyInner table={table} highlightId={highlightId} agingOf={agingOf} selectedIds={selectedIds} />
            </table>
          </div>
        ))}
    </div>
  );
}

/**
 * A table row IS its project (popup fix, 2026-12-19). Without `getRowId`
 * TanStack ids a row by its POSITION in the data ("0", "1", …), and that id is
 * the React key of the <tr> and the prefix of every cell key — so when rows
 * shifted (a teammate added or deleted a project, a status change re-sorted
 * the board) React handed row 0's components to whichever project was now at
 * position 0. That was invisible while every refresh rebuilt all cells anyway;
 * with cells updated in place it would move an open Status / coordinator popup
 * onto a DIFFERENT project. Keyed by project id, a row keeps its own state as
 * it moves, and loses it only when the project itself leaves the table.
 */
const projectRowId = (p: BoardProject): string => p.id;

const MemoBody = memo(
  BodyInner,
  (prev, next) =>
    prev.table.options.data === next.table.options.data &&
    prev.sortableRows === next.sortableRows &&
    prev.groupBy === next.groupBy &&
    prev.collapsed === next.collapsed &&
    prev.selectedIds === next.selectedIds,
) as typeof BodyInner;

/**
 * The full-fat board table: headers that sort, filter, resize and drag to
 * reorder; rows that drag to reorder; grouping; and the drag overlay that
 * makes a held row feel held.
 *
 * Extracted from the Active Projects table on 2026-11-17 so the Pre-Design
 * section can be the SAME thing rather than a stripped copy (Aboud: "the
 * active project group of tasks to have the same features as the pre-design
 * same same"). `SectionCard` is still the light table, used by the three
 * read-mostly sections below.
 *
 * Each instance owns its OWN DndContext, deliberately:
 * - a ROW drag only ever means something inside one section — what moves a row
 *   between sections is its status, never a pointer — so two contexts also
 *   make a cross-section row drag impossible rather than ambiguous;
 * - a COLUMN drag writes the ONE shared column order, so dragging a header in
 *   either table moves that column in both (Aboud 2026-11-17: one layout,
 *   editable from any section).
 */
function FullTable({
  table,
  rows,
  tableClassName = '',
  onRowMove,
  onColumnMove,
  columnFilters,
  onColumnFilterChange,
  filterMenu,
  onFilterMenuChange,
  valuePool,
  columnCtx,
  body,
  empty,
}: {
  table: TanTable<BoardProject>;
  /** This table's rows, in displayed order — the row sortable's item list. */
  rows: BoardProject[];
  tableClassName?: string;
  onRowMove: (activeId: string, overId: string) => void;
  onColumnMove: (activeId: string, overId: string) => void;
  columnFilters: Record<string, string[]>;
  onColumnFilterChange: (columnId: string, values: string[]) => void;
  filterMenu: string | null;
  onFilterMenuChange: (columnId: string | null) => void;
  valuePool: BoardProject[];
  columnCtx: Parameters<typeof distinctColumnValues>[2];
  /** Everything BodyInner needs except the table, which is this one. */
  body: Omit<Parameters<typeof BodyInner>[0], 'table'>;
  /** Shown under the headers when there are no rows (the Active table's own
   * "where did my projects go" message). */
  empty?: ReactNode;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragType, setDragType] = useState<'row' | 'column' | null>(null);

  const sensors = useSensors(
    // 8px, so a click on a status chip stays a click.
    useSensor(RowPointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const order = table.getState().columnOrder;
  const sizingState = table.getState().columnSizing;
  const visibilityState = table.getState().columnVisibility;
  const columnSizeVars = useMemo(
    () => sizeVarsFor(table),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sizingState, visibilityState, table.options.columns],
  );
  const isResizing = Boolean(table.getState().columnSizingInfo.isResizingColumn);
  /** The row the overlay renders, found once rather than per cell. */
  const overlayRow =
    dragType === 'row' && dragId ? table.getRowModel().rows.find((r) => r.original.id === dragId) : undefined;

  const bodyProps = { table, ...body };

  const onDragStart = (e: DragStartEvent) => {
    setDragId(String(e.active.id));
    setDragType((e.active.data.current?.type as 'row' | 'column') ?? null);
  };

  const onDragEnd = (e: DragEndEvent) => {
    const type = e.active.data.current?.type;
    setDragId(null);
    setDragType(null);
    if (!e.over || e.active.id === e.over.id) return;
    if (type === 'column') onColumnMove(String(e.active.id), String(e.over.id));
    else onRowMove(String(e.active.id), String(e.over.id));
  };

  return (
    /* ONE context for rows and columns; each sortable says which it is.
       The axis modifier is picked from what is actually moving, so a row
       cannot drift sideways and a header cannot drift down. */
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[dragType === 'column' ? restrictToHorizontalAxis : restrictToVerticalAxis]}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setDragId(null);
        setDragType(null);
      }}
    >
      <div className="board-scroll">
        <table
          className={`board-table ${tableClassName} ${dragId ? 'board-reordering' : ''}`}
          style={{ ...columnSizeVars, width: table.getTotalSize() }}
        >
          <SortableContext
            items={order.filter((c) => !PINNED_COLUMNS.includes(c))}
            strategy={horizontalListSortingStrategy}
          >
            <thead>
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((header) => {
                    const colId = header.column.id;
                    const movable = !PINNED_COLUMNS.includes(colId);
                    const picked = columnFilters[colId] ?? [];
                    const thClass = [
                      colId === 'name' ? 'board-sticky' : '',
                      movable ? 'board-th-movable' : '',
                      dragType === 'column' && dragId !== colId && movable ? 'board-th-droppable' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const thStyle = { width: `calc(var(--header-${header.id}-size) * 1px)` };
                    // Reorder by dragging the header onto another one (Aboud
                    // 2026-10-18). `select` and the sticky `name` never move,
                    // so they stay plain <th> and are not sortable items.
                    const Cell = movable ? SortableHeader : 'th';
                    return (
                      <Cell key={header.id} id={colId} className={thClass} style={thStyle}>
                        {/* The select column holds a checkbox — it must not be
                            wrapped in the sort button (invalid, and every click
                            would sort instead of select). */}
                        {colId === 'select' ? (
                          <span className="board-th-plain">
                            {flexRender(header.column.columnDef.header, header.getContext())}
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="board-th"
                              onClick={header.column.getToggleSortingHandler()}
                              title={movable ? 'Sort · drag the header to move this column' : 'Sort'}
                            >
                              {flexRender(header.column.columnDef.header, header.getContext())}
                              <SortArrow dir={header.column.getIsSorted()} />
                            </button>
                            {!UNFILTERABLE_COLUMNS.includes(colId) && (
                              <ColumnFilter
                                columnId={colId}
                                label={String(header.column.columnDef.header ?? colId)}
                                values={distinctColumnValues(valuePool, colId, columnCtx)}
                                selected={picked}
                                open={filterMenu === colId}
                                onOpenChange={(v) => onFilterMenuChange(v ? colId : null)}
                                onChange={(vals) => onColumnFilterChange(colId, vals)}
                              />
                            )}
                            <div
                              className={`board-resizer ${header.column.getIsResizing() ? 'resizing' : ''}`}
                              onMouseDown={header.getResizeHandler()}
                              onTouchStart={header.getResizeHandler()}
                              onDoubleClick={() => header.column.resetSize()}
                              title="Drag to resize · double-click to reset"
                            />
                          </>
                        )}
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </thead>
          </SortableContext>
          <SortableContext items={rows.map((p) => p.id)} strategy={verticalListSortingStrategy}>
            {isResizing ? <MemoBody {...bodyProps} /> : <BodyInner {...bodyProps} />}
          </SortableContext>
        </table>

        {rows.length === 0 && empty}
      </div>

      {/* The thing that makes a row feel held: a real copy of it, lifted off
          the page and following the cursor, rather than the original turning
          a different colour in place. Wrapped in its own <table> so the
          width variables and the cell layout still apply. */}
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.18, 0.67, 0.6, 1.22)' }}>
        {dragId && dragType === 'row' && overlayRow ? (
          <table className="board-table board-drag-ghost" style={{ ...columnSizeVars, width: table.getTotalSize() }}>
            <tbody>
              <tr>
                {overlayRow.getVisibleCells().map((cell) => (
                  <td key={cell.id} style={{ width: `calc(var(--col-${cell.column.id}-size) * 1px)` }}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        ) : dragId && dragType === 'column' ? (
          <div className="board-drag-ghost board-col-ghost">
            {String(table.getColumn(dragId)?.columnDef.header ?? dragId)}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

export default function BoardTab({
  board,
  setBoard,
  me,
  meUsername,
  isAdmin,
  team,
  authors,
  members,
  toast,
  records,
  onOpenCompose,
  focusId,
  focusTarget,
  onFocusHandled,
}: Props) {
  /**
   * The signed-in identity in the shape lib/teamPerms speaks (2026-12-08).
   *
   * Rebuilt from the three props the board already had rather than threading a
   * whole `Session` down: those three ARE the session as far as this file is
   * concerned, and a fourth optional prop keeps every existing caller (and
   * every existing test) compiling and behaving identically.
   */
  const meSession: Session = useMemo(
    () => ({
      username: meUsername,
      displayName: me,
      role: isAdmin ? 'admin' : 'member',
      ...(team ? { team } : {}),
    }),
    [meUsername, me, isAdmin, team],
  );
  /**
   * The one flag the whole file branches on. Every gate below is
   * `!svt || <rule>`, so for SOW / designer / lead / an account with no team
   * at all the board is byte-for-byte what it was before this change.
   *
   * Client-side scoping for an honest team — the SAME trust model as
   * lib/columnPerms and as the Phase 9 login itself. It decides what the UI
   * offers; it is not security, and the comments on each gate say so.
   */
  const svt = isSvt(meSession);
  const mayDeleteProjects = canDeleteProject(meSession);
  // Search text is deliberately NOT carried into the next session (Aboud
  // 2026-11-26) — a stale "Omar" in the box reads as "the board lost rows"
  // until someone notices and clears it. Every other filter still persists.
  const [filters, setFilters] = useState<Filters>(() => ({ ...readJson(KEY_FILTERS, NO_FILTERS), search: '' }));
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnSizing, setColumnSizing] = useState(() => readJson<Record<string, number>>(KEY_WIDTHS, {}));
  // "Last update" USED to default to hidden. It is now the way into a row's
  // activity log (Aboud 2026-10-17), so it has to be on — a hidden column
  // would leave the log unreachable. The storage key was bumped to v2 so
  // everyone picks this up once instead of keeping an old `updated: false`.
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(() =>
    readJson<VisibilityState>(KEY_VISIBILITY, {}),
  );
  const [editLabels, setEditLabels] = useState<LabelColumnKey | null>(null);
  const [activityFor, setActivityFor] = useState<BoardProject | null>(null);
  const [updatesFor, setUpdatesFor] = useState<BoardProject | null>(null);
  // Slack-captured requests (Aboud 2026-11-06 design, built 2026-11-15).
  const [slackOpen, setSlackOpen] = useState(false);
  // Column permissions (Aboud 2026-11-15).
  const [permsOpen, setPermsOpen] = useState(false);
  const [reqGate, setReqGate] = useState<{
    project: BoardProject;
    patch: ProjectPatch;
    open: ProjectRequest[];
    targetName: string;
  } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  /**
   * A patch held hostage until the user explains it (#3 rating, #6 pending,
   * and since 2026-11-05 any status label flagged "needs a note").
   *
   * `projects` is a LIST because the bulk action bar needs the same gate: one
   * explanation, posted to every row it moves. One row is just the list of
   * one, so there is a single resolve path rather than two that can drift.
   */
  const [gate, setGate] = useState<{
    projects: BoardProject[];
    patch: ProjectPatch;
    gate: NoteGate;
    kind: UpdateKind;
    rating?: 1 | 2 | 3 | 4 | 5;
    /** Bulk only — the toast description passed through to bulkApply. */
    describe?: string;
    /**
     * A status that requires a reason (2026-12-09): the prompt also offers
     * "waiting on", and confirming writes waitingOn/waitingSince with the
     * status. Not set for the rating gate or a custom-rule gate.
     */
    waiting?: boolean;
    /**
     * Automations this change matched, captured when the gate opened so the
     * follow-ups land WITH the held patch — re-matching on confirm could give
     * a different answer if a teammate edited a rule in between.
     */
    rules?: AutomationRule[];
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<BoardProject | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [addName, setAddName] = useState('');
  const [duplicate, setDuplicate] = useState<BoardProject | null>(null);
  const [columnsMenu, setColumnsMenu] = useState(false);
  // The ··· actions menu (Aboud 2026-12-01) — see the toolbar comment below.
  const [actionsMenu, setActionsMenu] = useState(false);
  // "Add column" (Aboud 2026-12-01) — any signed-in team member may ADD a
  // column (admins and coordinators both, per the ask); REMOVING one is
  // admin-only in the Columns menu, because a removal hides data from
  // everyone at once. That asymmetry is deliberate.
  const [addColOpen, setAddColOpen] = useState(false);
  // Toolbar phase 2 (Aboud 2026-12-01): the ten filter controls live behind
  // one Filter button; what is actually SET shows as per-chip-removable chips
  // under the toolbar. filterChips lives in lib/boardViews so the chip rules
  // are unit-tested without a DOM.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeChips = useMemo(() => filterChips(filters, board.labels), [filters, board.labels]);
  const teamFields = useMemo(() => liveFields(board.fields), [board.fields]);

  const addField = (draft: FieldDraft) => {
    const now = new Date().toISOString();
    const cur = boardRef.current;
    const field = createField(draft, me, now);
    setBoard({ ...cur, fields: [...(cur.fields ?? []), field] });
    toast(`Added the “${field.label}” column.`);
  };
  /** Tombstone, not delete — values stay on the rows, so it is undoable. */
  const removeField = (id: string) => {
    const now = new Date().toISOString();
    const cur = boardRef.current;
    const gone = (cur.fields ?? []).find((f) => f.id === id);
    setBoard({
      ...cur,
      fields: (cur.fields ?? []).map((f) => (f.id === id ? { ...f, deletedAt: now, updatedAt: now } : f)),
    });
    if (gone) {
      toast(`Removed “${gone.label}” — its values are kept.`, {
        label: 'Undo',
        fn: () => {
          const b = boardRef.current;
          setBoard({
            ...b,
            fields: (b.fields ?? []).map((f) =>
              f.id === id ? { ...f, deletedAt: undefined, updatedAt: new Date().toISOString() } : f,
            ),
          });
        },
      });
    }
  };
  const [importOpen, setImportOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  // Completed section: out of sight by default, one click away.
  const [doneOpen, setDoneOpen] = useState(() => localStorage.getItem(KEY_DONE_OPEN) === '1');
  // "Out of SOW scope" — same deal, and also collapsed by default: the whole
  // point is that these rows stop crowding the pipeline.
  const [scopeOpen, setScopeOpen] = useState(() => localStorage.getItem(KEY_SCOPE_OPEN) === '1');
  // Installation Review: unlike the other two this one is OPEN by default — it
  // is live work waiting on someone, not a parking space (Aboud 2026-11-03).
  const [reviewOpen, setReviewOpen] = useState(() => localStorage.getItem(KEY_REVIEW_OPEN) !== '0');
  const [predesignOpen, setPredesignOpen] = useState(() => localStorage.getItem(KEY_PREDESIGN_OPEN) !== '0');
  // The main table collapses like its sibling sections (Aboud 2026-11-15).
  const [activeOpen, setActiveOpen] = useState(() => localStorage.getItem(KEY_ACTIVE_OPEN) !== '0');
  const addRef = useRef<HTMLInputElement>(null);
  // Tier 1: group by, collapsed groups, and bulk selection.
  const [groupBy, setGroupBy] = useState<GroupKey>(
    () => (localStorage.getItem(KEY_GROUP_BY) as GroupKey | null) ?? 'none',
  );
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  /** Where a Shift-click range starts — the last row Ctrl-clicked or ticked. */
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  // "Run SOW Bot" (Aboud / SOW Bot, 2026-11-27): disabled while the request
  // is in flight, and for a short cooldown after — SOW Bot's own ask
  // ("debounce repeat clicks"), since a double-click would just queue the
  // same batch twice.
  const [sowBotBusy, setSowBotBusy] = useState(false);
  const sowBotCooldownUntil = useRef(0);
  // Column order is a viewer preference like widths and visibility. Reconciled
  // against the columns that exist now on every load, so a release that adds a
  // column does not hide it from anyone who has already dragged things about.
  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(KEY_ORDER);
      return Array.isArray(JSON.parse(raw ?? 'null')) ? (JSON.parse(raw as string) as string[]) : [];
    } catch {
      return [];
    }
  });
  // Per-column value filters. Deliberately NOT persisted: a saved filter that
  // silently hides rows across sessions is the same "where did my projects go"
  // trap that cost this board two days. It resets every load, and the header
  // count plus a highlighted funnel say when one is on.
  const [columnFilters, setColumnFilters] = useState<Record<string, string[]>>({});
  const [filterMenu, setFilterMenu] = useState<string | null>(null);
  /**
   * Which row's "Flag reasons" popover is open (2026-12-07) — the project id,
   * or null. Up here with `filterMenu` for the same reason: a multi-select has
   * to stay open across several ticks, and a write remounts the cell that
   * would otherwise be holding the flag. See FlagReasonsCell.
   */
  const [flagsMenu, setFlagsMenu] = useState<string | null>(null);
  // Fixed for the lifetime of the render pass, so every row is aged against
  // the same "today" (and a test can't straddle midnight).
  const today = todayIso();

  // Persist viewer preferences (D7: per-browser, never shared).
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(KEY_WIDTHS, JSON.stringify(columnSizing)), 300);
    return () => clearTimeout(t);
  }, [columnSizing]);
  useEffect(() => {
    localStorage.setItem(KEY_VISIBILITY, JSON.stringify(columnVisibility));
  }, [columnVisibility]);
  useEffect(() => {
    // Never write search text to storage — it must not resurface next session.
    localStorage.setItem(KEY_FILTERS, JSON.stringify({ ...filters, search: '' }));
  }, [filters]);
  useEffect(() => {
    localStorage.setItem(KEY_DONE_OPEN, doneOpen ? '1' : '0');
  }, [doneOpen]);
  useEffect(() => {
    localStorage.setItem(KEY_SCOPE_OPEN, scopeOpen ? '1' : '0');
  }, [scopeOpen]);
  useEffect(() => {
    localStorage.setItem(KEY_REVIEW_OPEN, reviewOpen ? '1' : '0');
  }, [reviewOpen]);
  useEffect(() => {
    localStorage.setItem(KEY_PREDESIGN_OPEN, predesignOpen ? '1' : '0');
  }, [predesignOpen]);
  useEffect(() => {
    localStorage.setItem(KEY_ACTIVE_OPEN, activeOpen ? '1' : '0');
  }, [activeOpen]);
  useEffect(() => {
    localStorage.setItem(KEY_GROUP_BY, groupBy);
  }, [groupBy]);
  useEffect(() => {
    if (columnOrder.length) localStorage.setItem(KEY_ORDER, JSON.stringify(columnOrder));
  }, [columnOrder]);

  const boardRef = useRef(board);
  boardRef.current = board;

  // Arriving from a Compose chip: reveal the row (even a completed one),
  // highlight it briefly, and scroll it into view.
  useEffect(() => {
    if (!focusId) return;
    const project = boardRef.current.projects.find((p) => p.id === focusId);
    // Reveal whichever collapsed section the row actually sits in — otherwise
    // "open it" scrolls to nothing.
    const label = boardRef.current.labels.find((l) => l.id === project?.statusId);
    if (label?.isDone) setDoneOpen(true);
    else if (isReviewLabel(label)) setReviewOpen(true);
    else if (isOutOfScopeLabel(label)) setScopeOpen(true);
    setHighlightId(focusId);
    if (project && focusTarget === 'thread') setUpdatesFor(project);
    if (project && focusTarget === 'activity') setActivityFor(project);
    const scroll = setTimeout(() => {
      document.querySelector(`[data-project-id="${focusId}"]`)?.scrollIntoView({ block: 'center' });
    }, 50);
    const clear = setTimeout(() => setHighlightId(null), 2500);
    onFocusHandled?.();
    return () => {
      clearTimeout(scroll);
      clearTimeout(clear);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  /** projectId → its latest draft/posted, recomputed when team records change. */
  const postsByProject = useMemo(() => {
    const map = new Map<string, LinkedPosts>();
    for (const r of records) {
      if (!r.projectId || r.deletedAt) continue;
      if (!map.has(r.projectId)) map.set(r.projectId, linkedPosts(records, r.projectId));
    }
    return map;
  }, [records]);

  /**
   * projectId → install date, mirrored READ-ONLY from the linked post.
   * The board never writes back to Compose (Aboud's locked rule, 2026-10-02).
   */
  const installByProject = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const [id, lp] of postsByProject) map.set(id, installDateOf(lp));
    return map;
  }, [postsByProject]);

  /** projectId → live update count, for the Updates column badge. */
  const updateCountById = useMemo(() => updateCounts(board.updates), [board.updates]);

  /** Open Slack requests per row — what the amber chip shows and the gates
   * block on (2026-11-15). */
  const openReqCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of board.requests ?? []) {
      if (r.deleted || r.resolvedAt || !r.projectId) continue;
      map.set(r.projectId, (map.get(r.projectId) ?? 0) + 1);
    }
    return map;
  }, [board.requests]);

  /** Upsert requests in ONE board write (paste batch, resolve, attach).
   * boardRef is advanced SYNCHRONOUSLY: the gate's confirm writes the
   * resolutions and then immediately re-dispatches the held status change,
   * and that second write must see them or the gate re-pops forever. */
  const putRequests = (items: ProjectRequest[]) => {
    if (!items.length) return;
    const cur = boardRef.current;
    const byId = new Map((cur.requests ?? []).map((r) => [r.id, r]));
    for (const r of items) byId.set(r.id, r);
    const next = { ...cur, requests: [...byId.values()] };
    boardRef.current = next;
    setBoard(next);
  };
  // What the per-column filters read a cell as. See lib/boardColumns.
  const columnCtx = useMemo(
    () => ({ labels: board.labels, installByProject, updateCountById }),
    [board.labels, installByProject, updateCountById],
  );

  // Cancelled status ids — a cancelled project is parked, so it never raises
  // the attention nudges (stale/overdue dot, install-soon / 0★), unlike the
  // other out-of-scope statuses which still do (Aboud 2026-11-24, "gate
  // Cancelled only"). Section routing is handled separately by splitSections.
  const cancelledIds = useMemo(() => cancelledStatusIds(board.labels), [board.labels]);
  const isCancelled = (p: BoardProject): boolean => !!p.statusId && cancelledIds.has(p.statusId);

  const agingFor = (p: BoardProject): AgingState =>
    isCancelled(p) ? 'none' : agingState(p, installByProject.get(p.id) ?? null, today);

  // ---- column permissions (Aboud 2026-11-15) --------------------------------

  /** The column a blocked patch field belongs to, or null when all allowed.
   * Checked on the RAW patch, so the auto-seeded Pre-Design sub-status never
   * false-blocks a permitted status change. */
  const blockedColumn = (patch: ProjectPatch): string | null => {
    for (const [field, col] of PATCH_COLUMN) {
      if (field in patch && !canEditColumn(boardRef.current.columnPerms, col, meUsername, isAdmin)) {
        return MANAGEABLE_COLUMNS.find((c) => c.key === col)?.label ?? col;
      }
    }
    return null;
  };

  const refuseIfBlocked = (patch: ProjectPatch): boolean => {
    const blocked = blockedColumn(patch);
    if (!blocked) return false;
    toast(`View only — the ${blocked} column is restricted to specific editors. Ask an admin.`);
    return true;
  };

  // ---- team scoping (Aboud 2026-12-07, the SVT/Pre-Design collab) -----------

  /** Which section a row sits in right now — the question every rule asks. */
  const sectionFor = (p: BoardProject): BoardSection => sectionForProject(boardRef.current.labels, p);

  /**
   * May this session edit this field on this row, by TEAM?
   *
   * `true` for everyone but SVT, always — see `svt` above. It is deliberately
   * NOT asked about column permissions: those keep their established
   * behaviour (clickable cell, write refused with a toast naming the column),
   * and this one disables the control instead, because an SVT guest is not
   * "temporarily restricted on one column", they are looking at somebody
   * else's board.
   */
  const teamCanEdit = (p: BoardProject, field: string): boolean =>
    !svt || canEditField(meSession, p, sectionFor(p), field);

  /**
   * The write-side half of the same rule — the backstop under every editor.
   *
   * It sits at the mutation funnels (applyPatch / applyWithAutomations /
   * bulkApply) exactly like `refuseIfBlocked`, so the project panel, the
   * activity-log revert, Ctrl+Z and anything added later are all covered by
   * construction rather than by remembering. `svtPartner` is checked by VALUE
   * (`canSetPartner`), because "may change the pairing" and "may change it to
   * THAT" are different questions.
   */
  const refuseIfTeamBlocked = (project: BoardProject, patch: ProjectPatch): boolean => {
    if (!svt) return false;
    const section = sectionFor(project);
    for (const field of Object.keys(patch)) {
      if (field === 'svtPartner') {
        if (canSetPartner(meSession, project, section, String(patch.svtPartner ?? ''))) continue;
        toast('You can pick up a free Pre-Design project, or drop your own — not reassign someone else’s.');
        return true;
      }
      if (canEditField(meSession, project, section, field)) continue;
      toast('View only — SVT edits the Pre-Design analysis on projects you are paired on.');
      return true;
    }
    return false;
  };

  /** Write one column's permission rule — admin-only UI reaches this. */
  const setColumnPerm = (columnKey: string, patch: Parameters<typeof setPerm>[2]) => {
    const cur = boardRef.current;
    setBoard({ ...cur, columnPerms: setPerm(cur.columnPerms, columnKey, patch, meUsername || me) });
  };

  // ---- Ctrl+Z undo stack (Aboud 2026-12-04) ---------------------------------

  /**
   * This session's undo stack — a ref, not state: nothing on screen reads it,
   * so putting it in state would re-render the whole board on every edit to
   * change a number nobody is shown. Session-local and in-memory by design;
   * see lib/boardUndo.ts for why it is never persisted or synced.
   */
  const undoStack = useRef<UndoEntry[]>([]);
  const suppressUndo = useRef(false);

  /**
   * Run a write WITHOUT recording it as undoable. For the writes that are not
   * a person editing a cell: the undo application itself (no undo-of-undo
   * loops), a toast's own Undo, and the activity log's per-entry ↩ Undo.
   * Safe as a flag because every write here is synchronous — applyPatch calls
   * setBoard inline and returns.
   */
  const withoutUndo = (write: () => void) => {
    suppressUndo.current = true;
    try {
      write();
    } finally {
      suppressUndo.current = false;
    }
  };

  // ---- writes ---------------------------------------------------------------

  /** One-field optimistic write + activity entry. Single source of mutation. */
  const applyPatch = (
    project: BoardProject,
    rawPatch: ProjectPatch,
    extraActivity?: BoardActivity,
    /** The explanation a gate collected, written to Updates with the patch. */
    withUpdate?: ProjectUpdate,
    /** A second entry logged alongside the field change (e.g. the gate post). */
    alsoLog?: BoardActivity,
  ) => {
    if (refuseIfBlocked(rawPatch)) return;
    // The team gate, at the single source of mutation for the same reason the
    // column gate is here: every write path inherits it (2026-12-08).
    if (refuseIfTeamBlocked(project, rawPatch)) return;
    const cur = boardRef.current;
    // Entering Pre-Design seeds the sub-status default — here, at the single
    // source of mutation, so every entry route gets it (audit 2026-11-15).
    // Leaving the waiting statuses clears the wait, same place, same reason.
    // Both now happen inside lib/boardEdit, shared with the phone (2026-12-18).
    // `rules: []` — a plain write never fires automations; that is
    // applyWithAutomations' job, and it keeps rule writes off the undo stack.
    const { board: written, merged: patch } = applyProjectEdit(cur, project, rawPatch, me, {
      rules: [],
      activity: extraActivity,
      withUpdate,
      alsoLog,
    });
    setBoard(written);
    // The undo stack is fed from HERE, the single source of mutation, so every
    // hand edit that reaches a row is undoable by the one mechanism: cell
    // picks, the rename, a gated change once its note is written, the archive.
    // The PATCHED patch, not the raw one, so undoing a move into Pre-Design
    // also takes the seeded sub-status back out — one keystroke, one write,
    // reversed whole.
    //
    // What never arrives here, and therefore is never on the stack:
    //   - poll merges (App writes board state directly);
    //   - bulk operations and import runs (their own write paths, each with
    //     its own toast Undo already);
    //   - automation follow-ups, which applyWithAutomations writes itself —
    //     deliberately: that write is not purely yours, and putting back half
    //     of it would leave the row in a state no one chose.
    // Field-level exclusions (drag `position`, permanent deletes, bot-owned
    // note fields) are undoEntryFor's business, not this file's.
    if (!suppressUndo.current) {
      const undo = undoEntryFor(project, patch, cur.labels, liveFields(cur.fields));
      // A status prompt's reason note went in with this write, so Ctrl+Z has
      // to be able to take it back out with the status (see runUndo).
      const noteId = withUpdate && isStatusGateKind(withUpdate.kind) && 'statusId' in patch ? withUpdate.id : undefined;
      if (undo) undoStack.current = pushUndo(undoStack.current, noteId ? { ...undo, updateId: noteId } : undo);
    }
  };

  /**
   * applyPatch, but some edits have to be justified first (#3, #6). Returning
   * early here means the row does NOT change until the note is written —
   * cancelling leaves everything exactly as it was, which is the point.
   */
  /**
   * applyPatch plus whatever the team's automations want done alongside —
   * the merged field changes in the SAME write, and any "post an update"
   * action on the same thread (lib/automations).
   *
   * Single pass: the follow-up is never fed back through matchingRules. See
   * followUpPatch for why that is the loop guard rather than a limitation.
   */
  const applyWithAutomations = (project: BoardProject, patch: ProjectPatch) => {
    if (refuseIfBlocked(patch)) return;
    if (refuseIfTeamBlocked(project, patch)) return;
    const matched = matchingRules(boardRef.current.automations, project, patch, me);
    // No rule fired: the plain path, which is the one that feeds Ctrl+Z.
    if (matched.length === 0) {
      applyPatch(project, patch);
      return;
    }
    // Follow-ups + rule posts in one write, shared with the phone
    // (lib/boardEdit, 2026-12-18). Deliberately NOT through applyPatch, so it
    // never reaches the undo stack — see the comment there.
    setBoard(applyProjectEdit(boardRef.current, project, patch, me, { rules: matched }).board);
  };

  /**
   * Returns true when the change LANDED, false when a gate is now holding it.
   * Callers that follow up with a toast need to know which happened.
   */
  const guardedPatch = (project: BoardProject, patch: ProjectPatch): boolean => {
    // A team-written "require an update first" rule gates exactly like the
    // built-in ones, so all of them are collected before anything is written.
    // The ORDER and conditions live in lib/boardEdit.editGate, shared with the
    // phone (2026-12-18): rating reason → open Slack requests → "needs a note"
    // status → team rule. Only what each gate LOOKS like is decided here.
    const g = editGate(boardRef.current, project, patch, me);
    if (!g) {
      applyWithAutomations(project, patch);
      return true;
    }
    switch (g.type) {
      case 'rating':
        setGate({ projects: [project], patch, kind: 'rating', rating: g.stars, rules: g.rules, gate: ratingGateCopy(g.stars) });
        break;
      case 'requests':
        // Hard gate (Aboud 2026-11-06, built 2026-11-15): open Slack requests
        // must be resolved before "Ready to submit"/"Done" — the friction
        // belongs at the moment the BOS is finished. Resolving in the modal
        // re-dispatches this guard, so a needs-a-note gate still runs after it.
        setReqGate({ project, patch, open: g.open, targetName: g.target.name });
        break;
      case 'status-note':
        // Which statuses gate is DATA, not a name in this file: any status
        // ticked "needs a note" in Edit labels lands here (Aboud 2026-11-05).
        setGate({ projects: [project], patch, kind: g.kind, rules: g.rules, waiting: true, gate: statusGate(g.label) });
        break;
      case 'rule':
        setGate({
          projects: [project],
          patch,
          kind: g.kind,
          rules: g.rules,
          gate: ruleGateCopy(g.rule, boardRef.current.labels),
        });
        break;
    }
    return false;
  };

  /**
   * The gate was answered — write the update(s) and the patch in one go.
   * One row takes the single-write path; a bulk gate posts the same
   * explanation to every row it moves, in bulkApply's single write.
   */
  const resolveGate = (text: string, waitingOn?: string) => {
    if (!gate) return;
    const extra = gate.rating ? { rating: gate.rating } : {};
    // Automation field changes land with the held patch, in one write — and so
    // do the wait fields: status, reason note, waitingOn and waitingSince are
    // one change, written (and undone) together.
    // lib/boardEdit.gatedEditPatch — the phone's gate sheet writes the same.
    const patch = gatedEditPatch(gate.patch, gate.rules ?? [], me, gate.waiting ? waitingPatch(waitingOn) : undefined);
    if (gate.projects.length === 1) {
      const only = gate.projects[0];
      const u = newUpdate(only.id, text, me, gate.kind, extra);
      // The field change keeps its own activity entry; this adds the post.
      applyPatch(only, patch, undefined, u, activityEntry(only.id, me, 'update-post'));
      setGate(null);
      toast('Update posted.');
      return;
    }
    const updates = gate.projects.map((p) => newUpdate(p.id, text, me, gate.kind, extra));
    bulkApply(gate.projects, patch, gate.describe ?? 'updated', updates);
    setGate(null);
    clearSelection();
  };

  /**
   * Upsert an update on its own (the Updates thread's own edits), and record
   * it in the activity log — #5, "whatever action we take on a project it must
   * be recorded". The update's TEXT is not copied into the log: it already
   * lives on the thread, and duplicating it would double the store.
   */
  const putUpdateOnBoard = (u: ProjectUpdate) => {
    const cur = boardRef.current;
    const existed = (cur.updates ?? []).some((x) => x.id === u.id);
    const action: BoardActivity['action'] = u.deleted
      ? 'update-delete'
      : existed
        ? 'update-edit'
        : 'update-post';
    setBoard({
      ...cur,
      updates: putUpdate(cur.updates, u),
      activity: [activityEntry(u.projectId, me, action), ...cur.activity],
    });
  };

  /**
   * One patch across many rows in ONE write. Calling applyPatch in a loop would
   * lose every change but the last — boardRef only catches up on re-render.
   * Undo restores each row's own previous value, not a single shared one.
   */
  const bulkApply = (
    rows: BoardProject[],
    patch: ProjectPatch,
    describe: string,
    /**
     * Explanations a gate collected for this bulk change — one per row, same
     * text. They ride in the SAME write as the patch, so 20 rows cost one
     * push instead of 21.
     */
    withUpdates?: ProjectUpdate[],
  ) => {
    if (rows.length === 0) return;
    if (refuseIfBlocked(patch)) return;
    // The bulk bar is not rendered for an SVT session at all, so this is the
    // belt to that braces: one explanation written once across 20 SOW rows is
    // not something a guest team does, whatever reaches this function.
    if (svt) {
      toast('View only — bulk changes are the SOW team’s.');
      return;
    }
    const cur = boardRef.current;
    const now = new Date().toISOString();
    const ids = new Set(rows.map((r) => r.id));
    // One id for the whole batch, stamped on every entry it writes (item 12,
    // Aboud 2026-11-23) — shown in the toast and the key the revert API reverses.
    const batchId = crypto.randomUUID();
    const tag = (e: BoardActivity): BoardActivity => ({ ...e, batchId, source: 'bulk' });
    // Per ROW, not once for the batch: a row that already carries a Pre-Design
    // sub-status must keep it while its neighbours get the default.
    const patchFor = (p: BoardProject) => withWaitingCleared(p, withPredesignDefault(p, patch, cur.labels), cur.labels);
    const entries = rows
      .map((r) => activityForPatch(r, patchFor(r), me, cur.labels))
      .filter((e): e is BoardActivity => Boolean(e))
      .map(tag);
    const posts = (withUpdates ?? []).map((u) => tag(activityEntry(u.projectId, me, 'update-post', undefined, now)));
    let updates = cur.updates ?? [];
    for (const u of withUpdates ?? []) updates = putUpdate(updates, u);
    setBoard({
      ...cur,
      projects: cur.projects.map((p) => (ids.has(p.id) ? patchProject(p, patchFor(p), me, now) : p)),
      activity: [...entries, ...posts, ...cur.activity],
      updates,
    });
    // What Undo puts back, per row: the bulk field, plus the wait fields when
    // this write set or cleared them (2026-12-09) — they travel with the
    // status, so they come back with it. Nothing else the row-level patch
    // touched is restored, exactly as before.
    const field = Object.keys(patch)[0] as keyof BoardProject;
    const WAIT_KEYS = ['waitingOn', 'waitingSince'] as const;
    const previous = rows.map((r) => {
      const written = patchFor(r);
      const back: Record<string, unknown> = { [field]: r[field] };
      for (const k of WAIT_KEYS) if (k in written) back[k] = r[k];
      return { id: r.id, back: back as ProjectPatch };
    });
    // A status prompt's reason notes are part of the same change and are
    // withdrawn with it. (Until 2026-12-09 Undo left them posted.)
    const promptNotes = (withUpdates ?? []).filter((u) => isStatusGateKind(u.kind) && 'statusId' in patch).map((u) => u.id);
    toast(`${rows.length} project${rows.length === 1 ? '' : 's'} → ${describe}. · batch ${batchId.slice(0, 8)}`, {
      label: 'Undo',
      fn: () => {
        const now2 = new Date().toISOString();
        const back = boardRef.current;
        const byId = new Map(previous.map((x) => [x.id, x.back]));
        const withdrawn = (back.updates ?? []).filter((u) => promptNotes.includes(u.id) && !u.deleted);
        let updates = back.updates ?? [];
        for (const u of withdrawn) updates = putUpdate(updates, { ...u, deleted: { at: now2, by: me }, updatedAt: now2 });
        setBoard({
          ...back,
          projects: back.projects.map((p) => (byId.has(p.id) ? patchProject(p, byId.get(p.id)!, me, now2) : p)),
          updates,
          activity: [
            ...withdrawn.map((u) => activityEntry(u.projectId, me, 'update-delete', undefined, now2)),
            ...back.activity,
          ],
        });
      },
    });
  };

  /**
   * Archive or permanently delete many rows in ONE write.
   *
   * Not bulkApply: that builds its entries with activityForPatch, which
   * deliberately SKIPS archivedAt and deletedAt because they are "logged as
   * their own actions". A bulk archive routed through it would move the rows
   * and record nothing.
   */
  const bulkLifecycle = (rows: BoardProject[], action: 'archive' | 'delete') => {
    if (rows.length === 0) return;
    // Not routed through bulkApply (see the comment above), so it needs the
    // team gate said out loud rather than inherited.
    if (svt) {
      toast('View only — archiving and deleting are the SOW team’s.');
      return;
    }
    const cur = boardRef.current;
    const now = new Date().toISOString();
    const ids = new Set(rows.map((r) => r.id));
    const patch: ProjectPatch = action === 'archive' ? { archivedAt: now } : { deletedAt: now };
    setBoard({
      ...cur,
      projects: cur.projects.map((p) => (ids.has(p.id) ? patchProject(p, patch, me, now) : p)),
      activity: [...rows.map((r) => activityEntry(r.id, me, action, undefined, now)), ...cur.activity],
    });
    clearSelection();
    const n = rows.length;
    const noun = `${n} project${n === 1 ? '' : 's'}`;
    if (action === 'delete') {
      // No Undo, matching the single-row delete: the confirm modal IS the
      // safety, and offering an undo would undersell how final this reads.
      toast(`Deleted permanently — ${noun}.`);
      return;
    }
    toast(`Archived — ${noun}.`, {
      label: 'Undo',
      fn: () => {
        const back = boardRef.current;
        const now2 = new Date().toISOString();
        setBoard({
          ...back,
          projects: back.projects.map((p) =>
            ids.has(p.id) ? patchProject(p, { archivedAt: undefined }, me, now2) : p,
          ),
          activity: [...rows.map((r) => activityEntry(r.id, me, 'restore', undefined, now2)), ...back.activity],
        });
      },
    });
  };

  // "Run SOW Bot" (Aboud / SOW Bot, 2026-11-27 + same-day follow-up spec) —
  // `projectIds: []` means SOW Bot's own "every in-scope project that
  // doesn't have a note yet." This only confirms SOW Bot's webhook ACKED the
  // request; the actual notes still take a few minutes on its side. 60s
  // cooldown, not a shorter one — SOW Bot's own correction: "each click
  // starts a full Slack sweep and a quick second click would run all of it
  // again."
  const SOW_BOT_COOLDOWN_MS = 60_000;
  const runSowBotFor = async (rows: BoardProject[]) => {
    if (sowBotBusy || Date.now() < sowBotCooldownUntil.current) return;
    setSowBotBusy(true);
    try {
      const result = await runSowBot(
        rows.map((r) => r.id),
        me,
      );
      toast(
        result.skipped.length > 0
          ? `Queued, notes in a few minutes. (${result.skipped.length} skipped — not eligible.)`
          : 'Queued, notes in a few minutes.',
      );
    } catch (err) {
      toast((err as { message?: string })?.message || 'Could not reach SOW Bot.');
    } finally {
      sowBotCooldownUntil.current = Date.now() + SOW_BOT_COOLDOWN_MS;
      setSowBotBusy(false);
    }
  };

  const archive = (project: BoardProject) => {
    applyPatch(project, { archivedAt: new Date().toISOString() }, activityEntry(project.id, me, 'archive'));
    toast(`Archived — ${project.name}.`, {
      label: 'Undo',
      fn: () => {
        const cur = boardRef.current.projects.find((p) => p.id === project.id);
        if (cur) applyPatch(cur, { archivedAt: undefined }, activityEntry(project.id, me, 'restore'));
      },
    });
  };

  const restore = (project: BoardProject) => {
    applyPatch(project, { archivedAt: undefined }, activityEntry(project.id, me, 'restore'));
    toast(`Restored — ${project.name}.`);
  };

  const deletePermanently = (project: BoardProject) => {
    applyPatch(project, { deletedAt: new Date().toISOString() }, activityEntry(project.id, me, 'delete'));
    setConfirmDelete(null);
    toast(`Deleted permanently — ${project.name}.`);
  };

  const updateLabels = (changed: BoardLabel[]) => {
    const cur = boardRef.current;
    const now = new Date().toISOString();
    const stamped = changed.map((l) => ({ ...l, updatedAt: now }));
    const byId = new Map(cur.labels.map((l) => [l.id, l]));
    for (const l of stamped) byId.set(l.id, l);
    setBoard({ ...cur, labels: [...byId.values()] });
  };

  /**
   * Upsert one automation. Stamped here, not in the modal, so the modal never
   * has to know about the merge contract — same split as updateLabels.
   */
  const putRule = (rule: AutomationRule) => {
    const cur = boardRef.current;
    const next = { ...rule, updatedAt: new Date().toISOString(), updatedBy: me };
    const list = cur.automations ?? [];
    setBoard({
      ...cur,
      automations: list.some((r) => r.id === next.id)
        ? list.map((r) => (r.id === next.id ? next : r))
        : [...list, next],
    });
  };

  /** Tombstone, never a splice — a hard delete would come back on the next sync. */
  const deleteRule = (rule: AutomationRule) => {
    putRule({ ...rule, deletedAt: new Date().toISOString() });
    toast('Automation deleted for the team.');
  };

  const archiveLabel = (labelId: string, moveToId: string | null) => {
    const cur = boardRef.current;
    const label = cur.labels.find((l) => l.id === labelId);
    if (!label || label.isSystem) return;
    const now = new Date().toISOString();
    const field: 'statusId' | 'phaseId' | 'preDesignStatusId' =
      label.columnKey === 'status' ? 'statusId' : label.columnKey === 'phase' ? 'phaseId' : 'preDesignStatusId';
    const moved = cur.projects.map((p) =>
      p[field] === labelId && !p.deletedAt ? patchProject(p, { [field]: moveToId }, me, now) : p,
    );
    setBoard({
      ...cur,
      labels: cur.labels.map((l) => (l.id === labelId ? { ...l, archived: true, isDefault: false, updatedAt: now } : l)),
      projects: moved,
    });
    toast(`Label "${label.name}" archived.`);
  };

  /**
   * Apply a whole Salesforce report in ONE write (Aboud, 2026-10-19).
   *
   * One setBoard call matters: it is one localStorage write, one debounced push
   * and one merge on everyone else's copy. Sixty-one separate writes would race
   * the debounce and could lose rows.
   *
   * Undo is captured BEFORE the write and reverses exactly what this import
   * did — nothing else. Created rows are tombstoned rather than dropped from
   * the array, because a bare removal does not propagate: the merge is
   * newer-wins per id, so a row missing on one side simply comes back.
   */
  const runImport = ({ plan, restoreArchived }: ImportRequest) => {
    const cur = boardRef.current;
    const now = new Date().toISOString();
    // One batch id for the whole import (item 12), stamped on its activity and
    // shown in the toast / reversible by the API's revert.
    const batchId = crypto.randomUUID();
    const projects = [...cur.projects];
    const activity: BoardActivity[] = [];
    const createdIds: string[] = [];
    const phaseBefore: { id: string; phaseId: string | null }[] = [];
    const notesBefore: { id: string; sfNotes?: SfNotes; sfNotesAt?: string }[] = [];
    const restoredIds: string[] = [];
    // Newest-on-top, and in the order the report listed them.
    let position = Date.parse(now) + plan.rows.length;

    for (const row of plan.rows) {
      if (row.match === 'maybe') continue; // unanswered — the button blocks this

      if (row.match === 'new') {
        const created: BoardProject = {
          ...newProject(row.name, me, cur.labels, now),
          // The report decides the coordinator here, overriding newProject's
          // unassigned default — '' (the Design report's "-") stays unassigned.
          coordinator: row.coordinator,
          phaseId: row.phaseChange?.toId ?? null,
          // Only set when Salesforce's own status names a board status (Hold
          // today). Otherwise newProject's default label stands.
          ...(row.statusId ? { statusId: row.statusId } : {}),
          // The export's alerts + AHJ/utility notes, shown on Compose.
          ...(row.notes ? { sfNotes: row.notes, sfNotesAt: now } : {}),
          position: position--,
        };
        projects.push(created);
        createdIds.push(created.id);
        activity.push(
          activityEntry(created.id, me, 'create', { name: { old: '—', new: created.name } }, now),
        );
        continue;
      }

      const index = projects.findIndex((p) => p.id === row.projectId);
      if (index === -1) continue;
      const before = projects[index];
      if (row.match === 'archived' && !restoreArchived) continue;

      const patch: ProjectPatch = {};
      if (row.match === 'archived') patch.archivedAt = undefined;
      if (row.phaseChange) patch.phaseId = row.phaseChange.toId;
      if (row.notes !== undefined) {
        // {} from the plan means Salesforce cleared them — mirror that.
        patch.sfNotes = hasSfNotes(row.notes) ? row.notes : undefined;
        patch.sfNotesAt = now;
      }
      if (Object.keys(patch).length === 0) continue;

      projects[index] = patchProject(before, patch, me, now);
      if (row.match === 'archived') {
        restoredIds.push(before.id);
        activity.push(activityEntry(before.id, me, 'restore', undefined, now));
      }
      if (row.phaseChange) phaseBefore.push({ id: before.id, phaseId: row.phaseChange.fromId });
      if (row.notes !== undefined) {
        notesBefore.push({ id: before.id, sfNotes: before.sfNotes, sfNotesAt: before.sfNotesAt });
      }
      const entry = activityForPatch(before, patch, me, cur.labels, now);
      if (entry) activity.push(entry);
    }

    if (createdIds.length === 0 && phaseBefore.length === 0 && restoredIds.length === 0 && notesBefore.length === 0) {
      setImportOpen(false);
      toast('Nothing to import — the board already matches that report.');
      return;
    }

    const tagged = activity.map((e) => ({ ...e, batchId, source: 'import' as const }));
    setBoard({ ...cur, projects, activity: [...tagged, ...cur.activity] });
    setImportOpen(false);

    const parts = [`Imported ${createdIds.length} project${createdIds.length === 1 ? '' : 's'}`];
    if (phaseBefore.length) parts.push(`${phaseBefore.length} moved phase`);
    if (notesBefore.length) parts.push(`${notesBefore.length} notes updated`);
    if (restoredIds.length) parts.push(`${restoredIds.length} restored`);
    toast(`${parts.join(' · ')}. · batch ${batchId.slice(0, 8)}`, {
      label: 'Undo',
      fn: () => {
        const back = boardRef.current;
        const undone = new Date().toISOString();
        const created = new Set(createdIds);
        const restored = new Set(restoredIds);
        const phases = new Map(phaseBefore.map((p) => [p.id, p.phaseId]));
        const notes = new Map(notesBefore.map((p) => [p.id, p]));
        setBoard({
          ...back,
          projects: back.projects.map((p) => {
            if (created.has(p.id)) return patchProject(p, { deletedAt: undone }, me, undone);
            const patch: ProjectPatch = {};
            if (phases.has(p.id)) patch.phaseId = phases.get(p.id) ?? null;
            if (notes.has(p.id)) {
              patch.sfNotes = notes.get(p.id)!.sfNotes;
              patch.sfNotesAt = notes.get(p.id)!.sfNotesAt;
            }
            if (restored.has(p.id)) patch.archivedAt = undone;
            return Object.keys(patch).length ? patchProject(p, patch, me, undone) : p;
          }),
        });
      },
    });
  };

  /**
   * One-click undo of a logged change (item 7). Conflict-safe: reversePatch
   * only touches fields the row still shows the logged `new` value for, so an
   * undo never clobbers a newer edit. Reuses applyPatch, so the undo is itself
   * logged — the history stays append-only.
   */
  const revertActivity = (entry: BoardActivity) => {
    const live = boardRef.current.projects.find((p) => p.id === entry.projectId);
    if (!live) return;
    const { patch, conflicts } = reversePatch(entry, live, boardRef.current.labels);
    const fields = Object.keys(patch);
    if (fields.length === 0) {
      toast(
        conflicts.length
          ? 'Nothing to undo — the row has already moved on since this change.'
          : 'This change can’t be undone automatically.',
      );
      return;
    }
    if (refuseIfBlocked(patch)) return;
    // Not itself undoable by Ctrl+Z: this IS an undo, and an undo of an undo
    // is a redo — which the board deliberately does not have.
    withoutUndo(() => applyPatch(live, patch));
    const names = fields.map((f) => fieldLabel(f)).join(', ');
    const extra = conflicts.length ? ` · ${conflicts.length} skipped (changed since)` : '';
    toast(`Reverted ${names}${extra}.`);
  };

  /**
   * Ctrl+Z — undo MY last board edit of this session (Aboud 2026-12-04).
   *
   * The whole feature is this function plus lib/boardUndo.ts: no button, no
   * setting, nothing new on screen. It writes through applyPatch, the same
   * path a person's click takes, which is what buys three things for free —
   * the column-permission refusal (a column that became restricted since
   * refuses the undo exactly like any other edit), the optimistic write + push,
   * and an ordinary activity entry. The log must never lie: an undo is a
   * second edit by this user, not a retraction of the first.
   *
   * Nothing is ever silent. Every outcome says what happened, including the
   * two where nothing was written.
   */
  const runUndo = () => {
    const out = popUndo(undoStack.current, boardRef.current.projects);
    undoStack.current = out.stack;
    if (out.kind === 'empty') {
      toast('Nothing to undo.');
      return;
    }
    if (out.kind === 'conflict') {
      // Someone (or a poll merge) moved every field since. Skipping is the
      // promise reversePatch already makes for the activity-log undo: never
      // clobber a newer edit.
      toast('Ctrl+Z: changed by someone since — nothing undone.');
      return;
    }
    const live = boardRef.current.projects.find((p) => p.id === out.entry.projectId);
    if (!live) return; // popUndo reports a vanished row as a conflict, so unreachable
    if (refuseIfBlocked(out.patch)) return;
    // activityForPatch deliberately skips archivedAt ("logged as their own
    // actions"), so an archive undo has to carry its own entry or the restore
    // would move the row and record nothing.
    const log = 'archivedAt' in out.patch ? activityEntry(live.id, me, 'restore') : undefined;
    // A prompted status change went in as status + wait fields + reason note,
    // one write. When the status itself is going back, the note is withdrawn
    // in this same write (soft-deleted, like any deleted update, and logged).
    const note =
      out.entry.updateId && 'statusId' in out.patch
        ? (boardRef.current.updates ?? []).find((u) => u.id === out.entry.updateId && !u.deleted)
        : undefined;
    const now = new Date().toISOString();
    const withdrawn = note ? { ...note, deleted: { at: now, by: me }, updatedAt: now } : undefined;
    withoutUndo(() =>
      applyPatch(live, out.patch, log, withdrawn, withdrawn ? activityEntry(live.id, me, 'update-delete') : undefined),
    );
    const extra = out.kind === 'partial' ? ` · ${out.skipped.length} skipped (changed since)` : '';
    toast(`Ctrl+Z: ${out.label}${extra}`);
  };

  /**
   * Latest runUndo, read through a ref so the listener below can be registered
   * ONCE. Re-registering it every render would be the same bug twice: a new
   * listener per keystroke-worth of state, and a closure over a stale board.
   */
  const undoRef = useRef(runUndo);
  undoRef.current = runUndo;

  // Mounted only while the Board tab is (App renders BoardTab on `tab ===
  // 'board'`), so the shortcut cannot exist on Compose, Admin or anywhere
  // else — no tab check needed here, and none to forget later.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'z' && e.key !== 'Z') return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      // Shift+Ctrl+Z is redo in every other app. There is no redo here, so it
      // is left to the browser rather than quietly doing an undo instead.
      if (e.shiftKey) return;
      if (isTextEntry(e.target)) return; // native text undo — hands off entirely
      e.preventDefault();
      undoRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const create = (force: boolean) => {
    const name = cleanName(addName);
    if (!name) return;
    // The add row is not rendered for an SVT session; this is the guard under
    // it. A project is the SOW team's record of its own work — SVT is invited
    // onto a row, it does not open one.
    if (svt) return;
    const cur = boardRef.current;
    if (!force) {
      // Fuzzy, not just exact (Aboud 2026-11-23, item 5): "antony torres" must
      // warn on an existing "Anthony S Torres". Advisory — "Add anyway" calls
      // create(true). Best match drives the inline warning.
      const matches = findSimilarProjects(cur.projects, name);
      if (matches.length) {
        setDuplicate(matches[0].project);
        return;
      }
    }
    // "When a project is added to the board → …" rules fire inside
    // lib/boardEdit.createProjectOnBoard, shared with the phone (2026-12-18):
    // follow-ups are folded into the row before it is ever written.
    setBoard(createProjectOnBoard(cur, name, me).board);
    setAddName('');
    setDuplicate(null);
    addRef.current?.focus(); // stays focused for the next one (spec §6.1)
  };

  // ---- data -----------------------------------------------------------------

  const statusOptions = useMemo(
    () => board.labels.filter((l) => l.columnKey === 'status' && !l.archived).sort((a, b) => a.sortOrder - b.sortOrder),
    [board.labels],
  );
  const phaseOptions = useMemo(
    () => board.labels.filter((l) => l.columnKey === 'phase' && !l.archived).sort((a, b) => a.sortOrder - b.sortOrder),
    [board.labels],
  );

  // Rows the standard filters allow, BEFORE the per-column value filters.
  // The value list each header offers is drawn from this, so unticking a value
  // never removes it from its own menu — you can always put it back.
  const valuePool = useMemo(() => {
    const needle = filters.search.trim().toLowerCase();
    return board.projects
      .filter((p) => !p.deletedAt)
      .filter((p) => (filters.showArchived ? true : !p.archivedAt))
      // Matches project name AND coordinator, punctuation-folded, every term
      // required. Before this, searching a person's name found nothing at all
      // (Aboud 2026-10-17 #9) — see src/lib/boardSearch.ts.
      .filter((p) => (needle ? matchesSearch(p, needle) : true))
      // The Person filter (2026-12-07) — EXTENDED, not duplicated: it matches
      // the SOW coordinator OR the SVT partner, so picking a name shows that
      // person's whole load, and picking either half of a pre-design pair
      // shows the pair. A separate "pair" control would have been a second
      // way to ask the same question (lib/boardViews.matchesPerson).
      .filter((p) => (filters.coordinators.length ? filters.coordinators.some((c) => matchesPerson(p, c)) : true))
      .filter((p) => (filters.statusIds.length ? filters.statusIds.includes(p.statusId ?? '') : true))
      .filter((p) => (filters.phaseIds.length ? filters.phaseIds.includes(p.phaseId ?? '') : true))
      // "My projects" is the same rule asked about the signed-in name, which
      // is what makes the toggle useful to an SVT member at all: before this
      // it answered "projects I coordinate", and they coordinate none.
      // Since 2026-12-20 it also counts the Reviewer (lib/boardViews.isMine);
      // the Person filter above stays coordinator-or-partner.
      .filter((p) => (filters.mine ? isMine(p, me) : true))
      // Designed-date range: ISO strings compare correctly as text. A row
      // with no date is hidden while a range is set — it can't be "inside" it.
      .filter((p) =>
        filters.dateFrom || filters.dateTo
          ? p.designedDate !== null &&
            (!filters.dateFrom || p.designedDate >= filters.dateFrom) &&
            (!filters.dateTo || p.designedDate <= filters.dateTo)
          : true,
      )
      // "Hide cancelled" (Aboud 2026-11-24): drop cancelled rows, which only
      // appear in Out of SOW scope. Default off.
      .filter((p) => (filters.hideCancelled ? !(p.statusId && cancelledIds.has(p.statusId)) : true))
      // "Needs attention": install date passed, or untouched for STALE_DAYS.
      // Cancelled rows are parked — never flagged as needing attention.
      .filter((p) =>
        // (lib/boardViews.needsAttention — the phone board's preset asks it too.)
        filters.staleOnly ? needsAttention(p, installByProject.get(p.id) ?? null, today, cancelledIds) : true,
      )
      // "Unrated + installing soon" (item 6): no rating and install within 7
      // days — but never for a cancelled project.
      .filter((p) =>
        filters.unratedInstallSoon
          ? !(p.statusId && cancelledIds.has(p.statusId)) &&
            isUnratedInstallSoon(p, installByProject.get(p.id) ?? null, today)
          : true,
      )
      // "Redesign: Confirmed" (Aboud 2026-11-29), widened by "+ Possible"
      // (2026-11-30) — the bot-set field only.
      .filter((p) =>
        filters.redesignConfirmed
          ? p.redesign === 'confirmed' || (filters.redesignIncludePossible && p.redesign === 'possible')
          : true,
      )
      .sort((a, b) => b.position - a.position);
  }, [board.projects, filters, me, installByProject, today, cancelledIds]);

  // Per-column value filters (Aboud 2026-10-18).
  const visible = useMemo(
    () => valuePool.filter((p) => matchesColumnFilters(p, columnFilters, columnCtx)),
    [valuePool, columnFilters, columnCtx],
  );

  // A project whose status label "counts as done" leaves the main board and
  // lands in the Completed projects section below (Aboud, 2026-10-02); one
  // whose status is marked out-of-scope lands in the section between the two
  // (Aboud, 2026-10-19). Both rules live in lib/boardViews.splitSections.
  const {
    active: activeUnsorted,
    installReview,
    preDesign: preDesignUnsorted,
    outOfScope,
    completed,
  } = useMemo(() => splitSections(visible, board.labels), [visible, board.labels]);

  /**
   * Always-ordered board (Aboud 2026-11-05) — shared, so it is read off the
   * board rather than localStorage: "when it is on it is on for everybody".
   */
  const autoSort = autoSortOn(board);

  /**
   * The active table, pre-ordered by status when auto-sort is on.
   *
   * Only when the user has NO column sort of their own: clicking a header must
   * still win, and TanStack leaves data order alone while `sorting` is empty.
   * So this orders the data instead of writing to `sorting`, which keeps the
   * two mechanisms from fighting over the same state.
   */
  const active = useMemo(
    () => (autoSort && sorting.length === 0 ? sortByStatus(activeUnsorted, board.labels) : activeUnsorted),
    [autoSort, sorting.length, activeUnsorted, board.labels],
  );

  /**
   * The Pre-Design table, ordered the same way for the same reason — by its
   * OWN column, the sub-status (Aboud 2026-11-17). Auto-sort governs both
   * tables: it is one team-wide switch about how the board reads, so having
   * it rank one table and not the other would be the surprise.
   */
  const preDesign = useMemo(
    () => (autoSort && sorting.length === 0 ? sortByPreDesignStatus(preDesignUnsorted, board.labels) : preDesignUnsorted),
    [autoSort, sorting.length, preDesignUnsorted, board.labels],
  );

  const setAutoSort = (on: boolean) => {
    const cur = boardRef.current;
    setBoard({ ...cur, prefs: nextPrefs(on, me) });
    toast(
      on
        ? 'Auto-sort on — the board is ordered by status for everyone.'
        : 'Auto-sort off for everyone — rows can be dragged again.',
    );
  };

  // ---- drag-to-reorder (hold a row, move it, drop — spec: monday-style) -----

  /**
   * Rows and columns both drag through dnd-kit, told apart by the `type` each
   * sortable carries. Replaced ~55 lines of hand-rolled pointer tracking plus
   * the HTML5 column drag (Aboud 2026-11-05, who wanted the row to feel
   * genuinely held): dnd-kit gives a DragOverlay that follows the cursor,
   * neighbours that slide out of the way, and keyboard dragging — which the
   * hand-rolled version never had.
   *
   * The context itself now lives inside FullTable, one per full table, so the
   * Active and Pre-Design tables each drag their own rows. What stays here is
   * what a drop MEANS, because only the board can write a patch.
   */
  const activeRef = useRef<BoardProject[]>([]);
  activeRef.current = active;
  const preDesignRef = useRef<BoardProject[]>([]);
  preDesignRef.current = preDesign;

  /** One shared column order, moved from either table's header. */
  const moveColumnTo = (dragged: string, onto: string) =>
    setColumnOrder(moveColumn(resolvedOrder, dragged, onto));

  /**
   * A row dropped onto another, within ONE section's rows.
   *
   * `bandOf` is what the section ranks by — status in the Active table, the
   * Pre-Design sub-status in that section (Aboud 2026-11-17: the two tables
   * behave the same, each banding by the column that orders it). A row may
   * only be reordered inside its own band; bandMove returns null for a
   * cross-band drop and dnd-kit springs the row back, so say why or it reads
   * as the drag having failed.
   */
  const rowMover =
    (rowsRef: { current: BoardProject[] }, bandOf: (p: BoardProject) => string | null, bandName: string) =>
    (draggedId: string, ontoId: string) => {
      const rows = rowsRef.current;
      const moved = rows.find((p) => p.id === draggedId);
      const onto = rows.find((p) => p.id === ontoId);
      if (moved && onto && bandOf(moved) !== bandOf(onto)) {
        toast(`A row can only be reordered within its own ${bandName} while auto-sort is on.`);
        return;
      }
      const position = bandMove(rows, draggedId, ontoId, bandOf);
      if (position !== null && moved) applyPatch(moved, { position });
    };

  const moveActiveRow = rowMover(activeRef, (p) => p.statusId, 'status');
  const movePreDesignRow = rowMover(preDesignRef, (p) => p.preDesignStatusId ?? null, 'Pre-Design status');

  /**
   * Ctrl/Cmd-click toggles a row into the selection; Shift-click takes
   * everything from the last-clicked row to this one (Aboud 2026-11-05).
   *
   * CAPTURE phase on purpose: the cells below are buttons — a status chip, a
   * name editor, a rating — and without intercepting first, Ctrl-clicking a
   * status cell would open its picker instead of selecting the row.
   */
  const onRowClickCapture = (e: ReactMouseEvent<HTMLTableSectionElement>) => {
    // No click-suppression needed any more: dnd-kit swallows the click that
    // follows a drop itself, which is what suppressClickRef used to do.
    const multi = e.ctrlKey || e.metaKey;
    if (!multi && !e.shiftKey) return;
    const tr = (e.target as HTMLElement).closest('tr[data-project-id]');
    const id = tr?.getAttribute('data-project-id');
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    // Shift-click otherwise drags a text selection across the rows it just
    // highlighted, which looks like a bug.
    window.getSelection?.()?.removeAllRanges();

    if (e.shiftKey) {
      const span = idsBetween(shownRef.current, anchorRef.current, id);
      setSelected((s) => ({ ...s, ...Object.fromEntries(span.map((x) => [x, true])) }));
      // The anchor deliberately STAYS put: shift-clicking again extends from
      // the same origin rather than walking the anchor down the list.
      return;
    }
    setSelected((s) => ({ ...s, [id]: !s[id] }));
    setAnchorId(id);
  };

  const labelSortValue = (labels: BoardLabel[], id: string | null) => labelById(labels, id)?.sortOrder;

  // ---- bulk selection -------------------------------------------------------
  // Selection spans everything currently shown, Completed rows included, so a
  // bulk change can reopen finished work.
  /**
   * "Visible" has THREE independent hiding mechanisms and a bulk action may
   * only ever touch rows that pass all three:
   *   1. the filters (already applied — `active` / `completed`),
   *   2. a collapsed section — Completed (`doneOpen`) or Out of SOW scope
   *      (`scopeOpen`),
   *   3. a COLLAPSED GROUP when grouping is on.
   * (3) was missed first time round, so select-all could write a teammate's
   * collapsed group (found by review, 2026-10-08).
   */
  /** A search is being typed — see `shown` and the Completed section. */
  const searching = filters.search.trim().length > 0;

  const shown = useMemo(() => {
    // While a search is running, completed and out-of-scope rows are always in
    // play — hiding a match behind a collapsed section is what made #9 look
    // like "nothing appears". The user's own open/shut preferences are not
    // written to.
    const base = [
      ...(activeOpen || searching ? active : []),
      ...(predesignOpen || searching ? preDesign : []),
      ...(reviewOpen || searching ? installReview : []),
      ...(scopeOpen || searching ? outOfScope : []),
      ...(doneOpen || searching ? completed : []),
    ];
    if (groupBy === 'none') return base;
    const hidden = new Set<string>();
    for (const g of groupProjects(base, groupBy, board.labels)) {
      if (collapsed[g.key]) for (const p of g.rows) hidden.add(p.id);
    }
    return hidden.size ? base.filter((p) => !hidden.has(p.id)) : base;
  }, [active, installReview, preDesign, outOfScope, completed, activeOpen, predesignOpen, reviewOpen, scopeOpen, doneOpen, searching, groupBy, collapsed, board.labels]);

  /**
   * Rows a bulk action will touch. Resolved from every LIVE project, not from
   * `shown` (Aboud 2026-10-17 #7: "I select multi project and change the status
   * it does not do the action for all projects").
   *
   * It used to read `shown`, so any row that left the viewport's filter — a
   * status edit moving it to Completed, a group collapsing, a background sync
   * reordering — silently dropped out of the selection, and the bulk action
   * then applied to fewer rows than the user had ticked. Keeping the selection
   * whole and REPORTING what is hidden is honest; shrinking it silently is not.
   */
  const picked = useMemo(
    () => selectedRows(board.projects.filter((p) => !p.deletedAt), selected),
    [board.projects, selected],
  );
  const shownPicked = useMemo(() => selectedRows(shown, selected), [shown, selected]);
  /** Selected, but not currently on screen — surfaced in the bulk bar. */
  const hiddenPicked = picked.length - shownPicked.length;
  const allShownSelected = shown.length > 0 && shownPicked.length === shown.length;
  const someShownSelected = shownPicked.length > 0;

  /**
   * Read through a ref, NOT the closure.
   *
   * This is called from the select-column header, which lives inside the
   * `columns` useMemo — and that memo deliberately omits volatile values. A
   * plain closure over `shown` therefore went stale: after changing a filter,
   * select-all wrote the PREVIOUS row set (rows no longer on screen) and the
   * prune effect below could not undo it (found by review, 2026-10-08).
   */
  const shownRef = useRef(shown);
  shownRef.current = shown;
  // Read through a ref for the same reason as `shown` above: the click-capture
  // handler is created once per render but reads state at event time.
  const anchorRef = useRef(anchorId);
  anchorRef.current = anchorId;
  const toggleAllShown = (on: boolean) => {
    setSelected(on ? Object.fromEntries(shownRef.current.map((p) => [p.id, true])) : {});
  };
  const clearSelection = () => setSelected({});

  // Drop selections for rows that genuinely no longer exist (deleted, or gone
  // in a sync). Rows merely hidden by a filter STAY selected and are counted
  // in the bulk bar instead — see `picked` above for why.
  useEffect(() => {
    setSelected((s) => {
      const live = new Set(board.projects.filter((p) => !p.deletedAt).map((p) => p.id));
      const next = Object.fromEntries(Object.entries(s).filter(([id, on]) => on && live.has(id)));
      return Object.keys(next).length === Object.keys(s).length ? s : next;
    });
  }, [board.projects]);

  // The defs as they should render NOW. Rebuilt whenever the data they show
  // changes — and NOT what the tables are given: see `columns` below.
  const liveColumns = useMemo<ColumnDef<BoardProject>[]>(
    () => [
      {
        id: 'select',
        // Doubles as the aging marker — the left edge is where the eye lands,
        // and it needs no extra column of its own.
        // The checkbox is the way INTO the bulk bar, and an SVT session has no
        // bulk bar — so it has no checkbox either, rather than one that ticks
        // and then offers nothing. The column itself stays: it is also the
        // aging-dot gutter, which is information, not an action.
        header: () =>
          svt ? null : (
            <input
              type="checkbox"
              aria-label="Select all shown"
              checked={allShownSelected}
              ref={(el) => {
                if (el) el.indeterminate = someShownSelected && !allShownSelected;
              }}
              onChange={(e) => toggleAllShown(e.target.checked)}
            />
          ),
        size: 40,
        minSize: 40,
        maxSize: 40,
        enableSorting: false,
        enableResizing: false,
        cell: ({ row }) => {
          const state = agingFor(row.original);
          const install = installByProject.get(row.original.id) ?? null;
          // Unrated + installing within 7 days (item 6) — a distinct amber
          // marker that a job is about to install with no SOW effort sized. The
          // louder `overdue`/`stale` aging wins the single dot slot.
          const soon = state === 'none' && !isCancelled(row.original) && isUnratedInstallSoon(row.original, install, today);
          return (
            <span className="board-select-cell">
              {!svt && (
                <input
                  type="checkbox"
                  aria-label={`Select ${row.original.name}`}
                  checked={Boolean(selected[row.original.id])}
                  onChange={(e) =>
                    setSelected((s) => ({ ...s, [row.original.id]: e.target.checked }))
                  }
                />
              )}
              {state !== 'none' ? (
                <span
                  className={`board-aging-dot ${state}`}
                  title={agingTitle(state, row.original, install, today)}
                  aria-label={agingTitle(state, row.original, install, today)}
                />
              ) : soon ? (
                <span
                  className="board-aging-dot install-soon"
                  title={installSoonTitle(install, today)}
                  aria-label={installSoonTitle(install, today)}
                />
              ) : null}
            </span>
          );
        },
      },
      {
        id: 'name',
        header: 'Project name',
        size: 280,
        minSize: 160,
        maxSize: 800,
        accessorFn: (p) => p.name.toLowerCase(),
        cell: ({ row }) => (
          <div className="board-name-wrap">
            <NameCell
              project={row.original}
              canEdit={teamCanEdit(row.original, 'name')}
              onRename={(name) => applyPatch(row.original, { name: cleanName(name) })}
            />
            {/* ONE chip beside the name for the whole project panel (Aboud
                2026-11-15: the Updates column moved here, then the separate
                requests chip merged in — "their feature is the same"). Quiet
                💬 + with nothing, teal 💬 n with updates, AMBER with ● n the
                moment designers' requests are open: the louder state wins
                the pill. Titles keep the column's old wording so the
                affordance reads the same. */}
            {(() => {
              const u = updateCountById.get(row.original.id) ?? 0;
              const r = openReqCountById.get(row.original.id) ?? 0;
              const title = r
                ? `${r} open Slack request${r === 1 ? '' : 's'} from the designers${
                    u ? ` · ${u} update${u === 1 ? '' : 's'}` : ''
                  } — resolve before Done`
                : u
                  ? `${u} update${u === 1 ? '' : 's'} — open the thread`
                  : 'Post the first update';
              return (
                <button
                  type="button"
                  className={`board-upd-chip${r ? ' req' : u ? ' has' : ''}`}
                  title={title}
                  onClick={() => setUpdatesFor(row.original)}
                >
                  {r ? (u ? `💬 ${u} · ● ${r}` : `● ${r}`) : `💬 ${u || '+'}`}
                </button>
              );
            })()}
            {/* Redesign chip (Aboud 2026-11-29/30) — bot-set only, no UI
                control to set it by hand. Orange fill for Confirmed, muted
                grey outline for Possible (dimmed further once stale); a
                driver tag, a conflict warning icon, and a hover/focus
                popover with the note, Slack link, "Waiting on" and "HCO
                signed". */}
            {row.original.redesign
              ? (() => {
                  const p = row.original;
                  const label = p.redesignTypes?.length ? `Redesign: ${p.redesignTypes.join(' + ')}` : 'Redesign';
                  const stale = isRedesignStale(p, today);
                  const driverTag =
                    p.redesignDriver === 'homeowner' ? 'HO' : p.redesignDriver === 'site' ? 'Site' : p.redesignDriver === 'AHJ' ? 'AHJ' : null;
                  const hcoLabel =
                    p.redesignHcoSigned === 'yes' ? 'Yes' : p.redesignHcoSigned === 'no' ? 'No' : p.redesignHcoSigned === 'not-seen' ? 'Not seen' : null;
                  const hasPop = Boolean(
                    p.redesignConflict || p.redesignNote || p.redesignSource || p.redesignWaitingOn || hcoLabel,
                  );
                  return (
                    <span className="board-redesign-wrap" tabIndex={0}>
                      <span
                        className={`board-redesign-chip ${p.redesign}${stale ? ' stale' : ''}`}
                        title={p.redesignNote || 'Redesign flagged'}
                      >
                        {p.redesignConflict ? (
                          <span className="board-redesign-warn" aria-label="Conflicting information">
                            ⚠
                          </span>
                        ) : null}
                        {label}
                        {driverTag ? <span className="board-redesign-driver">{driverTag}</span> : null}
                      </span>
                      {hasPop && (
                        <span className="board-redesign-pop" role="note">
                          {p.redesignConflict && <span className="board-redesign-conflict">⚠ Conflict: {p.redesignConflict}</span>}
                          {p.redesignNote && <span>{p.redesignNote}</span>}
                          {p.redesignSource && (
                            <a className="link-btn-ro" href={p.redesignSource} target="_blank" rel="noopener noreferrer">
                              Slack ↗
                            </a>
                          )}
                          {p.redesignWaitingOn && <span>Waiting on: {p.redesignWaitingOn}</span>}
                          {hcoLabel && <span>HCO signed: {hcoLabel}</span>}
                        </span>
                      )}
                    </span>
                  );
                })()
              : null}
            <RowMenu
              project={row.original}
              canArchive={teamCanEdit(row.original, 'archivedAt')}
              canDelete={mayDeleteProjects}
              onOpenCompose={() => onOpenCompose(row.original)}
              onCopyName={() => {
                navigator.clipboard?.writeText(row.original.name);
                toast('Name copied.');
              }}
              onActivity={() => setActivityFor(row.original)}
              onUpdates={() => setUpdatesFor(row.original)}
              onArchive={() => archive(row.original)}
              onRestore={() => restore(row.original)}
              onDelete={() => setConfirmDelete(row.original)}
            />
          </div>
        ),
      },
      {
        id: 'coordinator',
        header: 'SOW coordinator',
        size: 170,
        minSize: 110,
        maxSize: 800,
        accessorFn: (p) => p.coordinator || undefined,
        sortUndefined: 'last',
        cell: ({ row }) => (
          <PersonCell
            value={row.original.coordinator}
            authors={authors}
            me={me}
            canEdit={teamCanEdit(row.original, 'coordinator')}
            onPick={(coordinator) => applyPatch(row.original, { coordinator })}
          />
        ),
      },
      {
        // Who is reviewing the installation (Aboud 2026-11-03). Same picker as
        // the coordinator; Salesforce has no reviewer column, so this is only
        // ever set by hand and no import ever touches it.
        id: 'reviewer',
        header: 'Reviewer',
        size: 170,
        minSize: 110,
        maxSize: 800,
        accessorFn: (p) => p.reviewer || undefined,
        sortUndefined: 'last',
        cell: ({ row }) => (
          <PersonCell
            value={row.original.reviewer ?? ''}
            authors={authors}
            me={me}
            label="Reviewer"
            canEdit={teamCanEdit(row.original, 'reviewer')}
            onPick={(reviewer) => applyPatch(row.original, { reviewer })}
          />
        ),
      },
      {
        /**
         * The SVT member paired with the SOW coordinator on a pre-design
         * project (Aboud 2026-12-07). Section-scoped to Pre-Design and nowhere
         * else — the `preDesignStatusId` recipe, not `reviewer`'s: a pairing
         * only exists while the row is in that section, and it is what gives
         * the SVT member their edit on it (lib/teamPerms). It is therefore
         * forced per table (see `visibilityPredesign`) and kept out of the
         * Columns ▾ menu, so it cannot be switched on where it means nothing.
         *
         * With `coordinator` already on every row, Pre-Design now carries BOTH
         * names side by side, which is what "I want to see who is paired with
         * who" asked for — no extra widget.
         */
        id: 'svtPartner',
        header: 'SVT partner',
        size: 170,
        minSize: 110,
        maxSize: 800,
        accessorFn: (p) => p.svtPartner || undefined,
        sortUndefined: 'last',
        cell: ({ row }) => {
          const p = row.original;
          const held = (p.svtPartner ?? '').trim();
          const section = sectionFor(p);
          // ONE CLICK to pick up a free row — the SVT member's entire entry
          // into the collab. Opening a roster picker to find your own name,
          // on the one row you are allowed to write it to, is three gestures
          // for a decision with a single possible answer.
          if (svt && !held && canSetPartner(meSession, p, section, me)) {
            return (
              <button
                type="button"
                className="btn small secondary board-pickup"
                title="Pair yourself with this project"
                onClick={() => applyPatch(p, { svtPartner: me })}
              >
                Pick up
              </button>
            );
          }
          return (
            <PersonCell
              value={held}
              // An SVT member may only ever write their OWN name, or clear a
              // claim that is already theirs (canSetPartner). So the menu is
              // narrowed to exactly that — their name plus Unassigned. The
              // full roster would be a menu where five of six choices toast
              // a refusal.
              authors={svt ? [me] : authors}
              me={me}
              label="SVT partner"
              canEdit={!svt || canClaim(meSession, p, section)}
              onPick={(svtPartner) => applyPatch(p, { svtPartner })}
            />
          );
        },
      },
      {
        id: 'status',
        header: 'Status',
        size: 150,
        minSize: 100,
        maxSize: 800,
        accessorFn: (p) => labelSortValue(board.labels, p.statusId),
        sortUndefined: 'last',
        cell: ({ row }) => (
          <LabelCell
            labels={board.labels}
            columnKey="status"
            valueId={row.original.statusId}
            // Deliberately NOT on the SVT whitelist: moving a row out of
            // Pre-Design is what ENDS their own access to it, so it cannot be
            // theirs to do (lib/teamPerms.editableFieldsForSvt).
            canEdit={teamCanEdit(row.original, 'statusId')}
            onPick={(statusId) => {
              const prev = row.original.statusId;
              // Entering Pre-Design seeds the sub-status default centrally —
              // withPredesignDefault runs inside applyPatch/bulkApply, so this
              // path and every other one behave the same (audit 2026-11-15).
              // Everything goes through the guard: it is what applies the
              // "needs a note" gate (#6, and Pending Update since 2026-11-05)
              // AND the team's own automations. It returns false when a gate
              // is holding the change, in which case there is nothing to
              // announce yet — the modal is the announcement.
              if (!guardedPatch(row.original, { statusId })) return;
              // Work starts → the project panel opens itself with the
              // designers' open requests on top (soft, Aboud 2026-11-06;
              // nothing blocked — consolidated into the side panel 2026-11-15).
              const landed = labelById(boardRef.current.labels, statusId);
              if (isWorkingLabel(landed) && (openReqCountById.get(row.original.id) ?? 0) > 0) {
                setUpdatesFor(row.original);
              }
              // Crossing INTO a done or out-of-scope label hides the row from
              // the main board — announce where it went, with a way back.
              const from = sectionOf(labelById(boardRef.current.labels, prev));
              const to = sectionOf(labelById(boardRef.current.labels, statusId));
              if (to !== from && to !== 'active') {
                toast(`${row.original.name} → ${SECTION_TITLE[to]}.`, {
                  label: 'Undo',
                  fn: () => {
                    const cur = boardRef.current.projects.find((p) => p.id === row.original.id);
                    // withoutUndo: this toast IS the undo for that change, so
                    // it must not leave a second one on the Ctrl+Z stack.
                    if (cur) withoutUndo(() => applyPatch(cur, { statusId: prev }));
                  },
                });
              }
            }}
            onEditLabels={() => setEditLabels('status')}
          />
        ),
      },
      {
        // Pre-Design sub-status (Aboud 2026-11-15) — the SVT collab
        // taskforce's own state per project. Shown ONLY in the Pre-Design
        // section, the same scoping contract as `reviewer`.
        id: 'predesignStatus',
        header: 'Pre-Design status',
        size: 200,
        minSize: 120,
        maxSize: 800,
        accessorFn: (p) => labelSortValue(board.labels, p.preDesignStatusId ?? null),
        sortUndefined: 'last',
        cell: ({ row }) => (
          <LabelCell
            labels={board.labels}
            columnKey="predesign"
            valueId={row.original.preDesignStatusId ?? null}
            canEdit={teamCanEdit(row.original, 'preDesignStatusId')}
            onPick={(preDesignStatusId) => applyPatch(row.original, { preDesignStatusId })}
            // The label SET is the team's, not the guest's: an SVT member
            // picks a sub-status and does not get the editor that renames or
            // archives the choices for everybody.
            onEditLabels={svt ? undefined : () => setEditLabels('predesign')}
          />
        ),
      },
      {
        /**
         * Why this project was flagged for pre-design analysis (Aboud
         * 2026-12-07) — the same section scoping and the same reasoning as the
         * two columns above: the question only exists for a row in Pre-Design.
         *
         * Stores FLAG_REASONS ids; SOW Bot writes the same ids through the bot
         * API, so the board and the bot are editing one field, not two
         * (lib/flagReasons freezes the ids for exactly that reason).
         */
        id: 'flagReasons',
        header: 'Flag reasons',
        size: 220,
        minSize: 120,
        maxSize: 800,
        // Sorted by the WORDS, so the column groups the way it reads.
        accessorFn: (p) => flagReasonLabels(p.flagReasons).join(', ') || undefined,
        sortUndefined: 'last',
        cell: ({ row }) => (
          <FlagReasonsCell
            value={row.original.flagReasons}
            canEdit={teamCanEdit(row.original, 'flagReasons')}
            // Held HERE, like `filterMenu` — see FlagReasonsCell's own comment:
            // each write remounts the cell, so state inside it could only ever
            // survive one tick, and reasons are picked two and three at a time.
            open={flagsMenu === row.original.id}
            onOpenChange={(v) => setFlagsMenu(v ? row.original.id : null)}
            onPick={(flagReasons) => applyPatch(row.original, { flagReasons })}
          />
        ),
      },
      {
        id: 'designedDate',
        header: 'Designed date',
        size: 140,
        minSize: 110,
        maxSize: 800,
        accessorFn: (p) => p.designedDate ?? undefined, // ISO sorts chronologically as text
        sortUndefined: 'last',
        cell: ({ row }) => (
          <DateCell
            value={row.original.designedDate}
            canEdit={teamCanEdit(row.original, 'designedDate')}
            onPick={(designedDate) => applyPatch(row.original, { designedDate })}
          />
        ),
      },
      {
        id: 'installDate',
        header: 'Install date',
        size: 140,
        minSize: 110,
        maxSize: 800,
        accessorFn: (p) => installByProject.get(p.id) ?? undefined, // ISO sorts as text
        sortUndefined: 'last',
        // READ-ONLY on purpose: this value belongs to the linked post. Letting
        // the board write it would invert "the board controls Compose, never
        // the opposite" (Aboud, 2026-10-02).
        cell: ({ row }) => {
          const iso = installByProject.get(row.original.id) ?? null;
          if (!iso) {
            return (
              <span className="board-install-cell empty" title="No install date — comes from the linked post">
                —
              </span>
            );
          }
          const past = iso < today;
          return (
            <span
              className={`board-install-cell ${past ? 'past' : ''}`}
              title={`From the linked post — edit it in Compose${past ? ' · date has passed' : ''}`}
            >
              {isoToUs(iso)}
            </span>
          );
        },
      },
      {
        id: 'phase',
        header: 'Design/Schedule',
        size: 150,
        minSize: 100,
        maxSize: 800,
        accessorFn: (p) => labelSortValue(board.labels, p.phaseId),
        sortUndefined: 'last',
        cell: ({ row }) => (
          <LabelCell
            labels={board.labels}
            columnKey="phase"
            valueId={row.original.phaseId}
            canEdit={teamCanEdit(row.original, 'phaseId')}
            onPick={(phaseId) => applyPatch(row.original, { phaseId })}
            onEditLabels={svt ? undefined : () => setEditLabels('phase')}
          />
        ),
      },
      {
        id: 'rating',
        header: 'Rating',
        size: 148,
        minSize: 120,
        maxSize: 800,
        accessorFn: (p) => p.rating ?? undefined,
        sortUndefined: 'last',
        cell: ({ row }) => (
          // 4 and 5 stars go through the gate — they must say why (#3).
          <RatingCell
            value={row.original.rating}
            canEdit={teamCanEdit(row.original, 'rating')}
            onPick={(rating) => guardedPatch(row.original, { rating })}
          />
        ),
      },
      // The Updates COLUMN was retired 2026-11-15 (Aboud: "move it from
      // column to be like the one indicated with the arrow") — the thread now
      // opens from the 💬 chip beside the project name.
      {
        id: 'post',
        header: 'Post',
        size: 150,
        minSize: 100,
        maxSize: 800,
        // Sort groups: drafts first, then posted, then empty.
        accessorFn: (p) => {
          const lp = postsByProject.get(p.id);
          return lp?.draft ? 2 : lp?.posted ? 1 : 0;
        },
        cell: ({ row }) => {
          const lp = postsByProject.get(row.original.id);
          let text = '—';
          let title = 'Start a post for this project';
          if (lp?.draft) {
            text = `Draft · ${initialsOf(lp.draft.author)} · ${relativeTime(lp.draft.updatedAt)}`;
            title = 'Open the draft in Compose';
          } else if (lp?.posted?.postedAt) {
            // Local date of the timestamp — a UTC slice could read a day early.
            const d = new Date(lp.posted.postedAt);
            text = `Posted ${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ✓`;
            title = 'Posted — open History';
          }
          return (
            <button
              type="button"
              className={`board-post-cell ${lp?.draft ? 'draft' : lp?.posted ? 'posted' : 'empty'}`}
              title={title}
              onClick={() => onOpenCompose(row.original)}
            >
              {text}
            </button>
          );
        },
      },
      {
        id: 'updated',
        header: 'Last update',
        size: 150,
        minSize: 120,
        maxSize: 800,
        accessorFn: (p) => p.updatedAt,
        cell: ({ row }) => <UpdatedCell project={row.original} onActivity={() => setActivityFor(row.original)} />,
      },
      // Team-defined columns (Aboud 2026-12-01) — generated at runtime from
      // the board's own field definitions, the TanStack-documented pattern:
      // accessorFn + explicit id (accessorKey cannot type arbitrary keys), and
      // the defs live inside THIS memo so the array identity is stable —
      // an inline array here is the documented infinite-render footgun.
      ...teamFields.map(
        (f): ColumnDef<BoardProject> => ({
          id: f.id,
          header: f.label,
          size: 140,
          minSize: 80,
          maxSize: 600,
          // Sort by the field's own semantics — numbers numerically, selects
          // by label — not by whatever the raw row value happens to be.
          accessorFn: (p) => sortValue(f, readValue(f, p[f.id as `f_${string}`])),
          cell: ({ row }) => (
            <FieldCell
              field={f}
              raw={row.original[f.id as `f_${string}`]}
              // Both gates, ANDed: the per-column rule (which already
              // rendered this cell read-only) and the team rule — no `f_…`
              // column is on the SVT whitelist.
              canEdit={canEditColumn(board.columnPerms, f.id, meUsername, isAdmin) && teamCanEdit(row.original, f.id)}
              authors={authors}
              onPatch={(v) => {
                const before = formatValue(f, readValue(f, row.original[f.id as `f_${string}`]));
                const after = formatValue(f, v ?? undefined);
                applyPatch(
                  row.original,
                  { [f.id]: v } as ProjectPatch,
                  activityEntry(row.original.id, me, 'update', { [f.label]: { old: before, new: after } }),
                );
              }}
            />
          ),
        }),
      ),
    ],
    // applyPatch/archive/etc. read boardRef, so the defs only need to refresh
    // when the data they RENDER changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [board.labels, board.activity, authors, me, isAdmin, postsByProject, installByProject, updateCountById, openReqCountById, today, cancelledIds, selected, allShownSelected, someShownSelected, teamFields, board.columnPerms, meUsername, svt, meSession, mayDeleteProjects, flagsMenu],
  );

  /**
   * What the tables actually get: the same defs, with every `cell` / `header`
   * RENDER FUNCTION swapped for one whose identity never changes for the life
   * of the board (popup fix, 2026-12-19 — Aboud: "whenever the cursor is
   * outside the popup box, the popup box closes by itself").
   *
   * `flexRender` uses that function as the React element TYPE. `liveColumns`
   * is rebuilt on every background refresh that brings anything (a teammate's
   * or SOW Bot's edit, a saved Compose draft, the roster re-fetch on window
   * focus), so each refresh used to hand React a new type for every cell: the
   * whole table was unmounted and remounted, and anything a cell was holding —
   * an open Status / coordinator / date popup, the row menu, a half-typed
   * project name, keyboard focus — died with it.
   *
   * The stable function is a thin shell: it looks up the CURRENT renderer for
   * its column id at render time and calls it. So a cell still shows today's
   * labels, roster, counts and permissions — it is just updated in place
   * instead of being rebuilt. Assigned during render, like `boardRef`: the
   * shell is only ever called while rendering, after this line has run.
   *
   * A column whose live def has gone (a removed team field, in the render
   * before the table drops it) renders nothing rather than a stale cell.
   */
  const liveRenderers = useRef(new Map<string, Pick<ColumnDef<BoardProject>, 'cell' | 'header'>>());
  liveRenderers.current = new Map(liveColumns.map((c) => [c.id as string, { cell: c.cell, header: c.header }]));
  const stableRenderers = useRef(new Map<string, Pick<ColumnDef<BoardProject>, 'cell' | 'header'>>());
  const columns = useMemo<ColumnDef<BoardProject>[]>(
    () =>
      liveColumns.map((def) => {
        const id = def.id as string;
        let stable = stableRenderers.current.get(id);
        if (!stable) {
          stable = {
            cell: (ctx) => {
              const live = liveRenderers.current.get(id)?.cell;
              return typeof live === 'function' ? live(ctx) : (live ?? null);
            },
            header: (ctx) => {
              const live = liveRenderers.current.get(id)?.header;
              return typeof live === 'function' ? live(ctx) : (live ?? null);
            },
          };
          stableRenderers.current.set(id, stable);
        }
        return {
          ...def,
          ...(typeof def.cell === 'function' ? { cell: stable.cell } : {}),
          // String headers stay strings — the drag ghost and the Columns menu
          // read `columnDef.header` as text.
          ...(typeof def.header === 'function' ? { header: stable.header } : {}),
          // Only the two render functions differ from `def`; the spread just
          // loses the ColumnDef union's discrimination.
        } as ColumnDef<BoardProject>;
      }),
    [liveColumns],
  );

  // Reconciled every render: a saved order from an older release must not hide
  // a column added since, and must not resurrect one that was removed.
  const resolvedOrder = useMemo(
    () => normalizeColumnOrder(columnOrder, columns.map((c) => c.id as string)),
    [columnOrder, columns],
  );

  /**
   * Reviewer belongs to the Installation Review section and nowhere else
   * (Aboud 2026-11-05: "I wanted that column to only be in the Installation
   * review board"). It is the ONE column whose visibility is not the viewer's
   * choice, so it is forced per table rather than stored — and it is kept out
   * of the "Columns ▾" menu below, so it cannot be switched on in the wrong
   * place. Every other column still follows `columnVisibility`.
   */
  /** Columns hidden FROM THIS USER by the permissions rules (2026-11-15).
   * Spread LAST so it wins even over the sections' forced columns. */
  const hiddenCols = useMemo(
    () =>
      new Set(
        HIDEABLE_COLUMNS.filter((c) => isColumnHidden(board.columnPerms, c.key, meUsername, isAdmin)).map(
          (c) => c.key,
        ),
      ),
    [board.columnPerms, meUsername, isAdmin],
  );
  const hiddenOverride = useMemo(
    () => Object.fromEntries([...hiddenCols].map((k) => [k, false])),
    [hiddenCols],
  );
  // Reviewer / assignee now shows in EVERY section (Aboud 2026-12-01). It used
  // to be forced `false` here and `true` only for Installation Review, on the
  // reasoning that a reviewer only exists once a project reaches review. In
  // practice the assignment is made earlier than that and the rest of the board
  // could not see it, so the column was hiding a fact rather than scoping one.
  //
  // It is no longer forced at all: `columnVisibility` — the user's own saved
  // choice from the Columns menu — decides, exactly like every other column.
  // `hiddenOverride` is still applied LAST, so the column-permission rules
  // still win over anything a user picked.
  //
  // Pre-Design sub-status is NOT part of this change: it is a sub-status of one
  // status and genuinely means nothing in the other sections, so it keeps its
  // per-section scoping (Aboud 2026-11-15).
  //
  // `svtPartner` and `flagReasons` (2026-12-07) are scoped the SAME way, for
  // the same reason — a pairing and a flag reason are facts about a row that
  // is in Pre-Design, and an empty column in four other tables is four
  // columns of noise. All three are forced here rather than stored, and all
  // three are kept out of the Columns ▾ menu below.
  const visibilityBase = useMemo(
    () => ({ ...columnVisibility, ...PREDESIGN_OFF, ...hiddenOverride }),
    [columnVisibility, hiddenOverride],
  );
  const visibilityPredesign = useMemo(
    () => ({ ...columnVisibility, ...PREDESIGN_ON, ...hiddenOverride }),
    [columnVisibility, hiddenOverride],
  );

  const table = useReactTable({
    data: active,
    columns,
    state: { sorting, columnSizing, columnVisibility: visibilityBase, columnOrder: resolvedOrder },
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
    getRowId: projectRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
  });

  // Completed projects — same columns and widths, its own rows. Resizing
  // lives on the main header only; sorting state is shared so both tables
  // always read the same way.
  const doneTable = useReactTable({
    data: completed,
    columns,
    state: { sorting, columnSizing, columnVisibility: visibilityBase, columnOrder: resolvedOrder },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    getRowId: projectRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: false,
  });

  // Installation Review — identical contract to doneTable, except this is the
  // one table that carries the Reviewer column. It is therefore one column
  // WIDER than the others, which is why each table sizes itself (sizeVarsFor)
  // instead of all four reading the main table's widths.
  const reviewTable = useReactTable({
    data: installReview,
    columns,
    state: { sorting, columnSizing, columnVisibility: visibilityBase, columnOrder: resolvedOrder },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    getRowId: projectRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: false,
  });

  // Pre-Design — the one OTHER full table (Aboud 2026-11-17: "the active
  // project group of tasks to have the same features as the pre-design same
  // same"). Same options as `table` above, including resizing, and the same
  // shared sizing/order/visibility state — so a column moved or resized here
  // is moved or resized in the active table too. It is also the one table that
  // carries the Pre-Design sub-status column.
  const predesignTable = useReactTable({
    data: preDesign,
    columns,
    state: { sorting, columnSizing, columnVisibility: visibilityPredesign, columnOrder: resolvedOrder },
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
    getRowId: projectRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
  });

  // Out of SOW scope — identical contract to doneTable: shared columns, shared
  // widths, shared sorting, its own rows.
  const scopeTable = useReactTable({
    data: outOfScope,
    columns,
    state: { sorting, columnSizing, columnVisibility: visibilityBase, columnOrder: resolvedOrder },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    getRowId: projectRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: false,
  });

  // The main table's own width variables. The three sections compute theirs in
  // SectionCard (sizeVarsFor) — they no longer share a header set.
  const toggleGroup = (key: string) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  // Grouping rearranges the rows, so a manual drag would land somewhere the
  // user did not point at — reordering is only offered in ungrouped order,
  // the same reason a drag clears a column sort.
  //
  // Auto-sort is the same problem with a different cause: the status rank
  // decides where a row sits, so a drop across a band boundary would spring
  // back and read as a bug. Turning auto-sort off hands dragging back.
  // Auto-sort no longer blocks dragging (Aboud 2026-11-05 chose to keep both):
  // the status rank still decides the bands, and a drag reorders within one.
  // Grouping still does, because it rearranges the rows underneath the drop.
  const canReorder = groupBy === 'none';
  /** What BodyInner needs, minus the table — each FullTable adds its own, so
   * the Active and Pre-Design bodies cannot drift apart. */
  const bodyProps = {
    highlightId,
    sortableRows: canReorder,
    onRowClickCapture,
    groupBy,
    labels: board.labels,
    collapsed,
    onToggleGroup: toggleGroup,
    agingOf: agingFor,
    selectedIds: selected,
  };

  const openDuplicate = () => {
    if (!duplicate) return;
    setFilters((f) => ({ ...f, search: '', mine: false }));
    // The twin may live in a collapsed section — reveal it before scrolling.
    const where = sectionOf(labelById(board.labels, duplicate.statusId));
    if (where === 'done') setDoneOpen(true);
    if (where === 'scope') setScopeOpen(true);
    setHighlightId(duplicate.id);
    setDuplicate(null);
    setAddName('');
    setTimeout(() => {
      document.querySelector(`[data-project-id="${duplicate.id}"]`)?.scrollIntoView({ block: 'center' });
    }, 50);
    setTimeout(() => setHighlightId(null), 2500);
  };

  // Header counts speak about ACTIVE work; the completed and out-of-scope
  // sections carry their own counts. The universe here must match what
  // `visible`/`active` are filtered FROM, or the header can read "21 of 19" —
  // "Show archived" is the one filter that WIDENS the set rather than
  // narrowing it, so the total has to widen with it too (Aboud 2026-11-26).
  const activeTotal = useMemo(
    () =>
      splitSections(
        board.projects.filter((p) => !p.deletedAt && (filters.showArchived ? true : !p.archivedAt)),
        board.labels,
      ).active.length,
    [board.projects, board.labels, filters.showArchived],
  );
  const dupStatus = duplicate ? labelById(board.labels, duplicate.statusId)?.name : '';
  const presets = useMemo(() => viewPresets(board.labels), [board.labels]);

  return (
    <div className="list-page board-page">
      <div className="list-head">
        <h1>Board</h1>
        <span className="muted">
          {activeTotal === 0 && completed.length === 0 && outOfScope.length === 0
            ? 'no projects yet'
            : `${active.length} of ${activeTotal} active project${activeTotal === 1 ? '' : 's'}`}
        </span>
        {/* A column filter hides rows, and a hidden filter reads as missing
            data — which this board has already paid for once. One obvious
            chip, always reachable, that turns every column filter off. */}
        {hasColumnFilters(columnFilters) && (
          <button
            type="button"
            className="btn small board-colfilter-clear"
            onClick={() => setColumnFilters({})}
            title="Remove every per-column filter"
          >
            Column filters on — clear
          </button>
        )}
        {/* The old blanket "Filter on — clear" chip is gone (toolbar phase 2):
            the chips row under the toolbar shows WHAT is filtered and clears
            per-chip, which keeps the same guarantee — a narrowed board never
            reads as missing data — with more information. */}
        <span style={{ flex: 1 }} />
        {/* A project is the SOW team's record of its own work. SVT is invited
            onto a row (the pairing); it does not open one. */}
        {!svt && (
          <button type="button" className="btn primary" onClick={() => addRef.current?.focus()}>
            + New project
          </button>
        )}
      </div>

      <div className="card list-card">
        <div className="board-presets">
          {/* The five views are mutually exclusive, so they are ONE control
              with one visible selection (toolbar phase 2) — five identical
              pills could read as independently combinable, which they never
              were. A filter state matching no preset selects nothing. */}
          <div className="board-views" role="group" aria-label="View">
            {presets.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={isPresetActive(filters, v)}
                title={v.title}
                onClick={() => {
                  setFilters({ ...NO_FILTERS, ...v.patch });
                  // Only presets that carry a sort touch it — the rest leave
                  // whatever column sort the user set alone.
                  if (v.sort) setSorting(v.sort);
                }}
              >
                {v.label}
              </button>
            ))}
          </div>
          <span style={{ flex: 1 }} />
          {/* Shared, not per-browser (Aboud 2026-11-05). Admin-only to change,
              because flipping it changes the board for the whole team — but
              everyone sees the state and who set it, so an ordered board is
              never a mystery. */}
          <button
            type="button"
            className={`btn small secondary ${autoSort ? 'board-filter-on' : ''}`}
            disabled={!isAdmin}
            aria-pressed={autoSort}
            title={
              isAdmin
                ? autoSort
                  ? 'On for the whole team — the board is ordered by status, newest first inside each one. Drag-to-reorder is off while this is on; the order itself is the ↑/↓ in Edit labels.'
                  : 'Off for the whole team — rows keep the manual drag order.'
                : `Set by ${board.prefs?.updatedBy ?? 'the team'} — ask an admin to change it.`
            }
            onClick={() => setAutoSort(!autoSort)}
          >
            {/* A ✕ for "off" read as a remove-this affordance. The on state is
                already carried by the pill colour and aria-pressed; off needs
                no glyph at all. */}
            Auto-sort by status {autoSort ? '✓' : ''}
          </button>
          <label className="board-groupby">
            Group by
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupKey)} aria-label="Group by">
              {GROUP_OPTIONS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="board-toolbar">
          <input
            type="search"
            placeholder="Search projects…"
            aria-label="Search projects"
            value={filters.search}
            onChange={(e) => setFilters({ ...filters, search: e.target.value })}
          />
          <Popover
            open={filtersOpen}
            onOpenChange={setFiltersOpen}
            trigger={
              <button
                type="button"
                className="btn small secondary board-filter-btn"
                aria-expanded={filtersOpen}
                title="Person (coordinator or SVT partner) · Status · Design/Schedule · My projects · Unrated+soon · Archived · Cancelled · Redesign · Designed dates"
              >
                Filter
                {activeChips.length > 0 && (
                  <span className="board-filter-badge" aria-label={`${activeChips.length} filters active`}>
                    {activeChips.length}
                  </span>
                )}
              </button>
            }
          >
            <div className="board-filterpop">
              <div className="board-filterpop-grp">Who / what</div>
          {/* ONE people control, widened rather than twinned (2026-12-07):
              it matches the SOW coordinator OR the SVT partner, so picking a
              name shows that person's whole load — and picking either half
              of a pre-design pair shows the pair, which is what a "pair view"
              would have been a second control for. */}
          <FilterSelect
            label="Person"
            options={authors.map((a) => ({ id: a, name: a }))}
            selected={filters.coordinators}
            onChange={(coordinators) => setFilters({ ...filters, coordinators })}
          />
          <FilterSelect
            label="Status"
            options={statusOptions.map((l) => ({ id: l.id, name: l.name }))}
            selected={filters.statusIds}
            onChange={(statusIds) => setFilters({ ...filters, statusIds })}
          />
          <FilterSelect
            label="Design/Schedule"
            options={phaseOptions.map((l) => ({ id: l.id, name: l.name }))}
            selected={filters.phaseIds}
            onChange={(phaseIds) => setFilters({ ...filters, phaseIds })}
          />
          <div className="board-filterpop-grp">Narrow to</div>
          <button
            type="button"
            className={`btn small secondary ${filters.mine ? 'board-filter-on' : ''}`}
            title="Projects I coordinate or review, or am paired on as the SVT partner"
            onClick={() => setFilters({ ...filters, mine: !filters.mine })}
          >
            My projects
          </button>
          <button
            type="button"
            className={`btn small secondary ${filters.unratedInstallSoon ? 'board-filter-on' : ''}`}
            title="Unrated projects installing within the next 7 days"
            onClick={() => setFilters({ ...filters, unratedInstallSoon: !filters.unratedInstallSoon })}
          >
            Unrated + install soon
          </button>
          <div className="board-filterpop-grp">Include</div>
          <button
            type="button"
            className={`btn small secondary ${filters.showArchived ? 'board-filter-on' : ''}`}
            onClick={() => setFilters({ ...filters, showArchived: !filters.showArchived })}
          >
            Show archived
          </button>
          <button
            type="button"
            className={`btn small secondary ${filters.hideCancelled ? 'board-filter-on' : ''}`}
            title="Hide cancelled projects from Out of SOW scope"
            onClick={() => setFilters({ ...filters, hideCancelled: !filters.hideCancelled })}
          >
            Hide cancelled
          </button>
          <button
            type="button"
            className={`btn small secondary ${filters.redesignConfirmed ? 'board-filter-on' : ''}`}
            title="Only projects with a confirmed redesign"
            onClick={() => setFilters({ ...filters, redesignConfirmed: !filters.redesignConfirmed })}
          >
            Redesign: Confirmed
          </button>
          <button
            type="button"
            className={`btn small secondary ${filters.redesignIncludePossible ? 'board-filter-on' : ''}`}
            title="Also include Possible redesigns (only matters while Redesign: Confirmed is on)"
            onClick={() => setFilters({ ...filters, redesignIncludePossible: !filters.redesignIncludePossible })}
          >
            + Possible
          </button>
          <span className={`board-date-range ${filters.dateFrom || filters.dateTo ? 'on' : ''}`}>
            <span className="muted">Designed</span>
            <input
              type="date"
              aria-label="Designed date from"
              title="Designed date — from"
              value={filters.dateFrom}
              max={filters.dateTo || undefined}
              onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })}
            />
            <span className="muted">–</span>
            <input
              type="date"
              aria-label="Designed date to"
              title="Designed date — to"
              value={filters.dateTo}
              min={filters.dateFrom || undefined}
              onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })}
            />
            {(filters.dateFrom || filters.dateTo) && (
              <button
                type="button"
                className="btn small secondary"
                title="Clear the date range"
                onClick={() => setFilters({ ...filters, dateFrom: '', dateTo: '' })}
              >
                ✕
              </button>
            )}
          </span>
              {activeChips.length > 0 && (
                <div className="board-filterpop-foot">
                  <button
                    type="button"
                    className="btn small secondary"
                    onClick={() => setFilters({ ...NO_FILTERS, search: filters.search })}
                  >
                    Clear all filters
                  </button>
                </div>
              )}
            </div>
          </Popover>
          <span style={{ flex: 1 }} />
          {/* The TOOLS group, collapsed into one ··· menu (Aboud 2026-12-01).
              Eight action pills had their own row and were drawn identically
              to the ten filter pills above them, so the header could only be
              read by reading every label — "Hide cancelled" (narrows the
              table) looked exactly like "Import from Salesforce" (writes to
              it). These are things you do occasionally and deliberately, so
              they go behind one deliberate click, GROUPED, which also stops
              "Import from Salesforce" sitting one pixel from "Export board".
              Columns ▾ stays out on its own below: it is a table control, not
              an action, and it is already a working popover.
              ⚠ Run SOW Bot is in here on the assumption it is occasional. If
              it turns out to be daily, lift that one item back onto the
              surface next to "+ New project" — a two-line change. */}
          <Popover
            open={actionsMenu}
            onOpenChange={setActionsMenu}
            trigger={
              <button
                type="button"
                className="btn small secondary board-dots-btn"
                aria-haspopup="menu"
                aria-label="Board actions"
                title="Ask the board · Paste from Slack · Import · Export · Run SOW Bot · Automations · Permissions"
              >
                ···
              </button>
            }
          >
            <div className="board-menu" role="menu">
              <div className="board-menu-group">Find</div>
              <button
                type="button"
                role="menuitem"
                className="board-menu-item"
                onClick={() => {
                  setActionsMenu(false);
                  setAskOpen(true);
                }}
              >
                <span className="ico" aria-hidden="true">
                  💬
                </span>
                Ask the board
              </button>

              {/* Everything in this group but Export WRITES to the board, so
                  an SVT session gets the group with only the read item in it
                  (2026-12-07). One rule — "a guest team reads the board and
                  edits the pre-design analysis" — rather than a judgement per
                  menu item. */}
              <div className="board-menu-group">Data</div>
              {!svt && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="board-menu-item"
                    onClick={() => {
                      setActionsMenu(false);
                      setSlackOpen(true);
                    }}
                  >
                    <span className="ico" aria-hidden="true">
                      📥
                    </span>
                    Paste from Slack
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="board-menu-item"
                    onClick={() => {
                      setActionsMenu(false);
                      setImportOpen(true);
                    }}
                  >
                    <span className="ico" aria-hidden="true">
                      ☁️
                    </span>
                    Import from Salesforce
                  </button>
                </>
              )}
              {/* Honours the archived filter, so what downloads is what is on
                  screen (Aboud 2026-11-17). */}
              <button
                type="button"
                role="menuitem"
                className="board-menu-item"
                onClick={() => {
                  setActionsMenu(false);
                  setExportOpen(true);
                }}
              >
                <span className="ico" aria-hidden="true">
                  ⬇️
                </span>
                Export board
              </button>

              {/* The whole Automation group is a SOW-team control surface: a
                  bot sweep writes notes across the board, and an automation
                  rule changes how everybody's rows behave. Hidden for SVT. */}
              {!svt && <div className="board-menu-group">Automation</div>}
              {/* No selection needed: an empty projectIds list is SOW Bot's own
                  "every in-scope project that doesn't have a note yet."
                  Hidden while rows are selected — the bulk-selection bar's own
                  "Run SOW Bot" takes over then, so one label never means two
                  scopes at once. Hidden for anyone not signed in (SOW Bot's
                  own ask); the server enforces that too. */}
              {!svt && picked.length === 0 && meUsername.trim() !== '' && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-menu-item"
                  /* The ONLY item that does not close the menu. SOW Bot
                     asked for a visible in-flight state and a 60s cooldown
                     ("each click starts a full Slack sweep"); closing the menu
                     would throw both away and leave a toast as the only
                     feedback. The guard in runSowBotFor still blocks a second
                     run either way — this keeps it VISIBLE, not just safe. */
                  onClick={() => void runSowBotFor([])}
                  disabled={sowBotBusy}
                  aria-busy={sowBotBusy}
                >
                  {/* SOW Bot's own avatar IS its icon (Aboud 2026-12-01) —
                      and it already carries the thinking state, so the icon
                      slot doubles as the in-flight indicator. */}
                  <span className="ico">
                    <SowBotAvatar thinking={sowBotBusy} />
                  </span>
                  {sowBotBusy ? 'Running…' : 'Run SOW Bot'}
                </button>
              )}
              {!svt && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-menu-item"
                  onClick={() => {
                    setActionsMenu(false);
                    setAutoOpen(true);
                  }}
                >
                  <span className="ico" aria-hidden="true">
                    ⚡
                  </span>
                  Automations
                </button>
              )}

              {/* `!svt` for the same reason canDeleteProject excludes an SVT
                  admin: administering the SOW board's columns is not a thing a
                  guest team does, even if someone ticks admin by mistake. */}
              {isAdmin && !svt && (
                <>
                  <div className="board-menu-group">Setup</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="board-menu-item"
                    onClick={() => {
                      setActionsMenu(false);
                      setPermsOpen(true);
                    }}
                  >
                    <span className="ico" aria-hidden="true">
                      🔒
                    </span>
                    Permissions
                  </button>
                </>
              )}
            </div>
          </Popover>
          <Popover
            open={columnsMenu}
            onOpenChange={setColumnsMenu}
            trigger={
              <button type="button" className="btn small secondary">
                Columns ▾
              </button>
            }
          >
            <div className="board-menu">
              {table
                .getAllLeafColumns()
                // `name` and `select` are pinned. The PREDESIGN_ONLY columns
                // stay off the menu because they belong to their own section
                // alone (Aboud 2026-11-05) — offering a toggle the section
                // overrides either way would just be a lying checkbox.
                // `reviewer` LEFT this list on 2026-12-01: it now shows in
                // every section, so it is an ordinary column and must be
                // switchable like the rest.
                .filter(
                  (c) =>
                    c.id !== 'name' &&
                    c.id !== 'select' &&
                    !PREDESIGN_ONLY.includes(c.id) &&
                    // A permissions-hidden column must not be re-enableable.
                    !hiddenCols.has(c.id),
                )
                .map((c) => (
                  <label key={c.id} className="board-menu-item">
                    <input type="checkbox" checked={c.getIsVisible()} onChange={c.getToggleVisibilityHandler()} />
                    {String(c.columnDef.header)}
                    {/* Team-defined columns only: admin-only remove. A removal
                        is a tombstone — the values stay on the rows and the
                        toast offers Undo — but it still hides data from the
                        whole team at once, so it is not offered to everyone
                        the way ADDING a column is. */}
                    {c.id.startsWith('f_') && isAdmin && (
                      <button
                        type="button"
                        className="board-colmenu-rm"
                        aria-label={`Remove the ${String(c.columnDef.header)} column`}
                        title="Remove this column (its values are kept)"
                        onClick={(e) => {
                          e.preventDefault();
                          removeField(c.id);
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </label>
                ))}
              <button
                type="button"
                className="board-menu-item muted"
                onClick={() => {
                  setColumnSizing({});
                  setColumnsMenu(false);
                }}
              >
                Reset column widths
              </button>
            </div>
          </Popover>
          {/* "Add column" (Aboud 2026-12-01) — any signed-in member. Sits
              NEXT TO Columns ▾ rather than inside it: the approved mock put
              the trigger on the table surface, and a creation action buried
              inside a visibility menu is where features go to be undiscovered. */}
          {!svt && meUsername.trim() !== '' && (
            <Popover
              open={addColOpen}
              onOpenChange={setAddColOpen}
              trigger={
                <button
                  type="button"
                  className="btn small secondary"
                  aria-haspopup="dialog"
                  title="Add a column the whole team sees"
                >
                  ＋ Column
                </button>
              }
            >
              <AddColumnPanel existing={teamFields} onAdd={addField} onClose={() => setAddColOpen(false)} />
            </Popover>
          )}
        </div>

        {/* What is actually filtered, one removable chip each (phase 2). Only
            rendered when something IS set, so the quiet state costs no row. */}
        {activeChips.length > 0 && (
          <div className="board-chips" role="status">
            <span className="board-chips-label">Filtered:</span>
            {activeChips.map((c) => (
              <span key={c.key} className="board-chip">
                {c.label}
                <button
                  type="button"
                  aria-label={`Remove filter ${c.label}`}
                  onClick={() => setFilters({ ...filters, ...c.patch })}
                >
                  ✕
                </button>
              </span>
            ))}
            <button
              type="button"
              className="board-chips-clear"
              onClick={() => setFilters({ ...NO_FILTERS, search: filters.search })}
            >
              Clear all
            </button>
          </div>
        )}

        {/* The main table collapses like its sibling sections (Aboud
            2026-11-15: "make it collapse like other groups"). A search forces
            it open without writing the preference — the same contract the
            other sections follow. */}
        <button
          type="button"
          className="board-done-toggle board-active-toggle"
          aria-expanded={activeOpen || searching}
          onClick={() => setActiveOpen((v) => !v)}
        >
          <span className={`board-done-caret ${activeOpen || searching ? 'open' : ''}`}>▸</span>
          Active Projects
          <span className="board-done-count">{active.length}</span>
        </button>

        {(activeOpen || searching) && (
        <>
        <FullTable
          table={table}
          rows={active}
          tableClassName="board-table-main"
          onRowMove={moveActiveRow}
          onColumnMove={moveColumnTo}
          columnFilters={columnFilters}
          onColumnFilterChange={(colId, vals) => setColumnFilters((f) => ({ ...f, [colId]: vals }))}
          filterMenu={filterMenu}
          onFilterMenuChange={setFilterMenu}
          valuePool={valuePool}
          columnCtx={columnCtx}
          body={bodyProps}
          empty={
            <p className="muted board-empty">
              {activeTotal === 0 && completed.length === 0 && outOfScope.length === 0
                ? 'No projects yet — add the first one below.'
                : activeTotal === 0
                  ? 'Nothing in progress — every project is in a section below.'
                  : completed.length + outOfScope.length > 0
                    ? // The real shape of Aboud's #9: every one of Yarob's
                      // projects is Done, so a search for him emptied this
                      // table while 25 matches sat in a collapsed section
                      // below, reading as "nothing appears". The out-of-scope
                      // section can hide a match exactly the same way.
                      `No active projects match — but ${matchesBelow(outOfScope.length, completed.length)}, shown below.`
                    : 'Nothing matches the filters.'}
            </p>
          }
        />

        {!svt && (
        <div className="board-add">
          <span className="board-avatar add">+</span>
          <input
            ref={addRef}
            placeholder="+ Add project"
            aria-label="Add project"
            value={addName}
            onChange={(e) => {
              setAddName(e.target.value);
              setDuplicate(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create(false);
              if (e.key === 'Escape') {
                setAddName('');
                setDuplicate(null);
              }
            }}
          />
          {duplicate && (
            <span className="board-dup-warn">
              Looks like “{duplicate.name}”{dupStatus ? ` · ${dupStatus}` : ''}
              {duplicate.coordinator ? ` · ${duplicate.coordinator}` : ''}
              <button type="button" className="btn small secondary" onClick={openDuplicate}>
                Open it
              </button>
              <button type="button" className="btn small primary" onClick={() => create(true)}>
                Add anyway
              </button>
            </span>
          )}
        </div>
        )}
        </>
        )}
      </div>

      {/* Out of SOW scope sits BETWEEN active and Completed on purpose
          (Aboud 2026-10-19): these projects are not in the pipeline, but they
          are not finished either, and they still have to be findable. */}
      {/* Pre-Design sits directly under the active table (Aboud 2026-11-15):
          the SVT collab taskforce's survey-stage analyses, with their own
          sub-status column, ahead of the Installation Review section. */}
      {/* The one section that is a full table, not a read-mostly list: the
          SVT taskforce works in it all day (Aboud 2026-11-17, "it would be
          like another type of active projects"). Same body props, same shared
          column layout, its own rows and its own sub-status banding. */}
      <SectionCard
        variant="predesign"
        title="Pre-Design"
        emptyText="Nothing here — a project lands here when its status is set to “Pre-Design” (or any status marked “pre-design” in Edit labels)."
        open={predesignOpen || searching}
        onToggle={() => setPredesignOpen((v) => !v)}
        table={predesignTable}
        highlightId={highlightId}
        agingOf={agingFor}
        selectedIds={selected}
        full={{
          onRowMove: movePreDesignRow,
          onColumnMove: moveColumnTo,
          columnFilters,
          onColumnFilterChange: (colId, vals) => setColumnFilters((f) => ({ ...f, [colId]: vals })),
          filterMenu,
          onFilterMenuChange: setFilterMenu,
          valuePool,
          columnCtx,
          body: bodyProps,
        }}
      />

      <SectionCard
        variant="review"
        title="Installation Review"
        emptyText="Nothing here — a project lands here when its status is marked “installation review” in Edit labels (the “Installation Review” status is, by default)."
        open={reviewOpen || searching}
        onToggle={() => setReviewOpen((v) => !v)}
        table={reviewTable}
        highlightId={highlightId}
        agingOf={agingFor}
        selectedIds={selected}
      />

      <SectionCard
        variant="scope"
        title="Out of SOW scope"
        emptyText="Nothing here — a project lands here when its status is marked “out of scope” in Edit labels (Hold, Sonnen and ENPHASE are, by default)."
        // A search forces both sections open for the duration of the search —
        // `searching` made their rows selectable (below) but left them off
        // screen, which is the same "nothing appears" trap as #9. The stored
        // preference is not written to, so it comes back as it was.
        open={scopeOpen || searching}
        onToggle={() => setScopeOpen((v) => !v)}
        table={scopeTable}
        highlightId={highlightId}
        agingOf={agingFor}
        selectedIds={selected}
      />

      <SectionCard
        variant="done"
        title="Completed projects"
        emptyText="Nothing here yet — a project lands here when its status is set to a “done” label."
        open={doneOpen || searching}
        onToggle={() => setDoneOpen((v) => !v)}
        table={doneTable}
        highlightId={highlightId}
        agingOf={agingFor}
        selectedIds={selected}
      />

      {/* No bulk bar for an SVT session — and no row checkboxes either (see
          the `select` column), so the bar cannot be reached rather than being
          reachable and refusing. */}
      {!svt && picked.length > 0 && (
        <div className="board-bulk-bar" role="region" aria-label="Bulk actions">
          <span className="board-bulk-count">
            {picked.length} selected
            {hiddenPicked > 0 && (
              <span className="board-bulk-hidden" title="Selected rows that the current filters hide. Bulk actions still apply to them.">
                {' '}· {hiddenPicked} hidden
              </span>
            )}
          </span>
          <FilterSelect
            label="Set status"
            single
            options={statusOptions.map((l) => ({ id: l.id, name: l.name }))}
            selected={[]}
            onChange={(ids) => {
              const label = labelById(board.labels, ids[0] ?? null);
              if (!label) return;
              // The Slack-requests hard gate holds here too (2026-11-15):
              // rows still owing a request stay put and are named; the rest
              // of the batch proceeds. One modal cannot collect resolutions
              // for many rows honestly, so blocked rows are resolved from
              // their own amber chips first.
              let rows = picked;
              if (isReadyOrDoneLabel(label)) {
                const blocked = rows.filter((p) => (openReqCountById.get(p.id) ?? 0) > 0);
                if (blocked.length) {
                  rows = rows.filter((p) => !(openReqCountById.get(p.id) ?? 0));
                  toast(
                    `${blocked.length} selected project${blocked.length === 1 ? ' still owes' : 's still owe'} open Slack requests (amber chip) — resolve those first.`,
                  );
                  if (!rows.length) return;
                }
              }
              // This used to call bulkApply directly, so moving 20 rows to
              // "Pending Additional Information" slipped the gate entirely and
              // posted nothing. One explanation now covers the whole batch.
              if (labelRequiresNote(label)) {
                const g = statusGate(label);
                setGate({
                  projects: rows,
                  patch: { statusId: label.id },
                  kind: isPendingInfoLabel(label.name) ? 'pending-info' : 'status',
                  describe: label.name,
                  waiting: true,
                  gate: {
                    ...g,
                    prompt: `${rows.length} project${rows.length === 1 ? '' : 's'} moving to “${label.name}”. The same update is posted to every one of them.`,
                    confirmLabel: `Set ${rows.length} and post`,
                  },
                });
                return;
              }
              bulkApply(rows, { statusId: label.id }, label.name);
              clearSelection();
            }}
          />
          <FilterSelect
            label="Set coordinator"
            single
            people
            options={authors.map((a) => ({ id: a, name: a }))}
            selected={[]}
            onChange={(ids) => {
              if (!ids[0]) return;
              bulkApply(picked, { coordinator: ids[0] }, ids[0]);
              clearSelection();
            }}
          />
          <FilterSelect
            label="Set Design/Schedule"
            single
            options={phaseOptions.map((l) => ({ id: l.id, name: l.name }))}
            selected={[]}
            onChange={(ids) => {
              const label = labelById(board.labels, ids[0] ?? null);
              if (!label) return;
              bulkApply(picked, { phaseId: label.id }, label.name);
              clearSelection();
            }}
          />
          <span style={{ flex: 1 }} />
          {meUsername.trim() !== '' && (
            <button
              type="button"
              className="btn small secondary"
              onClick={() => runSowBotFor(picked)}
              disabled={sowBotBusy}
              aria-busy={sowBotBusy}
              title="Ask SOW Bot to write notes now for just these projects"
            >
              <SowBotAvatar thinking={sowBotBusy} />
              {sowBotBusy ? 'Running…' : 'Run SOW Bot'}
            </button>
          )}
          {/* The bulk bar could change three fields but remove nothing, so
              clearing finished work meant deleting it one row at a time
              (Aboud 2026-11-05). Archive is reversible and open to everyone;
              permanent delete is admin-only behind a confirm. */}
          <button
            type="button"
            className="btn small secondary"
            onClick={() => bulkLifecycle(picked, 'archive')}
            title="Hide these from the board — reversible, and Show archived brings them back"
          >
            Archive
          </button>
          {isAdmin && (
            <button
              type="button"
              className="btn small danger"
              onClick={() => setConfirmBulkDelete(true)}
              title="Remove these for the whole team — cannot be undone"
            >
              Delete permanently
            </button>
          )}
          <button type="button" className="btn small secondary" onClick={clearSelection}>
            Clear selection
          </button>
        </div>
      )}

      {confirmBulkDelete && (
        <div className="modal-overlay" onClick={() => setConfirmBulkDelete(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Delete {picked.length} project{picked.length === 1 ? '' : 's'} permanently?</h3>
            <p>
              Removed for the whole team, and this cannot be undone. Archiving is usually enough.
            </p>
            {/* Name them. A bare count is not enough to check against what you
                meant to select, and this is the most destructive action here. */}
            <ul className="board-bulk-names">
              {picked.slice(0, 12).map((p) => (
                <li key={p.id}>{p.name}</li>
              ))}
              {picked.length > 12 && <li className="muted">…and {picked.length - 12} more</li>}
            </ul>
            <div className="modal-actions">
              <button type="button" className="btn secondary" onClick={() => setConfirmBulkDelete(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  bulkLifecycle(picked, 'delete');
                  setConfirmBulkDelete(false);
                }}
              >
                Delete {picked.length} permanently
              </button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <ImportModal
          projects={board.projects}
          labels={board.labels}
          roster={authors}
          onImport={runImport}
          onClose={() => setImportOpen(false)}
        />
      )}

      {autoOpen && (
        <AutomationsModal
          labels={board.labels}
          automations={board.automations}
          roster={authors}
          isAdmin={isAdmin}
          me={me}
          onSave={putRule}
          onDelete={deleteRule}
          onEditLabels={(columnKey) => {
            setAutoOpen(false);
            setEditLabels(columnKey);
          }}
          onClose={() => setAutoOpen(false)}
        />
      )}

      {permsOpen && (
        <PermissionsModal
          perms={board.columnPerms ?? []}
          members={members}
          onSet={setColumnPerm}
          onClose={() => setPermsOpen(false)}
        />
      )}
      {slackOpen && (
        <PasteFromSlackModal
          projects={board.projects}
          requests={board.requests ?? []}
          me={me}
          onPut={putRequests}
          toast={toast}
          onClose={() => setSlackOpen(false)}
        />
      )}
      {reqGate && (
        <RequestsGateModal
          project={reqGate.project}
          open={reqGate.open}
          me={me}
          targetName={reqGate.targetName}
          onCancel={() => setReqGate(null)}
          onConfirm={(resolved) => {
            // Write the resolutions, then re-dispatch the held change through
            // the guard so a needs-a-note gate still gets its say.
            // Rebuilt from the LIVE requests (lib/requests.resolveOpenFromLive):
            // the modal's copies are from when it opened, and a request a
            // teammate deleted, moved or resolved meanwhile must stay so.
            const held = reqGate;
            putRequests(
              resolveOpenFromLive(boardRef.current.requests, held.project.id, resolved.map((r) => r.id), me),
            );
            setReqGate(null);
            const cur = boardRef.current.projects.find((p) => p.id === held.project.id);
            if (cur) {
              if (guardedPatch(cur, held.patch)) {
                toast(`${held.project.name} → ${held.targetName}.`);
              }
            }
          }}
        />
      )}
      {editLabels && (
        <EditLabelsModal
          columnKey={editLabels}
          labels={board.labels}
          projects={board.projects}
          onUpdate={updateLabels}
          onArchive={archiveLabel}
          onClose={() => setEditLabels(null)}
        />
      )}
      {askOpen && (
        <UpdateSearchModal
          projects={board.projects.filter((p) => !p.deletedAt)}
          updates={board.updates ?? []}
          activity={board.activity}
          me={me}
          roster={authors}
          onOpenProject={(p) => {
            setAskOpen(false);
            setUpdatesFor(p);
          }}
          onOpenActivity={(p) => {
            setAskOpen(false);
            setActivityFor(p);
          }}
          onClose={() => setAskOpen(false)}
        />
      )}

      {/* The project panel — a side panel, not a modal (Aboud 2026-11-15,
          "like monday.com"): the board stays live behind it, and clicking
          another row's chip just switches the panel to that project. */}
      {updatesFor && (
        <UpdatesPanel
          project={updatesFor}
          statusName={labelById(board.labels, updatesFor.statusId)?.name ?? ''}
          updates={board.updates ?? []}
          activity={board.activity}
          requests={board.requests ?? []}
          installFeedback={installFeedbackOf(postsByProject.get(updatesFor.id))}
          me={me}
          isAdmin={isAdmin}
          onPut={putUpdateOnBoard}
          onPutRequests={putRequests}
          onPatchProject={(patch) => {
            // Patch the LIVE row, never the panel's snapshot — otherwise a
            // field a teammate changed while the panel was open would be
            // reverted by this write (applyPatch spreads the project it is given).
            const live = boardRef.current.projects.find((p) => p.id === updatesFor.id);
            if (live) applyPatch(live, patch);
          }}
          onClose={() => setUpdatesFor(null)}
        />
      )}

      {gate && (
        <RequireNoteModal
          gate={gate.gate}
          // Bulk gates name the batch in their own prompt, so there is no one
          // project to bold — the modal renders an empty strong and reads fine.
          projectName={gate.projects.length === 1 ? gate.projects[0].name : ''}
          waiting={gate.waiting ? { people: authors } : undefined}
          onConfirm={resolveGate}
          onCancel={() => setGate(null)}
        />
      )}

      {activityFor && (
        <ActivityModal
          project={activityFor}
          activity={board.activity}
          onRevert={revertActivity}
          onClose={() => setActivityFor(null)}
        />
      )}
      {exportOpen && (
        <div className="modal-overlay" onClick={() => setExportOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Export board</h3>
            <p className="muted">
              Every project with its status, coordinator, dates and days-since-update — for assignment and
              stuck-project checks. Deleted rows are never included
              {filters.showArchived ? '; archived rows ARE, because “Show archived” is on' : '; archived rows are not'}.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn secondary" onClick={() => setExportOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  downloadBoardCsv(boardRef.current, {
                    includeArchived: filters.showArchived,
                    installByProject,
                  });
                  setExportOpen(false);
                }}
              >
                Download .csv
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  void downloadBoardXlsx(boardRef.current, {
                    includeArchived: filters.showArchived,
                    installByProject,
                  });
                  setExportOpen(false);
                }}
              >
                Download .xlsx
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="modal-overlay" onClick={() => setConfirmDelete(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Delete permanently?</h3>
            <p>
              <b>{confirmDelete.name}</b> ({initialsOf(confirmDelete.coordinator || '—')}) will be removed for the
              whole team. Archiving is usually enough.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn secondary" onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <button type="button" className="btn danger" onClick={() => deletePermanently(confirmDelete)}>
                Delete permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
