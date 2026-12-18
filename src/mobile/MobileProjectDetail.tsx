// Phone project detail sheet (Phase 1 item 1.3, 2026-12-18).
//
// WHY. The phone table carries seven columns; the web carries those plus
// Reviewer, Install date, every team-defined column, and (in the project
// panel) Requested by + Source link. On a phone none of those could even be
// READ (audit §3.2), so a coordinator in the field could not see who is
// reviewing an install or what the team's own columns say. One sheet per
// project shows them all, editable where the web lets this person edit.
//
// What this file does NOT decide: permissions and writes. Both come from
// MobileBoard — `blockedReason` is the very guard the write funnel runs
// (column permissions keyed on username, the SVT team rule, archived rows),
// and `onEdit` is MobileBoard.guardedPatch, i.e. lib/boardEdit's gate +
// automation path. A second copy of either here is how the two boards
// drifted before Phase 0 item 0.10.
//
// Pre-Design rows (Phase 2.4, 2026-12-18) also carry the pre-design
// analysis — SVT partner (with the one-tap "Pick up"), Pre-Design status and
// Flag reasons — the three columns the web shows only in its Pre-Design
// table. MobileBoard decides whether to offer them (`preDesign` present only
// for a row in that section) and their writes go through ITS applyPatch, the
// web's funnel for these three fields; the guard is still `blockedReason`.
//
// Install date is READ-ONLY, exactly as on the web: it belongs to the linked
// post and "the board controls Compose, never the opposite" (Aboud,
// 2026-10-02).

import { useState } from 'react';
import type { BoardActivity, BoardProject, BoardState } from '../board/types';
import { activityEntry, labelById, labelsFor, labelTextColor, type ProjectPatch } from '../lib/board';
import { FLAG_REASONS, flagReasonLabels } from '../lib/flagReasons';
import { formatValue, isEmptyValue, liveFields, readValue, type BoardField, type FieldValue } from '../lib/boardFields';
import { isColumnHidden } from '../lib/columnPerms';
import { isoToUs } from '../lib/dates';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import BottomSheet from './BottomSheet';

/** The existing single-purpose sheets this one hands off to. */
export type DetailShortcut = 'status' | 'person' | 'date' | 'phase' | 'rating';

interface Props {
  /** Absent while the board is still arriving — the skeleton shows instead. */
  project?: BoardProject;
  board: BoardState;
  /** From the linked post (lib/boardViews.installDateOf) — read-only. */
  installDate: string | null;
  /** The team account roster — the same list the coordinator picker uses. */
  authors: string[];
  me: string;
  meUsername: string;
  isAdmin: boolean;
  /**
   * Why this person may not write `field` on this row, or null. MobileBoard's
   * write guard, asked up front. `patch` carries a value where the rule is by
   * value (`svtPartner`); without it, "may this person change it at all".
   */
  blockedReason: (field: string, patch?: ProjectPatch) => string | null;
  /** Through MobileBoard.guardedPatch — lib/boardEdit's gates and automations. */
  onEdit: (patch: ProjectPatch, activity?: BoardActivity) => void;
  /** A refusal (toast). Raised BEFORE any editor opens (phone convention, Phase 0). */
  onRefuse: (message: string) => void;
  onOpenSheet: (kind: DetailShortcut) => void;
  onOpenActivity: () => void;
  /** Present only when this person may restore an archived row. */
  onRestore?: () => void;
  onClose: () => void;
  loading?: boolean;
  /**
   * The pre-design analysis editors (Phase 2.4). Present only for a row in
   * the Pre-Design section — absent, the three rows are not shown at all.
   */
  preDesign?: {
    /** An SVT session: the partner picker narrows to their own name + Unassigned (the web's PersonCell). */
    svt: boolean;
    /** The web's one-tap "Pick up" applies (SVT, free row, canSetPartner). */
    canPickUp: boolean;
    onPickUp: () => void;
    /** MobileBoard.applyPatch — the web's funnel for these three fields. */
    onEdit: (patch: ProjectPatch) => void;
  };
  /** Open Slack requests on this row — the web's amber chip (Phase 2.2). */
  openRequests?: number;
  /** All live requests on this row, resolved included. */
  totalRequests?: number;
  onOpenRequests?: () => void;
}

