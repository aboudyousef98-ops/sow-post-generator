// Desktop pop-ups through the Notification API while the tool is open in a tab
// (11a). The server already decided WHAT may pop (item.popup / popAfter); this
// decides WHEN, once, from one tab. Closed-tab delivery is 11b (Web Push).

import { quietUntil } from '../../netlify/functions/lib/notify';
import type { InboxItem, NotifyPrefs } from './notifications';

/** More than this at once becomes a single summary. */
export const SUMMARY_OVER = 3;
/** An unread item older than this is history, not news. */
const NEWS_MS = 24 * 60 * 60 * 1000;

export interface PopState {
  popped: string[];
  digestDay?: string;
}

export interface Pop {
  title: string;
  body: string;
  tag: string;
  /** Present for a single item: what a click opens. */
  item?: InboxItem;
}

const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/**
 * What to show now, and the state to remember. `state === null` is the first
 * run on this browser: everything already there is marked seen, silently.
 */
export function planPops(
  items: InboxItem[],
  state: PopState | null,
  prefs: NotifyPrefs,
  now: Date = new Date(),
): { pops: Pop[]; state: PopState } {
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
  const digestDue = state.digestDay !== dayOf(now) && now.getHours() >= prefs.digestHour;
  const digest = digestDue ? waiting.filter((i) => i.popup === 'digest') : [];

  const pops: Pop[] = [];
  // Held by quiet hours → one summary when they end, however few.
  const held = instant.filter((i) => i.popAfter);
  if (instant.length > SUMMARY_OVER || (held.length > 1 && held.length === instant.length)) {
    pops.push({ title: `${instant.length} new notifications`, body: instant.slice(0, SUMMARY_OVER).map((i) => i.text).join('\n'), tag: 'sow-summary' });
  } else {
    for (const i of instant) pops.push({ title: i.text, body: i.note ?? i.projectName, tag: i.id, item: i });
  }
  if (digest.length) {
    pops.push({ title: `Daily digest: ${digest.length} update${digest.length === 1 ? '' : 's'}`, body: digest.slice(0, SUMMARY_OVER).map((i) => i.text).join('\n'), tag: 'sow-digest' });
  }

  for (const i of [...instant, ...digest]) popped.add(i.popKey);
  return {
    pops,
    state: { popped: [...popped].slice(-600), digestDay: digest.length ? dayOf(now) : state.digestDay },
  };
}

const stateKey = (user: string) => `sowpost.popped.v1.${user}`;

export function loadPopState(user: string): PopState | null {
  try {
    const raw = localStorage.getItem(stateKey(user));
    return raw ? (JSON.parse(raw) as PopState) : null;
  } catch {
    return null;
  }
}

export function savePopState(user: string, state: PopState): void {
  try {
    localStorage.setItem(stateKey(user), JSON.stringify(state));
  } catch {
    // Private mode: the tag still stops visible duplicates.
  }
}

export type Permission = 'unsupported' | 'default' | 'granted' | 'denied';

export function permission(): Permission {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

/** Only ever call from a click handler — browsers (and people) require it. */
export async function askPermission(): Promise<Permission> {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.requestPermission();
}

export function showPop(pop: Pop, onClick: () => void): void {
  try {
    const n = new Notification(pop.title, { body: pop.body, tag: pop.tag, renotify: true } as NotificationOptions);
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    // Phone browsers refuse `new Notification` without a service worker (11b).
  }
}

// ---- cross-tab --------------------------------------------------------------

export type TabMessage = 'changed' | 'prefs';
const CHANNEL = 'sowpost-notify';

export function tellTabs(message: TabMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(message);
  channel.close();
}

export function listenTabs(onMessage: (m: TabMessage) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e) => onMessage(e.data as TabMessage);
  return () => channel.close();
}

/**
 * Hold a Web Lock so exactly one tab is the one that pops. Without the API
 * every tab acts as leader and the notification `tag` collapses duplicates.
 */
export function claimLeader(user: string, onChange: (leader: boolean) => void): () => void {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) {
    onChange(true);
    return () => {};
  }
  const abort = new AbortController();
  let release: (() => void) | undefined;
  locks
    .request(`sowpost-notify-${user}`, { signal: abort.signal }, () => {
      if (abort.signal.aborted) return undefined;
      onChange(true);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    })
    .catch(() => {}); // aborted while still waiting
  return () => {
    abort.abort();
    release?.();
  };
}
