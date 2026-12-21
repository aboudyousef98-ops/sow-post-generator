// Board cell editors — one component per column type (spec §6.2). Each editor
// commits a single-field patch via onPatch; the optimistic write and the
// activity entry happen in BoardTab, so these stay dumb.

import { useEffect, useRef, useState } from 'react';
import { isoToUs, relativeTime, todayIso } from '../lib/dates';
import { labelTextColor, labelsFor } from '../lib/board';
import { FLAG_REASONS, flagReasonLabels } from '../lib/flagReasons';
import type { BoardLabel, BoardProject, LabelColumnKey } from './types';
import { initialsOf } from './initials';
import PersonPicker, { personPickerFocus } from './PersonPicker';
import Popover from './Popover';
import FloodWave from './FloodWave';
import { projectIsFloodZoneAE } from '../lib/floodZoneAE';

// `canEdit` (2026-12-08, the SVT collab) — every editor below takes it, and
// every one DEFAULTS TO TRUE, so nothing about the board changes for the
// people who already had it. False renders the same cell as a plain element
// instead of a control: same text, same width, no affordance.
//
// It carries the TEAM rule (lib/teamPerms) only, deliberately NOT the
// per-column permissions. columnPerms has always let a restricted cell stay
// clickable and refused the WRITE with a toast naming the column, and quietly
// changing that would re-answer a question Aboud already answered. Both are
// client-side scoping for an honest team either way — the same trust model as
// columnPerms itself, and neither is security.

// Lives in ./initials so PersonPicker and the phone list can share it without
// importing this whole file; re-exported for the existing importers.
export { initialsOf };

// ---- Project name: click → inline input ------------------------------------

export function NameCell({
  project,
  onRename,
  canEdit = true,
}: {
  project: BoardProject;
  onRename: (name: string) => void;
  canEdit?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.name);
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus only. The text is seeded once, by the click that starts the edit
  // (below) — NOT whenever `project.name` changes: this cell now lives through
  // board refreshes (popup fix, 2026-12-19), and a teammate renaming the same
  // project mid-typing must not replace what is being typed.
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (next && next !== project.name) onRename(next);
  };

  // Flood zone AE: 🌊 after the name, display only — the edit input below is
  // seeded from project.name alone, so a save can never write the emoji.
  const ae = projectIsFloodZoneAE(project);
  const nameClass = ae ? 'board-name board-name-ae' : 'board-name';
  const nameContent = ae ? (
    <>
      <span className="board-name-text">{project.name}</span>
      <FloodWave project={project} />
    </>
  ) : (
    project.name
  );

  if (!canEdit) {
    return (
      <span className={nameClass} title={project.name}>
        {nameContent}
      </span>
    );
  }
  if (editing) {
    return (
      <input
        ref={inputRef}
        className="board-name-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setEditing(false);
        }}
        aria-label="Project name"
      />
    );
  }
  return (
    <button
      type="button"
      className={nameClass}
      onClick={() => {
        setValue(project.name);
        setEditing(true);
      }}
      title={project.name}
    >
      {nameContent}
    </button>
  );
}

// ---- Status / Design-Schedule: full-color block + label grid ----------------

