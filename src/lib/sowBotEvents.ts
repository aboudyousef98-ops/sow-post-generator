// SOW Bot timeline events — the shared shape and the presentation rules
// (Aboud 2026-12-04, timeline approval on the _PROPOSAL mockup: "this looks
// really nice wallah, lets have it done").
//
// Why events at all. The bot's note has until now been ONE text body that
// `sowBotNotes.ts` parses into 16 named fields — a snapshot of where a project
// stands. What Aboud's sketch asks for is the opposite axis: not "what is the
// state of each stage" but "what happened, and when", newest first, with the
// date in the circle. That is a LIST, and no amount of parsing turns 16 fields
// into one. So the bot sends it as data instead.
//
// ⚠ MUST MIRROR netlify/functions/lib/botEvents.ts — the `SowBotEvent` shape,
// the six type keys and their canonical order. The server validates what it
// stores and this file renders it; if the two disagree about the key spelling
// or the type list, the board stores events the card silently files under
// "Other". Server functions deliberately do not import from src/ (see the
// botBoard.ts header), hence a copy, not a shared module — same arrangement as
// sfNotes.ts / botSfNotes.ts.
//
// The old path is untouched: a note with no `events` renders exactly the card
// it rendered yesterday, parsed out of its text. Events are additive, note by
// note, as the bot starts sending them.

/** One thing that happened, on one day. */
export interface SowBotEvent {
  /** Stable id — the server generates one when the bot omits it. It is also
   *  the dedupe key for `appendEvents`, which is what makes a retried append
   *  idempotent (see botEvents.ts). */
  id: string;
  /** Calendar day, `YYYY-MM-DD`. No time: the circle shows a DAY, and a Slack
   *  timestamp pretending to be a precise event time is false precision. */
  date: string;
  type: SowBotEventType;
  /** One line, the bold line in the circle's row. */
  summary: string;
  /** The smaller second line. Optional — plenty of events are one line. */
  detail?: string;
  /** Slack channel, with its `#`. Shown as plain text, not a link. */
  channel?: string;
  /** `https://` permalink — rendered as the card's existing Slack chip. */
  url?: string;
}

export type SowBotEventType = 'survey' | 'design' | 'ahj-utility' | 'install' | 'blocker' | 'other';

/**
 * The six types, in the mockup's legend order. Ring colour is per type and
 * lives in theme.css as `--sowbot-evt-<key>`; the label is what the legend and
 * the screen-reader text read.
 */
export const SOW_BOT_EVENT_TYPES: { key: SowBotEventType; label: string }[] = [
  { key: 'survey', label: 'Survey' },
  { key: 'design', label: 'Design' },
  { key: 'ahj-utility', label: 'AHJ / Utility' },
  { key: 'install', label: 'Install' },
  { key: 'blocker', label: 'Blocker' },
  { key: 'other', label: 'Other' },
];

/** MUST MIRROR MAX_EVENTS_PER_NOTE in netlify/functions/lib/botEvents.ts. */
export const MAX_EVENTS_PER_NOTE = 50;

/**
 * A type this build has never heard of — a future bot version, or a note
 * written by a newer deploy and read by a stale tab — reads as Other rather
 * than rendering an unstyled circle. The server is the gatekeeper; the card
 * is deliberately forgiving.
 */
function knownType(type: string): SowBotEventType {
  return SOW_BOT_EVENT_TYPES.some((t) => t.key === type) ? (type as SowBotEventType) : 'other';
}

export function eventTypeLabel(type: string): string {
  const key = knownType(type);
  return SOW_BOT_EVENT_TYPES.find((t) => t.key === key)!.label;
}

/** The per-event CSS class. Prefixed so `t-design` can never collide with a
 *  layout class that happens to be called `design`. */
export function eventTypeClass(type: string): string {
  return `t-${knownType(type)}`;
}

/**
 * Newest on top. A same-date tie is broken by REVERSE array order — the bot
 * appends chronologically, so the later element is the later fact, and the
 * mockup shows exactly that (the Nov 18 blocker sits above the Nov 18 SVT).
 * Never mutates its argument: the array belongs to the board blob.
 */
export function sortSowBotEvents(events: SowBotEvent[]): SowBotEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.date === b.event.date ? b.index - a.index : b.event.date.localeCompare(a.event.date)))
    .map((x) => x.event);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * What goes inside the circle: "Dec 1" over a small "2026".
 *
 * Read off the STRING, never through `new Date(date)`. `new Date('2026-01-01')`
 * is midnight UTC, which is Dec 31 for every reader west of Greenwich — the
 * circle has to say the day the bot meant, in Jordan, for everyone. An
 * unreadable date degrades to itself rather than to "Invalid Date".
 */
export function eventDateParts(date: string): { day: string; year: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return { day: date, year: '' };
  const month = MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  if (!month || day < 1 || day > 31) return { day: date, year: '' };
  return { day: `${month} ${day}`, year: m[1] };
}
