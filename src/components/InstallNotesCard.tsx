// Installation Notes card (Phase 7, spec/10 §6). Dropdowns for the facts that
// recur on every project, labelled boxes for the four conduit runs, and two
// free-text boxes. What is in these fields is exactly what the post prints —
// there is no intermediate editable note.

import {
  BATTERY_BASES,
  disconnectDurationFor,
  DURATION_WORD,
  emptyInstallNotes,
  INSTALL_TEXT_FIELDS,
  needsRoofConduitRework,
  ORIENTATIONS,
  ROOF_CONDUIT_REWORK,
  ROOF_MATERIALS,
  ROOF_OPTIONS,
  roofMaterialLabel,
  roofOptionLabel,
  roofRatingWarnings,
  SERVICE_WORK,
  servicesOf,
} from '../lib/installNotes';
import type {
  BatteryBase,
  InstallNotes,
  Orientation,
  PolishKey,
  PostRecord,
  RoofMaterial,
  RoofRating,
  ServiceWork,
  Settings,
} from '../types';
import NoteBox from './NoteBox';

/**
 * The battery questions are tri-state: '' is "not answered yet", which is what
 * makes them enforceable as required. These two keep that mapping in one place
 * so a `false` answer is never confused with an unanswered one.
 */
const yesNoValue = (v: boolean | undefined) => (v === undefined ? '' : v ? 'yes' : 'no');
const yesNoParse = (v: string) => (v === '' ? undefined : v === 'yes');

interface Props {
  record: PostRecord;
  settings: Settings;
  update: (updater: (r: PostRecord) => PostRecord) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  dropped: Partial<Record<PolishKey, string[]>>;
  drift: Partial<Record<PolishKey, { from: number; to: number }>>;
  onToggle: (key: PolishKey, usePolished: boolean) => void;
  /** Editing a box clears its stale AI-guard hints, mirroring ComposeTab.setNote. */
  onClearDropped: (key: PolishKey) => void;
  onClearDrift: (key: PolishKey) => void;
}

const RUN_FIELDS = ['loadRun', 'serviceRun', 'solarRun', 'batteryRun'] as const;

