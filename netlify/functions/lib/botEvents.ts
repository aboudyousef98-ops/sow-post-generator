// SOW Bot timeline events, server side (Aboud 2026-12-04, timeline approval on
// the _PROPOSAL mockup).
//
// ⚠ MUST MIRROR src/lib/sowBotEvents.ts — the `SowBotEvent` shape, the six
// type keys and their canonical order, and `MAX_EVENTS_PER_NOTE`. That file
// renders what this one admits; if the two disagree about a key's spelling the
// board stores events the card files under "Other". Server functions
// deliberately do not import from src/ (see the botBoard.ts header), hence a
// copy — same arrangement as sfNotes.ts / botSfNotes.ts.
//
// This module is the WHOLE validation surface for events. It is strict on
// purpose: these rows are drawn into a card the coordinators read as the
// project's history, and there is no edit screen for a bot's mistake. Every
// refusal names the field, the index and the rule, so the bot's author can fix
// the payload without guessing — and nothing is written when anything fails.

import { isIsoDate } from './botBoard';

export interface SowBotEvent {
  id: string;
  date: string;
  type: SowBotEventType;
  summary: string;
  detail?: string;
  channel?: string;
  url?: string;
}

export type SowBotEventType = 'survey' | 'design' | 'ahj-utility' | 'install' | 'blocker' | 'other';

/** MUST MIRROR SOW_BOT_EVENT_TYPES in src/lib/sowBotEvents.ts (keys + order). */
export const EVENT_TYPES: SowBotEventType[] = ['survey', 'design', 'ahj-utility', 'install', 'blocker', 'other'];

/** The field names an event may carry. Anything else is a 400, not a silent
 *  drop — a mistyped `ur1` reads to the bot's author as "the link was stored". */
const EVENT_FIELDS = ['id', 'date', 'type', 'summary', 'detail', 'channel', 'url'] as const;

/**
 * Caps. The board is ONE blob that the app itself polls every 10 seconds, so
 * an unbounded per-note array is the same bandwidth problem the sfNotes cap
 * was written for. 50 events is years of a project's real history (the live
 * sample runs to 5); 20 per append call keeps one bad loop from filling a note
 * in a single request.
 */
export const MAX_EVENTS_PER_NOTE = 50;
export const MAX_EVENTS_PER_APPEND = 20;

export const SUMMARY_MAX = 200;
export const DETAIL_MAX = 500;
export const CHANNEL_MAX = 60;
/** A Slack channel name sent without its `#` — stored with one prefixed. */
const BARE_CHANNEL = /^[a-z0-9][a-z0-9_-]{0,58}$/;
export const URL_MAX = 500;
/** A uuid is 36 characters, so this admits the server's own ids with room for
 *  a short bot-supplied key like `slack-C01-p1700000000`. */
export const EVENT_ID_MAX = 40;
export const HEADLINE_MAX = 200;

export type EventsParse = { ok: true; events: SowBotEvent[] } | { ok: false; error: string };

/** Which body key is being validated — it is quoted back in every message so
 *  a 400 from `appendEvents` never reads as a complaint about `events`. */
export type EventsField = 'events' | 'appendEvents';

const str = (v: unknown): v is string => typeof v === 'string';

/**
 * Validate one body's event array. Returns fully-formed events: trimmed, with
 * the absent optional keys OMITTED (not stored as '') and with an id generated
 * for any event that arrived without one — so everything downstream, including
 * the append dedupe, can assume every event has an id.
 */
