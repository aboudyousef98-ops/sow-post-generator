// A change that cannot land without an explanation.
//
// Two of Aboud's 2026-10-17 asks are the same interaction:
//   #3 rating a project 4 or 5 stars must say why ("this project has trench and
//      external long run") so an AI search over updates can find it later.
//   #6 moving to "Pending additional information" must say WHAT is missing —
//      "This is a must".
//
// Both write a tagged update onto the project's thread, which is where he
// asked the rating comment to live. Cancel abandons the edit entirely: a
// half-applied change with no reason is exactly what this exists to prevent.

import { useEffect, useId, useRef, useState } from 'react';
import FormatToolbar, { continueList, formatHotkey } from '../components/FormatToolbar';
import { MIN_REASON_CHARS, isMeaningfulReason } from '../lib/updates';
import type { NoteGate } from './types';

// NoteGate moved to ./types on 2026-11-05 so lib/updates.statusGate can build
// one without a lib file importing a component. Re-exported here because that
// is where every caller already looks for it.
export type { NoteGate };

export default function RequireNoteModal({
  gate,
  projectName,
  waiting,
  onConfirm,
  onCancel,
}: {
  gate: NoteGate;
  projectName: string;
  /**
   * Status gates only (Aboud 2026-12-09): also ask, OPTIONALLY, who or what
   * the project is waiting on. `people` are offered as suggestions; any text
   * is accepted. Absent (the rating gate, a custom-rule gate) = not asked.
   */
  waiting?: { people: string[] };
  onConfirm: (text: string, waitingOn?: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [waitingOn, setWaitingOn] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const listId = useId();

  useEffect(() => {
    ref.current?.focus();
  }, []);

  // The reason is REQUIRED and has to say something: spaces, punctuation and
  // one-word shrugs do not unlock the button (lib/updates.isMeaningfulReason).
  const ready = isMeaningfulReason(text);
  const tooShort = text.trim().length > 0 && !ready;
  const confirm = () => {
    if (ready) onConfirm(text.trim(), waiting ? waitingOn.trim() : undefined);
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ fontSize: 18, textTransform: 'none', letterSpacing: 0 }}>{gate.title}</h3>
        <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
          {gate.prompt} <strong>{projectName}</strong>
        </p>

        <FormatToolbar taRef={ref} value={text} onChange={setText} label="Reason" />
        <textarea
          ref={ref}
          value={text}
          aria-label="Reason"
          aria-required="true"
          aria-invalid={tooShort}
          aria-describedby={hintId}
          rows={4}
          placeholder={gate.placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              confirm();
              return;
            }
            if (e.key === 'Escape') {
              onCancel();
              return;
            }
            if (formatHotkey(e, ref, text, setText)) return;
            continueList(e, ref, text, setText);
          }}
          style={{ marginTop: 0 }}
        />
        <span id={hintId} className="muted" style={{ fontSize: 12 }}>
          {tooShort
            ? `A few more words — the reason needs at least ${MIN_REASON_CHARS} letters or numbers.`
            : "Required. This is posted to the project's Updates, so it can be searched later."}
        </span>

        {waiting && (
          <label className="field" style={{ marginBlockStart: 4 }}>
            <span className="muted" style={{ fontSize: 12 }}>
              Waiting on (optional)
            </span>
            <input
              type="text"
              value={waitingOn}
              list={listId}
              maxLength={80}
              aria-label="Waiting on"
              placeholder="A teammate, the customer, the AHJ…"
              onChange={(e) => setWaitingOn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') onCancel();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  confirm();
                }
              }}
            />
            <datalist id={listId}>
              {waiting.people.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
        )}

        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!ready} onClick={confirm}>
            {gate.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
