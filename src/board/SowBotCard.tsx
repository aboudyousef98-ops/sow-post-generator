// The pinned SOW Bot card, rebuilt as the PROJECT TIMELINE (Aboud 2026-12-01:
// "i like the bot to be the one with the project timeline"; design agreed with
// SOW Bot itself in the Slack DM the same day, including its three honesty
// corrections and the Next bullet).
//
// The note is not twelve equal facts — seven of its bullets are the stages a
// SOW moves through. So the card draws the pipeline and marks where this
// project stopped: position first, colour second.
//
// The honesty rules, all SOW Bot's own (2026-12-01 DM), are load-bearing:
//  1. The timeline ONLY draws when the note carries the bot's state prefixes
//     ("Done: …" / "Pending: …" / "Blocked: …" / "Not found"). An unprefixed
//     note — all of them until the bot's format switch — gets the briefing
//     lead sentence instead. A pipeline guessed from keywords lies; better no
//     picture than a wrong one. The timeline turns on project by project as
//     the bot refreshes its notes.
//  2. "Not found" is a hollow grey dot, never ✕: on Installation Review and
//     Hold notes it usually means "older than my 30-day Slack window", not
//     "this never happened".
//  3. Stages before the BOARD's status read as done — a muted outlined tick
//     labelled "per board" — so an installed project never looks like it
//     skipped its survey, and inference never passes for a reported result.
//     An explicit bullet always beats the board.
//  4. The verdict line reads the BOARD status label, never the note's own
//     prose Status bullet ("Planset done (Rashed, 8.20 kW); in AHJ since…"
//     is a sentence, not a state).
//
// The raw post still renders in the thread below with Edit/Delete (rule 7);
// this card never replaces it.
//
// ---------------------------------------------------------------------------
// 2026-12-04 — THE EVENT TIMELINE (Aboud, timeline approval on the _PROPOSAL
// mockup: "this looks really nice wallah, lets have it done").
//
// A note that carries `update.events` draws a second, different body: a
// vertical timeline, newest on top, with the DATE inside a ~50px circle whose
// ring is coloured by event type. It REPLACES the field grid and the stage
// strip outright (Aboud's call) — not because they were wrong, but because
// they answer a different question. The strip answers "where is this stuck";
// the timeline answers "what happened, and when", which is what he asked for.
//
// Everything above this comment still runs, unchanged, for a note with no
// events — which is every note ever written before today. The two bodies share
// the head, the Next line and the footer context line; the timeline keeps no
// field grid, no verdict callout and no lead sentence, because its headline
// already says the one thing those three were for.
//
// Data, not prose: the events come from the bot as structured rows (see
// src/lib/sowBotEvents.ts and its server mirror), because no amount of parsing
// turns a 16-field text body into a dated list.

import { useState } from 'react';
import RichText from '../components/RichText';
import {
  SOW_BOT_EVENT_TYPES,
  eventDateParts,
  eventTypeClass,
  eventTypeLabel,
  sortSowBotEvents,
} from '../lib/sowBotEvents';
import {
  BARE_URL_RE,
  SOW_BOT_NOTES_HEADER,
  formatAmmanTime,
  parseSowBotNotes,
  prefixState,
  stripPrefix,
  type BotField,
  type FieldKey,
  type SowBotNotes,
} from '../lib/sowBotNotes';
import SowBotAvatar from './SowBotAvatar';
import type { ProjectUpdate } from './types';

/** SOW Bot's own 7-step order (its correction of mine: Planset between
 *  Pre-Design and Solrite; permit/TA before install, inspection/PTO after).
 *  ⚠ Aboud has not yet confirmed this order — it is data, one line to re-cut. */
const STAGES: { key: FieldKey; name: string }[] = [
  { key: 'surveySvt', name: 'Survey' },
  { key: 'preDesignAnalysis', name: 'Pre-Design' },
  { key: 'planset', name: 'Planset' },
  { key: 'solriteVerification', name: 'Solrite' },
  { key: 'permitTa', name: 'Permit / TA' },
  { key: 'installDate', name: 'Install' },
  { key: 'inspectionPto', name: 'Insp / PTO' },
];

/** Which stage a blocker's TEXT names — so the red dot lands on the stage the
 *  bot actually wrote about, not just the earliest unfinished one. */
