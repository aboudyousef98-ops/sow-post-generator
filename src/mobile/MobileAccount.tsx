// The phone's account button + sync status (Phase 0, 2026-12-18).
//
// Until now the sync pill and Log out lived only inside Admin, which members
// cannot open: a member could neither log out nor see that saving had failed.
// The round avatar is now in every top-level header; it carries a status dot,
// shows the short label beside it when something is wrong (colour is never the
// only signal), and opens an account sheet with Log out.
//
// MobileApp provides the value through context so the five screens' headers do
// not each need three more props.

import { createContext, useContext, useState } from 'react';
import type { SyncIndicatorView } from '../lib/syncIndicator';
import type { Session } from '../types';
import BottomSheet from './BottomSheet';

export interface MobileAccountValue {
  session: Session;
  view: SyncIndicatorView;
  onLogout: () => void;
}

export const MobileAccountContext = createContext<MobileAccountValue | null>(null);

export function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('') || '?'
  );
}

/** Renders nothing outside a MobileApp (isolated screen tests). */
export default function MobileAccountButton() {
  const ctx = useContext(MobileAccountContext);
  const [open, setOpen] = useState(false);
  if (!ctx) return null;
  const { session, view, onLogout } = ctx;
  const loud = view.tone === 'warn' || view.tone === 'danger';

  return (
    <>
      <button
        type="button"
        className={`m-account-btn ${view.tone}`}
        aria-label={`Account — ${view.label}`}
        onClick={() => setOpen(true)}
      >
        {loud && <span className="m-account-label">{view.label}</span>}
        <span className="m-avatar m-account-avatar">
          {initialsOf(session.displayName)}
          <span className={`m-account-dot ${view.tone}`} aria-hidden="true" />
        </span>
      </button>
      {open && (
        <BottomSheet title={session.displayName} sub={`@${session.username} · ${session.role}`} onClose={() => setOpen(false)}>
          <div className={`m-account-status ${view.tone}`}>
            <span className="m-account-status-label">
              <span className={`m-account-dot inline ${view.tone}`} aria-hidden="true" />
              {view.label}
            </span>
            <p className="m-account-detail">{view.detail}</p>
          </div>
          <button
            type="button"
            className="m-btn-orange full"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
          >
            Log out
          </button>
        </BottomSheet>
      )}
    </>
  );
}