/** Only http(s) is ever rendered as a link — a pasted `javascript:` must stay text. */
export function safeHref(raw: string | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!/^https?:\/\//i.test(v)) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

type Editing =
  | { kind: 'reviewer' }
  | { kind: 'partner' }
  | { kind: 'predesignStatus' }
  | { kind: 'flags' }
  | { kind: 'field'; id: string }
  | { kind: 'text'; key: 'requestedBy' | 'sourceUrl' }
  | null;

/** The sheet's skeleton (CLAUDE.md skeleton rule) — same rows, same rhythm. */
export function ProjectDetailSkeleton() {
  return (
    <SkeletonStatus message="Loading project details…">
      <div className="m-detail-skel">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="m-detail-skel-row">
            <Bone style={{ inlineSize: '6.5rem', blockSize: '0.85rem' }} />
            <Bone style={{ inlineSize: i % 2 ? '5rem' : '8rem', blockSize: '0.85rem' }} />
          </div>
        ))}
      </div>
    </SkeletonStatus>
  );
}

export default function MobileProjectDetail(props: Props) {
  const { project, loading } = props;
  if (loading || !project) {
    return (
      <BottomSheet title="Project details" onClose={props.onClose}>
        <ProjectDetailSkeleton />
      </BottomSheet>
    );
  }
  return <DetailBody {...props} project={project} />;
}

