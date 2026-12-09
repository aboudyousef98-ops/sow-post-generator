// Desktop pop-ups through the Notification API while the tool is open in a tab
// (11a). The server already decided WHAT may pop (item.popup / popAfter);
// planPops decides WHEN, once, from one tab. It lives beside the server code
// because Web Push (11b, closed-tab delivery) must make the same choice.

import type { Pop, PopState } from '../../netlify/functions/lib/popPlan';

export { SUMMARY_OVER, planPops, type Pop, type PopState } from '../../netlify/functions/lib/popPlan';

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
