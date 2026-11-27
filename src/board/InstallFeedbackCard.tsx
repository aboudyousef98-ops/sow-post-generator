// Install feedback — its own small pinned card, ABOVE the SOW Bot card, not
// inside it (SOW Bot's own request, 2026-11-27): a human's verdict on how the
// install actually went must never read as something the bot wrote. Shows
// independent of whether a SOW Bot note exists for this project at all — SOW
// Bot's notes job doesn't cover Installation Review or Done, exactly when
// this is most likely to get filled in.
//
// Human-authored only, read-only here — same "board never writes back to
// Compose" rule as the install-date column and the SOW Bot card's other
// fields.

import { linkLabel } from './SowBotCard';
import type { InstallFeedback, InstallFeedbackOutcome } from '../types';

const OUTCOME_LABEL: Record<InstallFeedbackOutcome, string> = {
  'as-designed': 'Went as designed',
  'minor-changes': 'Minor field changes',
  rework: 'Rework needed',
};
const OUTCOME_SEVERITY: Record<InstallFeedbackOutcome, 'ok' | 'warn' | 'danger'> = {
  'as-designed': 'ok',
  'minor-changes': 'warn',
  rework: 'danger',
};

/** "Nov 27" — same short form the Compose-side row uses for its own byline. */
function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(d);
}

/** Hidden outright when nobody has picked an outcome yet — untouched is not
 *  the same as "went as designed," so it says nothing rather than defaulting
 *  to the green case. */
export default function InstallFeedbackCard({ feedback }: { feedback: InstallFeedback | null }) {
  if (!feedback?.outcome) return null;
  const severity = OUTCOME_SEVERITY[feedback.outcome];
  return (
    <article className={`install-feedback-card ${severity}`} aria-label="Install feedback">
      <div className="install-feedback-head">
        <strong>Install feedback</strong>
        {feedback.editedBy && (
          <span className="install-feedback-byline">
            by {feedback.editedBy}
            {feedback.editedAt ? `, ${shortDate(feedback.editedAt)}` : ''}
          </span>
        )}
      </div>
      <div className="install-feedback-outcome">{OUTCOME_LABEL[feedback.outcome]}</div>
      {feedback.whatChanged && feedback.whatChanged.length > 0 && (
        <div className="tag-chip-row">
          {feedback.whatChanged.map((item) => (
            <span className="tag-chip-ro" key={item}>
              {item}
            </span>
          ))}
        </div>
      )}
      {feedback.notes && <p className="install-feedback-notes">{feedback.notes}</p>}
      {feedback.link && (
        <a className="link-btn-ro" href={feedback.link} target="_blank" rel="noopener noreferrer">
          {linkLabel(feedback.link)} ↗
        </a>
      )}
    </article>
  );
}