export function LabelCell({
  labels,
  columnKey,
  valueId,
  onPick,
  onEditLabels,
  canEdit = true,
}: {
  labels: BoardLabel[];
  columnKey: LabelColumnKey;
  valueId: string | null;
  onPick: (id: string | null) => void;
  /**
   * Absent = no "✎ Edit labels" footer. The label SET belongs to the whole
   * team, so somebody who may pick a value is not automatically somebody who
   * may rename the choices (2026-12-08: an SVT guest sets their own Pre-Design
   * sub-status, and does not get the team's label editor with it).
   */
  onEditLabels?: () => void;
  canEdit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Cells live through refreshes now (popup fix, 2026-12-19): a popup left
  // open when edit rights went away must not reappear by itself when they
  // come back.
  if (!canEdit && open) setOpen(false);
  const current = valueId ? labels.find((l) => l.id === valueId) : undefined;
  const options = labelsFor(labels, columnKey);

  if (!canEdit) {
    return current ? (
      <span className="board-label-cell" style={{ background: current.color, color: labelTextColor(current.color) }}>
        {current.name}
      </span>
    ) : (
      <span className="board-label-cell empty">—</span>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        current ? (
          <button
            type="button"
            className="board-label-cell"
            style={{ background: current.color, color: labelTextColor(current.color) }}
          >
            {current.name}
          </button>
        ) : (
          <button type="button" className="board-label-cell empty">
            —
          </button>
        )
      }
    >
      <div className="board-label-grid" role="listbox" aria-label={columnKey}>
        {options.map((l) => (
          <button
            key={l.id}
            type="button"
            role="option"
            aria-selected={l.id === valueId}
            className="board-label-option"
            style={{ background: l.color, color: labelTextColor(l.color) }}
            onClick={() => {
              setOpen(false);
              // monday behaviour: clicking the current label clears it.
              onPick(l.id === valueId ? null : l.id);
            }}
          >
            {l.name}
          </button>
        ))}
      </div>
      {onEditLabels && (
        <button
          type="button"
          className="board-popover-footer"
          onClick={() => {
            setOpen(false);
            onEditLabels();
          }}
        >
          ✎ Edit labels
        </button>
      )}
    </Popover>
  );
}

// ---- SOW coordinator: person picker -----------------------------------------

export function PersonCell({
  value,
  authors,
  me,
  onPick,
  label = 'SOW coordinator',
  canEdit = true,
}: {
  value: string;
  authors: string[];
  me: string;
  onPick: (name: string) => void;
  /** Accessible name for the listbox — three person columns must not collide. */
  label?: string;
  canEdit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Cells live through refreshes now (popup fix, 2026-12-19): a popup left
  // open when edit rights went away must not reappear by itself when they
  // come back.
  if (!canEdit && open) setOpen(false);
  // A coordinator removed from the roster must stay visible on the row.
  const options = value && !authors.includes(value) ? [value, ...authors] : authors;
  if (!canEdit) {
    return (
      <span className={value ? 'board-person' : 'board-person empty'} title={value || undefined}>
        {value ? (
          <>
            <span className="board-avatar">{initialsOf(value)}</span>
            <span className="board-person-name">{value}</span>
          </>
        ) : (
          '—'
        )}
      </span>
    );
  }
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      matchWidth
      initialFocus={personPickerFocus()}
      trigger={
        <button type="button" className={value ? 'board-person' : 'board-person empty'}>
          {value ? (
            <>
              <span className="board-avatar">{initialsOf(value)}</span>
              <span className="board-person-name">{value}</span>
            </>
          ) : (
            '—'
          )}
        </button>
      }
    >
      {/* Search on top (2026-12-19); "Assign to me" and "Unassigned" are
          outside the filter, so they stay reachable whatever is typed. */}
      <PersonPicker
        label={label}
        people={options}
        current={value}
        onPick={(a) => { setOpen(false); onPick(a); }}
        before={
          me && value !== me ? (
            <button type="button" className="board-menu-item strong" onClick={() => { setOpen(false); onPick(me); }}>
              Assign to me
            </button>
          ) : undefined
        }
        after={
          <button type="button" className="board-menu-item muted" onClick={() => { setOpen(false); onPick(''); }}>
            Unassigned
          </button>
        }
      />
    </Popover>
  );
}

// ---- Designed date: native date input in a popover --------------------------

export function DateCell({
  value,
  onPick,
  canEdit = true,
}: {
  value: string | null;
  onPick: (iso: string | null) => void;
  canEdit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Cells live through refreshes now (popup fix, 2026-12-19): a popup left
  // open when edit rights went away must not reappear by itself when they
  // come back.
  if (!canEdit && open) setOpen(false);
  if (!canEdit) {
    return <span className={value ? 'board-date' : 'board-date empty'}>{value ? isoToUs(value) : '—'}</span>;
  }
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" className={value ? 'board-date' : 'board-date empty'}>
          {value ? isoToUs(value) : '—'}
        </button>
      }
    >
      <div className="board-date-pop">
        <input
          type="date"
          aria-label="Designed date"
          value={value ?? ''}
          autoFocus
          onChange={(e) => {
            // The native input yields 'YYYY-MM-DD' as a string — never a Date
            // object, so no UTC shift is possible here (T8).
            onPick(e.target.value || null);
            if (e.target.value) setOpen(false);
          }}
        />
        <div className="board-date-actions">
          <button type="button" className="btn small secondary" onClick={() => { onPick(todayIso()); setOpen(false); }}>
            Today
          </button>
          <button type="button" className="btn small secondary" onClick={() => { onPick(null); setOpen(false); }}>
            Clear
          </button>
        </div>
      </div>
    </Popover>
  );
}

// ---- Rating: 1–5 stars -------------------------------------------------------

type Rating = 1 | 2 | 3 | 4 | 5;

