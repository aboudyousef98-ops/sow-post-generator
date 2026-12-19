// One cell editor per team-defined column type (Aboud 2026-12-01). Deliberately
// the SAME interaction language as the built-in cells: Popover-anchored pickers
// for choices and dates (DateCell's pattern), click-to-edit inputs for free
// text and numbers, a plain checkbox for checkbox. Every editor commits
// through one onPatch, which feeds the board's existing applyPatch — so team
// columns get LWW merge, activity, and undo-by-overwrite exactly like
// built-ins, with no second write path.

import { useState } from 'react';
import { formatValue, readValue, type BoardField, type FieldValue } from '../lib/boardFields';
import PersonPicker, { personPickerFocus } from './PersonPicker';
import Popover from './Popover';

interface Props {
  field: BoardField;
  raw: unknown;
  canEdit: boolean;
  onPatch: (value: FieldValue | null) => void;
  /** Roster display names, for the `people` type — the app's one identity list. */
  authors: string[];
}

export default function FieldCell({ field, raw, canEdit, onPatch, authors }: Props) {
  const value = readValue(field, raw);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const text = formatValue(field, value);

  // Cells live through refreshes now (popup fix, 2026-12-19): a popup left
  // open when edit rights went away must not reappear by itself.
  if (!canEdit && open) setOpen(false);

  if (!canEdit) {
    // Read-only (column permissions): plain text, full value on hover.
    return (
      <span className="fieldcell-ro" title={text || undefined}>
        {text || '—'}
      </span>
    );
  }

  // ---- checkbox: no popover, no edit mode — the control IS the value -------
  if (field.type === 'checkbox') {
    return (
      <input
        type="checkbox"
        aria-label={field.label}
        checked={value === true}
        onChange={(e) => onPatch(e.target.checked)}
      />
    );
  }

  // ---- date: the exact DateCell pattern ------------------------------------
  if (field.type === 'date') {
    const iso = typeof value === 'string' ? value : '';
    return (
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button type="button" className={iso ? 'board-date' : 'board-date empty'}>
            {iso || '—'}
          </button>
        }
      >
        <div className="board-date-pop">
          <input
            type="date"
            aria-label={field.label}
            value={iso}
            autoFocus
            onChange={(e) => {
              onPatch(e.target.value || null);
              if (e.target.value) setOpen(false);
            }}
          />
          <div className="board-date-actions">
            <button
              type="button"
              className="btn small secondary"
              onClick={() => {
                onPatch(null);
                setOpen(false);
              }}
            >
              Clear
            </button>
          </div>
        </div>
      </Popover>
    );
  }

  // ---- select / people: pick ONE from a list --------------------------------
  if (field.type === 'select' || field.type === 'people') {
    const choices =
      field.type === 'select'
        ? (field.options ?? []).map((o) => ({ id: o.id, label: o.label, tone: o.tone }))
        : authors.map((a) => ({ id: a, label: a, tone: undefined as string | undefined }));
    const current = typeof value === 'string' ? value : '';
    const shown = field.type === 'select' ? text : current;
    return (
      <Popover
        open={open}
        onOpenChange={setOpen}
        initialFocus={field.type === 'people' ? personPickerFocus() : undefined}
        trigger={
          <button type="button" className={`fieldcell-pick ${current ? '' : 'empty'}`}>
            {current ? (
              field.type === 'select' ? (
                <span className={`fieldcell-tag tone-${(field.options ?? []).find((o) => o.id === current)?.tone ?? 'grey'}`}>
                  {shown}
                </span>
              ) : (
                shown
              )
            ) : (
              '—'
            )}
          </button>
        }
      >
        {field.type === 'people' ? (
          // A team-added Person column is an assignee picker like the built-in
          // ones: same list, same search on top (Aboud 2026-12-19, "add this
          // for any assignee column that we add"). Someone no longer on the
          // roster stays listed while they are the value, as in PersonCell.
          <PersonPicker
            label={field.label}
            people={current && !authors.includes(current) ? [current, ...authors] : authors}
            current={current}
            onPick={(a, how) => {
              // CLICKING the current person clears — this cell's existing
              // rule. Enter in the search box only ever assigns: "omar",
              // Enter on a cell that already says Omar is a confirm, and must
              // not erase him.
              onPatch(how === 'click' && a === current ? null : a);
              setOpen(false);
            }}
            after={
              current ? (
                <button
                  type="button"
                  className="board-menu-item muted"
                  onClick={() => {
                    onPatch(null);
                    setOpen(false);
                  }}
                >
                  Clear
                </button>
              ) : undefined
            }
          />
        ) : (
        <div className="board-menu" role="listbox" aria-label={field.label}>
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={c.id === current}
              className={`board-menu-item ${c.id === current ? 'active' : ''}`}
              onClick={() => {
                onPatch(c.id === current ? null : c.id);
                setOpen(false);
              }}
            >
              {c.tone ? <span className={`fieldcell-tag tone-${c.tone}`}>{c.label}</span> : c.label}
            </button>
          ))}
          {current && (
            <button
              type="button"
              className="board-menu-item muted"
              onClick={() => {
                onPatch(null);
                setOpen(false);
              }}
            >
              Clear
            </button>
          )}
        </div>
        )}
      </Popover>
    );
  }

  // ---- multiSelect: toggle MANY — the popover stays open on each tick -------
  if (field.type === 'multiSelect') {
    const ids = Array.isArray(value) ? value : [];
    return (
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button type="button" className={`fieldcell-pick ${ids.length ? '' : 'empty'}`}>
            {ids.length ? (
              (field.options ?? [])
                .filter((o) => ids.includes(o.id))
                .map((o) => (
                  <span key={o.id} className={`fieldcell-tag tone-${o.tone}`}>
                    {o.label}
                  </span>
                ))
            ) : (
              '—'
            )}
          </button>
        }
      >
        <div className="board-menu" aria-label={field.label}>
          {(field.options ?? []).map((o) => (
            <label key={o.id} className="fieldcell-check">
              <input
                type="checkbox"
                checked={ids.includes(o.id)}
                onChange={(e) =>
                  onPatch(e.target.checked ? [...ids, o.id] : ids.filter((x) => x !== o.id))
                }
              />
              <span className={`fieldcell-tag tone-${o.tone}`}>{o.label}</span>
            </label>
          ))}
        </div>
      </Popover>
    );
  }

  // ---- text / longText / number: click-to-edit, commit on blur or Enter -----
  if (editing) {
    const commit = () => {
      setEditing(false);
      const t = draft.trim();
      if (field.type === 'number') {
        const n = Number(t.replace(/,/g, ''));
        onPatch(t === '' ? null : Number.isFinite(n) ? n : null);
      } else {
        onPatch(t === '' ? null : t);
      }
    };
    return field.type === 'longText' ? (
      <textarea
        className="fieldcell-input"
        aria-label={field.label}
        value={draft}
        rows={3}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setEditing(false);
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit();
        }}
      />
    ) : (
      <input
        className="fieldcell-input"
        aria-label={field.label}
        value={draft}
        autoFocus
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className={`fieldcell-text ${text ? '' : 'empty'} ${field.type === 'longText' ? 'long' : ''}`}
      title={text || undefined}
      onClick={() => {
        // The raw value, not the formatted one — editing "8.2 kW" would
        // otherwise re-parse the unit into the number.
        setDraft(value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value));
        setEditing(true);
      }}
    >
      {text || '—'}
    </button>
  );
}
