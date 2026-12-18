// iPhone shell (design handoff 2026-10-06): bottom tab bar Board · Drafts ·
// Reqs · Hours · Admin (Admin only for admins). Replaces the desktop layout
// under 480px — same state, same sync, different skin. Compose stays
// desktop-only by design; the phone reviews, edits the board, logs hours.

import { useEffect, useRef, useState } from 'react';
import type { BoardState } from '../board/types';
import NotificationBell from '../components/NotificationBell';
import type { ExtraWorkState } from '../extrawork/types';
import type { Ahj, PostRecord, Session, Settings } from '../types';
import type { SetSettings } from '../lib/teamSettingsSync';
import MobileAdmin from './MobileAdmin';
import { todayIso } from '../lib/dates';
import { liveOverrides, putOverride } from '../lib/rotation';
import { canSeeExtraWork } from '../lib/teamPerms';
import { syncIndicatorView, type SyncIndicator, type SyncQueueInfo } from '../lib/syncIndicator';
import { MobileAccountContext } from './MobileAccount';
import MobileRequirements from './MobileRequirements';
import MobileBoard from './MobileBoard';
import MobileDrafts from './MobileDrafts';
import MobileHours from './MobileHours';
import MobileRotationStrip from './MobileRotationStrip';

export type MobileScreen = 'board' | 'drafts' | 'ahj' | 'hours' | 'admin';

interface Props {
  session: Session;
  onLogout: () => void;
  board: BoardState;
  setBoard: (b: BoardState) => void;
  records: PostRecord[];
  setRecords: (r: PostRecord[]) => void;
  drafts: PostRecord[];
  settings: Settings;
  setSettings: SetSettings;
  ahjs: Ahj[];
  setAhjs: (a: Ahj[]) => void;
  extraWork: ExtraWorkState;
  setExtraWork: (s: ExtraWorkState) => void;
  /** Everyone with an account — NOT settings.authors. See accountRoster in
   * App.tsx. Feeds the Hours roster AND the Board's coordinator picker, filter
   * and "Waiting on" suggestions. */
  roster: string[];
  markPostedById: (id: string) => void;
  duplicateDraft: (id: string) => void;
  deleteRecord: (id: string) => void;
  /** Combined sync + offline-copy state (lib/syncIndicator.ts). */
  sync: SyncIndicator;
  cacheOk: boolean;
  /** Phase 3 edit queue (switch on only) — the same info the web top bar gets. */
  syncQueue?: SyncQueueInfo;
  /** The board / the requirements store has not arrived yet (cold start —
   * App: empty store, first sync not answered, online). Drives the screens'
   * skeletons (CLAUDE.md skeleton rule). */
  boardLoading?: boolean;
  reqsLoading?: boolean;
  /** Bumped by App when a toast action asks to open the rotation sheet. */
  openRotationSignal?: number;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
}