export default function InstallNotesCard({
  record,
  settings,
  update,
  onKeyDown,
  dropped,
  drift,
  onToggle,
  onClearDropped,
  onClearDrift,
}: Props) {
  const n = record.installNotes ?? emptyInstallNotes();

  const setNotes = (patch: Partial<InstallNotes>) =>
    update((r) => ({ ...r, installNotes: { ...(r.installNotes ?? emptyInstallNotes()), ...patch } }));

  /** Editing a box invalidates that box's stale polished version and guard hints. */
  const setText = (field: (typeof INSTALL_TEXT_FIELDS)[number]['field'], key: PolishKey, value: string) => {
    onClearDropped(key);
    onClearDrift(key);
    update((r) => {
      const polished = r.polished ? { ...r.polished, [key]: undefined } : undefined;
      return {
        ...r,
        installNotes: { ...(r.installNotes ?? emptyInstallNotes()), [field]: value },
        polished,
      };
    });
  };

  /** A chip click also invalidates that box's stale polished version — it changes the raw text. */
  const appendChip = (field: (typeof INSTALL_TEXT_FIELDS)[number]['field'], key: PolishKey, phrase: string) => {
    onClearDropped(key);
    onClearDrift(key);
    update((r) => {
      const cur = r.installNotes ?? emptyInstallNotes();
      const existing = cur[field];
      const polished = r.polished ? { ...r.polished, [key]: undefined } : undefined;
      return {
        ...r,
        installNotes: { ...cur, [field]: existing ? `${existing.replace(/\s+$/, '')}\n${phrase}` : phrase },
        polished,
      };
    });
  };

  /**
   * Reducing the wall count truncates orientations; increasing appends blanks.
   * Returning to "—" (walls undefined) keeps whatever orientations were chosen
   * — they're sliced to `walls` everywhere they're read, so nothing leaks into
   * the post, and re-picking a count doesn't lose prior choices (mirrors
   * storiesOther's preservation below).
   */
  const setWalls = (walls: InstallNotes['walls']) =>
    update((r) => {
      const cur = r.installNotes ?? emptyInstallNotes();
      const next = walls ? Array.from({ length: walls }, (_, i) => cur.orientations[i] ?? '') : cur.orientations;
      return { ...r, installNotes: { ...cur, walls, orientations: next } };
    });

  const setOrientation = (i: number, value: Orientation | '') =>
    update((r) => {
      const cur = r.installNotes ?? emptyInstallNotes();
      const next = [...cur.orientations];
      next[i] = value;
      return { ...r, installNotes: { ...cur, orientations: next } };
    });

  const box = (field: (typeof INSTALL_TEXT_FIELDS)[number]['field'], rows = 2) => {
    const def = INSTALL_TEXT_FIELDS.find((f) => f.field === field)!;
    return (
      <NoteBox
        key={def.key}
        label={def.label}
        polishKey={def.key}
        value={n[field] ?? ''}
        rows={rows}
        onChange={(v) => setText(field, def.key, v)}
        onKeyDown={onKeyDown}
        chips={settings.chips[def.key]}
        onChip={(phrase) => appendChip(field, def.key, phrase)}
        polished={record.polished?.[def.key]}
        usePolished={record.usePolished[def.key] !== false}
        onToggle={(use) => onToggle(def.key, use)}
        dropped={dropped[def.key]}
        drift={drift[def.key]}
        mode={record.polishMode?.[def.key]}
      />
    );
  };

  return (
    <div className="card">
      <h3>Installation Notes</h3>

      <div className="install-row">
        <label className="field">
          Walls
          <select
            value={n.walls ?? ''}
            onChange={(e) => setWalls(e.target.value ? (Number(e.target.value) as 1 | 2 | 3 | 4 | 5) : undefined)}
          >
            <option value="">—</option>
            {[1, 2, 3, 4, 5].map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        </label>
        {Array.from({ length: n.walls ?? 0 }, (_, i) => (
          <label className="field" key={i}>
            Wall {i + 1} orientation
            <select
              value={n.orientations[i] ?? ''}
              onChange={(e) => setOrientation(i, e.target.value as Orientation | '')}
            >
              <option value="">—</option>
              {ORIENTATIONS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div className="install-row">
        <label className="field">
          Stories
          <select
            value={n.stories ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              setNotes({ stories: v === '' ? undefined : v === 'other' ? 'other' : (Number(v) as 1 | 2 | 3) });
            }}
          >
            <option value="">—</option>
            <option value={1}>1</option>
            <option value={2}>2</option>
            <option value={3}>3</option>
            <option value="other">Other…</option>
          </select>
        </label>
        {n.stories === 'other' && (
          <label className="field" style={{ flex: '1 1 240px' }}>
            Describe the house
            <input
              type="text"
              value={n.storiesOther}
              placeholder="e.g. Split level, garage below"
              onChange={(e) => setNotes({ storiesOther: e.target.value })}
            />
          </label>
        )}
        <div className="field">
          Service equipment
          <div className="service-ticks">
            {SERVICE_WORK.map((s) => (
              <label key={s} className={`service-tick${servicesOf(n).includes(s) ? ' on' : ''}`}>
                <input
                  type="checkbox"
                  checked={servicesOf(n).includes(s)}
                  onChange={() => {
                    // Base the toggle on servicesOf() so a legacy single pick
                    // shows up ticked; clearing `service` here retires the
                    // deprecated field the first time the ticks are touched.
                    const cur = servicesOf(n);
                    const next: ServiceWork[] = cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s];
                    setNotes({ services: next, service: undefined });
                  }}
                />
                {s}
              </label>
            ))}
          </div>
        </div>
        {/* SF "Panel Facing Front of House" checkbox (Aboud 2026-10-22).
            Unticked = No, matching the SF default. */}
        <div className="field">
          Panel facing
          <div className="service-ticks">
            <label className={`service-tick${n.panelFacesFront ? ' on' : ''}`}>
              <input
                type="checkbox"
                checked={n.panelFacesFront ?? false}
                onChange={(e) => setNotes({ panelFacesFront: e.target.checked || undefined })}
              />
              Front of house
            </label>
          </div>
        </div>
      </div>

      <div className="install-row install-row-even">
        <label className="field">
          Roof rating
          <select
            value={n.roofRating ?? ''}
            onChange={(e) =>
              setNotes({ roofRating: e.target.value ? (Number(e.target.value) as RoofRating) : undefined })
            }
          >
            <option value="">—</option>
            {ROOF_OPTIONS.map((r) => (
              <option key={r} value={r}>
                {roofOptionLabel(r)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Roof material
          <select
            value={n.roofMaterial ?? ''}
            onChange={(e) =>
              setNotes({ roofMaterial: (e.target.value || undefined) as RoofMaterial | undefined })
            }
          >
            <option value="">—</option>
            {ROOF_MATERIALS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        {n.roofMaterial === 'other' && (
          <label className="field" style={{ flex: '1 1 200px' }}>
            Describe the roof material
            <input
              type="text"
              value={n.roofMaterialOther ?? ''}
              placeholder="e.g. Flat TPO membrane"
              onChange={(e) => setNotes({ roofMaterialOther: e.target.value })}
            />
          </label>
        )}
        {/* Defaults to Automatic (follows the ticks/utility); picking a value
            pins it (revision 2026-10-05: "if needed we change"). */}
        <label className="field">
          Power disconnect duration
          <select
            value={n.disconnectDuration ?? ''}
            onChange={(e) =>
              setNotes({ disconnectDuration: (e.target.value || undefined) as '1-2' | '4-6' | undefined })
            }
          >
            <option value="">
              Automatic — {DURATION_WORD[disconnectDurationFor(n, record.sf.utility)]}
            </option>
            <option value="1-2">1–2 hours</option>
            <option value="4-6">4–6 hours</option>
          </select>
          <span className="field-hint">Automatic: MPU/FSU or TNMP utility → 4–6, otherwise 1–2</span>
        </label>
      </div>
      {/* The wording moved to roofRatingWarnings() on 2026-12-04 so the SVT
          pre-design card shows the identical sentences — same rating, same
          warning, whichever board you are on. */}
      {roofRatingWarnings(n, record.sf.installScheduledDate).map((w) => (
        <p className="roof-warning" key={w}>
          {w}
        </p>
      ))}
      {/* Metal / clay-tile conduit rework (Aboud 2026-10-27). Display-only,
          like the aluminum-wiring banner — it is never posted. */}
      {needsRoofConduitRework(n) && (
        <p className="roof-warning">
          <strong>⚠ {roofMaterialLabel(n)} roof:</strong> {ROOF_CONDUIT_REWORK}
        </p>
      )}

      {/* Two-up from here down (Phase 8, Option A). One box per row made the
          form roughly twice as tall as it needed to be.
          (Main disconnect location retired, meeting 2026-10-04.) */}
      <div className="note-grid">{box('batteryLocation', 1)}</div>

      {/* Battery installation analysis (Aboud 2026-11-03). Grouped with the
          battery location, above the conduit runs. Replaced the Concrete pad
          box. NOT required (he dropped that gate — see missingRequired): an
          unanswered question simply prints nothing. The yes/no questions are
          still selects with a blank "—" rather than checkboxes, because
          "unanswered" and "No" mean different things here — No prints a real
          sentence, blank prints nothing. */}
      <div className="install-subhead">Battery installation analysis</div>
      <div className="install-row">
        <label className="field">
          Battery base
          <select
            value={n.batteryBase ?? ''}
            onChange={(e) => setNotes({ batteryBase: (e.target.value || undefined) as BatteryBase | undefined })}
          >
            <option value="">—</option>
            {BATTERY_BASES.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
        {n.batteryBase === 'concrete-pad' && (
          <label className="field">
            Does the base need extra work?
            <select
              value={yesNoValue(n.batteryBaseNeedsWork)}
              onChange={(e) => setNotes({ batteryBaseNeedsWork: yesNoParse(e.target.value) })}
            >
              <option value="">—</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
            <span className="field-hint">No → “No additional ground work is required for the battery base.”</span>
          </label>
        )}
      </div>
      {/* The branch's own box. Text survives a switch away and back, mirroring
          storiesOther / roofMaterialOther. */}
      {n.batteryBase === 'concrete-pad' && n.batteryBaseNeedsWork === true && (
        <div className="note-grid">{box('batteryBaseWork', 2)}</div>
      )}
      {n.batteryBase === 'wall-mount' && <div className="note-grid">{box('batteryElevation', 1)}</div>}
      {n.batteryBase === 'existing-ground' && <div className="note-grid">{box('batteryGround', 2)}</div>}

      <div className="install-row">
        <label className="field">
          Supporting wall even (flat)?
          <select value={yesNoValue(n.wallEven)} onChange={(e) => setNotes({ wallEven: yesNoParse(e.target.value) })}>
            <option value="">—</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
          <span className="field-hint">No → unistruts with spring nuts</span>
        </label>
        <label className="field">
          Push the batteries out from the wall?
          <select
            value={yesNoValue(n.batteryPushFromWall)}
            onChange={(e) => setNotes({ batteryPushFromWall: yesNoParse(e.target.value) })}
          >
            <option value="">—</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
          <span className="field-hint">No prints nothing</span>
        </label>
      </div>
      {/* Brick veneer (Aboud 2026-12-19). Ticked → BRICK_VENEER_LINE joins this
          block. The SAME `installNotes.brickVeneer` the SVT pre-design card
          ticks, so one answer serves both Compose modes. Unticked stores
          undefined, matching trench. */}
      <div className="install-row">
        <div className="field">
          <div className="service-ticks">
            <label className={`service-tick${n.brickVeneer ? ' on' : ''}`}>
              <input
                type="checkbox"
                checked={n.brickVeneer ?? false}
                onChange={(e) => setNotes({ brickVeneer: e.target.checked || undefined })}
              />
              Wall is brick veneer?
            </label>
          </div>
          <span className="field-hint">
            Checked → per Solrite, no Unistruts for the batteries; Unistruts still needed for the inverter. Shared with
            SVT — Pre-Design
          </span>
        </div>
      </div>
      <div className="note-grid">{box('batteryOther', 2)}</div>
      {/* Legacy pad text, read-only (Aboud 2026-11-03). 41 open drafts had
          text in the retired "Concrete pad installation" box when this
          shipped. Dropping the box would have hidden it AND stopped printing
          it — silent loss of real work — so it is shown here until someone
          transfers it into the questions above. Nothing writes to it. */}
      {(n.concretePad ?? '').trim() && (
        <p className="roof-warning">
          <strong>Retired field — no longer posted.</strong> This draft still carries an old “Concrete pad
          installation” note. Move anything that still matters into the questions above, then ignore this.
          <br />
          <em>{n.concretePad}</em>
        </p>
      )}

      <div className="install-subhead">Conduit raceway</div>
      {/* Trench checkbox (Aboud 2026-11-12). Ticked → the fixed NEC Table
          300.5 depth sentence joins the Conduit Raceway bullet (TRENCH_LINE).
          Unticked stores undefined, matching panelFacesFront. */}
      <div className="install-row">
        <div className="field">
          Trench?
          <div className="service-ticks">
            <label className={`service-tick${n.trench ? ' on' : ''}`}>
              <input
                type="checkbox"
                checked={n.trench ?? false}
                onChange={(e) => setNotes({ trench: e.target.checked || undefined })}
              />
              Trenching required
            </label>
          </div>
          <span className="field-hint">
            Adds the NEC Table 300.5 depth note: 18" cover to the top of the conduit, 24" under driveways
          </span>
        </div>
      </div>
      <div className="note-grid">{RUN_FIELDS.map((f) => box(f, 2))}</div>

      <div className="note-grid">
        {box('specialCases', 3)}
        {box('other', 3)}
      </div>
    </div>
  );
}
