// "Add column" (Aboud 2026-12-01) — the team's own board columns, monday-style
// but deliberately only the eight types this app can render, edit and export
// (the research and the cut list live in lib/boardFields and the checkpoint).
//
// Two steps on purpose: pick a TYPE, then configure it — one form carrying
// every type's options at once is the overwhelm-upfront anti-pattern, and the
// options differ per type anyway. The type stays visible in step 2 with a
// Change link, so picking is never a trap. The Add button is never silently
// dead: when it is disabled, the footer says exactly why.

import { useMemo, useState } from 'react';
import {
  FIELD_CATALOG,
  MAX_OPTIONS,
  newFieldId,
  validateField,
  type BoardField,
  type FieldDraft,
  type FieldOption,
  type FieldType,
} from '../lib/boardFields';

const TONES: FieldOption['tone'][] = ['grey', 'green', 'amber', 'red', 'teal', 'navy'];

interface Props {
  existing: BoardField[];
  onAdd: (draft: FieldDraft) => void;
  onClose: () => void;
}

export default function AddColumnPanel({ existing, onAdd, onClose }: Props) {
  const [step, setStep] = useState<1 | 2>(1);
  const [q, setQ] = useState('');
  const [type, setType] = useState<FieldType>('text');
  const [label, setLabel] = useState('');
  const [unit, setUnit] = useState('');
  const [description, setDescription] = useState('');
  const [options, setOptions] = useState<FieldOption[]>([]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return FIELD_CATALOG.map((g) => ({
      ...g,
      types: g.types.filter(
        (t) =>
          !needle ||
          t.label.toLowerCase().includes(needle) ||
          t.hint.toLowerCase().includes(needle) ||
          t.type.toLowerCase().includes(needle),
      ),
    })).filter((g) => g.types.length > 0);
  }, [q]);

  const meta = FIELD_CATALOG.flatMap((g) => g.types).find((t) => t.type === type)!;

  const draft: FieldDraft = {
    label,
    type,
    unit,
    description,
    options: type === 'select' || type === 'multiSelect' ? options.filter((o) => o.label.trim()) : undefined,
  };
  const reason = step === 2 ? validateField(draft, existing) : null;

  const pick = (t: FieldType) => {
    setType(t);
    // Two starter rows so the options editor never opens empty-handed.
    setOptions(
      t === 'select' || t === 'multiSelect'
        ? [
            { id: newFieldId(), label: '', tone: 'grey' },
            { id: newFieldId(), label: '', tone: 'green' },
          ]
        : [],
    );
    setStep(2);
  };

  return (
    <div className="addcol-panel" role="dialog" aria-label="Add a column">
      <div className="addcol-head">
        <h3>{step === 1 ? 'Add a column' : 'Configure column'}</h3>
        <button type="button" className="addcol-x" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </div>

      {step === 1 ? (
        <>
          <div className="addcol-search">
            <input
              type="search"
              placeholder="Search column types…"
              aria-label="Search column types"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoFocus
            />
          </div>
          <div className="addcol-body" role="listbox" aria-label="Column type">
            {groups.length === 0 && <p className="muted addcol-empty">Nothing matches “{q}”.</p>}
            {groups.map((g) => (
              <div key={g.group}>
                <div className="addcol-grp">
                  {g.group}
                  <span className="addcol-blurb">{g.blurb}</span>
                </div>
                {g.types.map((t) => (
                  <button key={t.type} type="button" role="option" aria-selected="false" className="addcol-type" onClick={() => pick(t.type)}>
                    <span className="ico" aria-hidden="true">
                      {t.icon}
                    </span>
                    <span className="tx">
                      <span className="nm">{t.label}</span>
                      <span className="ht">{t.hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="addcol-cfg">
            <div className="addcol-chosen">
              <span className="ico" aria-hidden="true">
                {meta.icon}
              </span>
              <b>{meta.label}</b>
              <button type="button" className="addcol-change" onClick={() => setStep(1)}>
                Change
              </button>
            </div>

            <label className="field">
              Column name
              <input
                type="text"
                value={label}
                placeholder="e.g. Roof material"
                onChange={(e) => setLabel(e.target.value)}
                autoFocus
              />
            </label>

            {type === 'number' && (
              <label className="field">
                Unit (optional)
                <input type="text" value={unit} placeholder="kW, $, modules…" onChange={(e) => setUnit(e.target.value)} />
              </label>
            )}

            {(type === 'select' || type === 'multiSelect') && (
              <div className="field">
                {type === 'select' ? 'Labels to choose from' : 'Tags to choose from'}
                <div className="addcol-opts">
                  {options.map((o, i) => (
                    <div key={o.id} className="addcol-opt">
                      <input
                        type="text"
                        value={o.label}
                        placeholder={`Label ${i + 1}`}
                        aria-label={`Label ${i + 1}`}
                        onChange={(e) =>
                          setOptions(options.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)))
                        }
                      />
                      {TONES.map((tone) => (
                        <button
                          key={tone}
                          type="button"
                          className={`addcol-tone tone-${tone}`}
                          aria-pressed={o.tone === tone}
                          aria-label={tone}
                          title={tone}
                          onClick={() => setOptions(options.map((x) => (x.id === o.id ? { ...x, tone } : x)))}
                        />
                      ))}
                      <button
                        type="button"
                        className="addcol-rm"
                        aria-label={`Remove label ${i + 1}`}
                        onClick={() => setOptions(options.filter((x) => x.id !== o.id))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  {options.length < MAX_OPTIONS && (
                    <button
                      type="button"
                      className="addcol-addopt"
                      onClick={() =>
                        setOptions([...options, { id: newFieldId(), label: '', tone: TONES[options.length % TONES.length] }])
                      }
                    >
                      + Add label
                    </button>
                  )}
                </div>
                <span className="field-hint">
                  Colours are the board’s own six tones, so red means the same thing on every column.
                </span>
              </div>
            )}

            <label className="field">
              Description (optional)
              <textarea
                value={description}
                rows={2}
                placeholder="What this column is for — shown when someone hovers the header."
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>

          <div className="addcol-foot">
            {/* A disabled button that does not say WHY is the thing people
                click twice and then abandon. */}
            <span className="addcol-why">{reason ?? ''}</span>
            <button type="button" className="btn small secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn small primary"
              disabled={!!reason}
              onClick={() => {
                if (reason) return;
                onAdd(draft);
                onClose();
              }}
            >
              Add column
            </button>
          </div>
        </>
      )}
    </div>
  );
}
