// The pinned SOW Bot summary card (Aboud 2026-11-26) — the parsed view of the
// bot's "*SOW Bot notes*" update, shown above the ordinary thread. It never
// replaces that update: Edit/Delete and the raw post still render normally
// further down (rule 7), exactly like any other post in the thread.

import { useState } from 'react';
import RichText from '../components/RichText';
import { BARE_URL_RE, formatAmmanTime, parseSowBotNotes, type FieldKey, type FieldState } from '../lib/sowBotNotes';
import type { ProjectUpdate } from './types';
import { useClipped } from './useClipped';

const STATE_LABEL: Record<FieldState, string> = {
  ok: 'ok',
  pending: 'pending',
  blocked: 'blocked',
  unknown: 'unknown',
};

// These fields get their own callout treatment — left out of the plain
// label/value list so nothing prints twice.
const CALLOUT_FIELDS = new Set<FieldKey>(['blockers', 'slackBoardConflict']);

// These only exist in the note AT ALL for some projects — SF check and
// Install date on Hold are Hold-note-only, Slack vs board only gets
// written when there's a real conflict. A chip (even a muted or green one)
// for a field that was never asked about reads as "checked, nothing wrong"
// when the truth is "not applicable here" — so when absent, these get NO
// chip, NO row, and NO mention in the empty-fields summary at all (SOW Bot,
// screenshot review 2026-11-27). Every other field still shows its
// grey/unknown treatment when absent, because for those, absence really
// does mean "not found yet," a real answer worth showing.
const CONDITIONAL_FIELDS = new Set<FieldKey>(['slackBoardConflict', 'sfCheck', 'installDateOnHold']);

/** Which service a trailing link line opens, by host — SOW Bot's own
 *  request (2026-11-27): "Slack ↗" / "Salesforce ↗", not one generic
 *  "Open thread" for everything, since an SF check bullet links to SF
 *  records and some Slack links are channel posts, not threads. Exported —
 *  InstallFeedbackCard reuses this exact mapping for its own link button. */
export function linkLabel(url: string): string {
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
      nodes.push(<RichText key={nodes.length} text={prose.join('\n')} linkLabels />);
      prose = [];
    }
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (BARE_URL_RE.test(trimmed)) {
      flush();
      nodes.push(
        <a key={nodes.length} className="link-btn-ro" href={trimmed} target="_blank" rel="noopener noreferrer">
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
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const parsed = parseSowBotNotes(update.text);

  // The card's own body, collapsed to a few lines until asked (Aboud
  // 2026-12-01). `useClipped` decides whether the toggle appears at all, so a
  // short note gets no pointless "Show more" and a long one is never clipped
  // without saying so.
  const [bodyRef, clipped] = useClipped<HTMLDivElement>([update.id, update.text, update.editedAt, open]);
  const collapsible = clipped || open;

  // SOW Bot EDITS this note in place rather than posting a new one — 51 of the
  // 121 live notes carry an editedAt on a different DAY from `at`. Stamping
  // `at` under the word "Updated" therefore told the reader the note was last
  // touched on the day it was first posted, while showing them the edited
  // text: the card read "Nov 30" next to a thread copy of the same record that
  // had been rewritten on Dec 1 (Aboud 2026-12-01). The last write is what
  // "Updated" means, so that is what it shows.
  const lastAt = update.editedAt ?? update.at;
  const when = formatAmmanTime(lastAt);
  const stamp = update.editedAt
    ? `Edited ${new Date(update.editedAt).toLocaleString()}\nPosted ${new Date(update.at).toLocaleString()}`
    : new Date(update.at).toLocaleString();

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

  // Shown only when the body is actually taller than its collapsed height, so
  // a two-field note gets no pointless toggle and a long one never clips in
  // silence.
  const moreToggle = collapsible && (
    <button type="button" className="sowbot-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      {open ? 'Show less' : 'Show more'}
    </button>
  );

  // Rule 6: a body that doesn't fit the expected shape still shows, as-is —
  // same RichText rendering an ordinary update gets, just inside the pinned
  // card so it's still found at the top of the panel.
  if (!parsed) {
    return (
      <article className="sowbot-card" aria-label="SOW Bot notes">
        {head}
        <div ref={bodyRef} className={open ? 'sowbot-body open' : 'sowbot-body'}>
          <div className="sowbot-fallback">
            <RichText text={update.text} linkLabels />
          </div>
        </div>
        {moreToggle}
      </article>
    );
  }

  const byKey = Object.fromEntries(parsed.fields.map((f) => [f.key, f])) as Record<
    FieldKey,
    (typeof parsed.fields)[number]
  >;
  // Conditional fields (SF check, Install date on Hold, Slack vs board) drop
  // out entirely — no chip, no row, no "Not yet available" mention — when
  // this note never wrote the bullet at all (2026-11-27, screenshot
  // review). Every other field still shows a chip/row either way.
  const visibleFields = parsed.fields.filter((f) => !CONDITIONAL_FIELDS.has(f.key) || f.present);
  const plainFields = visibleFields.filter((f) => !CALLOUT_FIELDS.has(f.key));
  // Collapse real unknowns ("Not found", "Not posted yet", absent) into one
  // muted line so filled fields stand out (2026-11-27 dry run — Pre-Design
  // Analysis was empty on 17/20 real projects, Install date on 16). A field
  // like "None found" on a plain field never lands here — it has no
  // keyword match and classifies 'ok', not 'unknown' — so it keeps its full
  // row, per SOW Bot's correction.
  const detailFields = plainFields.filter((f) => f.state !== 'unknown');
  // "Install date" collapsing into the summary reads as a real gap even
  // when "Install date on Hold" already shows the exact same fact under
  // its own (flagged) label — suppress the redundant mention rather than
  // say "missing" right next to the date itself (Aboud, 2026-11-27).
  const installDateOnHold = byKey.installDateOnHold;
  const emptyFields = plainFields.filter(
    (f) => f.state === 'unknown' && !(f.key === 'installDate' && installDateOnHold?.present),
  );
  const blockers = byKey.blockers;
  const slackBoardConflict = byKey.slackBoardConflict;

  return (
    <article className="sowbot-card" aria-label="SOW Bot notes">
      {head}

      <ul className="sowbot-strip" aria-label="Field status">
        {visibleFields.map((f) => (
          <li key={f.key} className={`sowbot-chip sowbot-chip-${f.state}`} title={f.value || 'No data'}>
            {f.label}
            <span className="visually-hidden"> — {STATE_LABEL[f.state]}</span>
          </li>
        ))}
      </ul>

      {/* Everything below the status strip collapses together, and the
          CALLOUTS COME FIRST inside it.

          Both halves of that are measured, not stylistic. Keeping the callouts
          outside the collapse — the obvious way to guarantee a blocker is
          never hidden — left the card 428px tall on a real project at
          1280x800 and pushed all three updates off the bottom of the drawer,
          which is the complaint this whole change exists to fix. Ordering the
          alarm above the eight detail fields means the visible part of the
          collapsed card leads with the blocker instead of burying it, so the
          card gets shorter AND reads better. The strip above still shows a red
          Blockers chip regardless of scroll position. */}
      <div ref={bodyRef} className={open ? 'sowbot-body open' : 'sowbot-body'}>
        {blockers.state === 'blocked' ? (
          <div className="sowbot-callout danger">
            <strong>Blockers</strong>
            <FieldValue value={blockers.value} />
          </div>
        ) : (
          blockers.present && (
            <div className="sowbot-callout ok">
              <strong>All clear</strong> — no blockers reported.
            </div>
          )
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
      </div>
      {moreToggle}
    </article>
  );
}
