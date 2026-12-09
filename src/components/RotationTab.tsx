// Rotation — who watches the SVT_SOW_Collab channel for an hour today.
// Agreed with Aboud 2026-12-09, specced in _PLAN_rotation.md.
//
// Replaces the Mardi `Rotation/` folder of hand-generated monthly .txt files.
// The schedule is GENERATED (lib/rotation), so this screen stores only the
// config and the one-off overrides, both on the board blob.
//
// Everyone signed in can read it — SVT included, since the channel exists to
// connect the two teams. Only an admin can change it: a free-for-all over
// "who is on duty" is how the Mardi files became untrustworthy.

import { useMemo, useState } from 'react';
import type { BoardState } from '../board/types';
import type { Session } from '../types';
import { isoToUs, todayIso, weekdayName } from '../lib/dates';
import {
  DEFAULT_HOUR,
  REQUESTED_ROTATION,
  dutyFor,
  hourWindow,
  liveOverrides,
  mondayOf,
  nextDutyDay,
  rotationText,
  rotationWeeks,
  seedOrderFrom,
  type RotationConfig,
  type RotationOverride,
} from '../lib/rotation';
import { Bone, SkeletonStatus } from './Skeleton';

/** How far ahead the table looks. Six weeks shows a 5-person cycle plus one. */
const WEEKS_SHOWN = 6;

const DAY_HEADS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

interface Props {
  board: BoardState;
  setBoard: (b: BoardState) => void;
  session?: Session;
  /** Every account's display name — the same roster the board and hours use. */
  roster: string[];
  toast: (text: string) => void;
  /** Injected by tests so nothing here depends on the wall clock. */
  today?: string;
}

