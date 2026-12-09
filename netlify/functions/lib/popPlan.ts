// WHEN to pop, shared by the two things that can: an open tab
// (src/lib/desktopNotify.ts) and Web Push (lib/push.ts). One planner, so both
// pick the same items and give them the same `tag` — which is what lets the
// browser collapse them instead of showing two. Pure; safe in the client bundle.

import { type InboxItem, type NotifyPrefs, quietUntil } from './notify';

/** More than this at once becomes a single summary. */
export const SUMMARY_OVER = 3;
/** An unread item older than this is history, not news. */
const NEWS_MS = 24 * 60 * 60 * 1000;

export type PopItem = Pick<
  InboxItem,
  'id' | 'popKey' | 'popup' | 'popAfter' | 'readAt' | 'at' | 'text' | 'note' | 'projectName' | 'projectId' | 'target'
>;

export interface PopState {
  popped: string[];
  digestDay?: string;
}

export interface Pop<T extends PopItem = PopItem> {
  title: string;
  body: string;
  tag: string;
  /** Present for a single item: what a click opens. */
  item?: T;
}

/** Calendar day and hour that the digest rule is judged in. */
export type Clock = (now: Date) => { day: string; hour: number };

/** The browser's own clock. */
const localClock: Clock = (d) => ({ day: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`, hour: d.getHours() });

/** A server has no "local" — judge the digest in the person's zone. */
export function zoneClock(timeZone: string): Clock {
  return (now) => {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now);
      const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
      return { day: `${part('year')}-${part('month')}-${part('day')}`, hour: part('hour') };
    } catch {
      return localClock(now);
    }
  };
}

/**
 * What to show now, and the state to remember. `state === null` is the first
 * run: everything already there is marked seen, silently.
 * `digest: false` leaves digest items waiting (the write path sends instant only).
 */
export function planPops<T extends PopItem>(
  items: T[],
  state: PopState | null,
  prefs: NotifyPrefs,
  now: Date = new Date(),
  opts: { clock?: Clock; digest?: boolean } = {},
): { pops: Pop<T>[]; state: PopState } {
  if (!state) return { pops: [], state: { popped: items.map((i) => i.popKey) } };
  // Quiet hours queue everything, the top triggers included.
  if (quietUntil(prefs, now)) return { pops: [], state };

  const popped = new Set(state.popped);
  const waiting = items.filter(
    (i) =>
      !i.readAt &&
      !popped.has(i.popKey) &&
      (!i.popAfter || Date.parse(i.popAfter) <= now.getTime()) &&
      now.getTime() - Date.parse(i.popAfter ?? i.at) <= NEWS_MS,
  );
  const instant = waiting.filter((i) => i.popup === 'instant');
  const { day, hour } = (opts.clock ?? localClock)(now);
  const digestDue = opts.digest !== false && state.digestDay !== day && hour >= prefs.digestHour;
  const digest = digestDue ? waiting.filter((i) => i.popup === 'digest') : [];

  const pops: Pop<T>[] = [];
  const lines = (list: T[]) => list.slice(0, SUMMARY_OVER).map((i) => i.text).join('\n');
  // Held by quiet hours → one summary when they end, however few.
  const held = instant.filter((i) => i.popAfter);
  if (instant.length > SUMMARY_OVER || (held.length > 1 && held.length === instant.length)) {
    pops.push({ title: `${instant.length} new notifications`, body: lines(instant), tag: 'sow-summary' });
  } else {
    for (const i of instant) pops.push({ title: i.text, body: i.note ?? i.projectName, tag: i.id, item: i });
  }
  if (digest.length) {
    pops.push({ title: `Daily digest: ${digest.length} update${digest.length === 1 ? '' : 's'}`, body: lines(digest), tag: 'sow-digest' });
  }

  for (const i of [...instant, ...digest]) popped.add(i.popKey);
  return {
    pops,
    state: { popped: [...popped].slice(-600), digestDay: digest.length ? day : state.digestDay },
  };
}