export function parseSowBotEvents(input: unknown, field: EventsField): EventsParse {
  if (!Array.isArray(input)) return { ok: false, error: `${field} must be an array of event objects` };
  const max = field === 'events' ? MAX_EVENTS_PER_NOTE : MAX_EVENTS_PER_APPEND;
  if (input.length > max) {
    return {
      ok: false,
      error:
        field === 'events'
          ? `too many events (${input.length}) — a note holds at most ${MAX_EVENTS_PER_NOTE}`
          : `too many appendEvents (${input.length}) — at most ${MAX_EVENTS_PER_APPEND} per call`,
    };
  }

  const events: SowBotEvent[] = [];
  for (let i = 0; i < input.length; i++) {
    const at = `${field}[${i}]`;
    const raw = input[i];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, error: `${at} must be an object` };
    }
    const o = raw as Record<string, unknown>;

    for (const key of Object.keys(o)) {
      if (!(EVENT_FIELDS as readonly string[]).includes(key)) {
        return { ok: false, error: `${at} has an unknown field "${key}" — allowed fields: ${EVENT_FIELDS.join(', ')}` };
      }
    }

    // --- date: required, a real calendar day, strict YYYY-MM-DD -------------
    // Strict for the same reason `designedDate` is: the card sorts these as
    // TEXT and slices the string for the circle, so "12/01/2026" would both
    // sort wrong and print wrong.
    if (!str(o.date) || !isIsoDate(o.date.trim())) {
      return { ok: false, error: `${at}.date is required and must be a calendar date in YYYY-MM-DD form` };
    }

    // --- type: required, one of the six ------------------------------------
    if (!str(o.type) || !(EVENT_TYPES as readonly string[]).includes(o.type)) {
      return { ok: false, error: `${at}.type is required and must be one of: ${EVENT_TYPES.join(', ')}` };
    }

    // --- summary: required, one line, 1..200 -------------------------------
    if (!str(o.summary) || !o.summary.trim()) {
      return { ok: false, error: `${at}.summary is required — 1 to ${SUMMARY_MAX} characters, one line` };
    }
    const summary = o.summary.trim();
    if (summary.length > SUMMARY_MAX) {
      return { ok: false, error: `${at}.summary is ${summary.length} characters — the cap is ${SUMMARY_MAX}` };
    }
    // One line because it IS one line in the card — a wrapped bold summary
    // pushes the detail out of the circle's row and breaks the rhythm.
    if (/[\r\n]/.test(summary)) return { ok: false, error: `${at}.summary must be one line — no line breaks` };

    const event: SowBotEvent = { id: '', date: o.date.trim(), type: o.type as SowBotEventType, summary };

    // --- id: optional, 1..40 ----------------------------------------------
    if (o.id !== undefined) {
      if (!str(o.id)) return { ok: false, error: `${at}.id must be a string` };
      const id = o.id.trim();
      if (!id) return { ok: false, error: `${at}.id must be a string of 1 to ${EVENT_ID_MAX} characters` };
      if (id.length > EVENT_ID_MAX) {
        return { ok: false, error: `${at}.id is ${id.length} characters — the cap is ${EVENT_ID_MAX}` };
      }
      event.id = id;
    } else {
      // The bot may send an event with no id at all — then it is simply a new
      // event every time, which is the honest reading of "I gave you nothing
      // to match on". Dedupe only ever protects an id the bot CHOSE.
      event.id = crypto.randomUUID();
    }

    // --- detail: optional, <=500 ------------------------------------------
    if (o.detail !== undefined) {
      if (!str(o.detail)) return { ok: false, error: `${at}.detail must be a string` };
      const detail = o.detail.trim();
      if (detail.length > DETAIL_MAX) {
        return { ok: false, error: `${at}.detail is ${detail.length} characters — the cap is ${DETAIL_MAX}` };
      }
      // Blank after trim = "I have nothing here", dropped rather than stored
      // as '' — same emptiness rule as sfNotes.
      if (detail) event.detail = detail;
    }

    // --- channel: optional, starts with #, <=60 ---------------------------
    if (o.channel !== undefined) {
      if (!str(o.channel)) return { ok: false, error: `${at}.channel must be a string` };
      let channel = o.channel.trim();
      // A bare Slack channel name (`design-sow-team`) is unambiguous, so the
      // `#` is added for it (2026-12-09). Anything else — capitals, spaces, a
      // person's name — still has to arrive with its own `#`, as before.
      if (BARE_CHANNEL.test(channel)) channel = `#${channel}`;
      if (channel) {
        // The `#` is required rather than added: the card prints this verbatim
        // and a channel without it reads as a person's name.
        if (!channel.startsWith('#')) {
          return { ok: false, error: `${at}.channel must start with "#" — e.g. "#design-sow-team"` };
        }
        if (channel.length > CHANNEL_MAX) {
          return { ok: false, error: `${at}.channel is ${channel.length} characters — the cap is ${CHANNEL_MAX}` };
        }
        event.channel = channel;
      }
    }

    // --- url: optional, https:// only, <=500 ------------------------------
    if (o.url !== undefined) {
      if (!str(o.url)) return { ok: false, error: `${at}.url must be a string` };
      const url = o.url.trim();
      if (url) {
        // https only, checked on the STORED value and not just at render
        // time: this string becomes an href, so `javascript:` and `data:`
        // must never reach the blob in the first place.
        if (!/^https:\/\//i.test(url)) return { ok: false, error: `${at}.url must be an https:// link` };
        if (url.length > URL_MAX) {
          return { ok: false, error: `${at}.url is ${url.length} characters — the cap is ${URL_MAX}` };
        }
        event.url = url;
      }
    }

    events.push(event);
  }
  return { ok: true, events };
}