export default function RotationTab({ board, setBoard, session, roster, toast, today }: Props) {
  const now = today ?? todayIso();
  const isAdmin = !session || session.role === 'admin';
  const config = board.rotation;
  const overrides = useMemo(() => liveOverrides(board.rotationOverrides), [board.rotationOverrides]);

  /** Stamp and persist a config change. */
  const saveConfig = (next: Omit<RotationConfig, 'updatedAt' | 'updatedBy'>) => {
    setBoard({
      ...board,
      rotation: {
        ...next,
        // Always normalised, so a mid-week pick never shifts the whole cycle.
        startDate: mondayOf(next.startDate),
        updatedAt: new Date().toISOString(),
        updatedBy: session?.displayName ?? '',
      },
    });
  };

  /** Add or replace one day's override. A removal is a tombstone, never a splice. */
  const saveOverride = (row: Omit<RotationOverride, 'updatedAt' | 'updatedBy'>) => {
    const stamped: RotationOverride = {
      ...row,
      updatedAt: new Date().toISOString(),
      updatedBy: session?.displayName ?? '',
    };
    const rest = (board.rotationOverrides ?? []).filter((o) => o.id !== row.id);
    setBoard({ ...board, rotationOverrides: [...rest, stamped] });
  };

  if (!config) {
    return (
      <div className="rot-page">
        <SetUp
          isAdmin={isAdmin}
          roster={roster}
          today={now}
          onStart={(order) => saveConfig({ order, startDate: now, hour: DEFAULT_HOUR })}
        />
      </div>
    );
  }

  const todayDuty = dutyFor(config, overrides, now);
  const next = nextDutyDay(config, overrides, now);
  const weeks = rotationWeeks(config, overrides, now, WEEKS_SHOWN);

  const copy = async () => {
    const text = rotationText(config, overrides, now, WEEKS_SHOWN);
    try {
      await navigator.clipboard.writeText(text);
      toast('Rotation copied — ready to paste into Slack.');
    } catch {
      toast('Could not copy to the clipboard.');
    }
  };

  return (
    <div className="rot-page">
      <div className="card rot-now-card" data-testid="rot-now">
        <div className="rot-now-label">On the channel now</div>
        {todayDuty.person ? (
          <>
            <div className="rot-now-name">{todayDuty.person}</div>
            <div className="rot-now-when">
              {hourWindow(config.hour)} · {weekdayName(now)}, {isoToUs(now)}
              {todayDuty.overridden && <span className="rot-flag"> · covering</span>}
            </div>
            {todayDuty.note && <div className="rot-now-note">{todayDuty.note}</div>}
          </>
        ) : (
          <>
            <div className="rot-now-name rot-now-none">
              Nobody — {isWeekend(now) ? 'it’s the weekend' : 'no duty today'}
            </div>
            <div className="rot-now-when">
              {weekdayName(now)}, {isoToUs(now)}
            </div>
          </>
        )}
        <div className="rot-next" data-testid="rot-next">
          {next ? (
            <>
              Next: <strong>{next.person}</strong> on {weekdayName(next.iso)}, {isoToUs(next.iso)}
            </>
          ) : (
            'Nobody is on the rotation yet.'
          )}
        </div>
      </div>

      <div className="card">
        <div className="rot-head">
          <h3>Next {WEEKS_SHOWN} weeks</h3>
          <button className="btn small secondary" onClick={() => void copy()}>
            Copy for Slack
          </button>
        </div>
        <table className="rot-table">
          <thead>
            <tr>
              <th scope="col">Week</th>
              {DAY_HEADS.map((d) => (
                <th key={d} scope="col">
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.monday} data-testid="rot-week">
                <th scope="row" className="rot-weekof">
                  {isoToUs(week.monday).slice(0, 5)}
                </th>
                {week.days.map((day) => (
                  <td
                    key={day.iso}
                    data-testid={`rot-cell-${day.iso}`}
                    className={[
                      'rot-cell',
                      day.iso === now ? 'rot-today' : '',
                      day.overridden ? 'rot-overridden' : '',
                      day.person ? '' : 'rot-nobody',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    title={day.note ?? undefined}
                  >
                    {/* A day somebody deliberately CLEARED says so — "• —"
                        reads as a glitch where "no duty" reads as a decision.
                        An ordinary empty day keeps the quiet dash. */}
                    {day.person ?? (day.overridden ? 'no duty' : '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isAdmin && (
        <Editor
          config={config}
          overrides={overrides}
          roster={roster}
          today={now}
          onSaveConfig={saveConfig}
          onSaveOverride={saveOverride}
        />
      )}
    </div>
  );
}

function isWeekend(iso: string): boolean {
  const name = weekdayName(iso);
  return name === 'Saturday' || name === 'Sunday';
}

/**
 * First-run screen. The roster comes from real accounts and arrives
 * asynchronously, so until it does there is genuinely nothing to choose from —
 * hence the skeleton rather than an empty picker.
 */
function SetUp({
  isAdmin,
  roster,
  today,
  onStart,
}: {
  isAdmin: boolean;
  roster: string[];
  today: string;
  onStart: (order: string[]) => void;
}) {
  const seed = useMemo(() => seedOrderFrom(REQUESTED_ROTATION, roster), [roster]);

  if (roster.length === 0) {
    return (
      <div className="card">
        <SkeletonStatus message="Loading the team roster…">
          <Bone style={{ width: '12rem', height: '1.4rem' }} />
          <Bone style={{ width: '100%', height: '1rem', marginBlockStart: '0.75rem' }} />
          <Bone style={{ width: '80%', height: '1rem', marginBlockStart: '0.5rem' }} />
        </SkeletonStatus>
      </div>
    );
  }

  return (
    <div className="card" data-testid="rot-empty">
      <h3>No rotation set up yet</h3>
      <p className="rot-blurb">
        One person watches the SVT_SOW_Collab channel for an hour each weekday. Every week each
        person moves one weekday later — Monday this week, Tuesday next week — wrapping Friday back
        to Monday.
      </p>
      {isAdmin ? (
        <>
          <p className="rot-blurb">Starting order, from the week of {isoToUs(mondayOf(today))}:</p>
          <ol className="rot-seed">
            {seed.order.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ol>
          {seed.unresolved.length > 0 && (
            <p className="rot-warn">
              No single account matches {seed.unresolved.join(', ')} — add them by hand once the
              rotation is running.
            </p>
          )}
          <button
            className="btn primary"
            disabled={seed.order.length === 0}
            onClick={() => onStart(seed.order)}
          >
            Start the rotation
          </button>
        </>
      ) : (
        <p className="rot-blurb">An admin needs to set it up before anything shows here.</p>
      )}
    </div>
  );
}

function Editor({
  config,
  overrides,
  roster,
  today,
  onSaveConfig,
  onSaveOverride,
}: {
  config: RotationConfig;
  overrides: RotationOverride[];
  roster: string[];
  today: string;
  onSaveConfig: (next: Omit<RotationConfig, 'updatedAt' | 'updatedBy'>) => void;
  onSaveOverride: (row: Omit<RotationOverride, 'updatedAt' | 'updatedBy'>) => void;
}) {
  const [ovrDate, setOvrDate] = useState('');
  const [ovrPerson, setOvrPerson] = useState('');
  const [ovrNote, setOvrNote] = useState('');

  const base = { order: config.order, startDate: config.startDate, hour: config.hour };
  const move = (i: number, by: number) => {
    const next = [...config.order];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    onSaveConfig({ ...base, order: next });
  };
  const remove = (name: string) =>
    onSaveConfig({ ...base, order: config.order.filter((n) => n !== name) });
  const add = (name: string) => {
    if (!name || config.order.includes(name)) return;
    onSaveConfig({ ...base, order: [...config.order, name] });
  };

  const notOnRotation = roster.filter((n) => !config.order.includes(n));
  const upcoming = overrides.filter((o) => o.id >= today).sort((a, b) => a.id.localeCompare(b.id));

  return (
    <div className="card" data-testid="rot-editor">
      <h3>Rotation settings</h3>

      <ol className="rot-order">
        {config.order.map((name, i) => (
          <li key={name} className="rot-order-row">
            <span className="rot-order-name">{name}</span>
            <span className="rot-order-actions">
              <button
                className="btn small secondary"
                aria-label={`Move ${name} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                className="btn small secondary"
                aria-label={`Move ${name} down`}
                disabled={i === config.order.length - 1}
                onClick={() => move(i, 1)}
              >
                ↓
              </button>
              <button
                className="btn small secondary"
                aria-label={`Remove ${name} from the rotation`}
                onClick={() => remove(name)}
              >
                ×
              </button>
            </span>
          </li>
        ))}
      </ol>

      <p className="rot-consequence">{sizeConsequence(config.order.length)}</p>

      {notOnRotation.length > 0 && (
        <label className="rot-field">
          Add someone
          <select value="" onChange={(e) => add(e.target.value)}>
            <option value="">Pick a person…</option>
            {notOnRotation.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="rot-fields">
        <label className="rot-field">
          Cycle starts
          <input
            type="date"
            value={config.startDate}
            onChange={(e) => e.target.value && onSaveConfig({ ...base, startDate: e.target.value })}
          />
        </label>
        <label className="rot-field">
          The hour
          <input
            type="time"
            value={config.hour}
            onChange={(e) => e.target.value && onSaveConfig({ ...base, hour: e.target.value })}
          />
        </label>
      </div>

      <h4>One-off cover</h4>
      <p className="rot-blurb">
        Swaps one day without disturbing the cycle. Weekdays only — a weekend duty would not show
        anywhere.
      </p>
      <div className="rot-fields">
        <label className="rot-field">
          Date
          <input type="date" value={ovrDate} onChange={(e) => setOvrDate(e.target.value)} />
        </label>
        <label className="rot-field">
          Covered by
          <select value={ovrPerson} onChange={(e) => setOvrPerson(e.target.value)}>
            <option value="">Nobody — no duty that day</option>
            {roster.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="rot-field rot-field-wide">
          Why (optional)
          <input
            type="text"
            value={ovrNote}
            placeholder="Omar out sick"
            onChange={(e) => setOvrNote(e.target.value)}
          />
        </label>
        <button
          className="btn small primary"
          disabled={!ovrDate}
          onClick={() => {
            onSaveOverride({ id: ovrDate, person: ovrPerson, note: ovrNote.trim() || undefined });
            setOvrDate('');
            setOvrPerson('');
            setOvrNote('');
          }}
        >
          Add an override
        </button>
      </div>

      {upcoming.length > 0 && (
        <ul className="rot-ovr-list">
          {upcoming.map((o) => (
            <li key={o.id}>
              <span className="rot-ovr-when">{isoToUs(o.id)}</span>
              <span className="rot-ovr-who">{o.person || 'nobody on duty'}</span>
              {o.note && <span className="rot-ovr-note">{o.note}</span>}
              <button
                className="btn small secondary"
                aria-label={`Clear the override on ${isoToUs(o.id)}`}
                onClick={() => onSaveOverride({ ...o, deletedAt: new Date().toISOString() })}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What this roster size means week to week. Stated out loud because it follows
 * from the agreed rule rather than from a setting, and the alternative is
 * someone rediscovering it from the table in three weeks' time.
 */
function sizeConsequence(n: number): string {
  if (n === 0) return 'Nobody is on the rotation, so no day has cover.';
  if (n < 5) return `${n} people covering 5 weekdays, so somebody is on twice most weeks.`;
  if (n === 5) return '5 people, 5 weekdays — everyone is on every week and nobody is ever off.';
  return `${n} people over 5 weekdays — everyone does 5 weeks running, then ${n - 5} ${
    n - 5 === 1 ? 'week' : 'weeks'
  } off.`;
}
