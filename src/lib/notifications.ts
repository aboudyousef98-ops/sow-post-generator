// Notifications, browser side (11a).
//
// Aboud 2026-10-17 #10 asked for the best notification system for this team,
// and the first answer was a bell derived from the synced board. It grew into
// a global feed: everyone's changes (your own included), no per-item read
// state, capped at 50. From 11a the SERVER decides who hears what
// (netlify/functions/lib/notify.ts) and keeps a per-user inbox, so read state
// follows you across devices. This file is the client of that inbox: requests,
// filters, and nothing about noise rules.

import type { InboxItem, NotifyPrefs, NotifyType, StoredPrefs } from '../../netlify/functions/lib/notify';

export type { InboxItem, NotifyPrefs, NotifyType, StoredPrefs };

const TOKEN = import.meta.env.VITE_API_PATH_TOKEN ?? 'changeme';

type PushOp = 'push-config' | 'push-subscription';

function path(op: '' | 'read' | 'prefs' | 'defaults' | PushOp, user: string, query: Record<string, string> = {}): string {
  const q = new URLSearchParams({ user, ...query });
  return `/api/${TOKEN}/notifications${op ? `/${op}` : ''}?${q}`;
}

async function json<T>(url: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(
    url,
    init ? { method: init.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) } : undefined,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** The Web Push routes (lib/webPush.ts). */
export const pushRequest = <T = unknown>(op: PushOp, user: string, init?: { method: string; body: unknown }) =>
  json<T>(path(op, user), init);

export interface InboxPage {
  items: InboxItem[];
  unread: number;
  nextBefore: string | null;
  etag?: string;
  unchanged?: boolean;
}

export const fetchInbox = (user: string, query: { before?: string; etag?: string } = {}) =>
  json<InboxPage>(path('', user, query as Record<string, string>));

export const markRead = (user: string, ids: string[] | 'all') =>
  json<{ unread: number }>(path('read', user), { method: 'POST', body: ids === 'all' ? { all: true } : { ids } });

export interface PrefsAnswer {
  prefs: NotifyPrefs;
  stored: StoredPrefs;
  /**
   * The stored layer's etag, `null` when nothing is stored yet, absent from an
   * older server. Send it back to savePrefs so a save made from an old copy is
   * refused instead of silently undoing a newer one (2026-12-18).
   */
  version?: string | null;
}

/** The server refused a save because the settings changed since they were loaded. */
export class StalePrefsError extends Error {
  constructor(readonly current: PrefsAnswer) {
    super('stale');
    this.name = 'StalePrefsError';
  }
}

export const fetchPrefs = (user: string, scope: 'prefs' | 'defaults') => json<PrefsAnswer>(path(scope, user));

/**
 * `version` is the PrefsAnswer.version the sheet last saw. `undefined` (an
 * older server never sent one) sends no check at all; `null` means "nothing
 * was stored when I loaded" and goes out as the `none` sentinel. A 409 throws
 * StalePrefsError carrying the server's current answer.
 */
export async function savePrefs(
  user: string,
  scope: 'prefs' | 'defaults',
  stored: StoredPrefs,
  version?: string | null,
): Promise<PrefsAnswer> {
  const query: Record<string, string> = version === undefined ? {} : { base: version ?? 'none' };
  const res = await fetch(path(scope, user, query), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(stored),
  });
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as (PrefsAnswer & { error?: string }) | null;
    if (body?.error === 'stale' && body.prefs) throw new StalePrefsError(body);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as PrefsAnswer;
}

export type InboxFilter = 'all' | 'unread' | 'mention' | 'assigned' | 'status' | 'comment';

export const FILTERS: [InboxFilter, string][] = [
  ['all', 'All'],
  ['unread', 'Unread'],
  ['mention', 'Mentions'],
  ['assigned', 'Assigned'],
  ['status', 'Status'],
  ['comment', 'Comments'],
];

export const TYPE_LABEL: Record<NotifyType, string> = {
  assigned: 'Assigned',
  status: 'Status',
  mention: 'Mention',
  comment: 'Comment',
  card: 'Card',
};

export function filterItems(items: InboxItem[], filter: InboxFilter): InboxItem[] {
  if (filter === 'all') return items;
  if (filter === 'unread') return items.filter((i) => !i.readAt);
  return items.filter((i) => i.type === filter);
}

export const badgeText = (unread: number) => (unread > 99 ? '99+' : String(unread));