export type HeadlineParse = { ok: true; headline: string | null } | { ok: false; error: string };

/**
 * The red line at the top of the card. `null` CLEARS it, on PATCH only — on
 * create there is nothing to clear, so a `null` there is a 400 that points at
 * the route which does support it, rather than a silently ignored key.
 *
 * Blank is also a 400, deliberately: `headline: "  "` is almost always a bug
 * in the sender, and treating it as "clear" would let one bad template wipe
 * the headline off every note in a run.
 */
export function parseSowBotHeadline(input: unknown, allowNull: boolean): HeadlineParse {
  if (input === null) {
    if (allowNull) return { ok: true, headline: null };
    return {
      ok: false,
      error: `headline must be a single-line string of at most ${HEADLINE_MAX} characters — null only clears an existing one, on PATCH`,
    };
  }
  if (!str(input)) {
    return { ok: false, error: `headline must be a single-line string of at most ${HEADLINE_MAX} characters` };
  }
  const headline = input.trim();
  if (!headline) return { ok: false, error: 'headline cannot be blank — send null to clear it' };
  if (headline.length > HEADLINE_MAX) {
    return { ok: false, error: `headline is ${headline.length} characters — the cap is ${HEADLINE_MAX}` };
  }
  if (/[\r\n]/.test(headline)) return { ok: false, error: 'headline must be one line — no line breaks' };
  return { ok: true, headline };
}

export type AppendResult =
  | { ok: true; events: SowBotEvent[]; appendedIds: string[]; skippedIds: string[] }
  | { ok: false; error: string };

/**
 * Append, deduping by id against what the note already carries AND within the
 * incoming batch itself.
 *
 * This is what makes the write retry-safe. SOW Bot runs on a schedule, a
 * Netlify function can be retried, and the only honest way for an append to be
 * idempotent is for the caller to name its events: send the same id twice and
 * the second one is skipped, reported, and the stored copy is left byte-
 * identical (first write wins — a retry is a repeat, not a correction; a
 * correction is a full `events` replace).
 *
 * The cap is checked AFTER the dedupe, on what would actually be written: a
 * retry against a full 50-event note must stay a 200 noop, not become a 400.
 */
export function appendSowBotEvents(existing: SowBotEvent[] | undefined, incoming: SowBotEvent[]): AppendResult {
  const kept = [...(existing ?? [])];
  const seen = new Set(kept.map((e) => e.id));
  const appendedIds: string[] = [];
  const skippedIds: string[] = [];
  for (const event of incoming) {
    if (seen.has(event.id)) {
      skippedIds.push(event.id);
      continue;
    }
    seen.add(event.id);
    kept.push(event);
    appendedIds.push(event.id);
  }
  if (kept.length > MAX_EVENTS_PER_NOTE) {
    return {
      ok: false,
      error: `appending ${appendedIds.length} events would put this note at ${kept.length}, over the ${MAX_EVENTS_PER_NOTE} cap — send a full "events" list with the old ones pruned instead`,
    };
  }
  return { ok: true, events: kept, appendedIds, skippedIds };
}

/** Deep equality for the stored arrays — drives the noop answer on a repeat
 *  write. Order matters: it is the card's same-date tie-break. */
export function sameSowBotEvents(a: SowBotEvent[] | undefined, b: SowBotEvent[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}
