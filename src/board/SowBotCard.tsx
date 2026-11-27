// The pinned SOW Bot summary card (Aboud 2026-11-26) — the parsed view of the
// bot's "*SOW Bot notes*" update, shown above the ordinary thread. It never
// replaces that update: Edit/Delete and the raw post still render normally
// further down (rule 7), exactly like any other post in the thread.

import { useState } from 'react';
import RichText from '../components/RichText';
import { BARE_URL_RE, formatAmmanTime, parseSowBotNotes, type FieldKey, type FieldState } from '../lib/sowBotNotes';
import type { ProjectUpdate } from './types';

const STATE_LABEL: Record<FieldState, string> = {
  ok: 'ok',
  pending: 'pending',
  blocked: 'blocked',
  unknown: 'unknown',
};

// These fields get their own treatment (callout, collapsible) — they are
// left out of the plain label/value list so nothing prints twice.
const CALLOUT_FIELDS = new Set<FieldKey>(['blockers', 'slackBoardConflict', 'latestSlackActivity']);

/** Which service a trailing link line opens, by host — SOW Bot's own
 *  request (2026-11-27): "Slack ↗" / "Salesforce ↗", not one generic
 *  "Open thread" for everything, since an SF check bullet links to SF
 *  records and some Slack links are channel posts, not threads. */
function linkLabel(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host.endsWith('slack.com')) return 'Slack';
    if (host.endsWith('force.com')) return 'Salesforce';
    return 'Open';
  } catch {
    return 'Open';
  }
}

/**
 * A field's value, line by line: prose renders through RichText as before
 * (inline bold/links preserved); a line that is NOTHING but a bare URL
 * (the parser's own trailing-link convention) renders as a small
 * destination-labeled button instead of a raw, often very long, URL
 * string (2026-11-27 — the 20-project dry run showed fields with 2–3 of
 * these stacked, unreadable as plain text). `RichText` itself is left
 * untouched — it stays byte-faithful to Slack for copy/paste, and ordinary
 * human updates still use it directly.
 */
function FieldValue({ value }: { value: string }) {
  const lines = value.split('\n');
  const nodes: React.ReactNode[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) {
      nodes.push(<RichText key={nodes.length} text={prose.join('\n')} />);
      prose = [];
    }
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (BARE_URL_RE.test(trimmed)) {
      flush();
      nodes.push(
        <a key={nodes.length} className="sowbot-link-btn" href={trimmed} target="_blank" rel="noopener noreferrer">
          {linkLabel(trimmed)} ↗
        </a>,
      );
    } else {
      prose.push(line);
    }
  }
  flush();
  return <>{nodes}</>;
}

export default function SowBotCard({ update, duplicate }: { update: ProjectUpdate; duplicate: boolean }) {
  const [activityOpen, setActivityOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const parsed = parseSowBotNotes(update.text);
  const when = formatAmmanTime(update.at);
  const stamp = new Date(update.at).toLocaleString();

  // Copies the full raw note — what "copy this note" means to a coordinator
  // pasting it into Salesforce or an email (2026-11-27, "For Claude" ask).
  // Same clipboard-write + local "Copied ✓" flip already used elsewhere in
  // this app (MessagePolisher's Copy button) — no toast plumbing needed.
  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(update.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (e.g. insecure context) — silently no-op,
      // same failure mode MessagePolisher accepts.
    }
  };

  const head = (
    <div className="sowbot-head">
      <span className="sowbot-avatar" aria-hidden="true">
        SB
      </span>
      <strong className="sowbot-name">SOW Bot</strong>
      {duplicate && (
        <span
          className="sowbot-dup-badge"
          title="More than one SOW Bot note exists for this project — showing the newest and hiding the rest."
        >
          duplicate bot notes
        </span>
      )}
      <span className="sowbot-updated" title={stamp}>
        Updated {when} Amman
      </span>
      <button type="button" className="sowbot-copy-btn" onClick={copyNote}>
        {copied ? 'Copied ✓' : 'Copy note'}
      </button>
    </div>
  );

  // Rule 6: a body that doesn't fit the expected shape still shows, as-is —
  // same RichText rendering an ordinary update gets, just inside the pinned
  // card so it's still found at the top of the panel.
  if (!parsed) {
    return (
      <article className="sowbot-card" aria-label="SOW Bot notes">
        {head}
        <div className="sowbot-fallback">
          <RichText text={update.text} />
        </div>
      </article>
    );
  }

  const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f])) as Record<
    FieldKey,
    (typeof parsed.fields)[number]
  >;
  const plainFields = parsed.fields.filter((f) => !CALLOUT_FIELDS.has(f.key));
  // Collapse real unknowns ("Not found", "Not posted yet", absent) into one
  // muted line so filled fields stand out (2026-11-27 dry run — Pre-Design
  // Analysis was empty on 17/20 real projects, Install date on 16). A field
  // like "None found" on a plain field never lands here — it has no
  // keyword match and classifies 'ok', not 'unknown' — so it keeps its full
  // row, per SOW Bot's correction.
  const detailFields = plainFields.filter((f) => f.state !== 'unknown');
  const emptyFields = plainFields.filter((f) => f.state === 'unknown');
  const blockers = byKey.blockers;
  const slackBoardConflict = byKey.slackBoardConflict;
  const activity = byKey.latestSlackActivity;
  const hasActivity = activity.present && activity.value.trim().length > 0;

  return (
    <article className="sowbot-card" aria-label="SOW Bot notes">
      {head}

      <ul className="sowbot-strip" aria-label="Field status">
        {parsed.fields.map((f) => (
          <li key={f.key} className={`sowbot-chip sowbot-chip-${f.state}`} title={f.value || 'No data'}>
            {f.label}
            <span className="visually-hidden"> — {STATE_LABEL[f.state]}</span>
          </li>
        ))}
      </ul>

      <dl className="sowbot-fields">
        {detailFields.map((f) => (
          <div className="sowbot-field" key={f.key}>
            <dt>{f.label}</dt>
            <dd>{f.present && f.value ? <FieldValue value={f.value} /> : <span className="muted">—</span>}</dd>
          </div>
        ))}
      </dl>

      {emptyFields.length > 0 && (
        <p className="sowbot-empty-summary muted">Not yet available: {emptyFields.map((f) => f.label).join(', ')}</p>
      )}

      {blockers.state === 'blocked' ? (
        <div className="sowbot-callout danger">
          <strong>Blockers</strong>
          <FieldValue value={blockers.value} />
        </div>
      ) : (
        <div className="sowbot-callout ok">
          <strong>All clear</strong> — no blockers reported.
        </div>
      )}

      {/* Slack vs board (2026-11-27, idea #2/#3 bundle): unlike Blockers,
          "no conflict" is the common case and gets no callout at all — only
          an actual conflict earns the red box, so the card stays calm. */}
      {slackBoardConflict?.state === 'blocked' && (
        <div className="sowbot-callout danger">
          <strong>Slack vs board</strong>
          <FieldValue value={slackBoardConflict.value} />
        </div>
      )}

      <div className="sowbot-activity">
        <button
          type="button"
          className="sowbot-activity-toggle"
          aria-expanded={activityOpen}
          onClick={() => setActivityOpen((v) => !v)}
        >
          {activityOpen ? 'Hide' : 'Show more'} — Latest Slack activity
        </button>
        {activityOpen &&
          (hasActivity ? (
            <div className="sowbot-activity-body">
              <FieldValue value={activity.value} />
            </div>
          ) : (
            <p className="muted sowbot-activity-body">No recent activity reported.</p>
          ))}
      </div>
    </article>
  );
}
