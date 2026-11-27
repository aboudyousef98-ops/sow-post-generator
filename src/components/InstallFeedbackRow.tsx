// Install feedback (Aboud / SOW Bot, 2026-11-27) — closes the loop between
// what was designed and what the crew actually built, in the Feedback card
// alongside the wire check and design QA. Human-authored only — see the
// `InstallFeedback` type doc in types.ts for the full write-path contract.
//
// No per-field permission system exists in Compose today (unlike the board's
// columnPerms) — any team member who can open this project can edit this,
// the same as every other Compose field.

import { INSTALL_FEEDBACK_CHANGED_ITEMS, type InstallFeedback, type InstallFeedbackOutcome, type PostRecord, type Settings } from '../types';

interface Props {
  record: PostRecord;
  settings: Settings;
  update: (updater: (r: PostRecord) => PostRecord) => void;
}

const OUTCOME_OPTIONS: { value: InstallFeedbackOutcome; label: string }[] = [
  { value: 'as-designed', label: 'Went as designed' },
  { value: 'minor-changes', label: 'Minor field changes' },
  { value: 'rework', label: 'Rework needed' },
];

/** "Nov 27" — short enough for the inline "by X, …" attribution line. */
function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(d);
}

export default function InstallFeedbackRow({ record, settings, update }: Props) {
  const fb = record.installFeedback ?? {};

  // There's no per-session login on this app's browser lane — `lastAuthor`
  // is the same "who's using Compose right now" proxy already used for
  // record.author elsewhere (App.tsx), not a new concept invented here.
  const whoAmI = () => settings.lastAuthor || settings.authors[0] || '';

  const setFeedback = (patch: Partial<InstallFeedback>) => {
    const now = new Date().toISOString();
    update((r) => ({
      ...r,
      installFeedback: { ...(r.installFeedback ?? {}), ...patch, editedBy: whoAmI(), editedAt: now },
    }));
  };

  const toggleChanged = (item: (typeof INSTALL_FEEDBACK_CHANGED_ITEMS)[number]) => {
    const cur = fb.whatChanged ?? [];
    setFeedback({ whatChanged: cur.includes(item) ? cur.filter((x) => x !== item) : [...cur, item] });
  };

  return (
    <>
      <div className="install-subhead">Install feedback</div>
      <div className="install-row">
        <label className="field">
          Outcome
          <select
            value={fb.outcome ?? ''}
            onChange={(e) => setFeedback({ outcome: (e.target.value || undefined) as InstallFeedbackOutcome | undefined })}
          >
            <option value="">—</option>
            {OUTCOME_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {fb.outcome && fb.outcome !== 'as-designed' && (
        <div className="field">
          What changed
          <div className="service-ticks">
            {INSTALL_FEEDBACK_CHANGED_ITEMS.map((item) => (
              <label key={item} className={`service-tick${(fb.whatChanged ?? []).includes(item) ? ' on' : ''}`}>
                <input type="checkbox" checked={(fb.whatChanged ?? []).includes(item)} onChange={() => toggleChanged(item)} />
                {item}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="install-row">
        <label className="field" style={{ flex: '1 1 100%' }}>
          Notes
          <textarea
            rows={2}
            value={fb.notes ?? ''}
            placeholder='e.g. "Crew moved 2 panels to the west face because of a vent"'
            onChange={(e) => setFeedback({ notes: e.target.value })}
          />
        </label>
      </div>

      <div className="install-row">
        <label className="field">
          Link <span className="field-hint">photos or a Slack thread, optional</span>
          <input type="url" value={fb.link ?? ''} placeholder="https://…" onChange={(e) => setFeedback({ link: e.target.value || undefined })} />
        </label>
      </div>

      {fb.editedBy && (
        <p className="field-hint">
          by {fb.editedBy}
          {fb.editedAt ? `, ${shortDate(fb.editedAt)}` : ''}
        </p>
      )}
    </>
  );
}
