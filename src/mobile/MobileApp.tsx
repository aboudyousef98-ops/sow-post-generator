// iPhone shell (design handoff 2026-10-06): bottom tab bar Board · Drafts ·
// AHJ · Hours · Admin (Admin only for admins). Replaces the desktop layout
// under 480px — same state, same sync, different skin. Compose stays
// desktop-only by design; the phone reviews, edits the board, logs hours.

import { useState } from 'react';
import type { BoardState } from '../board/types';
import NotificationBell from '../components/NotificationBell';
import type { ExtraWorkState } from '../extrawork/types';
import type { Ahj, PostRecord, Session, Settings } from '../types';
import MobileAdmin from './MobileAdmin';
import { boardsOfKind, replaceKind } from '../lib/ahj';
import { todayIso } from '../lib/dates';
import { liveOverrides } from '../lib/rotation';
import { canSeeExtraWork } from '../lib/teamPerms';
import MobileAhj from './MobileAhj';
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
  setSettings: (s: Settings) => void;
  ahjs: Ahj[];
  setAhjs: (a: Ahj[]) => void;
  extraWork: ExtraWorkState;
  setExtraWork: (s: ExtraWorkState) => void;
  /** Everyone with an account — NOT settings.authors. See extraWorkRoster(). */
  ewRoster: string[];
  markPostedById: (id: string) => void;
  duplicateDraft: (id: string) => void;
  deleteRecord: (id: string) => void;
  syncOk: boolean;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
}

export default function MobileApp(props: Props) {
  const { session } = props;
  const isAdmin = session.role === 'admin';
  // SOW-team only (Aboud 2026-12-07/08 — lib/teamPerms.canSeeExtraWork):
  // SVT/designer/lead don't see Hours, even as admin.
  const canSeeHours = canSeeExtraWork(session);
  const [screen, setScreen] = useState<MobileScreen>('board');
  const [draftOpenId, setDraftOpenId] = useState<string | null>(null);
  const [boardOpen, setBoardOpen] = useState<{ id: string; target: 'thread' | 'activity' } | null>(null);

  const openDraftFromBoard = (recordId: string) => {
    setDraftOpenId(recordId);
    setScreen('drafts');
  };

  const tabs: [MobileScreen, string][] = [
    ['board', 'Board'],
    ['drafts', 'Drafts'],
    ['ahj', 'AHJ'],
    ...(canSeeHours ? ([['hours', 'Hours']] as [MobileScreen, string][]) : []),
    ...(isAdmin ? ([['admin', 'Admin']] as [MobileScreen, string][]) : []),
  ];

  return (
    <div className="m-app">
      {/* Who is on the SVT_SOW_Collab channel — one line above the board, the
          screen everyone lands on. Not a tabbar button: see the component. */}
      {screen === 'board' && (
        <MobileRotationStrip
          rotation={props.board.rotation}
          overrides={liveOverrides(props.board.rotationOverrides)}
          today={todayIso()}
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
          authors={props.settings.authors}
          toast={props.toast}
          onOpenDraft={openDraftFromBoard}
          openRequest={boardOpen}
          onOpenHandled={() => setBoardOpen(null)}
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
        />
      )}
      {/* AHJ boards only — the same store now also holds Utility / Funding /
          General boards, which are desktop-managed (2026-10-08). The setter
          stitches this slice back so the other kinds survive. */}
      {screen === 'ahj' && (
        <MobileAhj
          ahjs={boardsOfKind(props.ahjs, 'ahj')}
          setAhjs={(next) => props.setAhjs(replaceKind(props.ahjs, 'ahj', next))}
          me={session.displayName}
          toast={props.toast}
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
          roster={props.ewRoster}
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
          syncOk={props.syncOk}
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
  );
}
