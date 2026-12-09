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
}

export const fetchPrefs = (user: string, scope: 'prefs' | 'defaults') => json<PrefsAnswer>(path(scope, user));

export const savePrefs = (user: string, scope: 'prefs' | 'defaults', stored: StoredPrefs) =>
  json<PrefsAnswer>(path(scope, user), { method: 'PUT', body: stored });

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
