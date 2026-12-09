// The one poller behind the bell: first page on an interval while visible and
// on focus, older pages on demand, read marks applied optimistically.

import { useCallback, useEffect, useRef, useState } from 'react';
import { claimLeader, listenTabs, tellTabs } from '../lib/desktopNotify';
import { fetchInbox, markRead, type InboxItem } from '../lib/notifications';

export const POLL_MS = 15_000;
/** A hidden tab polls only if it is the one that pops, and less often. */
export const HIDDEN_POLL_MS = 60_000;

export interface Inbox {
  items: InboxItem[];
  unread: number;
  status: 'loading' | 'ready' | 'error';
  hasMore: boolean;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  read: (ids: string[] | 'all') => Promise<void>;
  /** True in the one tab that shows desktop pop-ups. */
  leader: { current: boolean };
}

export function useInbox(user: string): Inbox {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [status, setStatus] = useState<Inbox['status']>('loading');
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const etag = useRef<string | undefined>(undefined);
  const paged = useRef(false);
  /** Bumped by every read mark: a poll sent before it would undo it. */
  const marks = useRef(0);
  const leader = useRef(false);
  const lastPoll = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const sent = marks.current;
      lastPoll.current = Date.now();
      const page = await fetchInbox(user, etag.current ? { etag: etag.current } : {});
      if (sent !== marks.current) return;
      setStatus('ready');
      if (page.unchanged) return;
      if (!Array.isArray(page.items)) return;
      // Something new seen by a visible tab: wake the (maybe hidden) leader
      // now rather than at its next slow poll.
      if (etag.current && page.etag !== etag.current && !leader.current) tellTabs('changed');
      etag.current = page.etag;
      setUnread(page.unread);
      setItems((cur) => {
        if (!paged.current) return page.items;
        const ids = new Set(page.items.map((i) => i.id));
        const oldest = page.items.at(-1)?.at ?? '';
        return [...page.items, ...cur.filter((i) => !ids.has(i.id) && i.at < oldest)];
      });
      if (!paged.current) setNextBefore(page.nextBefore);
    } catch {
      // Keep what is on screen; only a first load shows the error.
      setStatus((s) => (s === 'ready' ? s : 'error'));
    }
  }, [user]);

  useEffect(() => {
    etag.current = undefined;
    paged.current = false;
    setItems([]);
    setUnread(0);
    setStatus('loading');
    void refresh();
    const pull = () => {
      if (document.visibilityState === 'visible') return void refresh();
      if (leader.current && Date.now() - lastPoll.current >= HIDDEN_POLL_MS - 1000) void refresh();
    };
    const timer = setInterval(pull, POLL_MS);
    window.addEventListener('focus', pull);
    const release = claimLeader(user, (is) => {
      leader.current = is;
    });
    // Another tab marked something read, or saw something new.
    const stop = listenTabs((m) => {
      if (m !== 'changed') return;
      etag.current = undefined;
      void refresh();
    });
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', pull);
      leader.current = false;
      release();
      stop();
    };
  }, [refresh, user]);

  const loadMore = useCallback(async () => {
    if (!nextBefore) return;
    try {
      const page = await fetchInbox(user, { before: nextBefore });
      paged.current = true;
      setItems((cur) => [...cur, ...page.items.filter((i) => !cur.some((c) => c.id === i.id))]);
      setNextBefore(page.nextBefore);
    } catch {
      // The button stays; pressing it again retries.
    }
  }, [user, nextBefore]);

  const read = useCallback(
    async (ids: string[] | 'all') => {
      const now = new Date().toISOString();
      const hit = (i: InboxItem) => !i.readAt && (ids === 'all' || ids.includes(i.id));
      const marked = items.filter(hit).length;
      marks.current += 1;
      setItems((cur) => cur.map((i) => (hit(i) ? { ...i, readAt: now } : i)));
      setUnread((n) => (ids === 'all' ? 0 : Math.max(0, n - marked)));
      try {
        const res = await markRead(user, ids);
        marks.current += 1; // also drop polls sent while the mark was in flight
        etag.current = undefined;
        setUnread(res.unread);
        tellTabs('changed');
      } catch {
        etag.current = undefined; // next poll restores the server's truth
      }
    },
    [user, items],
  );

  return { items, unread, status, hasMore: nextBefore !== null, refresh, loadMore, read, leader };
}
