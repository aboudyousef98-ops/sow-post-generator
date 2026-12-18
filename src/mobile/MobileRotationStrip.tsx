// Who is on the SVT_SOW_Collab channel, on a phone (_PLAN_rotation.md §6).
//
// A one-line strip above the board rather than a seventh tabbar button. The
// tabbar is `display: flex` with `flex: 1` buttons, 4px gaps and 12px of
// padding: at 390px a seventh slot (five tabs + the bell + this) leaves about
// 49px per label, and bold 14px "Drafts" already needs ~48px. An admin would
// get a row of clipped words. The daily glance is one line of text, so it gets
// one line; the fortnight opens in the existing sheet.
//
// Read-only for everyone except an admin (Phase 2.6): given `onSaveOverride`
// and a roster, the days in the sheet become tappable and open a small editor
// to swap that ONE day (a person or "No duty", an optional note, or clear an
// existing swap). The rotation order / hour / start date stay on the web.

import { useEffect, useState } from 'react';
import { isoToUs, weekdayName } from '../lib/dates';
import {
  dutyFor,
  hourWindow,
  rotationWeeks,
  type RotationConfig,
  type RotationOverride,
} from '../lib/rotation';
import type { Duty } from '../lib/rotation';
import BottomSheet from './BottomSheet';

/** Two weeks is what fits a sheet without scrolling on a small phone. */
const WEEKS_IN_SHEET = 2;

interface Props {
  rotation: RotationConfig | undefined;
  overrides: RotationOverride[];
  /** Injected by tests; callers pass today. */
  today: string;
  /** Each increase opens the sheet (the "Open Rotation" toast action). */
  openSignal?: number;
  /** Admin only (`session.role === 'admin'`): present = days are editable. A
   *  clear is a row carrying `deletedAt`. The caller stamps and writes it
   *  (lib/rotation.putOverride on the LATEST board). */
  onSaveOverride?: (row: Omit<RotationOverride, 'updatedAt' | 'updatedBy'>) => void;
  /** Who can cover a day — the same roster the web editor offers. */
  roster?: string[];
}

/** The one-day editor. Mirrors the web "One-off cover" form: person or nobody
 *  (''), optional note (trimmed, empty = none), clear = tombstone. */
function DayEditor({
  day,
  existing,
  roster,
  onSave,
  onClear,
  onBack,
}: {
  day: Duty;
  existing: RotationOverride | undefined;
  roster: string[];
  onSave: (person: string, note: string) => void;
  onClear: () => void;
  onBack: () => void;
}) {
  const [person, setPerson] = useState(existing ? existing.person : (day.person ?? ''));
  const [note, setNote] = useState(existing?.note ?? '');
  const options = person && !roster.includes(person) ? [person, ...roster] : roster;
  const unchanged = existing
    ? person === existing.person && note.trim() === (existing.note ?? '')
    : person === (day.person ?? '') && note.trim() === '';
  return (
    <div className="m-rot-editor" data-testid="m-rot-editor">
      <div className="m-rot-editor-day">
        {weekdayName(day.iso)}, {isoToUs(day.iso)}
      </div>
      <label className="m-rot-field">
        Covered by
        <select value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Nobody — no duty that day</option>
          {options.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="m-rot-field">
        Why (optional)
        <input type="text" value={note} placeholder="Omar out sick" onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="m-rot-editor-actions">
        <button className="btn secondary" onClick={onBack}>
          Cancel
        </button>
        {existing && (
          <button className="btn secondary m-rot-clear" onClick={onClear}>
            Clear swap
          </button>
        )}
        <button className="m-btn-orange small" disabled={unchanged} onClick={() => onSave(person, note)}>
          Save
        </button>
      </div>
    </div>
  );
}

export default function MobileRotationStrip({
  rotation,
  overrides,
  today,
  openSignal = 0,
  onSaveOverride,
  roster,
}: Props) {
  const [open, setOpen] = useState(false);
  const [editIso, setEditIso] = useState<string | null>(null);
  const canEdit = !!onSaveOverride && !!roster;
  // A counter, not a boolean: tapping the toast twice must reopen the sheet
  // after the user closed it. Mounting with a stale signal also opens it,
  // which is wanted — the request may land while another screen is showing
  // and the strip only mounts on Board.
  useEffect(() => {
    if (openSignal > 0) setOpen(true);
  }, [openSignal]);

  // Nothing set up yet: show nothing at all rather than a row explaining its
  // own absence. The board is the scarcest screen in the app.
  if (!rotation) return null;

  const duty = dutyFor(rotation, overrides, today);
  const weeks = rotationWeeks(rotation, overrides, today, WEEKS_IN_SHEET);
  const editDay = editIso ? weeks.flatMap((w) => w.days).find((d) => d.iso === editIso) : undefined;

  return (
    <>
      <button className="m-rot-strip" data-testid="m-rot-strip" onClick={() => setOpen(true)}>
        <span className="m-rot-strip-label">Channel</span>
        {duty.person ? (
          <>
            <span className="m-rot-strip-name">{duty.person}</span>
            <span className="m-rot-strip-when">{hourWindow(rotation.hour)}</span>
          </>
        ) : (
          <span className="m-rot-strip-name m-rot-strip-none">Nobody on duty today</span>
        )}
        {duty.overridden && <span className="m-rot-strip-flag">cover</span>}
      </button>

      {open && (
        <BottomSheet
          title="Channel rotation"
          sub={`${hourWindow(rotation.hour)} each weekday`}
          onClose={() => {
            setOpen(false);
            setEditIso(null);
          }}
        >
          {canEdit && editDay ? (
            <DayEditor
              key={editDay.iso}
              day={editDay}
              existing={overrides.find((o) => o.id === editDay.iso)}
              roster={roster as string[]}
              onBack={() => setEditIso(null)}
              onSave={(person, note) => {
                (onSaveOverride as NonNullable<Props['onSaveOverride']>)({
                  id: editDay.iso,
                  person,
                  note: note.trim() || undefined,
                });
                setEditIso(null);
              }}
              onClear={() => {
                const o = overrides.find((x) => x.id === editDay.iso);
                if (o) (onSaveOverride as NonNullable<Props['onSaveOverride']>)({ ...o, deletedAt: new Date().toISOString() });
                setEditIso(null);
              }}
            />
          ) : (
            <>
              <ul className="m-rot-list">
                {weeks.flatMap((week) =>
                  week.days.map((day) => {
                    const cells = (
                      <>
                        <span className="m-rot-day-when">
                          {weekdayName(day.iso).slice(0, 3)} {isoToUs(day.iso).slice(0, 5)}
                        </span>
                        <span className="m-rot-day-who">{day.person ?? (day.overridden ? 'no duty' : '—')}</span>
                        {day.note && <span className="m-rot-day-note">{day.note}</span>}
                      </>
                    );
                    return (
                      <li
                        key={day.iso}
                        data-testid="m-rot-day"
                        className={[
                          'm-rot-day',
                          day.iso === today ? 'on' : '',
                          day.overridden ? 'ovr' : '',
                          canEdit ? 'editable' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {canEdit ? (
                          <button
                            type="button"
                            className="m-rot-day-btn"
                            aria-label={`Edit ${weekdayName(day.iso)} ${isoToUs(day.iso)}`}
                            onClick={() => setEditIso(day.iso)}
                          >
                            {cells}
                          </button>
                        ) : (
                          cells
                        )}
                      </li>
                    );
                  }),
                )}
              </ul>
              <button className="btn secondary m-rot-close" onClick={() => setOpen(false)}>
                Close
              </button>
            </>
          )}
        </BottomSheet>
      )}
    </>
  );
}