export default function MobileApp(props: Props) {
  const { session } = props;
  const isAdmin = session.role === 'admin';
  // SOW-team only (Aboud 2026-12-07/08 — lib/teamPerms.canSeeExtraWork):
  // SVT/designer/lead don't see Hours, even as admin.
  const canSeeHours = canSeeExtraWork(session);
  const [screen, setScreen] = useState<MobileScreen>('board');
  const ahjsLatest = useRef(props.ahjs);
  ahjsLatest.current = props.ahjs;
  // The LATEST board for the admin day editor's write (Phase 2.6): a save must
  // not rebuild from the render the sheet was opened in.
  const boardLatest = useRef(props.board);
  boardLatest.current = props.board;
  const [draftOpenId, setDraftOpenId] = useState<string | null>(null);
  // "Open History" on a "lives in History" toast (2026-12-18): the phone now
  // has a History, so the posted-project notices point at it.
  const [historyRequest, setHistoryRequest] = useState(false);
  const openHistory = () => {
    setHistoryRequest(true);
    setScreen('drafts');
  };
  const toastWithHistory: Props['toast'] = (text, action) =>
    props.toast(text, action ?? (/lives in History/.test(text) ? { label: 'Open History', fn: openHistory } : undefined));
  // The note-check audit stamp (the web writes it through its record updater).
  const stampNoteCheck = (id: string, stamp: NonNullable<PostRecord['noteCheck']>) =>
    props.setRecords(
      props.records.map((r) => (r.id === id ? { ...r, noteCheck: stamp, updatedAt: new Date().toISOString() } : r)),
    );
  const [boardOpen, setBoardOpen] = useState<{ id: string; target: 'thread' | 'activity' } | null>(null);

  // "Open Rotation" on the duty toast (2026-12-18): the phone has no Rotation
  // tab, so the request lands on the Board, whose strip owns the sheet.
  // Only requests made AFTER this shell mounted count: App keeps the counter
  // across a resize, and a stale one must not pop the sheet open on re-entry.
  const rotationBase = useRef(props.openRotationSignal ?? 0);
  const rotationSignal = (props.openRotationSignal ?? 0) - rotationBase.current;
  useEffect(() => {
    if (rotationSignal > 0) setScreen('board');
  }, [rotationSignal]);

  const view = syncIndicatorView(props.sync, props.cacheOk, props.syncQueue);
  const loud = view.tone === 'warn' || view.tone === 'danger';

  const openDraftFromBoard = (recordId: string) => {
    setDraftOpenId(recordId);
    setScreen('drafts');
  };

  const tabs: [MobileScreen, string][] = [
    ['board', 'Board'],
    ['drafts', 'Drafts'],
    ['ahj', 'Reqs'],
    ...(canSeeHours ? ([['hours', 'Hours']] as [MobileScreen, string][]) : []),
    ...(isAdmin ? ([['admin', 'Admin']] as [MobileScreen, string][]) : []),
  ];

  return (
    <MobileAccountContext.Provider value={{ session, view, onLogout: props.onLogout }}>
    <div className="m-app">
      {/* Sub-pages (back-button headers) have no room for the account button,
          so any saving problem is a strip above every screen instead. */}
      {loud && (
        <div className={`m-sync-banner ${view.tone}`} role="status">
          {/* Delta mode (Phase 3) words its own strip — "Offline · 2 waiting"
              is not a storage problem. Otherwise the pre-Phase-3 text. */}
          {view.banner ?? (
            <>
              {view.label}
              {view.tone === 'danger' ? ' — your changes are only on this device' : ' — this device\u2019s storage is full'}
            </>
          )}
        </div>
      )}
      {/* Who is on the SVT_SOW_Collab channel — one line above the board, the
          screen everyone lands on. Not a tabbar button: see the component. */}
      {screen === 'board' && (
        <MobileRotationStrip
          rotation={props.board.rotation}
          overrides={liveOverrides(props.board.rotationOverrides)}
          today={todayIso()}
          openSignal={rotationSignal}
          // Admin only — the same test as the web RotationTab. A member gets
          // neither prop, so the sheet is exactly the read-only one.
          onSaveOverride={
            isAdmin
              ? (row) =>
                  props.setBoard(
                    putOverride(boardLatest.current, row, session.displayName, new Date().toISOString()),
                  )
              : undefined
          }
          roster={isAdmin ? props.roster : undefined}
        />
      )}
      {screen === 'board' && (
        <MobileBoard
          board={props.board}
          setBoard={props.setBoard}
          records={props.records}
          me={session.displayName}
          meUsername={session.username}
          isAdmin={isAdmin}
          team={session.team}
          authors={props.roster}
          toast={toastWithHistory}
          onOpenDraft={openDraftFromBoard}
          openRequest={boardOpen}
          onOpenHandled={() => setBoardOpen(null)}
          loading={props.boardLoading}
        />
      )}
      {screen === 'drafts' && (
        <MobileDrafts
          drafts={props.drafts}
          settings={props.settings}
          ahjs={props.ahjs}
          openId={draftOpenId}
          onOpenConsumed={() => setDraftOpenId(null)}
          markPostedById={props.markPostedById}
          duplicateDraft={props.duplicateDraft}
          deleteRecord={props.deleteRecord}
          toast={props.toast}
          records={props.records}
          openHistory={historyRequest}
          onHistoryConsumed={() => setHistoryRequest(false)}
          stampNoteCheck={stampNoteCheck}
        />
      )}
      {/* Requirements (Phase 2.1): AHJ · Utility · Funding · SOW Notes, all in
          the one store. Each kind gets its slice; writes stitch back onto the
          LATEST store (ahjsLatest), not the render a toast's Undo was raised in. */}
      {screen === 'ahj' && (
        <MobileRequirements
          ahjs={props.ahjs}
          setAhjs={props.setAhjs}
          getLatest={() => ahjsLatest.current}
          me={session.displayName}
          username={session.username}
          toast={props.toast}
          loading={props.reqsLoading}
        />
      )}
      {/* SOW-team only (lib/teamPerms.canSeeExtraWork) — guarded again here,
          same as the Admin screen below, so it cannot render for an
          svt/designer/lead session even if something else ever sets the
          screen. */}
      {screen === 'hours' && canSeeHours && (
        <MobileHours
          state={props.extraWork}
          setState={props.setExtraWork}
          me={session.displayName}
          myUsername={session.username}
          isAdmin={isAdmin}
          roster={props.roster}
          toast={props.toast}
        />
      )}
      {screen === 'admin' && isAdmin && (
        <MobileAdmin
          session={session}
          onLogout={props.onLogout}
          settings={props.settings}
          setSettings={props.setSettings}
          records={props.records}
          setRecords={props.setRecords}
          ahjs={props.ahjs}
          setAhjs={props.setAhjs}
          board={props.board}
          sync={view}
          toast={props.toast}
        />
      )}

      <nav className="m-tabbar">
        {tabs.map(([key, label]) => (
          <button key={key} className={screen === key ? 'on' : ''} onClick={() => setScreen(key)}>
            <span className="m-tab-dash" />
            {label}
            {key === 'drafts' && props.drafts.length > 0 && (
              <span className="m-tab-badge">{props.drafts.length}</span>
            )}
          </button>
        ))}
        <NotificationBell
          variant="tab"
          user={session.username}
          projects={props.board.projects}
          onOpen={(id, target) => {
            setBoardOpen({ id, target });
            setScreen('board');
          }}
        />
      </nav>
    </div>
    </MobileAccountContext.Provider>
  );
}