const STAGE_WORDS: Partial<Record<FieldKey, RegExp>> = {
  surveySvt: /\b(survey|svt)\b/i,
  preDesignAnalysis: /\bpre[- ]?design\b/i,
  planset: /\b(planset|plan set|design set|stamp)/i,
  solriteVerification: /\bsolrite\b/i,
  permitTa: /\b(ahj|utility|permit|interconnect|(^|\W)ta(\W|$))/i,
  installDate: /\b(install|schedule|crew)\b/i,
  inspectionPto: /\b(inspection|pto|final)\b/i,
};

/** How far the BOARD's status implies the work has got (index into STAGES).
 *  Hold / Cancelled / the equipment tags imply nothing — a project can be
 *  parked at any point. ⚠ These numbers are a documented guess for Aboud to
 *  correct; they only drive the muted "per board" ticks, never a red. */
const BOARD_PROGRESS: Record<string, number> = {
  'New project': 0,
  'Pre-Design': 1,
  'Working on it': 2,
  'Check with design team': 2,
  'Pending Engineering Set': 2,
  'Pending Update': 2,
  'Pending Additional Information': 2,
  'Pending Review': 2,
  'Installation Review': 6,
  Done: 7,
};

type StageState = 'done' | 'board' | 'pending' | 'blocked' | 'todo';

const STAGE_GLYPH: Record<StageState, string> = { done: '✓', board: '✓', pending: '•', blocked: '✕', todo: '' };

export function hasPrefixedStages(parsed: SowBotNotes): boolean {
  const byKey = new Map(parsed.fields.map((f) => [f.key, f]));
  return STAGES.some((s) => {
    const f = byKey.get(s.key);
    return !!f?.present && prefixState(f.value) !== null;
  });
}

/** First clause, for the one-line stage sub-labels. */
function shortValue(v: string): string {
  const cut = v.split(/[;.]\s|\s—\s/)[0].trim();
  return cut.length > 34 ? `${cut.slice(0, 33).trim()}…` : cut;
}

function firstSentence(v: string): string {
  const line = v.split('\n')[0].trim();
  const m = line.match(/^[^.]+\./);
  return (m ? m[0] : line).trim();
}

const lower = (v: string) => (v ? v.charAt(0).toLowerCase() + v.slice(1) : v);
const stripDot = (v: string) => v.replace(/\s*\.\s*$/, '');

/** The destination a trailing link line opens, by host (SOW Bot's own ask). */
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

/** A field's trailing bare-URL lines as destination-labelled buttons. */
function Links({ value }: { value: string }) {
  const urls = value
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => BARE_URL_RE.test(l));
  if (!urls.length) return null;
  return (
    <>
      {urls.map((u) => (
        <a key={u} className="link-btn-ro" href={u} target="_blank" rel="noopener noreferrer">
          {linkLabel(u)} ↗
        </a>
      ))}
    </>
  );
}

/** Prose only — the link lines render separately through <Links>. */
const proseOf = (value: string) =>
  value
    .split('\n')
    .filter((l) => !BARE_URL_RE.test(l.trim()))
    .join('\n');

/**
 * The red line at the top of the timeline card, in order of trust
 * (2026-12-04):
 *
 *   1. `update.headline` — the bot SAYING the one-line verdict. Preferred
 *      outright: it is the only one of the three written to be a headline.
 *   2. the note's parsed `Status` bullet, state prefix stripped — the nearest
 *      thing the old format has to a verdict.
 *   3. the first real line of the text — a stub body's own opening sentence.
 *
 * Step 3 skips the `*SOW Bot notes*` header and any `•` bullet line: a card
 * headlined "• *AHJ / utility*: CenterPoint" would be reading the field list
 * out of context, which is worse than no headline. Nothing left ⇒ '' ⇒ no
 * headline element at all, rather than an empty red line.
 */
export function headlineOf(update: ProjectUpdate, parsed: SowBotNotes | null): string {
  const explicit = update.headline?.trim();
  if (explicit) return explicit;
  const status = parsed?.fields.find((f) => f.key === 'status');
  if (status?.present) {
    const fromStatus = stripDot(stripPrefix(proseOf(status.value)).trim());
    if (fromStatus) return fromStatus;
  }
  for (const raw of update.text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith(SOW_BOT_NOTES_HEADER) || line.startsWith('•')) continue;
    return line;
  }
  return '';
}

interface Flag {
  label: string;
  field: BotField;
  warn?: boolean;
}