function DetailBody({
  project,
  board,
  installDate,
  authors,
  me,
  meUsername,
  isAdmin,
  blockedReason,
  onEdit,
  onRefuse,
  onOpenSheet,
  onOpenActivity,
  onRestore,
  onClose,
  preDesign,
  openRequests = 0,
  totalRequests = 0,
  onOpenRequests,
}: Props & { project: BoardProject }) {
  const [editing, setEditing] = useState<Editing>(null);
  const [draft, setDraft] = useState('');
  const fields = liveFields(board.fields);
  const hidden = (col: string) => isColumnHidden(board.columnPerms, col, meUsername, isAdmin);
  const archived = Boolean(project.archivedAt);

  /** Refuse first, open second — no editor for a change that would be refused. */
  const tryEdit = (field: string, open: () => void) => {
    const why = blockedReason(field);
    if (why) {
      onRefuse(why);
      return;
    }
    open();
  };
  const back = () => {
    setEditing(null);
    setDraft('');
  };

  /** A team column write — with the web's own activity entry ("Label: old → new"). */
  const writeField = (f: BoardField, v: FieldValue | null) => {
    const raw = project[f.id as `f_${string}`];
    const before = formatValue(f, readValue(f, raw));
    const after = formatValue(f, v ?? undefined);
    onEdit(
      { [f.id]: v } as ProjectPatch,
      activityEntry(project.id, me, 'update', { [f.label]: { old: before, new: after } }),
    );
  };

  const roView = (field: string) => (blockedReason(field) ? <span className="m-detail-ro">View only</span> : null);

  // ---- sub-editors ----------------------------------------------------------

  const backBtn = (
    <button type="button" className="m-detail-back" onClick={back}>
      ‹ Back
    </button>
  );

  const personList = (
    current: string,
    onPick: (v: string) => void,
    opts: { assignMe?: boolean; clearLabel: string; roster?: string[] },
  ) => {
    const roster = opts.roster ?? authors;
    return (
    <div className="m-sheet-list">
      {opts.assignMe && (
        <button type="button" className="m-sheet-item strong" onClick={() => onPick(me)}>
          Assign to me
        </button>
      )}
      {/* A person no longer on the roster stays visible and selectable — the
          coordinator picker's rule (Phase 0 item 0.2). */}
      {(current && !roster.includes(current) ? [current, ...roster] : roster).map((a) => (
        <button
          type="button"
          key={a}
          className={`m-sheet-item ${current === a ? 'current' : ''}`}
          onClick={() => onPick(a)}
        >
          <span className="m-avatar tiny">{initials(a)}</span>
          {a}
        </button>
      ))}
      <button type="button" className="m-sheet-item muted" onClick={() => onPick('')}>
        {opts.clearLabel}
      </button>
    </div>
    );
  };

  if (editing?.kind === 'reviewer') {
    return (
      <BottomSheet title="Reviewer" sub={project.name} onClose={onClose}>
        {backBtn}
        {personList(
          project.reviewer ?? '',
          (reviewer) => {
            onEdit({ reviewer });
            back();
          },
          { assignMe: true, clearLabel: 'Unassigned' },
        )}
      </BottomSheet>
    );
  }

  // ---- the pre-design analysis (Phase 2.4) -----------------------------------

  if (editing?.kind === 'partner' && preDesign) {
    const current = (project.svtPartner ?? '').trim();
    return (
      <BottomSheet title="SVT partner" sub={project.name} onClose={onClose}>
        {backBtn}
        {/* The web's PersonCell (BoardTab ~2733): for SVT the menu is their
            OWN name plus Unassigned — the full roster would be a menu where
            every other choice is refused. "Assign to me" only when it is not
            already them, as there. */}
        {personList(
          current,
          (svtPartner) => {
            preDesign.onEdit({ svtPartner });
            back();
          },
          // SVT: the roster IS their own name, so no extra "Assign to
          // me" — it would list them twice.
          { assignMe: !preDesign.svt && current !== me, clearLabel: 'Unassigned', roster: preDesign.svt ? [me] : authors },
        )}
      </BottomSheet>
    );
  }

  if (editing?.kind === 'predesignStatus' && preDesign) {
    const cur = project.preDesignStatusId ?? null;
    return (
      <BottomSheet title="Pre-Design status" sub={project.name} onClose={onClose}>
        {backBtn}
        <div className="m-label-grid" role="listbox" aria-label="Pre-Design status">
          {labelsFor(board.labels, 'predesign').map((l) => (
            <button
              type="button"
              key={l.id}
              role="option"
              aria-selected={cur === l.id}
              className={cur === l.id ? 'selected' : ''}
              style={{ background: l.color, color: labelTextColor(l.color) }}
              onClick={() => {
                // The web's LabelCell: tapping the current label clears it.
                preDesign.onEdit({ preDesignStatusId: cur === l.id ? null : l.id });
                back();
              }}
            >
              {l.name}
            </button>
          ))}
        </div>
      </BottomSheet>
    );
  }

  if (editing?.kind === 'flags' && preDesign) {
    const ids = project.flagReasons ?? [];
    return (
      <BottomSheet title="Flag reasons" sub={project.name} onClose={onClose}>
        {backBtn}
        <div className="m-sheet-list" aria-label="Flag reasons">
          {FLAG_REASONS.map((r) => (
            <label key={r.id} className="m-sheet-item">
              <input
                type="checkbox"
                checked={ids.includes(r.id)}
                // The web's FlagReasonsCell: each tick is its own write,
                // appended, never re-sorted (an id a newer bot wrote rides
                // along untouched). The sheet stays open.
                onChange={(e) =>
                  preDesign.onEdit({ flagReasons: e.target.checked ? [...ids, r.id] : ids.filter((x) => x !== r.id) })
                }
              />
              {r.label}
            </label>
          ))}
          {ids.length > 0 && (
            <button type="button" className="m-sheet-item muted" onClick={() => preDesign.onEdit({ flagReasons: [] })}>
              Clear
            </button>
          )}
          <button type="button" className="m-sheet-primary" onClick={back}>
            Done
          </button>
        </div>
      </BottomSheet>
    );
  }

  if (editing?.kind === 'text') {
    const key = editing.key;
    const label = key === 'requestedBy' ? 'Requested by' : 'Source link';
    return (
      <BottomSheet title={label} sub={project.name} onClose={onClose}>
        {backBtn}
        <div className="m-upd-composer">
          <input
            type="text"
            aria-label={label}
            value={draft}
            autoFocus
            placeholder={key === 'sourceUrl' ? 'Slack or Salesforce link…' : '—'}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            type="button"
            className="m-sheet-primary"
            onClick={() => {
              // The web panel's commit, verbatim: trimmed, '' → absent.
              const v = draft.trim();
              if (v !== (project[key] ?? '')) onEdit({ [key]: v || undefined });
              back();
            }}
          >
            Save
          </button>
        </div>
      </BottomSheet>
    );
  }

  // A column removed by a teammate while its editor was open falls back to
  // the overview (no setState during render).
  const f = editing?.kind === 'field' ? fields.find((x) => x.id === editing.id) : undefined;
  if (f) {
    const value = readValue(f, project[f.id as `f_${string}`]);
    const done = (v: FieldValue | null) => {
      writeField(f, v);
      back();
    };
    let body: React.ReactNode;
    if (f.type === 'select') {
      const cur = typeof value === 'string' ? value : '';
      body = (
        <div className="m-sheet-list" role="listbox" aria-label={f.label}>
          {(f.options ?? []).map((o) => (
            <button
              type="button"
              key={o.id}
              role="option"
              aria-selected={o.id === cur}
              className={`m-sheet-item ${o.id === cur ? 'current' : ''}`}
              onClick={() => done(o.id === cur ? null : o.id)}
            >
              <span className={`fieldcell-tag tone-${o.tone}`}>{o.label}</span>
            </button>
          ))}
          <button type="button" className="m-sheet-item muted" onClick={() => done(null)}>
            Clear
          </button>
        </div>
      );
    } else if (f.type === 'multiSelect') {
      const ids = Array.isArray(value) ? value : [];
      body = (
        <div className="m-sheet-list" aria-label={f.label}>
          {(f.options ?? []).map((o) => (
            <label key={o.id} className="m-sheet-item">
              <input
                type="checkbox"
                checked={ids.includes(o.id)}
                // Each tick is its own write, as on the web — the sheet stays.
                onChange={(e) => writeField(f, e.target.checked ? [...ids, o.id] : ids.filter((x) => x !== o.id))}
              />
              <span className={`fieldcell-tag tone-${o.tone}`}>{o.label}</span>
            </label>
          ))}
          <button type="button" className="m-sheet-primary" onClick={back}>
            Done
          </button>
        </div>
      );
    } else if (f.type === 'people') {
      body = personList(typeof value === 'string' ? value : '', (v) => done(v || null), { clearLabel: 'Clear' });
    } else if (f.type === 'date') {
      const iso = typeof value === 'string' ? value : '';
      body = (
        <>
          <input
            type="date"
            className="m-sheet-date"
            aria-label={f.label}
            value={iso}
            onChange={(e) => {
              writeField(f, e.target.value || null);
              if (e.target.value) back();
            }}
          />
          <div className="m-sheet-btn-row">
            <button
              type="button"
              onClick={() => {
                const d = new Date();
                done(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
              }}
            >
              Today
            </button>
            <button type="button" onClick={() => done(null)}>
              Clear
            </button>
          </div>
        </>
      );
    } else {
      // text / longText / number — the web cell's commit rules.
      const t = draft.trim();
      const n = Number(t.replace(/,/g, ''));
      const badNumber = f.type === 'number' && t !== '' && !Number.isFinite(n);
      body = (
        <div className="m-upd-composer">
          {f.type === 'longText' ? (
            <textarea aria-label={f.label} rows={4} value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} />
          ) : (
            <input
              type="text"
              aria-label={f.label}
              value={draft}
              autoFocus
              inputMode={f.type === 'number' ? 'decimal' : undefined}
              onChange={(e) => setDraft(e.target.value)}
            />
          )}
          {badNumber && <p className="m-sheet-hint">That is not a number.</p>}
          <button
            type="button"
            className="m-sheet-primary"
            disabled={badNumber}
            onClick={() => done(t === '' ? null : f.type === 'number' ? n : t)}
          >
            Save
          </button>
        </div>
      );
    }
    return (
      <BottomSheet title={f.label} sub={project.name} onClose={onClose}>
        {backBtn}
        {body}
      </BottomSheet>
    );
  }

  // ---- the overview ---------------------------------------------------------

  const st = labelById(board.labels, project.statusId);
  const ph = labelById(board.labels, project.phaseId);
  const shortcut = (kind: DetailShortcut, field: string) => () => tryEdit(field, () => onOpenSheet(kind));

  const fieldValue = (f: BoardField) => {
    const v = readValue(f, project[f.id as `f_${string}`]);
    if (isEmptyValue(v)) return <span className="m-cell-muted">—</span>;
    if (f.type === 'select') {
      const o = (f.options ?? []).find((x) => x.id === v);
      return <span className={`fieldcell-tag tone-${o?.tone ?? 'grey'}`}>{formatValue(f, v)}</span>;
    }
    if (f.type === 'multiSelect') {
      const ids = Array.isArray(v) ? v : [];
      return (
        <span className="m-detail-tags">
          {ids.map((id) => {
            const o = (f.options ?? []).find((x) => x.id === id);
            return (
              <span key={id} className={`fieldcell-tag tone-${o?.tone ?? 'grey'}`}>
                {o?.label ?? id}
              </span>
            );
          })}
        </span>
      );
    }
    if (f.type === 'date' && typeof v === 'string') return isoToUs(v);
    return formatValue(f, v);
  };

  const src = (project.sourceUrl ?? '').trim();
  const href = safeHref(src);

  return (
    <BottomSheet title="Project details" sub={project.name} onClose={onClose}>
      {archived && (
        <div className="m-detail-archived" role="note">
          <span>Archived — read-only.</span>
          {onRestore && (
            <button type="button" className="m-detail-restore" onClick={onRestore}>
              Restore
            </button>
          )}
        </div>
      )}
      <div className="m-detail-list">
        {!hidden('status') && (
          <button type="button" className="m-detail-row" onClick={shortcut('status', 'statusId')}>
            <span className="m-detail-label">Status</span>
            <span className="m-detail-value">
              {st ? (
                <span className="m-detail-pill" style={{ background: st.color, color: labelTextColor(st.color) }}>
                  {st.name}
                </span>
              ) : (
                '—'
              )}
            </span>
            {roView('statusId')}
          </button>
        )}
        {!hidden('coordinator') && (
          <button type="button" className="m-detail-row" onClick={shortcut('person', 'coordinator')}>
            <span className="m-detail-label">SOW coordinator</span>
            <span className="m-detail-value">{project.coordinator || <span className="m-cell-muted">Unassigned</span>}</span>
            {roView('coordinator')}
          </button>
        )}
        {preDesign && !hidden('svtPartner') && (
          preDesign.canPickUp ? (
            // The web's ONE-tap "Pick up" on a free row (BoardTab ~2716).
            <div className="m-detail-row" data-testid="detail-partner">
              <span className="m-detail-label">SVT partner</span>
              <span className="m-detail-value">
                <span className="m-cell-muted">Unassigned</span>
              </span>
              <button
                type="button"
                className="m-pickup"
                title="Pair yourself with this project"
                onClick={preDesign.onPickUp}
              >
                Pick up
              </button>
            </div>
          ) : (
            <button type="button" className="m-detail-row" onClick={() => tryEdit('svtPartner', () => setEditing({ kind: 'partner' }))}>
              <span className="m-detail-label">SVT partner</span>
              <span className="m-detail-value">{project.svtPartner?.trim() || <span className="m-cell-muted">Unassigned</span>}</span>
              {roView('svtPartner')}
            </button>
          )
        )}
        {preDesign && !hidden('predesignStatus') && (() => {
          const pd = labelById(board.labels, project.preDesignStatusId ?? null);
          return (
            <button
              type="button"
              className="m-detail-row"
              onClick={() => tryEdit('preDesignStatusId', () => setEditing({ kind: 'predesignStatus' }))}
            >
              <span className="m-detail-label">Pre-Design status</span>
              <span className="m-detail-value">
                {pd ? (
                  <span className="m-detail-pill" style={{ background: pd.color, color: labelTextColor(pd.color) }}>
                    {pd.name}
                  </span>
                ) : (
                  '—'
                )}
              </span>
              {roView('preDesignStatusId')}
            </button>
          );
        })()}
        {preDesign && !hidden('flagReasons') && (
          <button type="button" className="m-detail-row" onClick={() => tryEdit('flagReasons', () => setEditing({ kind: 'flags' }))}>
            <span className="m-detail-label">Flag reasons</span>
            <span className="m-detail-value">{flagReasonLabels(project.flagReasons).join(', ') || '—'}</span>
            {roView('flagReasons')}
          </button>
        )}
        {!hidden('reviewer') && (
          <button type="button" className="m-detail-row" onClick={() => tryEdit('reviewer', () => setEditing({ kind: 'reviewer' }))}>
            <span className="m-detail-label">Reviewer</span>
            <span className="m-detail-value">{project.reviewer || <span className="m-cell-muted">Unassigned</span>}</span>
            {roView('reviewer')}
          </button>
        )}
        {!hidden('designedDate') && (
          <button type="button" className="m-detail-row" onClick={shortcut('date', 'designedDate')}>
            <span className="m-detail-label">Designed date</span>
            <span className="m-detail-value">{project.designedDate ? isoToUs(project.designedDate) : '—'}</span>
            {roView('designedDate')}
          </button>
        )}
        {/* Read-only on every surface: it is the linked post's date. */}
        <div className="m-detail-row" data-testid="detail-install">
          <span className="m-detail-label">Install date</span>
          <span className="m-detail-value">{installDate ? isoToUs(installDate) : '—'}</span>
          <span className="m-detail-ro">From the post</span>
        </div>
        {!hidden('phase') && (
          <button type="button" className="m-detail-row" onClick={shortcut('phase', 'phaseId')}>
            <span className="m-detail-label">Design/Schedule</span>
            <span className="m-detail-value">
              {ph ? (
                <span className="m-detail-pill" style={{ background: ph.color, color: labelTextColor(ph.color) }}>
                  {ph.name}
                </span>
              ) : (
                '—'
              )}
            </span>
            {roView('phaseId')}
          </button>
        )}
        {!hidden('rating') && (
          <button type="button" className="m-detail-row" onClick={shortcut('rating', 'rating')}>
            <span className="m-detail-label">Rating</span>
            <span className="m-detail-value">{project.rating ? `${'★'.repeat(project.rating)} (${project.rating})` : '—'}</span>
            {roView('rating')}
          </button>
        )}

        {/* Every team-defined column, in the board's order — the definitions
            are the team's, so a phone shows what the web shows by default. */}
        {fields.map((f) =>
          f.type === 'checkbox' ? (
            <button
              type="button"
              key={f.id}
              className="m-detail-row"
              aria-pressed={readValue(f, project[f.id as `f_${string}`]) === true}
              onClick={() => tryEdit(f.id, () => writeField(f, !(readValue(f, project[f.id as `f_${string}`]) === true)))}
            >
              <span className="m-detail-label">{f.label}</span>
              <span className="m-detail-value">{readValue(f, project[f.id as `f_${string}`]) === true ? '☑ Yes' : '☐ No'}</span>
              {roView(f.id)}
            </button>
          ) : (
            <button
              type="button"
              key={f.id}
              className="m-detail-row"
              onClick={() =>
                tryEdit(f.id, () => {
                  const v = readValue(f, project[f.id as `f_${string}`]);
                  // The raw value, never the formatted one — "8.2 kW" must not
                  // re-parse the unit into the number (the web cell's rule).
                  setDraft(v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v));
                  setEditing({ kind: 'field', id: f.id });
                })
              }
            >
              <span className="m-detail-label">{f.label}</span>
              <span className="m-detail-value">{fieldValue(f)}</span>
              {roView(f.id)}
            </button>
          ),
        )}

        <button
          type="button"
          className="m-detail-row"
          onClick={() =>
            tryEdit('requestedBy', () => {
              setDraft(project.requestedBy ?? '');
              setEditing({ kind: 'text', key: 'requestedBy' });
            })
          }
        >
          <span className="m-detail-label">Requested by</span>
          <span className="m-detail-value">{project.requestedBy || '—'}</span>
          {roView('requestedBy')}
        </button>
        {/* Not one button: a link cannot sit inside a button. */}
        <div className="m-detail-row" data-testid="detail-source">
          <span className="m-detail-label">Source link</span>
          <span className="m-detail-value m-detail-src">
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {src} ↗
              </a>
            ) : (
              src || '—'
            )}
          </span>
          <button
            type="button"
            className="m-detail-edit"
            aria-label="Edit source link"
            onClick={() =>
              tryEdit('sourceUrl', () => {
                setDraft(project.sourceUrl ?? '');
                setEditing({ kind: 'text', key: 'sourceUrl' });
              })
            }
          >
            {blockedReason('sourceUrl') ? 'View only' : 'Edit'}
          </button>
        </div>

        {/* The web's amber chip / panel block (Phase 2.2): the designers'
            Slack requests, read + resolve in their own sheet. */}
        {onOpenRequests && (
          <button type="button" className="m-detail-row" onClick={onOpenRequests}>
            <span className="m-detail-label">Slack requests</span>
            <span className="m-detail-value">
              {openRequests > 0 ? (
                <span className="m-req-dot">● {openRequests} open</span>
              ) : (
                <span className="m-cell-muted">{totalRequests === 0 ? 'none' : `${totalRequests} resolved`}</span>
              )}
            </span>
          </button>
        )}

        <button type="button" className="m-detail-row" onClick={onOpenActivity}>
          <span className="m-detail-label">Activity log</span>
          <span className="m-detail-value">›</span>
        </button>
      </div>
    </BottomSheet>
  );
}