export function RatingCell({
  value,
  onPick,
  canEdit = true,
}: {
  value: Rating | null;
  onPick: (rating: Rating | null) => void;
  canEdit?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? value ?? 0;
  if (!canEdit) {
    // Spans, not disabled buttons: the stars are the VALUE here, and five
    // disabled buttons in a row read as a control that is broken rather than
    // one that is not yours.
    return (
      <div className="board-rating" role="img" aria-label={`Rating ${value ?? 0} of 5`}>
        {([1, 2, 3, 4, 5] as const).map((n) => (
          <span key={n} className={`board-star ${n <= shown ? 'on' : ''}`} aria-hidden="true">
            ★
          </span>
        ))}
      </div>
    );
  }
  return (
    <div
      className="board-rating"
      role="slider"
      aria-label="Rating"
      aria-valuemin={0}
      aria-valuemax={5}
      aria-valuenow={value ?? 0}
      tabIndex={0}
      onMouseLeave={() => setHover(null)}
      onKeyDown={(e) => {
        if (e.key === '0') onPick(null);
        if (/^[1-5]$/.test(e.key)) onPick(Number(e.key) as Rating);
      }}
    >
      {([1, 2, 3, 4, 5] as const).map((n) => (
        <button
          key={n}
          type="button"
          tabIndex={-1}
          className={`board-star ${n <= shown ? 'on' : ''}`}
          aria-label={`${n} star${n === 1 ? '' : 's'}`}
          onMouseEnter={() => setHover(n)}
          onClick={() => onPick(n === value ? null : n)}
        >
          ★
        </button>
      ))}
    </div>
  );
}

// ---- Flag reasons: why this project is in Pre-Design ------------------------

/**
 * Why a project was flagged for pre-design analysis (Aboud 2026-12-07) — a
 * compact multi-select over the closed FLAG_REASONS list.
 *
 * Built on FieldCell's `multiSelect` recipe, not a new one: the same
 * `fieldcell-pick` trigger, the same `board-menu` popover, the same
 * `fieldcell-check` rows. The cell TEXT differs — comma'd words rather than
 * tag chips, since three chips in a 220px column wrap the row and the point of
 * this cell is to be readable down the table at a glance.
 *
 * ⚠ `open` is OWNED BY THE BOARD, not by this component (2026-12-07). It was
 * hoisted because, at the time, every board write rebuilt the column defs and
 * remounted each cell, so component state could not survive a tick. Since the
 * popup fix (2026-12-19) cells are updated in place and local state WOULD
 * survive; the hoisted flag is kept because it works and is tested, with one
 * addition below: the cell hands the flag back when it leaves the table, so a
 * row that later returns to Pre-Design does not come back with its popup open.
 *
 * Writes the FLAG_REASONS **ids**; display order is `flagReasonLabels`', so
 * two rows with the same reasons always read identically whatever order they
 * were ticked in, and an id this build does not know is shown, not dropped.
 */
export function FlagReasonsCell({
  value,
  onPick,
  open,
  onOpenChange,
  canEdit = true,
}: {
  value: string[] | undefined;
  onPick: (ids: string[]) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEdit?: boolean;
}) {
  const ids = value ?? [];
  const text = flagReasonLabels(ids).join(', ');

  // The row left the table (moved out of Pre-Design, deleted, filtered away)
  // with the popup open: close it for the board, which outlives this cell.
  const live = useRef({ open, onOpenChange });
  live.current = { open, onOpenChange };
  useEffect(
    () => () => {
      if (live.current.open) live.current.onOpenChange(false);
    },
    [],
  );

  if (!canEdit) {
    return (
      <span className="fieldcell-ro" title={text || undefined}>
        {text || '—'}
      </span>
    );
  }
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <button
          type="button"
          className={`fieldcell-pick ${ids.length ? '' : 'empty'}`}
          // The cell can hold six reasons and show two — the title is the
          // whole truth without widening the column for the worst case.
          title={text || 'Why is this project in Pre-Design?'}
        >
          {text || '—'}
        </button>
      }
    >
      <div className="board-menu" aria-label="Flag reasons">
        {FLAG_REASONS.map((r) => (
          <label key={r.id} className="fieldcell-check">
            <input
              type="checkbox"
              checked={ids.includes(r.id)}
              // Appended, never re-sorted: an id this build has never seen
              // (a newer bot's) rides along untouched, and the DISPLAY order
              // is flagReasonLabels' job, not the stored order's.
              onChange={(e) => onPick(e.target.checked ? [...ids, r.id] : ids.filter((x) => x !== r.id))}
            />
            {r.label}
          </label>
        ))}
        {ids.length > 0 && (
          <button type="button" className="board-menu-item muted" onClick={() => onPick([])}>
            Clear
          </button>
        )}
      </div>
    </Popover>
  );
}

// ---- Last update (hidden by default) ----------------------------------------

/**
 * "Last update" — WHO and WHEN, and clicking it opens the full activity log
 * for that row (Aboud 2026-10-17: "do u see the 'Last update' column, use this
 * one for the activity log, when we click on it a new small window pop-up and
 * show us everything").
 *
 * This column already answers "when did this last move?", so it is the natural
 * place to ask "what moved?" — the log used to be buried in the ⋯ menu, where
 * nobody found it.
 */
export function UpdatedCell({ project, onActivity }: { project: BoardProject; onActivity?: () => void }) {
  const when = relativeTime(project.updatedAt);
  const label = `${project.updatedBy ? `${project.updatedBy} · ` : ''}${when}`;
  const stamp = new Date(project.updatedAt).toLocaleString();

  if (!onActivity) {
    return (
      <span className="cell-meta nowrap" title={stamp}>
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="cell-meta nowrap board-updated-cell"
      // Named for what it DOES, not for what it reads — otherwise its
      // accessible name is just the person, colliding with the coordinator
      // cell in the same row.
      aria-label={`Activity log for ${project.name}`}
      title={`${stamp} — click for the full activity log`}
      onClick={onActivity}
    >
      {label}
    </button>
  );
}
