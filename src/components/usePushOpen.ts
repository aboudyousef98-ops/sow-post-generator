// A click on a pushed notification (public/sw.js): either a message to this
// open tab, or `?open=` on the URL the service worker opened.

import { useEffect, useRef } from 'react';
import type { InboxItem } from '../lib/notifications';

export interface OpenRequest {
  /** Absent for a summary: show the list. */
  projectId?: string;
  target?: InboxItem['target'];
  itemId?: string;
}

const clean = (projectId: unknown, target: unknown, itemId: unknown): OpenRequest =>
  typeof projectId === 'string' && projectId
    ? {
        projectId,
        target: target === 'thread' ? 'thread' : 'activity',
        ...(typeof itemId === 'string' && itemId ? { itemId } : {}),
      }
    : {};

export function usePushOpen(onRequest: (request: OpenRequest) => void): void {
  const handler = useRef(onRequest);
  useEffect(() => {
    handler.current = onRequest;
  });

  useEffect(() => {
    const url = new URL(window.location.href);
    const open = url.searchParams.get('open');
    if (open) {
      const request = open === 'list' ? {} : clean(open, url.searchParams.get('target'), url.searchParams.get('item'));
      // Used once: a reload must not jump again.
      for (const key of ['open', 'target', 'item']) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, '', url);
      handler.current(request);
    }

    const worker = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    if (!worker) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; projectId?: unknown; target?: unknown; itemId?: unknown } | null;
      if (data?.type === 'sow-open') handler.current(clean(data.projectId, data.target, data.itemId));
    };
    worker.addEventListener('message', onMessage);
    worker.startMessages?.();
    return () => worker.removeEventListener('message', onMessage);
  }, []);
}
