// The notification bell: my inbox (see lib/notifications.ts). A dropdown in
// the desktop top bar; on the phone a bottom-bar button opening a sheet.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  badgeText,
  filterItems,
  FILTERS,
  TYPE_LABEL,
  type InboxFilter,
  type InboxItem,
} from '../lib/notifications';
import { relativeTime } from '../lib/dates';
import NotificationSettings from './NotificationSettings';
import { Bone, SkeletonStatus } from './Skeleton';
import { useDesktopPopups } from './useDesktopPopups';
import { useInbox } from './useInbox';
import { usePushOpen } from './usePushOpen';

export type NotificationTarget = InboxItem['target'];

function ListSkeleton() {
  return (
    <SkeletonStatus message="Loading notifications…">
      {[0, 1, 2, 3].map((i) => (
        <div className="notif-item" key={i}>
          <Bone style={{ display: 'block', inlineSize: '45%', blockSize: 12 }} />
          <Bone style={{ display: 'block', inlineSize: '85%', blockSize: 12, marginBlockStart: 8 }} />
        </div>
      ))}
    </SkeletonStatus>
  );
}

export default function NotificationBell({
  user,
  onOpen,
  variant = 'topbar',
  projects,
}: {
  user: string;
  /** Jump to what the notification is about. */
  onOpen: (projectId: string, target: NotificationTarget) => void;
  variant?: 'topbar' | 'tab';
  /** For the per-project mute picker. */
  projects?: { id: string; name: string; deletedAt?: string }[];
}) {
  const inbox = useInbox(user);
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  useDesktopPopups(user, inbox.items, inbox.status === 'ready', inbox.leader, (item) => {
    if (!item) return setOpen(true); // a summary: show the list
    void inbox.read([item.id]);
    onOpen(item.projectId, item.target);
  });
  usePushOpen(({ projectId, target = 'activity', itemId }) => {
    if (!projectId) return setOpen(true);
    if (itemId) void inbox.read([itemId]);
    setOpen(false);
    onOpen(projectId, target);
  });
  const [filter, setFilter] = useState<InboxFilter>('all');
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const at = e.target as Node;
      if (!ref.current?.contains(at) && !panelRef.current?.contains(at)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const { unread } = inbox;
  const shown = filterItems(inbox.items, filter);
  const label = unread ? `Notifications — ${unread} unread` : 'Notifications';

  const toggle = () => {
    if (!open) void inbox.refresh();
    setOpen(!open);
  };

  // The phone tab bar restyles its buttons and traps `position: fixed`
  // (backdrop-filter), so the sheet renders outside it.
  const place = (panel: React.ReactNode) => (variant === 'tab' ? createPortal(panel, document.body) : panel);

  return (
    <div className={`notif notif-${variant}`} ref={ref}>
      <button type="button" className={`notif-btn${unread ? ' has' : ''}`} aria-label={label} title={label} onClick={toggle}>
        {variant === 'tab' ? (
          <>
            <span className="m-tab-dash" />
            Alerts
          </>
        ) : (
          '🔔'
        )}
        {unread > 0 && <span className="notif-badge">{badgeText(unread)}</span>}
      </button>

      {open && place(
        <div className={`notif-panel${variant === 'tab' ? ' sheet' : ''}`} ref={panelRef} role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <strong>Notifications</strong>
            <span className="notif-head-actions">
              {unread > 0 && (
                <button type="button" className="ahj-action" onClick={() => void inbox.read('all')}>
                  Mark all read
                </button>
              )}
              <button
                type="button"
                className="ahj-action"
                aria-label="Notification settings"
                aria-pressed={settings}
                title="Notification settings"
                onClick={() => setSettings(!settings)}
              >
                ⚙
              </button>
              <button type="button" className="ahj-action" onClick={() => setOpen(false)}>
                Close
              </button>
            </span>
          </div>

          {settings ? (
            <div className="notif-list">
              <NotificationSettings user={user} projects={projects?.filter((p) => !p.deletedAt)} />
            </div>
          ) : (
            <>
          <div className="notif-filters" role="group" aria-label="Filter notifications">
            {FILTERS.map(([key, text]) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {text}
              </button>
            ))}
          </div>

          <div className="notif-list">
            {inbox.status === 'loading' ? (
              <ListSkeleton />
            ) : inbox.status === 'error' ? (
              <p className="muted notif-empty">
                Could not load notifications.{' '}
                <button type="button" className="ahj-action" onClick={() => void inbox.refresh()}>
                  Retry
                </button>
              </p>
            ) : shown.length === 0 ? (
              <p className="muted notif-empty">Nothing here.</p>
            ) : (
              shown.map((n) => (
                <div key={n.id} className={`notif-item${n.readAt ? '' : ' unread'}`}>
                  <button
                    type="button"
                    className="notif-item-main"
                    onClick={() => {
                      if (!n.readAt) void inbox.read([n.id]);
                      setOpen(false);
                      onOpen(n.projectId, n.target);
                    }}
                  >
                    <span className="notif-item-top">
                      <span className="notif-kind">{TYPE_LABEL[n.type]}</span>
                      <span className="muted nowrap" title={new Date(n.at).toLocaleString()}>
                        {relativeTime(n.at)}
                      </span>
                    </span>
                    <span className="notif-item-body" dir="auto">
                      {n.text}
                      {n.count > 1 && n.projectIds.length === 1 ? ` (${n.count})` : ''}
                    </span>
                    {n.note && (
                      <span className="notif-item-note muted" dir="auto">
                        {n.note}
                      </span>
                    )}
                  </button>
                  {!n.readAt && (
                    <button
                      type="button"
                      className="notif-dot"
                      aria-label={`Mark read: ${n.text}`}
                      title="Mark read"
                      onClick={() => void inbox.read([n.id])}
                    />
                  )}
                </div>
              ))
            )}
            {inbox.status === 'ready' && inbox.hasMore && (
              <button type="button" className="ahj-action notif-more" onClick={() => void inbox.loadMore()}>
                Load older
              </button>
            )}
          </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