export default function SowBotCard({
  update,
  duplicate,
  statusName,
}: {
  update: ProjectUpdate;
  duplicate: boolean;
  /** The BOARD's status label — '' when unset. See header note 4. */
  statusName: string;
}) {
  const [copied, setCopied] = useState(false);
  const parsed = parseSowBotNotes(update.text);

  const byKey = new Map<FieldKey, BotField>((parsed?.fields ?? []).map((f) => [f.key, f]));
  const get = (k: FieldKey): BotField | undefined => byKey.get(k);
  const blockers = get('blockers');
  const conflict = get('slackBoardConflict');
  const sfCheck = get('sfCheck');
  const next = get('next');
  const hold = get('installDateOnHold');

  const flags: Flag[] = [];
  if (blockers && blockers.state === 'blocked') flags.push({ label: 'Blockers', field: blockers });
  if (conflict?.present && conflict.state === 'blocked') flags.push({ label: 'Slack vs board', field: conflict });
  if (sfCheck?.present && (sfCheck.state === 'blocked' || sfCheck.state === 'pending')) {
    flags.push({ label: 'SF check', field: sfCheck, warn: sfCheck.state === 'pending' });
  }

  // The event timeline, when the bot sent one (2026-12-04). Read before the
  // `!parsed` fallback below on purpose: once SOW Bot shortens its text body
  // to a stub there may be no recognizable bullet left to parse, and the
  // events ARE the note at that point — they must still draw.
  const events = update.events ?? [];
  const hasTimeline = events.length > 0;

  // Smart start (collapse): a clean note folds, a note with something to say
  // opens. What survives a fold is the card's own one-glance summary — Next
  // and the timeline — never the answer itself.
  const [open, setOpen] = useState<boolean | null>(null);
  // An unparseable note starts EXPANDED: it has no summary to stand in for
  // it, so folding it would show a head and nothing else. A TIMELINE note
  // also starts expanded, for the opposite reason: all its fold hides is the
  // one footer context line, which the approved mockup shows.
  const expanded = open ?? (hasTimeline ? true : parsed ? flags.length > 0 : true);

  const boardStatus = statusName || 'No status';
  const prefixed = parsed ? hasPrefixedStages(parsed) : false;

  // ---- stage states (only computed when the timeline draws) ----------------
  let states: StageState[] = [];
  if (parsed && prefixed) {
    const base: StageState[] = STAGES.map(({ key }, idx) => {
      const f = get(key);
      const pre = f?.present ? prefixState(f.value) : null;
      if (pre === 'ok') return 'done';
      if (pre === 'blocked') return 'blocked';
      if (pre === 'pending') return 'pending';
      // No explicit state from the bot — the board may still vouch for it
      // (note 3). Only stages BEFORE the board's position, and only muted.
      const through = BOARD_PROGRESS[boardStatus];
      if (through !== undefined && idx < through) return 'board';
      if (key === 'installDate' && hold?.present) return 'pending';
      return 'todo';
    });
    // The blocker text paints the stage it NAMES red — never one already done.
    if (blockers?.state === 'blocked') {
      const hits = STAGES.map(
        ({ key }, i) =>
          !!STAGE_WORDS[key]?.test(blockers.value) && base[i] !== 'done' && base[i] !== 'board',
      );
      if (!hits.includes(true)) {
        const i = base.findIndex((b) => b !== 'done' && b !== 'board');
        if (i >= 0) hits[i] = true;
      }
      states = base.map((b, i) => (hits[i] ? 'blocked' : b));
    } else {
      states = base;
    }
  }

  const when = formatAmmanTime(update.editedAt ?? update.at);
  const stamp = update.editedAt
    ? `Edited ${new Date(update.editedAt).toLocaleString()}\nPosted ${new Date(update.at).toLocaleString()}`
    : new Date(update.at).toLocaleString();

  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(update.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable — silently no-op, same as MessagePolisher.
    }
  };

  const head = (
    <div
      className="sowbot-head clickable"
      onClick={(e) => {
        // Copy note lives here too and must not fold the card under the cursor.
        if ((e.target as HTMLElement).closest('.sowbot-copy-btn')) return;
        setOpen(!expanded);
      }}
    >
      <button
        type="button"
        className="sowbot-toggle"
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} SOW Bot notes`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!expanded);
        }}
      >
        <span className="chev" aria-hidden="true">
          ▶
        </span>
      </button>
      <SowBotAvatar />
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

  // ---- the footer context line, shared by BOTH bodies ----------------------
  // Lifted out of the main return (2026-12-04) so the timeline can end on the
  // same line the field card ends on — Aboud's mockup keeps it verbatim. Its
  // JSX is unchanged; only where it is declared moved.
  const context: string[] = [];
  const ahj = get('ahjUtility');
  if (ahj?.present && ahj.state !== 'unknown') context.push(stripDot(proseOf(ahj.value)));
  const shade = get('productionShade');
  if (shade?.present && shade.state !== 'unknown') context.push(stripDot(proseOf(shade.value)));
  const slack = get('latestSlackActivity');
  const footer =
    context.length > 0 || (slack?.present && slack.state !== 'unknown') ? (
      <p className="sowbot-ctx">
        {context.join(' · ')}
        {context.length > 0 && slack?.present && slack.state !== 'unknown' && ' · '}
        {slack?.present && slack.state !== 'unknown' && (
          <>
            <span className="dim">Last word: </span>
            {stripDot(proseOf(slack.value))} <Links value={slack.value} />
          </>
        )}
      </p>
    ) : null;

  // ---- the TIMELINE body (2026-12-04) --------------------------------------
  if (hasTimeline) {
    // Newest on top, same-date ties broken by append order — the shared rule,
    // so the server's stored order and this reading can never disagree.
    const ordered = sortSowBotEvents(events);
    // ⚠ marks a real blocker and nothing else. The headline is red either way
    // (the mockup's own choice), but the icon only rides along when one of the
    // events actually IS a blocker — an ⚠ on "install booked" is the kind of
    // false alarm the lead sentence was already fixed for once.
    const blocked = events.some((e) => e.type === 'blocker');
    const headline = headlineOf(update, parsed);
    return (
      <article className="sowbot-card" aria-label="SOW Bot notes">
        {head}

        {/* Next survives, when the note still carries the bullet — it is the
            one line a coordinator opened the drawer for, and it is not part
            of the grid the timeline replaces. */}
        {next?.present && next.value && (
          <p className="sowbot-next">
            <span className="lbl">Next</span>
            <b>{stripDot(proseOf(next.value))}</b>
            <Links value={next.value} />
          </p>
        )}

        {headline && (
          <p className="sowbot-tl-headline" role="status">
            {blocked && <span aria-hidden="true">⚠ </span>}
            {headline}
          </p>
        )}

        <ul className="sowbot-tl-legend" aria-label="Event types">
          {SOW_BOT_EVENT_TYPES.map((t) => (
            <li key={t.key} className="sowbot-tl-legend-item">
              <i className={`sowbot-tl-swatch ${eventTypeClass(t.key)}`} aria-hidden="true" />
              {t.label}
            </li>
          ))}
        </ul>

        <ol className="sowbot-tl" aria-label="Project timeline, newest first">
          {ordered.map((ev) => {
            const { day, year } = eventDateParts(ev.date);
            return (
              <li key={ev.id} className={`sowbot-evt ${eventTypeClass(ev.type)}`}>
                <span className="sowbot-evt-dot">
                  {day}
                  {year && <small>{year}</small>}
                </span>
                {/* The ring colour is never the only carrier of the type. */}
                <span className="visually-hidden">{eventTypeLabel(ev.type)} — </span>
                <div className="sowbot-evt-summary">
                  <RichText text={ev.summary} />
                </div>
                {ev.detail && (
                  <div className="sowbot-evt-detail">
                    <RichText text={ev.detail} linkLabels />
                  </div>
                )}
                {(ev.channel || ev.url) && (
                  <div className="sowbot-evt-meta">
                    {ev.channel && <span className="sowbot-evt-chan">{ev.channel}</span>}
                    {ev.url && (
                      <a className="link-btn-ro" href={ev.url} target="_blank" rel="noopener noreferrer">
                        {linkLabel(ev.url)} ↗
                      </a>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        {expanded && footer && <div className="sowbot-detail">{footer}</div>}
      </article>
    );
  }

  // Rule 6: a body that doesn't fit the expected shape still shows, as-is.
  if (!parsed) {
    return (
      <article className="sowbot-card" aria-label="SOW Bot notes">
        {head}
        {expanded && (
          <div className="sowbot-fallback">
            <RichText text={update.text} linkLabels />
          </div>
        )}
      </article>
    );
  }

  // ---- the briefing lead sentence — the whole card on an unprefixed note ----
  const lead = (() => {
    if (blockers && blockers.state === 'blocked') {
      return (
        <p className="sowbot-lead bad" role="status">
          <span aria-hidden="true">⚠ </span>
          {boardStatus} — {lower(firstSentence(stripPrefix(blockers.value)))}
        </p>
      );
    }
    if (blockers?.present) {
      return (
        <p className="sowbot-lead" role="status">
          <span aria-hidden="true">✓ </span>
          {boardStatus}, nothing blocking it.
        </p>
      );
    }
    return (
      <p className="sowbot-lead none" role="status">
        <span aria-hidden="true">– </span>
        {boardStatus}, and nobody has checked it for blockers.
      </p>
    );
  })();

  return (
    <article className="sowbot-card" aria-label="SOW Bot notes">
      {head}

      {/* Next — the one thing a coordinator opened the drawer to find. It
          never hides, folded or not. */}
      {next?.present && next.value && (
        <p className="sowbot-next">
          <span className="lbl">Next</span>
          <b>{stripDot(proseOf(next.value))}</b>
          <Links value={next.value} />
        </p>
      )}

      {prefixed ? (
        /* The timeline — also visible folded: two red dots answer "where is
           it stuck" without a click. */
        <div className="sowbot-track" role="list" aria-label="Stages">
          {STAGES.map(({ key, name }, idx) => {
            const f = get(key);
            const state = states[idx];
            const doneish = (x: StageState) => x === 'done' || x === 'board';
            const linked = idx > 0 && doneish(state) && doneish(states[idx - 1]);
            const sub =
              state === 'board' && !(f?.present && prefixState(f.value))
                ? 'per board'
                : !f?.present
                  ? 'not posted'
                  : stripDot(shortValue(stripPrefix(proseOf(f.value)))) || 'not found';
            return (
              <div
                key={key}
                role="listitem"
                className={`sowbot-stage ${state}${linked ? (state === 'done' && states[idx - 1] === 'done' ? ' linked' : ' linked-board') : ''}`}
              >
                <span className="dot" aria-hidden="true">
                  {STAGE_GLYPH[state]}
                </span>
                <span className="nm">{name}</span>
                <span className="val" title={f?.value || 'Not posted'}>
                  {sub}
                  <span className="visually-hidden"> — {state}</span>
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        /* Day one, and every note the bot has not refreshed yet (rule 1). */
        lead
      )}

      {expanded && (
        <div className="sowbot-detail">
          {prefixed &&
            (blockers?.state === 'blocked' ? (
              <div className="sowbot-callout danger">
                <strong>{boardStatus}</strong> — {stripPrefix(proseOf(blockers.value))} <Links value={blockers.value} />
              </div>
            ) : blockers?.present ? (
              <div className="sowbot-callout ok">
                <strong>{boardStatus}</strong> — nothing blocking.
              </div>
            ) : (
              <div className="sowbot-callout none">
                <strong>{boardStatus}</strong> — blockers not checked yet.
              </div>
            ))}

          {flags
            .filter((fl) => fl.label !== 'Blockers')
            .map((fl) => (
              <div key={fl.label} className={`sowbot-flag${fl.warn ? ' warn' : ''}`}>
                <span aria-hidden="true">⚠</span>
                <span>
                  <b>{fl.label}</b> — {proseOf(fl.field.value)} <Links value={fl.field.value} />
                </span>
              </div>
            ))}

          {/* On an UNPREFIXED note the timeline cannot draw, so the expanded
              detail keeps the plain field list — the lead sentence summarises,
              this is still where the actual values live until the bot's
              format switch reaches this note. */}
          {!prefixed && (
            <dl className="sowbot-fields">
              {parsed.fields
                .filter((f) => f.present && f.state !== 'unknown')
                // The context line below already carries these three — a
                // field prints ONCE in this card, never twice.
                .filter(
                  (f) =>
                    !['next', 'blockers', 'slackBoardConflict', 'sfCheck', 'ahjUtility', 'productionShade', 'latestSlackActivity'].includes(
                      f.key,
                    ),
                )
                .map((f) => (
                  <div className="sowbot-field" key={f.key}>
                    <dt>{f.label}</dt>
                    <dd>
                      {proseOf(f.value)} <Links value={f.value} />
                    </dd>
                  </div>
                ))}
            </dl>
          )}

          {footer}
        </div>
      )}
    </article>
  );
}
