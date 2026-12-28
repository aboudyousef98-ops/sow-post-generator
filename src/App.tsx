import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import BoardTab from './board/BoardTab';
import BotsSettings from './components/BotsSettings';
import NotificationBell from './components/NotificationBell';
import NotificationReminder from './components/NotificationReminder';
import NotificationSettings from './components/NotificationSettings';
import type { BoardProject, BoardState } from './board/types';
import AhjTab from './components/AhjTab';
import ComposeTab from './components/ComposeTab';
import DailyProgressTab from './components/DailyProgressTab';
import DraftsTab from './components/DraftsTab';
import ExtraWorkTab from './components/ExtraWorkTab';
import HistoryTab from './components/HistoryTab';
import InsightsTab from './components/InsightsTab';
import { DetailLibraryFallback } from './components/Skeleton';
const DetailLibraryTab = lazy(() => import('./components/DetailLibraryTab'));
import RotationTab from './components/RotationTab';
import SettingsTab from './components/SettingsTab';
import SowNotesTab from './components/SowNotesTab';
import UsersTab from './components/UsersTab';
import { Toasts, type Toast } from './components/Toast';
import { activeUsers, extraWorkRoster, loadCachedUsers, reconcileSession, saveCachedUsers } from './lib/auth';
import {
  fetchSharedAhjs,
  fetchSharedBoard,
  fetchSharedExtraWork,
  fetchSharedRecords,
  fetchSharedUsers,
  fetchTeamSettings,
  health,
  isSettingsUnavailable,
  currentEtag,
  forgetEtag,
  pollSync,
  postOps,
  rememberSyncEtag,
  type PutOptions,
  type SyncStore,
  type TeamSettingsDoc,
  putSharedAhjs,
  putSharedBoard,
  putSharedExtraWork,
  putSharedRecords,
  putTeamSettings,
} from './lib/api';
import { boardsOfKind, mergeAhjs, replaceKind } from './lib/ahj';
import { boardSignature, linkedPosts, mergeBoard } from './lib/board';
import { applyOps, applyTouched, opBytes, type DeltaStateMap, type DeltaStore, type Op, type OpResult } from './lib/deltaOps';
import { describeDeltaSwitch, deltaSyncEnabled } from './lib/deltaSwitch';
import {
  clearComposeBase,
  composeBaseState,
  composeRecovery,
  diffEdit,
  guardStale,
  loadDeltaBase,
  normalizeSnapshot,
  rebase,
  saveDeltaBase,
  saveComposeBase,
  loadComposeBase,
  StampHistory,
  chainEtag,
  replayAcks,
  type LandedAck,
  type SnapshotInput,
  type StoredComposeBase,
} from './lib/deltaSync';
import { BATCH_MAX_BYTES, BATCH_MAX_OPS, getClientId, OP_QUEUE_KEY, OpQueue } from './lib/opQueue';
import { isoToUs, todayIso } from './lib/dates';
import { permission as popPermission, showPop } from './lib/desktopNotify';
import { dutyNotice } from './lib/rotation';
import { adoptBotAddress } from './lib/botAddress';
import { designStamp } from './lib/designStamp';
import { mergeExtraWork } from './lib/extraWork';
import type { ExtraWorkEntry, ExtraWorkState } from './extrawork/types';
import MobileApp from './mobile/MobileApp';
import { useIsMobile, usePhoneShort } from './mobile/useIsMobile';
import { useLayoutLatch } from './lib/layoutLatch';
import { titleCaseName } from './lib/nameCase';
import { blankRecord, hasContent } from './lib/record';
import { canSeeExtraWork } from './lib/teamPerms';
import {
  clearLiveDraft,
  loadAhjs,
  loadBoard,
  loadCurrentId,
  loadExtraWork,
  loadLiveDraft,
  loadRecords,
  loadSettings,
  mergeRecords,
  saveAhjs,
  saveBoard,
  saveCurrentId,
  saveExtraWork,
  saveLiveDraft,
  saveRecords,
  saveSettings,
  onBoardCacheEvicted,
  trimCachedActivity,
  clearSettingsBackup,
  defaultSettings,
  hasReceivedTeamSettings,
  loadPendingSettingsPatch,
  loadSettingsBackup,
  markTeamSettingsReceived,
  savePendingSettingsPatch,
  saveSettingsBackupOnce,
} from './lib/storage';
import {
  applyPatch,
  diffSettings,
  fullPatch,
  isPatchEmpty,
  mergePatch,
  normaliseTeam,
  shouldKeepBackup,
  shouldSeed,
  subtractPatch,
  toTeam,
  withLocal,
  type SettingsPatch,
  type TeamSettings,
} from './lib/teamSettings';
import { TeamSettingsSyncContext, type SetSettings, type TeamSettingsStatus, type TeamSettingsSync } from './lib/teamSettingsSync';
import { syncIndicator, syncIndicatorView, type SyncQueueInfo } from './lib/syncIndicator';
import { buildPostHtml, buildPostText } from './lib/template';
import type { Ahj, PostRecord, RequirementKind, Session, Settings } from './types';

// Phase 9: two-level navigation. The flat Tab union stays (every old
// setTab('compose') call site still works); each tab belongs to a main group
// and the header renders a main strip plus the active group's sub strip.
type Tab =
  | 'board'
  | 'compose'
  | 'drafts'
  | 'history'
  | 'ahj'
  | 'utility'
  | 'funding'
  | 'sownotes'
  | 'rotation'
  | 'extrawork'
  | 'settings'
  | 'users'
  | 'progress'
  | 'insights'
  | 'details';
type MainTab = 'board' | 'compose' | 'ahj' | 'sownotes' | 'rotation' | 'extrawork' | 'admin';

const MAIN_OF: Record<Tab, MainTab> = {
  board: 'board',
  compose: 'compose',
  drafts: 'compose',
  history: 'compose',
  ahj: 'ahj',
  utility: 'ahj',
  funding: 'ahj',
  sownotes: 'sownotes',
  rotation: 'rotation',
  extrawork: 'extrawork',
  settings: 'admin',
  users: 'admin',
  progress: 'admin',
  // Admin-only analytics (2026-12-03). It belongs to the admin group, which
  // is what gates it: the main strip only offers 'admin' to an admin session,
  // and the view below is guarded again on the same test.
  insights: 'admin',
  // Admin-only Detail Library (photo -> CAD). Same gate as insights.
  details: 'admin',
};

/** Which requirement kind each board tab edits. */
const TAB_KIND = {
  ahj: 'ahj',
  utility: 'utility',
  funding: 'funding',
} as const satisfies Record<string, RequirementKind>;

const KIND_LABELS: Record<
  RequirementKind,
  { heading: string; itemNoun: string; itemPlural: string; subtitle: string }
> = {
  ahj: {
    heading: 'AHJ Requirements',
    itemNoun: 'AHJ',
    itemPlural: 'AHJs',
    subtitle: 'Compose shows a board automatically when the Jurisdiction matches',
  },
  utility: {
    heading: 'Utility Requirements',
    itemNoun: 'Utility',
    itemPlural: 'Utilities',
    subtitle: 'Compose shows a board automatically when the Utility matches',
  },
  funding: {
    heading: 'Solrite / Funding Requirements',
    itemNoun: 'Funding source',
    itemPlural: 'Funding sources',
    subtitle: 'Offered on every project — no matching needed',
  },
  // Team reference only — never reaches a post (Aboud 2026-10-08).
  general: {
    heading: 'SOW General Notes',
    itemNoun: 'Note group',
    itemPlural: 'Note groups',
    subtitle: 'Shared reference for the team — never added to a post',
  },
};

/** Where each main tab lands when clicked directly. */
const MAIN_HOME: Record<MainTab, Tab> = {
  board: 'board',
  compose: 'compose',
  ahj: 'ahj',
  sownotes: 'sownotes',
  rotation: 'rotation',
  extrawork: 'extrawork',
  admin: 'settings',
};

const SYNC_STORES = ['records', 'ahjs', 'board', 'extrawork'] as const satisfies readonly SyncStore[];

/** Edit → push debounce per store (shortened 2026-12-18 — see schedulePush). */
const PUSH_DEBOUNCE_MS: Record<SyncStore, number> = {
  board: 400,
  records: 600,
  ahjs: 600,
  extrawork: 600,
};

/** A /pollsync still unanswered after this long no longer blocks the next one. */
const POLL_GUARD_MS = 30_000;

/** Admin settings edit → push debounce (Phase 1.1), same as the small stores. */
const SETTINGS_DEBOUNCE_MS = 600;

// Return-to-app refresh gate (audit 4.4 "stale phone", Phase 1.2, 2026-12-18).
/** Hidden for longer than this → coming back refreshes before input is allowed. */
const GATE_MIN_HIDDEN_MS = 5_000;
/** The "Refreshing…" pill appears only if the wait outlasts this — no flicker. */
const GATE_SHOW_MS = 300;
/** Input is released after this even if the refresh is still running. */
const GATE_CAP_MS = 4_000;
/** Events swallowed while the gate is up (capture phase, on window). */
const GATE_BLOCKED_EVENTS = [
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'keydown',
  'keypress',
  'beforeinput',
  'paste',
  'cut',
  'drop',
  'submit',
] as const;

/**
 * Phase 3: ONE toast per /ops answer, in plain words, when the server refused
 * a change for good (the op leaves the queue; memory adopts the server's row).
 */
function opsProblem(results: readonly OpResult[]): string | null {
  const n = (st: OpResult['status']) => results.filter((r) => r.status === st).length;
  const deleted = n('deleted');
  const missing = n('missing');
  const invalid = n('invalid');
  if (deleted) {
    return deleted === 1
      ? 'That item was deleted on another device — your change to it was not saved.'
      : `${deleted} items were deleted on another device — your changes to them were not saved.`;
  }
  if (missing) return 'That item is no longer on the team copy — your change to it was not saved.';
  if (invalid) return invalid === 1 ? 'One change could not be saved.' : `${invalid} changes could not be saved.`;
  return null;
}

interface AppProps {
  /** Absent only in tests, which render the inner app without the login gate. */
  session?: Session;
  onLogout?: () => void;
  /** The roster pull found the session has drifted from the shared user list. */
  onSessionChange?: (s: Session) => void;
}

export default function App({ session, onLogout, onSessionChange }: AppProps = {}) {
  const [settings, setSettingsState] = useState<Settings>(() => loadSettings());
  const [records, setRecordsState] = useState<PostRecord[]>(() => loadRecords());
  const [ahjs, setAhjsState] = useState<Ahj[]>(() => loadAhjs());
  const [boardState, setBoardState] = useState<BoardState>(() => loadBoard());
  const [extraWork, setExtraWorkState] = useState<ExtraWorkState>(() => loadExtraWork());
  const [ahjSelectedId, setAhjSelectedId] = useState<string | null>(null);
  // Default landing = Board (spec/10-project-board Q6). The gateless test
  // render keeps landing on Compose so the whole pre-board suite stays valid.
  const [tab, setTab] = useState<Tab>(session ? 'board' : 'compose');
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Phone vs web (Phase 2.5, CLAUDE.md "Phone vs web layout rule"): the
  // layout the device WANTS (useIsMobile), held back by the layout latch
  // while there is typed, unsent text on screen — a switch swaps the whole
  // tree below and would throw that text away. The first render is never held.
  const isMobile = useLayoutLatch(useIsMobile());
  // <html data-layout="phone|web">: CSS for the phone shell and the things
  // it shares (toasts, reminder card, sign-in overlay) is scoped by this or
  // by `.m-app`, never by `max-width: 480px` — the phone app now also runs on
  // sideways phones and upright tablets. Gateless renders (no session) are web.
  const phoneShell = isMobile && !!session;
  // <html data-phone-short>: the phone shell's compact header / tab bar, for
  // a phone held SIDEWAYS (Phase 2 review M3). Decided in JS from signals an
  // on-screen keyboard cannot change (usePhoneShort) — the old
  // `@media (max-height: 480px)` flipped an upright Android phone into
  // compact mode as soon as its keyboard opened.
  const phoneShort = usePhoneShort();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.layout = phoneShell ? 'phone' : 'web';
    if (phoneShell && phoneShort) root.dataset.phoneShort = '';
    else delete root.dataset.phoneShort;
    return () => {
      delete root.dataset.layout;
      delete root.dataset.phoneShort;
    };
  }, [phoneShell, phoneShort]);
  // Everyone with an ACCOUNT, not Settings.authors — that list is device-local,
  // so Anas and Ya'rob were missing from their own hours screen (2026-10-08).
  // See extraWorkRoster().
  //
  // The Board needs the same list and was still on settings.authors until
  // 2026-10-18: its shipped default is three names, and App only appends the
  // signed-in user, so Anas's coordinator filter and "Set coordinator" menu
  // offered Aboud/Omar/Refai/Anas and no Ya'rob — he could neither filter for
  // him nor assign him. Refai saw neither Anas nor Ya'rob. Any people-picker
  // added later belongs on this roster too, never on settings.authors.
  //
  // `usersStamp` is bumped whenever the shared user list is refetched. Without
  // it this memo would never recompute: extraWorkRoster() reads localStorage,
  // which React cannot track, so a member kept whatever roster existed at their
  // last LOGIN — sessions never expire, so that could be weeks stale and a
  // reload did not fix it (found by review, 2026-10-08).
  const [usersStamp, setUsersStamp] = useState(0);
  /** The cached roster, as text, that the two memos below were last built from. */
  const rosterSeen = useRef<string | null>(null);
  if (rosterSeen.current === null) rosterSeen.current = JSON.stringify(loadCachedUsers());
  const accountRoster = useMemo(
    () => extraWorkRoster(session?.displayName, settings.authors),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session?.displayName, settings.authors, usersStamp],
  );

  /** username + display name + role, for the column-permissions pickers
   * (2026-11-15) — rules key on USERNAME so renames can't flip access. */
  const teamMembers = useMemo(
    () =>
      activeUsers(loadCachedUsers())
        .map((u) => ({ username: u.username, displayName: u.displayName, role: u.role }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [usersStamp],
  );

  // Refresh the shared roster on mount and whenever the tab regains focus.
  // Deliberately NOT on the 15 s poll — the team list changes a few times a
  // year, unlike the board.
  useEffect(() => {
    if (!session) return;
    const pullUsers = () => {
      if (document.visibilityState !== 'visible') return;
      fetchSharedUsers()
        .then((users) => {
          if (users.length === 0) return; // never cache an empty roster over a good one
          // Bumped only when the roster differs from the one the pickers
          // were last built from (popup fix, 2026-12-19). This runs on EVERY
          // window focus, and an unconditional bump handed the Board a new
          // `authors` array each time — a board-wide re-render a moment after
          // the user came back to the tab, for a list that changes a few times
          // a year. Compared with `rosterSeen`, NOT with the cache as it was a
          // line ago: the Users screen and other tabs write that cache too,
          // and their change must still reach the pickers on the next focus.
          saveCachedUsers(users);
          const now = JSON.stringify(loadCachedUsers());
          if (now !== rosterSeen.current) {
            rosterSeen.current = now;
            setUsersStamp((n) => n + 1);
          }
          // The users blob is authoritative for who someone IS. Nothing used
          // to carry a rename back to a browser that stayed signed in, and
          // nobody signs out — so Yarob kept his pre-rename name for weeks,
          // saw himself twice in every picker, and had everything he wrote
          // stamped with a name that no longer matched his own rows
          // (2026-11-05). Same object back when nothing drifted, so this is a
          // no-op on every ordinary pull.
          const fresh = reconcileSession(session, users);
          if (fresh && fresh !== session) onSessionChange?.(fresh);
        })
        .catch(() => {
          /* offline — the cached roster from login still works */
        });
    };
    pullUsers();
    window.addEventListener('focus', pullUsers);
    return () => window.removeEventListener('focus', pullUsers);
  }, [session, onSessionChange]);
  const [aiStatus, setAiStatus] = useState<'checking' | 'ok' | 'off'>('checking');
  const [syncStatus, setSyncStatus] = useState<'checking' | 'synced' | 'local'>('checking');

  // What Compose opens with, and Compose's BASE for it (see composeBase
  // below), decided once.
  const [composeBoot] = useState<{ current: PostRecord; base: PostRecord | null }>(() => {
    const stored = loadRecords();
    const id = loadCurrentId();
    const found = id ? stored.find((r) => r.id === id && r.status === 'draft') : undefined;
    // Phase 3: records saving in delta mode from this boot on (switch on AND
    // the one-time transition upload done).
    const deltaRecords = deltaSyncEnabled() && loadDeltaBase().records;
    // A stored Compose base is only kept up to date in delta mode: anything
    // left from an earlier delta session is out of date now.
    if (!deltaRecords) clearComposeBase();
    // Crash recovery: the live key is written on every keystroke, the draft
    // list on a 500 ms debounce. After a power cut the live copy is the newer
    // of the two, and it is the one with the work in it.
    const live = loadLiveDraft();
    if (live && live.status === 'draft' && !live.deletedAt) {
      const onDisk = stored.find((r) => r.id === live.id);
      // Phase 3 (second review, finding 3): decided by content against the
      // base the live draft was typed on — never by comparing stamps (the
      // disk row carries the server's clock, the live draft this device's) —
      // and restored ON that base, so the first save sends only the
      // keystrokes (lib/deltaSync.composeRecovery).
      const rule = deltaRecords ? composeRecovery(live, onDisk, loadComposeBase()) : 'legacy';
      if (rule !== 'legacy') {
        if (rule.restore) return { current: live, base: rule.base };
      } else if (!onDisk || live.updatedAt > onDisk.updatedAt) return { current: live, base: onDisk ?? null };
    }
    const cur = found ?? blankRecord(session?.displayName ?? loadSettings().lastAuthor ?? 'Aboud Yousef', loadSettings());
    return { current: cur, base: stored.find((r) => r.id === cur.id) ?? null };
  });
  const [current, setCurrent] = useState<PostRecord>(composeBoot.current);

  // ---- team settings: memory + local parts (Phase 1.1, 2026-12-18) --------
  // Settings are ONE team copy now (lib/teamSettings.ts). Like the four stores,
  // the ref is the newest value and every write goes through commitSettings,
  // which also keeps the offline copy. `renderedSettings` is what the screen
  // showed when the user acted: an edit is diffed against THAT, so a team copy
  // that arrived between the render and the click is never reverted by it.
  const settingsRef = useRef(settings);
  const renderedSettings = useRef(settings);
  renderedSettings.current = settings;
  const commitSettings = useCallback((next: Settings) => {
    settingsRef.current = next;
    setSettingsState(next);
    saveSettings(next);
  }, []);
  // Who this device is, read at call time by the long-lived sync callbacks.
  const meRef = useRef(session?.displayName);
  meRef.current = session?.displayName;
  // Only an admin session pushes settings (the server refuses anyone else).
  // Members — and the gateless test render — adopt the team copy and keep
  // any local change (lastAuthor) to themselves.
  const canPushSettingsRef = useRef(false);
  canPushSettingsRef.current = session?.role === 'admin';

  // The signed-in identity IS the author (Phase 9). Pinning lastAuthor keeps
  // every author consumer (blankRecord, AhjTab's "posting as") on the session
  // name without threading the session through them all. Both are LOCAL parts
  // (2026-12-18): the own-name append is never sent to the team by itself, and
  // is put back on top of every team copy received (withLocal).
  useEffect(() => {
    if (!session) return;
    const s = settingsRef.current;
    if (s.lastAuthor === session.displayName && s.authors.includes(session.displayName)) return;
    commitSettings({
      ...s,
      lastAuthor: session.displayName,
      authors: s.authors.includes(session.displayName) ? s.authors : [...s.authors, session.displayName],
    });
  }, [session, commitSettings]);

  // Per-store sync health; the pill is green only when ALL stores are ok.
  const storeSync = useRef<Record<SyncStore, boolean>>({
    records: false,
    ahjs: false,
    board: false,
    extrawork: false,
  });
  // Team settings health (2026-12-18). Starts true and only an admin's failed
  // settings push makes it false — a member never pushes settings, so this
  // can never hold the pill on "checking" or "Not saved" for them. A server
  // without the settings endpoint does not make it false either.
  const settingsSyncOk = useRef(true);
  // The pill leaves "checking" only when the four stores report (mount sync);
  // a settings answer arriving before that must not decide it on its own.
  const pillDecided = useRef(false);
  const recomputePill = useCallback(() => {
    const s = storeSync.current;
    setSyncStatus(s.records && s.ahjs && s.board && s.extrawork && settingsSyncOk.current ? 'synced' : 'local');
  }, []);
  // Has each store's FIRST sync answered (either way)? The phone's skeletons
  // (CLAUDE.md skeleton rule; Phase 2 review S1) show only while a store is
  // empty AND this is false — so an empty store after its first answer shows
  // its real empty state, and a failed first sync ends the skeleton too.
  const [firstSynced, setFirstSynced] = useState<Record<SyncStore, boolean>>({
    records: false,
    ahjs: false,
    board: false,
    extrawork: false,
  });
  const reportSync = useCallback(
    (store: SyncStore, ok: boolean) => {
      storeSync.current[store] = ok;
      pillDecided.current = true;
      recomputePill();
      setFirstSynced((prev) => (prev[store] ? prev : { ...prev, [store]: true }));
    },
    [recomputePill],
  );
  const reportSettingsSync = useCallback(
    (ok: boolean) => {
      settingsSyncOk.current = ok;
      if (pillDecided.current) recomputePill();
    },
    [recomputePill],
  );

  // Per-store OFFLINE-CACHE health (audit 4.1, 2026-12-18). False while the
  // last localStorage write of that store was refused (storage full — the
  // iPhone ~5 MB ceiling); back to true on the next write of the same store
  // that lands. The pill says "No offline copy" while any store is false: the
  // team has the edit (uploads read from memory now), this device does not.
  const storeCache = useRef<Record<SyncStore, boolean>>({
    records: true,
    ahjs: true,
    board: true,
    extrawork: true,
  });
  const [cacheOk, setCacheOk] = useState(true);
  // "Open Rotation" on a phone (2026-12-18): there is no Rotation tab there, so
  // the toast bumps this counter and MobileApp opens the strip's sheet.
  const [rotationPhoneSignal, setRotationPhoneSignal] = useState(0);
  // The duty-notice effect below is created once a day, so its toast action
  // must not close over `isMobile` — it reads this ref at TAP time (the user
  // may have resized or rotated since). The ref is re-assigned every
  // render, so `isMobile` here is the layout at tap time; setTab is harmless
  // on a phone.
  const openRotationRef = useRef<() => void>(() => {});
  openRotationRef.current = () => {
    setTab('rotation');
    if (isMobile) setRotationPhoneSignal((n) => n + 1);
  };
  const reportCache = useCallback((store: SyncStore, ok: boolean) => {
    storeCache.current[store] = ok;
    const c = storeCache.current;
    setCacheOk(c.records && c.ahjs && c.board && c.extrawork);
  }, []);
  // safeWrite makes room for another key by deleting the board cache, and
  // that write then reports SUCCESS — so the board's loss of its offline copy
  // has to be heard separately (2026-12-18). The flag flips synchronously; the
  // React state is recomputed in a microtask because the eviction can happen
  // inside a state updater (saveSettings runs in one). Reading the flags at
  // that point also means a board write that lands in the same tick wins.
  useEffect(
    () =>
      onBoardCacheEvicted(() => {
        storeCache.current.board = false;
        queueMicrotask(() => {
          const c = storeCache.current;
          setCacheOk(c.records && c.ahjs && c.board && c.extrawork);
        });
      }),
    [],
  );

  // Stores whose last push FAILED (2026-12-03). Before this, a failed push had
  // no retry at all: the pill flipped to "not saved" and the data sat in
  // localStorage until the user happened to make ANOTHER edit — which could be
  // never. Now every poll tick re-pushes whatever is pending until it lands.
  const pendingPush = useRef<Set<SyncStore>>(new Set());

  // Stores holding a LOCAL edit not yet handed to a push (2026-12-18). Set by
  // every local write (the setters, the Compose flush); cleared the moment a
  // push of that store reads memory (uploadBody). The page-leave flush pushes
  // exactly these, so it depends neither on a debounce timer happening to be
  // pending nor on the Compose record being newer than memory — on a desktop
  // close, beforeunload has already merged the record by the time pagehide
  // runs. And because starting the push clears the flag, the close sequence
  // (beforeunload → pagehide → visibilitychange) sends each store once.
  const dirty = useRef<Set<SyncStore>>(new Set());

  // ---- the in-memory stores: the source of every upload (2026-12-18) -----
  //
  // Audit 4.1: uploads used to read localStorage (`loadBoard()` …). With the
  // disk full the cache write failed, `loadBoard()` came back EMPTY, the PUT
  // "succeeded" with nothing in it, the pill said Synced, and the edit was
  // gone on reload. Now each store has a ref that is updated SYNCHRONOUSLY on
  // every write — the setters, the server merges, the cross-tab listener — and
  // uploads read the ref. The ref is always the newest value; React state
  // follows it. They are no longer re-assigned from state on render: a render
  // can never carry anything newer than the ref, and a render-time assignment
  // could (with a merge queued as a functional updater) put an older value back.
  const recordsRef = useRef(records);
  const ahjsRef = useRef(ahjs);
  const boardRef = useRef(boardState);
  const extraWorkRef = useRef(extraWork);
  // Every state write of the four stores goes through one of these, so the
  // ref and what React renders cannot drift apart.
  //
  // INVARIANT (2026-12-18): a write REPLACES memory with `next` — nothing
  // merges it with what is already there. A handler that makes two writes to
  // one store in the same event must build the second from the FIRST's result
  // (or from the ref, which is already updated), never from a prop or a value
  // captured at render: those are refreshed only on the next render, so the
  // second write would silently drop the first. Before uploads read memory,
  // the merge-on-write disk copy (saveX merges over what is on disk) papered
  // over this; now the upload sends exactly what memory holds.
  //
  // Phase 3 (switch on only): every replacement also records the outgoing
  // row stamps (lib/deltaSync.StampHistory), so the setters can tell a write
  // built from an OLD COPY of a row from a real edit. Switch off: null, and
  // these are exactly the pre-Phase-3 commits.
  const stampsRef = useRef<StampHistory | null | undefined>(undefined);
  if (stampsRef.current === undefined) stampsRef.current = deltaSyncEnabled() ? new StampHistory() : null;
  const commitRecords = useCallback((next: PostRecord[]) => {
    stampsRef.current?.note('records', recordsRef.current, next);
    recordsRef.current = next;
    setRecordsState(next);
  }, []);
  const commitAhjs = useCallback((next: Ahj[]) => {
    stampsRef.current?.note('ahjs', ahjsRef.current, next);
    ahjsRef.current = next;
    setAhjsState(next);
  }, []);
  const commitBoard = useCallback((next: BoardState) => {
    stampsRef.current?.note('board', boardRef.current, next);
    boardRef.current = next;
    setBoardState(next);
  }, []);
  const commitExtraWork = useCallback((next: ExtraWorkState) => {
    stampsRef.current?.note('extrawork', extraWorkRef.current, next);
    extraWorkRef.current = next;
    setExtraWorkState(next);
  }, []);

  // False once App unmounts (logout, tests). A push already scheduled still
  // goes out — the edit belongs on the server — but its ANSWER must not be
  // merged: that would write this session's store into localStorage after
  // the fact. The old functional-updater merges got this for free (React
  // never runs an updater for an unmounted component); merging from the ref
  // needs it said out loud.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // ---- Phase 3: save only what changed (plan §2.1–2.6, 2026-12-18) -------
  //
  // Switch OFF (the default, lib/deltaSwitch.ts): nothing in this block runs —
  // every save path below is guarded by `isDelta(store)` and falls through to
  // the pre-Phase-3 code unchanged (whole-store PUT, newest-row-wins merge).
  //
  // Switch ON: each setter DIFFS memory against the next state and queues the
  // ops (lib/opQueue.ts, persisted); they go to POST /ops, one request in
  // flight per store. Every server snapshot (mount GET, poll, the return gate's
  // pull) becomes "server copy + my still-queued ops" (lib/deltaSync.rebase):
  // the server is authoritative and device clocks decide nothing. ONE
  // implementation: the phone layout calls the very same setters.
  //
  // A store is in delta mode only once its one-time legacy upload has landed
  // (`deltaBase`, plan §2.5) — until then it saves the old way.
  const delta = useRef(deltaSyncEnabled());
  /** Turns false for the rest of the session when /ops proves unsupported (automatic fallback). */
  const deltaLive = useRef(delta.current);
  const [deltaLiveShown, setDeltaLiveShown] = useState(delta.current);
  const queueRef = useRef<OpQueue | null>(null);
  if (!queueRef.current) queueRef.current = new OpQueue();
  const queue = queueRef.current;
  const deltaBase = useRef(loadDeltaBase());
  const isDelta = useCallback((store: SyncStore) => deltaLive.current && deltaBase.current[store], []);
  const setDeltaBase = useCallback((store: SyncStore, on: boolean) => {
    if (deltaBase.current[store] === on) return;
    deltaBase.current = { ...deltaBase.current, [store]: on };
    // Refused (storage full) → kept in memory for this session; the next
    // load simply does the transition upload again, which is harmless.
    saveDeltaBase(deltaBase.current);
  }, []);
  // What the screen showed, assigned every render: an edit is diffed against
  // it AND against memory, so a snapshot that landed between the render and
  // the click is never reverted by the edit (lib/deltaSync.diffEdit).
  const renderedStores = useRef<{ [S in DeltaStore]: DeltaStateMap[S] }>({ board: boardState, records, ahjs, extrawork: extraWork });
  renderedStores.current = { board: boardState, records, ahjs, extrawork: extraWork };
  const memOf = useCallback(<S extends DeltaStore>(store: S): DeltaStateMap[S] => {
    const m: { [K in DeltaStore]: DeltaStateMap[K] } = {
      board: boardRef.current,
      records: recordsRef.current,
      ahjs: ahjsRef.current,
      extrawork: extraWorkRef.current,
    };
    return m[store] as DeltaStateMap[S];
  }, []);
  const commitMem = useCallback(
    (store: DeltaStore, next: unknown) => {
      if (store === 'board') commitBoard(next as BoardState);
      else if (store === 'records') commitRecords(next as PostRecord[]);
      else if (store === 'ahjs') commitAhjs(next as Ahj[]);
      else commitExtraWork(next as ExtraWorkState);
    },
    [commitBoard, commitRecords, commitAhjs, commitExtraWork],
  );
  // Delta mode only: the cache is an exact copy of memory (lib/storage.ts
  // CacheWriteOptions explains why a newest-stamp merge is wrong here).
  const saveCache = (store: DeltaStore, next: unknown): boolean =>
    store === 'board'
      ? saveBoard(next as BoardState, { replace: true })
      : store === 'records'
        ? saveRecords(next as PostRecord[], { replace: true })
        : store === 'ahjs'
          ? saveAhjs(next as Ahj[])
          : saveExtraWork(next as ExtraWorkState, { replace: true });
  /** Memory + cache for a server-originated state. Never queues anything. */
  const commitServer = useCallback(
    (store: DeltaStore, next: unknown) => {
      const cur = memOf(store);
      if (next === cur) return;
      // Same rule as applyServerBoard: nothing new → keep the board object.
      if (store === 'board' && boardSignature(next as BoardState) === boardSignature(cur as BoardState)) return;
      commitMem(store, next);
      reportCache(store, saveCache(store, next));
    },
    [memOf, commitMem, reportCache],
  );

  // What the indicator needs from the queue (both layouts get the same).
  const [queueInfo, setQueueInfo] = useState(() => ({ pending: queue.changeCount(), stored: queue.persisted }));
  useEffect(
    () => queue.subscribe(() => setQueueInfo({ pending: queue.changeCount(), stored: queue.persisted })),
    [queue],
  );
  const opsInFlight = useRef(0);
  const [opsInFlightShown, setOpsInFlightShown] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);

  /** Bumped on every /ops answer: a snapshot requested before it is stale (see the poll). */
  const ackEpoch = useRef<Record<SyncStore, number>>({ records: 0, ahjs: 0, board: 0, extrawork: 0 });
  /** One chained /ops request per store; its answer sends the next batch. */
  const opsBusy = useRef<Record<SyncStore, boolean>>({ records: false, ahjs: false, board: false, extrawork: false });
  const opsFailed = useRef<Record<SyncStore, boolean>>({ records: false, ahjs: false, board: false, extrawork: false });
  /** Halved on 413 for that store. */
  const batchMax = useRef<Record<SyncStore, number>>({
    records: BATCH_MAX_OPS,
    ahjs: BATCH_MAX_OPS,
    board: BATCH_MAX_OPS,
    extrawork: BATCH_MAX_OPS,
  });
  const flushTimers = useRef<Partial<Record<SyncStore, ReturnType<typeof setTimeout>>>>({});
  /** Ops the page-hide flush already sent during this hide (beforeunload → pagehide → hidden). */
  const leaveSent = useRef(new Set<string>());
  // Defined further down; reached through refs to keep the callbacks stable.
  const toastRef = useRef<(text: string) => void>(() => {});
  const pushStoreRef = useRef<(store: SyncStore, opts?: PutOptions) => void>(() => {});
  const flushRef = useRef<(store: SyncStore) => void>(() => {});

  /**
   * Stores whose memory cannot be trusted until the next snapshot lands: an
   * /ops answer refused a change (memory may still show it) or arrived out of
   * step with this tab's copy. Until that re-pull lands the indicator says
   * "Saving…", never "Synced" over a change the team does not have.
   */
  const resyncing = useRef(new Set<SyncStore>());
  const [resyncShown, setResyncShown] = useState(0);
  const markResync = useCallback((store: SyncStore, on: boolean) => {
    if (resyncing.current.has(store) === on) return;
    if (on) resyncing.current.add(store);
    else resyncing.current.delete(store);
    setResyncShown(resyncing.current.size);
  }, []);

  /** Server snapshot → memory, in delta mode: normalise, rebase the queue on top. */
  const applySnapshot = useCallback(
    <S extends DeltaStore>(store: S, raw: SnapshotInput[S], landed: readonly LandedAck[] = []) => {
      if (!mounted.current) return;
      markResync(store, false);
      const cur = memOf(store);
      // /ops answers that landed while this snapshot was on its way are
      // replayed on top of it, row by row where newer (finding 2, second review).
      const snap = normalizeSnapshot(store, raw);
      const base = landed.length ? replayAcks(store, snap, landed) : snap;
      commitServer(store, rebase(store, base, queue.opsFor(store), cur, new Date().toISOString()));
    },
    [memOf, commitServer, queue, markResync],
  );

  // Automatic fallback (plan §2.5): the server has no /ops (404, the kill
  // switch, or an undeployed route answering the SPA's index.html). This tab
  // saves the old way for the rest of the session; the queue is handed over
  // like a switch-OFF boot: a whole-store upload of memory (which already
  // shows every queued op) for each store with ops, and those ops are dropped
  // once that upload has landed (afterLegacyUpload). The stored switch is
  // left alone, so the next page load tries delta again.
  const fallBackToLegacy = useCallback(() => {
    if (!deltaLive.current) return;
    deltaLive.current = false;
    setDeltaLiveShown(false);
    // Compose's stored base is no longer kept up to date (legacy saves).
    clearComposeBase();
    for (const store of SYNC_STORES) {
      clearTimeout(flushTimers.current[store]);
      delete flushTimers.current[store];
      if (queue.pendingCount(store)) pushStoreRef.current(store);
    }
  }, [queue]);

  /**
   * The ops of each /ops request still unanswered → whether that request
   * carries `keepalive` (survives the page closing). The page-hide flush
   * re-sends only ops that are NOT in flight, or in flight without keepalive.
   */
  const opsInFlightIds = useRef(new Map<string, boolean>());
  /** Asks the poll loop for a pull of `store` as soon as possible (set by the poll effect). */
  const pullSoonRef = useRef<(store: SyncStore) => void>(() => {});
  /**
   * One collector per pull in flight (delta mode): every /ops answer that
   * lands while it is out is recorded there, and that pull replays them on
   * top of its snapshot instead of dropping it (second review, finding 2).
   */
  const ackCollectors = useRef(new Set<Record<SyncStore, LandedAck[]>>());

  /** Send `batch` (a prefix of the store's unsent ops) to /ops. `chained`: the per-store slot. */
  const sendOps = useCallback(
    (store: SyncStore, batch: Op[], chained: boolean) => {
      queue.markSent(batch);
      opsInFlight.current++;
      setOpsInFlightShown(opsInFlight.current);
      for (const o of batch) opsInFlightIds.current.set(o.id, false);
      const settle = () => {
        opsInFlight.current--;
        setOpsInFlightShown(opsInFlight.current);
        for (const o of batch) opsInFlightIds.current.delete(o.id);
        if (chained) opsBusy.current[store] = false;
      };
      // Every /ops request asks for keepalive (review fix 5): the bodies are
      // small, so an edit already on its way survives the page closing and
      // the page-hide flush does not need to send it a second time.
      const opts: PutOptions = {
        keepalive: true,
        onKeepalive: (granted) => {
          for (const o of batch) if (opsInFlightIds.current.has(o.id)) opsInFlightIds.current.set(o.id, granted);
        },
      };
      postOps(store, getClientId(), batch, opts).then(
        (res) => {
          settle();
          if (res.kind === 'unsupported') {
            fallBackToLegacy();
            return;
          }
          // Every status is final: answered ops leave the queue.
          queue.ack(store, res.results);
          ackEpoch.current[store]++;
          // Pulls still out replay this answer on their snapshot (finding 2).
          for (const c of ackCollectors.current) c[store].push({ prevEtag: res.prevEtag, etag: res.etag, touched: res.touched });
          opsFailed.current[store] = false;
          if (chained) batchMax.current[store] = Math.min(BATCH_MAX_OPS, batchMax.current[store] * 2);
          // This tab's copy cannot be trusted to line up with the answer when
          // (a) it was not exactly the copy the write was applied to — a poll
          // may have brought a NEWER copy meanwhile (review fix 3) — or (b)
          // the server refused a change outright (`invalid` / `missing`), or
          // found a row this tab thought it was creating (`exists`): memory
          // still shows the unsaved change (review fix 4). Then the store's
          // etag is forgotten and it is pulled again at once; the pull
          // rebases memory onto the server's copy.
          const refused = res.results.some((r) => r.status === 'invalid' || r.status === 'missing' || r.status === 'exists');
          if (mounted.current && isDelta(store) && res.inStep) {
            // The server's rows replace ours; ops still queued go back on top.
            const cur = memOf(store);
            const patched = applyTouched(store, cur, res.touched);
            commitServer(
              store,
              patched === cur ? cur : rebase(store, patched, queue.opsFor(store), cur, new Date().toISOString()),
            );
          }
          // (Not in step: the touched rows are NOT patched in — they may be
          // older than what a poll already brought; memory keeps its copy,
          // which already shows this tab's ops, until the re-pull lands.)
          if (!res.inStep || refused) {
            forgetEtag(store);
            if (mounted.current) {
              markResync(store, true);
              pullSoonRef.current(store);
            }
          }
          if (!mounted.current) return;
          const problem = opsProblem(res.results);
          if (problem) toastRef.current(problem);
          reportSync(store, true);
          if (queue.pendingCount(store)) flushRef.current(store);
        },
        (e: { status?: number }) => {
          settle();
          if (e?.status === 413) {
            if (batch.length > 1) batchMax.current[store] = Math.max(1, Math.floor(batch.length / 2));
            else {
              // One op the server can never take: drop it, say so, go on.
              queue.dropIds(store, [batch[0].id]);
              if (mounted.current) toastRef.current('One change was too large to save and was not sent.');
            }
            if (chained) flushRef.current(store);
            return;
          }
          // Network error, 5xx, 401 (the sign-in overlay shows): keep the queue.
          // Retried on the poll tick, focus / visible (both pull), `online`,
          // and the next edit.
          opsFailed.current[store] = true;
          if (mounted.current) reportSync(store, false);
        },
      );
    },
    [queue, fallBackToLegacy, isDelta, memOf, commitServer, reportSync, markResync],
  );

  const flushStore = useCallback(
    (store: SyncStore) => {
      if (!isDelta(store)) return;
      clearTimeout(flushTimers.current[store]);
      delete flushTimers.current[store];
      if (opsBusy.current[store]) return; // its answer sends what is left
      // Known offline: wait for `online`. Not sending also keeps the ops
      // unfrozen, so an hour of offline typing coalesces into one op.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      // Ops a page-hide request still carries: wait for its answer (which
      // flushes again) rather than send them twice at the same time.
      const q = queue.opsFor(store);
      if (opsInFlightIds.current.size && q.some((o) => opsInFlightIds.current.has(o.id))) return;
      const batch = queue.batchFor(store, { maxOps: batchMax.current[store] });
      if (!batch.length) return;
      opsBusy.current[store] = true;
      sendOps(store, batch, true);
    },
    [isDelta, queue, sendOps],
  );
  flushRef.current = flushStore;

  /** Edit → flush, same debounce as the whole-store push. */
  const scheduleFlush = useCallback((store: SyncStore) => {
    clearTimeout(flushTimers.current[store]);
    flushTimers.current[store] = setTimeout(() => {
      delete flushTimers.current[store];
      flushRef.current(store);
    }, PUSH_DEBOUNCE_MS[store]);
  }, []);
  // Nothing of the delta machinery outlives the page's App (logout, tests).
  useEffect(
    () => () => {
      for (const store of SYNC_STORES) clearTimeout(flushTimers.current[store]);
      flushTimers.current = {};
    },
    [],
  );

  /**
   * The delta-mode setter body, shared by all four stores. `prev` is the TRUE
   * previous memory (commitDraft advances boardRef before writing).
   *
   * Old copies first (review fix 1a): a row of `next` that memory has already
   * moved past (lib/deltaSync.guardStale) is replaced by memory's row — no op,
   * and the screen and the cache keep the newer values. Then the ops: a field
   * is sent only if `next` differs from memory AND from what the screen
   * showed (lib/deltaSync.diffEdit).
   */
  const deltaWrite = useCallback(
    (store: DeltaStore, next: unknown, prev: unknown = memOf(store)) => {
      const hist = stampsRef.current;
      const kept = hist ? guardStale(store, prev as never, next as never, hist) : next;
      const ops = diffEdit(store, prev as never, renderedStores.current[store] as never, kept as never);
      if (ops.length) queue.enqueue(ops);
      commitMem(store, kept);
      reportCache(store, saveCache(store, kept));
      if (ops.length) scheduleFlush(store);
    },
    [memOf, queue, commitMem, reportCache, scheduleFlush],
  );

  /**
   * Page hide: every op of a store NOT already on its way with keepalive goes
   * NOW, keepalive. An op in a request that got keepalive survives the page
   * and is not sent twice; one whose request did not (the shared keepalive
   * budget was full) is re-sent — the server's replay log answers
   * `duplicate` if the first copy landed.
   */
  const leaveFlushOps = useCallback(
    (store: SyncStore) => {
      const fresh = queue
        .opsFor(store)
        .filter((o) => !leaveSent.current.has(o.id) && opsInFlightIds.current.get(o.id) !== true);
      if (!fresh.length) return;
      clearTimeout(flushTimers.current[store]);
      delete flushTimers.current[store];
      let chunk: Op[] = [];
      let bytes = 2;
      const go = () => {
        if (!chunk.length) return;
        for (const o of chunk) leaveSent.current.add(o.id);
        sendOps(store, chunk, false);
        chunk = [];
        bytes = 2;
      };
      for (const op of fresh) {
        const b = opBytes(op) + 1;
        if (chunk.length && (chunk.length >= BATCH_MAX_OPS || bytes + b > BATCH_MAX_BYTES)) go();
        chunk.push(op);
        bytes += b;
      }
      go();
    },
    [queue, sendOps],
  );

  // A server response is a SNAPSHOT of what we pushed, merged with the store —
  // by the time it arrives the user may have made newer local changes, so it
  // must be MERGED into current state, never assigned over it (otherwise a
  // post/record created while a push is in flight is silently dropped).
  // The merge base is the ref, not a functional updater's `cur`: the ref is
  // already the newest value, and merging outside the updater keeps the ref
  // equal to what React renders (an updater runs later, at render time, and
  // could be ordered after a newer plain set).
  const applyServerRecords = useCallback(
    (server: PostRecord[]) => {
      if (!mounted.current) return;
      if (isDelta('records')) return applySnapshot('records', server);
      const cur = recordsRef.current;
      const { records: merged } = mergeRecords(cur, server);
      // Same rule as applyServerBoard below: an answer that brings nothing new
      // must NOT replace the records array (popup fix, 2026-12-19) — a fresh
      // array re-runs every memo that hangs off `records` (the Board's post
      // links). "Nothing new" is tested exactly: the merge keeps memory's own
      // row objects, in order, wherever the server had nothing newer, so the
      // same rows in the same places means nothing was added, updated,
      // de-duplicated or legacy-renamed.
      if (merged.length === cur.length && merged.every((r, i) => r === cur[i])) return;
      commitRecords(merged);
      reportCache('records', saveRecords(merged));
    },
    [commitRecords, reportCache, isDelta, applySnapshot],
  );
  const applyServerAhjs = useCallback(
    (server: Ahj[]) => {
      if (!mounted.current) return;
      if (isDelta('ahjs')) return applySnapshot('ahjs', server);
      const merged = mergeAhjs(ahjsRef.current, server);
      commitAhjs(merged);
      reportCache('ahjs', saveAhjs(merged));
    },
    [commitAhjs, reportCache, isDelta, applySnapshot],
  );

  // The Project Board syncs the same way: localStorage cache + debounced push;
  // the server merges and returns the authoritative state.
  const applyServerBoard = useCallback(
    (server: Partial<BoardState>) => {
      if (!mounted.current) return;
      if (isDelta('board')) return applySnapshot('board', server);
      const cur = boardRef.current;
      const merged = mergeBoard(cur, server);
      // A poll that brings nothing new must NOT replace the board object:
      // a fresh identity re-runs every memo and rebuilds the column defs,
      // which resets scroll and closes an open dropdown mid-edit (item 11,
      // Aboud 2026-11-23). Keeping `cur` lets React bail out of the render.
      if (boardSignature(merged) === boardSignature(cur)) return;
      commitBoard(merged);
      reportCache('board', saveBoard(merged));
    },
    [commitBoard, reportCache, isDelta, applySnapshot],
  );
  // Extra Work syncs the same way: localStorage cache + debounced push.
  const applyServerExtraWork = useCallback(
    (server: ExtraWorkEntry[]) => {
      if (!mounted.current) return;
      if (isDelta('extrawork')) return applySnapshot('extrawork', server);
      const merged = mergeExtraWork(extraWorkRef.current, { entries: server });
      commitExtraWork(merged);
      reportCache('extrawork', saveExtraWork(merged));
    },
    [commitExtraWork, reportCache, isDelta, applySnapshot],
  );

  // Phase 3 hand-over (plan §2.5): a whole-store upload that landed carried
  // every op queued when it read memory (memory always shows them), so those
  // ops are done — unless the store is in delta mode, where they still go to
  // /ops (field level beats the whole-row merge). It also moves the
  // transition marker: set by the first legacy upload after the switch went
  // on, cleared by one made with the switch off. With the switch off and no
  // queue on disk this does nothing.
  //
  // The flip to delta mode waits until NO legacy save of the store is
  // scheduled, in flight, dirty or waiting for a retry (review fix 2): an
  // edit made during the transition goes by the legacy save, and if that save
  // failed after the flip, nothing would retry it and the next snapshot
  // rebase (which has no op for it) would wipe it. pushStore's settle calls
  // tryDeltaFlip again, so the flip happens when the last one lands.
  const legacyUploaded = useRef<Record<SyncStore, boolean>>({ records: false, ahjs: false, board: false, extrawork: false });
  const pushBusyRef = useRef<(store: SyncStore) => boolean>(() => false);
  const tryDeltaFlip = useCallback(
    (store: SyncStore) => {
      if (!deltaLive.current || deltaBase.current[store] || !legacyUploaded.current[store]) return;
      if (pushBusyRef.current(store)) return;
      setDeltaBase(store, true);
    },
    [setDeltaBase],
  );
  const afterLegacyUpload = useCallback(
    (store: SyncStore, handed: readonly string[]) => {
      if (handed.length && !isDelta(store)) queue.dropIds(store, handed);
      if (deltaLive.current) {
        legacyUploaded.current[store] = true;
        tryDeltaFlip(store);
      } else if (deltaBase.current[store]) setDeltaBase(store, false);
    },
    [isDelta, queue, setDeltaBase, tryDeltaFlip],
  );

  // What each store uploads: the in-memory value, never the cache. The board
  // is trimmed to the same newest-CACHE_ACTIVITY_CAP activity entries the cache
  // keeps — memory holds up to 5000 (~2 MB) and the PUT body must not grow past
  // what the storage-read upload used to send. The server unions activity by
  // id, so older entries it already has are not lost — but a bulk action that
  // writes more than 300 unsynced entries at once loses the excess. Same limit
  // as the previous cache-based upload; Phase 3 (field-level saves) removes it.
  // See trimCachedActivity in lib/storage.ts.
  const uploadBody = useCallback(
    (store: SyncStore, opts?: PutOptions): Promise<unknown> => {
      // This push reads memory NOW, so every local edit so far is handed over.
      dirty.current.delete(store);
      const handed = queue.idsFor(store); // Phase 3: [] with the switch off
      const handOver = () => afterLegacyUpload(store, handed);
      switch (store) {
        case 'records':
          return putSharedRecords(recordsRef.current, opts).then(applyServerRecords).then(handOver);
        case 'ahjs':
          return putSharedAhjs(ahjsRef.current, opts).then(applyServerAhjs).then(handOver);
        case 'board':
          return putSharedBoard(trimCachedActivity(boardRef.current), opts).then(applyServerBoard).then(handOver);
        case 'extrawork':
          return putSharedExtraWork(extraWorkRef.current.entries, opts).then(applyServerExtraWork).then(handOver);
      }
    },
    [applyServerRecords, applyServerAhjs, applyServerBoard, applyServerExtraWork, queue, afterLegacyUpload],
  );

  // Overlapping pushes of one store (2026-12-18): with the debounce shortened
  // and the page-hide flush, a second push can start before the first answers.
  // Both are sent — the server merges newest-row-wins, so neither can harm the
  // other — but only the NEWEST push of a store may set its pill state and its
  // pendingPush booking. Otherwise an older success arriving after a newer
  // failure would flip the pill green over unsaved work. An older response's
  // DATA is still merged in: merging is idempotent and newest-wins.
  const pushSeq = useRef<Record<SyncStore, number>>({ records: 0, ahjs: 0, board: 0, extrawork: 0 });
  const pushInFlight = useRef<Record<SyncStore, number>>({ records: 0, ahjs: 0, board: 0, extrawork: 0 });

  // One push path per store (2026-12-03), shared by the debounced edit-driven
  // pushes below, the poll-tick retry and the page-hide flush. It reads the
  // CURRENT in-memory state (see uploadBody), so a retry can never re-send a
  // stale snapshot. Success clears the store from pendingPush; failure books it
  // for the next poll tick.
  const pushStore = useCallback(
    (store: SyncStore, opts?: PutOptions) => {
      const seq = ++pushSeq.current[store];
      pushInFlight.current[store]++;
      const settle = (ok: boolean) => {
        pushInFlight.current[store]--;
        if (seq !== pushSeq.current[store]) {
          // Superseded — the newer push reports. Phase 3: but when the newer
          // one settled FIRST (this one still busy then), this is the last
          // legacy save of the store and the first ON boot's flip is due now
          // (tryDeltaFlip checks that nothing else is busy / failed; with
          // the switch off it returns at once).
          tryDeltaFlip(store);
          return;
        }
        if (ok) pendingPush.current.delete(store);
        else pendingPush.current.add(store);
        reportSync(store, ok);
        // Phase 3: the first ON boot's flip waits for the last legacy save.
        // Called on every settle: tryDeltaFlip itself refuses while a legacy
        // save is busy or failed (pendingPush).
        tryDeltaFlip(store);
      };
      uploadBody(store, opts).then(
        () => settle(true),
        () => settle(false),
      );
    },
    [uploadBody, reportSync, tryDeltaFlip],
  );
  pushStoreRef.current = pushStore;

  // Edit-driven pushes are debounced per store. The timers are kept by store
  // so the page-hide flush can see which stores hold an edit not yet sent.
  // Shortened 2026-12-18 (board 1000 → 400 ms, others 1500 → 600 ms): the
  // debounce only coalesces a burst of keystrokes/clicks; every extra
  // millisecond is a window in which closing the app loses the edit.
  const pushTimers = useRef<Partial<Record<SyncStore, ReturnType<typeof setTimeout>>>>({});
  const schedulePush = useCallback(
    (store: SyncStore) => {
      clearTimeout(pushTimers.current[store]);
      pushTimers.current[store] = setTimeout(
        () => {
          delete pushTimers.current[store];
          pushStore(store);
        },
        PUSH_DEBOUNCE_MS[store],
      );
    },
    [pushStore],
  );
  pushBusyRef.current = (store) =>
    pushInFlight.current[store] > 0 ||
    pendingPush.current.has(store) ||
    dirty.current.has(store) ||
    pushTimers.current[store] !== undefined;

  // ---- team settings sync (audit 4.2, Phase 1.1, 2026-12-18) --------------
  //
  // One team copy on the server (netlify/functions/settings.mts). Everyone
  // adopts it — on open, on every poll that brings a new one, and on the
  // return-to-app refresh. Only an admin pushes, and only the PARTS that
  // changed (a pending patch, accumulated across edits, kept on disk until a
  // push lands). The server applies the patch to its current copy, so a stale
  // device cannot undo another device's change to a different part. A team
  // copy that arrives while a patch is pending is applied with the patch put
  // back on top, so the edit stays on screen until it has landed.
  //
  // First copy: "no team copy yet" + an admin device whose settings differ
  // from the built-in defaults → that device seeds. An admin still on the
  // defaults does not; its first real edit sends the whole copy as the seed.
  // Members never seed. A device whose own customised settings differ from the
  // team copy it receives first keeps them as a backup (Admin › Settings).
  const teamRef = useRef<TeamSettings | null>(null);
  const teamRev = useRef(0);
  /** null = not known yet (never answered on this page). */
  const serverHasSettings = useRef<boolean | null>(null);
  const pendingSettings = useRef<SettingsPatch | null>(loadPendingSettingsPatch<SettingsPatch>());
  /** An edit waiting on the debounce — the page-hide flush sends it at once. */
  const settingsDirty = useRef(false);
  /** The last push failed — retried on the poll tick. */
  const settingsPushFailed = useRef(false);
  /** This deploy has no settings endpoint; settings stay local for this page. */
  const settingsUnavailable = useRef(false);
  const settingsSeq = useRef(0);
  const settingsInFlight = useRef(0);
  /** An edit arrived while a push was on its way — sent when that one settles. */
  const settingsQueued = useRef(false);
  const seedInFlight = useRef(false);
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [settingsSync, setSettingsSync] = useState<{ status: TeamSettingsStatus; savedAt: Date | null }>({
    status: 'idle',
    savedAt: null,
  });
  const [settingsBackup, setSettingsBackup] = useState<TeamSettings | null>(() => {
    const b = loadSettingsBackup<TeamSettings>();
    return b ? normaliseTeam(b) : null;
  });

  /** The reference roster for telling the own-name auto-append apart from a team entry. */
  const teamAuthors = () => teamRef.current?.authors ?? defaultSettings().authors;
  const setPending = (p: SettingsPatch | null) => {
    pendingSettings.current = p;
    savePendingSettingsPatch(p);
  };

  const markSettingsUnavailable = useCallback(() => {
    settingsUnavailable.current = true;
    settingsPushFailed.current = false;
    reportSettingsSync(true);
    setSettingsSync((s) => ({ ...s, status: 'unavailable' }));
  }, [reportSettingsSync]);

  // pushSettings ↔ applyServerSettings call each other (a push answers a team
  // copy; a "no copy yet" answer may start the seeding push), so the push is
  // reached through a ref.
  const pushSettingsRef = useRef<(opts?: PutOptions) => void>(() => {});

  const applyServerSettings = useCallback(
    (doc: TeamSettingsDoc | null) => {
      if (!mounted.current) return;
      const me = meRef.current;
      if (!doc) {
        serverHasSettings.current = false;
        if (!canPushSettingsRef.current || settingsUnavailable.current) return;
        if (pendingSettings.current) {
          // The pending push carries the seed (see pushSettings).
          if (settingsInFlight.current === 0) pushSettingsRef.current();
          return;
        }
        if (seedInFlight.current || !shouldSeed(settingsRef.current, true, me)) return;
        seedInFlight.current = true;
        putTeamSettings({ seed: toTeam(settingsRef.current, me, defaultSettings().authors) })
          .then((answer) => {
            serverHasSettings.current = true;
            applyServerSettingsRef.current(answer);
          })
          .catch((e) => {
            // A failed seed is retried by the next poll ("no copy yet" again).
            if (isSettingsUnavailable(e)) markSettingsUnavailable();
          })
          .finally(() => {
            seedInFlight.current = false;
          });
        return;
      }
      // Answers can overtake each other (a poll vs. a push response): never
      // go back to an older team copy.
      if (doc.rev < teamRev.current) return;
      teamRev.current = doc.rev;
      serverHasSettings.current = true;
      const team = normaliseTeam(doc.settings);
      teamRef.current = team;
      if (!hasReceivedTeamSettings()) {
        const before = settingsRef.current;
        if (shouldKeepBackup(before, team, me)) {
          const backup = toTeam(before, me, defaultSettings().authors);
          if (saveSettingsBackupOnce(backup)) setSettingsBackup(backup);
        }
        markTeamSettingsReceived();
      }
      const cur = settingsRef.current;
      const next = withLocal(applyPatch(team, pendingSettings.current), { lastAuthor: cur.lastAuthor, me });
      if (JSON.stringify(next) !== JSON.stringify(cur)) commitSettings(next);
    },
    [commitSettings, markSettingsUnavailable],
  );
  const applyServerSettingsRef = useRef(applyServerSettings);
  applyServerSettingsRef.current = applyServerSettings;

  const pushSettings = useCallback(
    (opts?: PutOptions) => {
      const sent = pendingSettings.current;
      if (!sent || !canPushSettingsRef.current || settingsUnavailable.current) return;
      settingsDirty.current = false;
      clearTimeout(settingsTimer.current);
      // ONE push at a time (review fix, 2026-12-18). Two in flight can land in
      // either order, and the older one landing last put its older list back
      // over the newer edit — on the server and, through its answer, on
      // screen, under "synced to the team". The edit is already in the
      // pending patch (kept on disk); it goes up when the push in flight
      // settles. That holds for the page-hide flush too: if the page dies
      // first, the pending patch is sent on the next open.
      if (settingsInFlight.current > 0) {
        settingsQueued.current = true;
        return;
      }
      const seq = ++settingsSeq.current;
      settingsInFlight.current++;
      setSettingsSync((s) => ({ ...s, status: 'saving' }));
      const me = meRef.current;
      // Until the server is known to hold a copy, the device's whole copy
      // (this edit included) rides along as the seed — used only if none exists.
      const body =
        serverHasSettings.current === true
          ? { patch: sent }
          : { patch: sent, seed: toTeam(settingsRef.current, me, teamAuthors()) };
      putTeamSettings(body, opts).then(
        (doc) => {
          settingsInFlight.current--;
          setPending(subtractPatch(pendingSettings.current, sent));
          serverHasSettings.current = true;
          applyServerSettings(doc);
          if (seq !== settingsSeq.current) return; // a newer push reports
          settingsPushFailed.current = false;
          reportSettingsSync(true);
          setSettingsSync({ status: pendingSettings.current ? 'saving' : 'saved', savedAt: new Date() });
          // What was edited while this push was on its way goes up now —
          // unless that edit is still on its debounce, which sends it.
          if (settingsQueued.current) {
            settingsQueued.current = false;
            if (pendingSettings.current && !settingsDirty.current) pushSettingsRef.current();
          }
        },
        (e: { status?: number }) => {
          settingsInFlight.current--;
          // A failed push keeps the whole pending patch; the tick retry sends it.
          settingsQueued.current = false;
          if (seq !== settingsSeq.current) return;
          if (isSettingsUnavailable(e)) {
            markSettingsUnavailable();
            return;
          }
          if (e?.status === 403) {
            // No longer an admin: this device cannot write the team copy, and
            // retrying would only 403 every 10 s. Keep it local.
            canPushSettingsRef.current = false;
            setPending(null);
            settingsPushFailed.current = false;
            reportSettingsSync(true);
            setSettingsSync({ status: 'idle', savedAt: null });
            return;
          }
          // 409 not-seeded: the server lost its copy — send the seed next time.
          if (e?.status === 409) serverHasSettings.current = null;
          settingsPushFailed.current = true;
          reportSettingsSync(false);
          setSettingsSync((s) => ({ ...s, status: 'failed' }));
        },
      );
    },
    [applyServerSettings, markSettingsUnavailable, reportSettingsSync],
  );
  pushSettingsRef.current = pushSettings;

  /** Apply a team-settings patch here, and (admin) queue it for the team. */
  const applyLocalSettingsPatch = useCallback(
    (patch: SettingsPatch, lastAuthor: string | undefined) => {
      const me = meRef.current;
      const cur = settingsRef.current;
      if (isPatchEmpty(patch)) {
        if (lastAuthor !== cur.lastAuthor) commitSettings({ ...cur, lastAuthor });
        return;
      }
      commitSettings(withLocal(applyPatch(toTeam(cur, me, teamAuthors()), patch), { lastAuthor, me }));
      if (!canPushSettingsRef.current) return;
      setPending(mergePatch(pendingSettings.current, patch));
      if (settingsUnavailable.current) return;
      settingsDirty.current = true;
      setSettingsSync((s) => ({ ...s, status: 'saving' }));
      clearTimeout(settingsTimer.current);
      settingsTimer.current = setTimeout(() => pushSettings(), SETTINGS_DEBOUNCE_MS);
    },
    [commitSettings, pushSettings],
  );

  // The user-edit path (SettingsTab, MobileAdmin, import, reset, the
  // "posting as" pickers). Only what changed against what was ON SCREEN is
  // taken from `next`, and applied to the newest copy — see renderedSettings.
  //
  // An updater `(latest) => next` is for an action that fires LATER than the
  // render it was created in (the Undo on a toast): it changes only its own
  // part of whatever is on screen by then. A whole `Settings` captured when
  // the toast was made would be diffed against the newer screen and undo
  // everything changed in between — by this admin or by a poll.
  const setSettings = useCallback<SetSettings>(
    (update) => {
      const me = meRef.current;
      const base = renderedSettings.current;
      const next = typeof update === 'function' ? update(base) : update;
      const patch = diffSettings(toTeam(base, me, teamAuthors()), toTeam(next, me, teamAuthors()));
      // A signed-in device's author is pinned to the session (effect above).
      const lastAuthor = me ?? (next.lastAuthor !== base.lastAuthor ? next.lastAuthor : settingsRef.current.lastAuthor);
      applyLocalSettingsPatch(patch, lastAuthor);
    },
    [applyLocalSettingsPatch],
  );

  const teamSettingsSync = useMemo<TeamSettingsSync>(
    () => ({
      status: settingsSync.status,
      savedAt: settingsSync.savedAt,
      backup: settingsBackup,
      adoptBackup: () => {
        if (!settingsBackup) return;
        // A full replacement, sent through the patch path like any edit.
        applyLocalSettingsPatch(fullPatch(settingsBackup), settingsRef.current.lastAuthor);
        clearSettingsBackup();
        setSettingsBackup(null);
      },
      discardBackup: () => {
        clearSettingsBackup();
        setSettingsBackup(null);
      },
    }),
    [settingsSync, settingsBackup, applyLocalSettingsPatch],
  );

  // On open: everyone fetches the team copy. A patch left pending by an
  // earlier session (edited offline, or closed before it landed) goes up now.
  // A non-admin session cannot send it, so it is dropped rather than shown
  // forever on top of the team copy (an admin signed out, a member signed in).
  useEffect(() => {
    if (!canPushSettingsRef.current && pendingSettings.current) setPending(null);
    fetchTeamSettings().then(
      (doc) => {
        applyServerSettings(doc);
        if (doc && pendingSettings.current && settingsInFlight.current === 0) pushSettings();
      },
      (e) => {
        if (isSettingsUnavailable(e)) {
          markSettingsUnavailable();
          return;
        }
        // Offline / server error: a pending admin edit is retried on the tick.
        if (pendingSettings.current && canPushSettingsRef.current) {
          settingsPushFailed.current = true;
          reportSettingsSync(false);
          setSettingsSync((s) => ({ ...s, status: 'failed' }));
        }
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  // Phase 4: every records change is pushed to the shared Netlify Blobs store
  // (debounced). localStorage stays the offline cache; a failed push flips the
  // pill to "not saved" and the poll tick retries it until it lands.
  const setRecords = useCallback(
    (r: PostRecord[]) => {
      // Phase 3: with the switch on, the same write as ops (see deltaWrite).
      if (isDelta('records')) return deltaWrite('records', r);
      commitRecords(r);
      reportCache('records', saveRecords(r));
      dirty.current.add('records');
      schedulePush('records');
    },
    [commitRecords, reportCache, schedulePush, isDelta, deltaWrite],
  );

  const setExtraWork = useCallback(
    (s: ExtraWorkState) => {
      // Phase 3: with the switch on, the same write as ops (see deltaWrite).
      if (isDelta('extrawork')) return deltaWrite('extrawork', s);
      commitExtraWork(s);
      reportCache('extrawork', saveExtraWork(s));
      dirty.current.add('extrawork');
      schedulePush('extrawork');
    },
    [commitExtraWork, reportCache, schedulePush, isDelta, deltaWrite],
  );

  const setBoard = useCallback(
    (b: BoardState) => {
      // Phase 3: with the switch on, the same write as ops (see deltaWrite).
      if (isDelta('board')) return deltaWrite('board', b);
      commitBoard(b);
      reportCache('board', saveBoard(b));
      dirty.current.add('board');
      schedulePush('board');
    },
    [commitBoard, reportCache, schedulePush, isDelta, deltaWrite],
  );

  // "Live" updates without websockets: ONE cheap /pollsync request on an
  // interval while the page is visible, and on window focus. The request
  // carries the etags this tab last saw; the server answers data only for
  // stores that actually changed, so an idle tick costs ~300 bytes where the
  // old board+extrawork GET pair cost ~2.1 MB — which is also why records and
  // AHJs can finally be in the loop (before 2026-12-03 they synced only at
  // page load, so a teammate's Post column stayed stale until a full reload).
  // Pushes stay edit-driven; the tick only RETRIES pushes that failed.
  //
  // Also on visibilitychange → visible (2026-12-18): iPhone Safari does not
  // reliably fire window `focus` when you come back to a tab or a Home Screen
  // app, so a phone could show a stale board for up to a whole tick. Desktop
  // browsers usually fire BOTH events together; the in-flight guard turns the
  // second into a no-op instead of a duplicate /pollsync. The guard expires
  // after POLL_GUARD_MS so one hung request cannot stop polling for good — and
  // it is OWNED by the pull that set it: a hung pull answering late must not
  // clear the guard of the newer pull now in flight (hence the token).
  //
  // The pull answers a promise (2026-12-18, Phase 1.2) that settles — true =
  // the round trip worked — when the pull has been applied, and a second
  // caller while one is in flight gets the SAME promise: the return-to-app
  // gate below waits on it instead of starting a duplicate. Team settings
  // ride in the same request (Phase 1.1).
  const pullRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  useEffect(() => {
    let pullStartedAt = 0;
    let pullToken = 0;
    let inFlight: Promise<boolean> | null = null;
    // Phase 3: stores an /ops answer asked a fresh copy of (pullSoonRef). A
    // pull that is already out serves them when it brings their data (it
    // replays the answers that landed meanwhile — finding 2, second review);
    // only a store it could NOT serve gets one more pull after it.
    const wanted = new Set<SyncStore>();
    /** This effect was cleaned up: its closures never start another pull. */
    let disposed = false;
    // A request still in flight when the page was hidden was answered — or
    // will be, or will fail on resume — from BEFORE the time away (a locked
    // phone freezes it mid-air). The return-to-app gate must not join it:
    // it would release input on the stale answer, or at once on its failure.
    // Hiding gives the guard up, so the first pull after coming back is a
    // new request (review fix, 2026-12-18). The old one keeps its token and
    // cannot clear the new one's guard.
    const onHidden = () => {
      if (document.visibilityState === 'hidden') pullStartedAt = 0;
    };
    const onFrozen = () => {
      pullStartedAt = 0;
    };
    const pull = (): Promise<boolean> => {
      if (document.visibilityState !== 'visible') return Promise.resolve(false);
      if (inFlight && pullStartedAt && Date.now() - pullStartedAt < POLL_GUARD_MS) return inFlight;
      pullStartedAt = Date.now();
      const mine = ++pullToken;
      // Phase 3 stale-snapshot rule: an answer to a request that STARTED
      // before an /ops answer of that store landed may predate the write —
      // the acked op is no longer queued, so a plain rebase could not put it
      // back and the edit would flicker away for a tick. Such answers are
      // recorded while this pull is out (ackCollectors) and replayed on top
      // of its snapshot, row by row where newer (lib/deltaSync.replayAcks);
      // the etag kept is the one that result stands for (chainEtag). The
      // snapshot is no longer dropped: dropping it cost one more whole-store
      // download per answer while the user typed (second review, finding 2).
      // Switch off: none of this — pollSync() exactly as before.
      const landed: Record<SyncStore, LandedAck[]> | null = deltaLive.current
        ? { records: [], ahjs: [], board: [], extrawork: [] }
        : null;
      if (landed) ackCollectors.current.add(landed);
      let served = false;
      const p = (landed ? pollSync({ deferEtags: true }) : pollSync())
        .then((changed) => {
          if (landed) {
            ackCollectors.current.delete(landed);
            const take = <S extends SyncStore>(store: S, data: SnapshotInput[S] | undefined, legacyApply: (d: SnapshotInput[S]) => void) => {
              const etag = changed.etags?.[store];
              if (!isDelta(store)) {
                // A store not (yet) in delta mode: exactly the legacy poll.
                if (data !== undefined) legacyApply(data);
                rememberSyncEtag(store, etag ?? currentEtag(store));
                return;
              }
              const acks = landed[store];
              if (data !== undefined) {
                applySnapshot(store, data, acks);
                rememberSyncEtag(store, chainEtag(etag, acks));
                wanted.delete(store);
              } else if (!acks.length) {
                // Unchanged and nothing of ours landed meanwhile.
                if (etag) rememberSyncEtag(store, etag);
              }
              // Unchanged since the request left, but answers landed since:
              // the etag those answers left (adopted when in step, forgotten
              // otherwise) stands; a store still wanted gets one more pull.
            };
            take('records', changed.records, applyServerRecords);
            take('ahjs', changed.ahjs, applyServerAhjs);
            take('board', changed.board, applyServerBoard);
            take('extrawork', changed.extrawork, applyServerExtraWork);
          }
          // A store that left delta mode (automatic fallback) wants nothing more.
          for (const store of SYNC_STORES) if (!isDelta(store)) wanted.delete(store);
          if (!landed) {
            if (changed.records) applyServerRecords(changed.records);
            if (changed.ahjs) applyServerAhjs(changed.ahjs);
            if (changed.board) applyServerBoard(changed.board);
            if (changed.extrawork) applyServerExtraWork(changed.extrawork);
          }
          if (changed.settings !== undefined) applyServerSettings(changed.settings);
          for (const store of ['records', 'ahjs', 'board', 'extrawork'] as const) {
            // A failed whole-store push is retried whatever the mode: an edit
            // made while a store was still on the legacy save (the first ON
            // boot's transition, or after a fallback) must not be stranded
            // (review fix 2). With the switch off this is the old line.
            const legacyPending = pendingPush.current.has(store);
            if (legacyPending) pushStore(store);
            // Phase 3: a delta store also retries its queue on the tick.
            if (isDelta(store)) {
              if (queue.pendingCount(store)) flushStore(store);
              else if (!legacyPending) reportSync(store, true);
              continue;
            }
            if (!legacyPending) reportSync(store, true);
          }
          // A failed settings push is retried on the tick like the stores.
          if (settingsPushFailed.current && settingsInFlight.current === 0) pushSettings();
          served = true;
          return true;
        })
        .catch(() => {
          // The poll itself failed — nothing round-tripped, say so for all four.
          for (const store of ['records', 'ahjs', 'board', 'extrawork'] as const) reportSync(store, false);
          return false;
        })
        .finally(() => {
          if (landed) ackCollectors.current.delete(landed);
          if (mine === pullToken) {
            pullStartedAt = 0;
            inFlight = null;
            // At most ONE more pull, for the stores this one answered without
            // their data. A failed pull leaves them to the next tick (no
            // tight retry loop while offline).
            if (served && wanted.size && !disposed && mounted.current) void pull();
          }
        });
      inFlight = p;
      return p;
    };
    pullRef.current = pull;
    pullSoonRef.current = (store) => {
      wanted.add(store);
      // A pull already out serves it (see `landed`); none out → one now.
      if (!inFlight) void pull();
    };
    const tick = () => void pull();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    const interval = setInterval(tick, 10000);
    window.addEventListener('focus', tick);
    // Registered before onVisible, and before the gate's own listener below.
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onFrozen);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      // A re-pull an /ops answer asked for is handed to the next run of this
      // effect (if the app is still mounted), not dropped and not run here.
      if (wanted.size) {
        const stores = [...wanted];
        wanted.clear();
        setTimeout(() => {
          if (mounted.current) for (const s of stores) pullSoonRef.current(s);
        }, 0);
      }
      clearInterval(interval);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onFrozen);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [
    applyServerRecords,
    applyServerAhjs,
    applyServerBoard,
    applyServerExtraWork,
    applyServerSettings,
    pushStore,
    pushSettings,
    reportSync,
    isDelta,
    queue,
    flushStore,
    applySnapshot,
  ]);

  // ---- return-to-app gate (audit 4.4 "stale phone", Phase 1.2, 2026-12-18)
  //
  // A phone that sat in a pocket comes back showing an old board; a tap made
  // before the first refresh lands stamps the OLD row with a new time, and it
  // then overwrites a teammate's newer change (whole-row newest-wins). So when
  // the page comes back after being hidden for more than GATE_MIN_HIDDEN_MS —
  // or is restored from the back/forward cache, or the network returns after
  // being offline — the refresh runs first (all stores + team settings, the
  // same /pollsync as the tick, joined if already in flight) and input is held
  // until it settles.
  //
  // It must never trap anyone: released the moment the pull settles (ok or
  // failed), at GATE_CAP_MS whatever happens, at once when the device goes
  // offline, and never engaged while offline, for a short hide, or on first
  // load. One implementation for BOTH layouts.
  //
  // How input is held: capture-phase listeners on window swallow clicks,
  // pointer/mouse presses and key presses before React (or dnd-kit) sees them
  // — that covers bottom sheets and anything portalled to <body> too — plus a
  // transparent full-screen layer for real pointers. NOT `inert`: making the
  // focused element inert blurs it, and someone mid-Compose who switched tabs
  // for a minute must come back with their caret where it was. Nothing is
  // unmounted; the layer is a sibling appended after the app.
  //
  // Edits made before hiding were already pushed by the page-hide flush, and
  // the pull's own merge keeps a pending push (pendingPush / pending settings
  // patch are re-sent from the pull, exactly as on the tick).
  const [gate, setGate] = useState<'off' | 'quiet' | 'shown'>('off');
  const gateUp = useRef(false);
  useEffect(() => {
    let hiddenAt = 0;
    let wentOffline = false;
    let token = 0;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const clearTimers = () => {
      timers.forEach(clearTimeout);
      timers = [];
    };
    const release = (mine: number) => {
      if (mine !== token || !gateUp.current) return;
      clearTimers();
      gateUp.current = false;
      setGate('off');
    };
    const engage = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const mine = ++token;
      clearTimers();
      gateUp.current = true;
      setGate('quiet');
      timers = [
        setTimeout(() => {
          if (mine === token && gateUp.current) setGate('shown');
        }, GATE_SHOW_MS),
        setTimeout(() => release(mine), GATE_CAP_MS),
      ];
      pullRef.current().then(
        () => release(mine),
        () => release(mine),
      );
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (!hiddenAt) hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (away > GATE_MIN_HIDDEN_MS) engage();
    };
    const onPageHide = () => {
      if (!hiddenAt) hiddenAt = Date.now();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      // Restored from the back/forward cache: frozen for an unknown time.
      if (e.persisted) {
        hiddenAt = 0;
        engage();
      }
    };
    const onOffline = () => {
      wentOffline = true;
      release(token);
    };
    const onOnline = () => {
      if (!wentOffline) return;
      wentOffline = false;
      if (document.visibilityState === 'visible') engage();
    };
    const block = (e: Event) => {
      if (!gateUp.current) return;
      // The mid-session sign-in sits above everything and must stay usable.
      const target = e.target as Element | null;
      if (target && typeof target.closest === 'function' && target.closest('.login-screen')) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // touchstart: stop it reaching React / dnd-kit, but do not preventDefault —
    // scrolling stays possible while the refresh runs.
    const blockTouch = (e: Event) => {
      if (!gateUp.current) return;
      const target = e.target as Element | null;
      if (target && typeof target.closest === 'function' && target.closest('.login-screen')) return;
      e.stopPropagation();
    };
    for (const type of GATE_BLOCKED_EVENTS) window.addEventListener(type, block, true);
    window.addEventListener('touchstart', blockTouch, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      clearTimers();
      gateUp.current = false;
      for (const type of GATE_BLOCKED_EVENTS) window.removeEventListener(type, block, true);
      window.removeEventListener('touchstart', blockTouch, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);
  const gateLayer =
    gate === 'off' ? null : (
      <div className={`refresh-gate${gate === 'shown' ? ' shown' : ''}`} data-testid="refresh-gate">
        {gate === 'shown' && (
          <div className="refresh-gate-pill" role="status">
            <span className="refresh-gate-dot" aria-hidden="true" />
            Refreshing…
          </div>
        )}
      </div>
    );

  // AHJ boards sync the same way (Phase 5): debounced deep-merge push.
  const setAhjs = useCallback(
    (a: Ahj[]) => {
      // Phase 3: with the switch on, the same write as ops (see deltaWrite).
      if (isDelta('ahjs')) return deltaWrite('ahjs', a);
      commitAhjs(a);
      reportCache('ahjs', saveAhjs(a));
      dirty.current.add('ahjs');
      schedulePush('ahjs');
    },
    [commitAhjs, reportCache, schedulePush, isDelta, deltaWrite],
  );

  // Initial sync: pull the shared history + AHJ boards, merge (newer updatedAt
  // wins; AHJ posts merge individually), then push so local-only data reaches
  // the team store. "Team synced" only when both stores made the round trip.
  // The push half reads MEMORY (2026-12-18): applyServer* has just merged the
  // server copy into the ref, which was initialised from the cache — so
  // whatever this device held, including a Compose draft the page-hide flush
  // wrote to disk last session, is uploaded even if the cache write after the
  // merge is refused.
  useEffect(() => {
    // Phase 3: ops queued by an earlier page load go onto memory first. The
    // cached view normally shows them already (then this changes nothing),
    // but the cache write can have been refused where the small queue write
    // landed — and every upload below reads memory. Nothing queued (always
    // the case with the switch off and no leftover queue) → nothing happens.
    const reapplyQueued = (store: SyncStore) => {
      const q = queue.opsFor(store);
      if (!q.length || !mounted.current) return;
      const cur = memOf(store);
      const next = applyOps(store, cur, q, { mode: 'local', now: new Date().toISOString() }).state;
      if (next !== cur) commitMem(store, next);
    };
    for (const store of SYNC_STORES) reapplyQueued(store);
    (async () => {
      const results = await Promise.allSettled(
        (['records', 'ahjs', 'board', 'extrawork'] as const).map(async (store) => {
          // Phase 3, delta store: download + rebase + flush the queue. No
          // whole-store upload. A snapshot answered after an /ops answer of
          // the same store landed is dropped (the poll brings a fresh one).
          if (isDelta(store)) {
            const epoch = ackEpoch.current[store];
            // Stale (an /ops answer landed meanwhile): dropped, and its etag
            // forgotten so the next poll downloads the store again.
            const fresh = () => {
              if (ackEpoch.current[store] === epoch) return true;
              forgetEtag(store);
              return false;
            };
            try {
              if (store === 'records') {
                const data = await fetchSharedRecords();
                if (fresh()) applySnapshot(store, data);
              } else if (store === 'ahjs') {
                const data = await fetchSharedAhjs();
                if (fresh()) applySnapshot(store, data);
              } else if (store === 'board') {
                const data = await fetchSharedBoard();
                if (fresh()) applySnapshot(store, data);
              } else {
                const data = await fetchSharedExtraWork();
                if (fresh()) applySnapshot(store, data);
              }
            } finally {
              flushStore(store);
            }
            return;
          }
          // Otherwise the pre-Phase-3 mount sync — also the one-time
          // transition upload of a store whose switch just went on
          // (uploadBody → afterLegacyUpload sets its marker).
          if (store === 'records') applyServerRecords(await fetchSharedRecords());
          else if (store === 'ahjs') applyServerAhjs(await fetchSharedAhjs());
          else if (store === 'board') applyServerBoard(await fetchSharedBoard());
          else applyServerExtraWork(await fetchSharedExtraWork());
          // Phase 3 hand-over (switch off, or the transition upload): queued
          // ops go on top of the MERGED copy too. The pass above only reached
          // the rows the cache held — a row the cache lacks (never cached, or
          // the board cache evicted to make room) would see its op do nothing,
          // and the op is dropped once this upload lands. Re-applying is
          // idempotent; the fresh stamps win the server's newest-row merge.
          // Nothing queued → nothing happens.
          reapplyQueued(store);
          await uploadBody(store);
        }),
      );
      (['records', 'ahjs', 'board', 'extrawork'] as const).forEach((store, i) => {
        const ok = results[i].status === 'fulfilled';
        // A failed mount sync means the PUSH half died too — book a retry on
        // the poll tick so local-only work still reaches the team (2026-12-03).
        // (A delta store has no push half: its queue is retried on the tick.)
        if (!ok && !isDelta(store)) pendingPush.current.add(store);
        // A delta store whose queue flush has already failed stays "not
        // saved" even though its download worked (its answer reported first).
        reportSync(store, ok && !(isDelta(store) && opsFailed.current[store]));
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const currentRef = useRef(current);
  currentRef.current = current;

  // ---- toasts ------------------------------------------------------------

  const toast = useCallback((text: string, action?: Toast['action']) => {
    const id = crypto.randomUUID();
    setToasts((ts) => [...ts, { id, text, action }]);
    setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), 5000);
  }, []);
  toastRef.current = toast;

  /**
   * "You are on the SVT_SOW_Collab channel today" (Aboud 2026-12-09).
   *
   * Derived in the browser from data already here rather than pushed: a new
   * NotifyType would have to be threaded through the notify prefs, itemText,
   * the settings screen and the server mirror, all for one daily reminder.
   * The honest limit is that it fires when the tool is OPENED, not at the
   * hour — a true morning push needs a daily scheduled function, deferred on
   * purpose (_PLAN_rotation.md §7).
   *
   * The "told" date is per USERNAME and device-local, and is written BEFORE
   * the toast so a re-render cannot fire it twice.
   */
  useEffect(() => {
    const me = session?.displayName ?? '';
    if (!me) return;
    const key = `sowpost:rot-told:${session?.username ?? ''}`;
    let lastTold: string | null = null;
    try {
      lastTold = localStorage.getItem(key);
    } catch {
      /* private mode — then it is told once per load, which is the safe way to fail */
    }
    const day = todayIso();
    const text = dutyNotice(boardState.rotation, boardState.rotationOverrides, me, day, lastTold);
    if (!text) return;
    try {
      localStorage.setItem(key, day);
    } catch {
      /* ignore */
    }
    toast(text, { label: 'Open Rotation', fn: () => openRotationRef.current() });
    // Only if they already granted it for the bell — never prompt from here.
    if (popPermission() === 'granted') {
      showPop({ title: 'SOW rotation', body: text, tag: `rot-${day}` }, () => openRotationRef.current());
    }
  }, [boardState.rotation, boardState.rotationOverrides, session, toast]);

  /**
   * Write the Compose record into the draft list immediately (local + queued
   * push). `stamp: false` is for commits of records the user has not actually
   * worked on (the openFromBoard prefill) — a prefill must not write a
   * Designed date to the board.
   */
  // Compose's BASE (review fix 1b, switch on): the version of the open
  // record Compose last committed — or opened, or null for a brand-new draft.
  // A Compose write sends only the fields the user changed since then
  // (lib/deltaSync.diffEdit / composeBaseState), so a field another device
  // changed while the draft was open is never reverted, and an idle Compose
  // re-committing a record that was deleted elsewhere sends nothing (no
  // zombie). Unused with the switch off.
  //
  // Second review, finding 3: kept on disk too (lib/deltaSync.saveComposeBase)
  // while records save in delta mode, so a crash-recovered live draft is
  // restored on the base it was typed on. Decided once at boot (composeBoot).
  const composeBase = useRef<StoredComposeBase | null>(null);
  if (composeBase.current === null) composeBase.current = { id: composeBoot.current.id, rec: composeBoot.base };
  const putComposeBase = useCallback(
    (v: StoredComposeBase) => {
      composeBase.current = v;
      if (isDelta('records')) saveComposeBase(v);
    },
    [isDelta],
  );
  // The boot base on disk too (once), so a crash before the first commit
  // still finds it.
  useEffect(() => {
    if (isDelta('records') && composeBase.current) saveComposeBase(composeBase.current);
  }, [isDelta]);
  const setComposeBase = useCallback(
    (rec: PostRecord, base: PostRecord | null) => putComposeBase({ id: rec.id, rec: base }),
    [putComposeBase],
  );

  /**
   * Delta mode: one Compose write. Memory becomes memory + the ops (never
   * Compose's whole copy), so a teammate's field stays on screen and in the
   * cache too.
   */
  const composeWrite = useCallback(
    (rec: PostRecord) => {
      const mem = recordsRef.current;
      const b = composeBase.current;
      const base = b && b.id === rec.id ? b.rec : (mem.find((r) => r.id === rec.id) ?? null);
      const next = [...mem.filter((r) => r.id !== rec.id), rec];
      const ops = diffEdit('records', mem, composeBaseState(mem, rec.id, base), next);
      // The ops are queued (persisted) before the base moves on: on disk the
      // base never runs ahead of what is saved (finding 3, crash recovery).
      if (ops.length) queue.enqueue(ops);
      putComposeBase({ id: rec.id, rec });
      if (!ops.length) return;
      commitRecords(applyOps('records', mem, ops, { mode: 'local', now: rec.updatedAt }).state);
      reportCache('records', saveRecords(recordsRef.current, { replace: true }));
      scheduleFlush('records');
    },
    [queue, commitRecords, reportCache, scheduleFlush, putComposeBase],
  );

  const commitDraft = useCallback(
    (rec: PostRecord, stamp = true) => {
      if (isDelta('records')) composeWrite(rec);
      else setRecords([...recordsRef.current.filter((r) => r.id !== rec.id), rec]);
      saveCurrentId(rec.id);
      if (!stamp) return;
      // Designed-date auto-stamp: a saved draft linked to a board project fills
      // the project's BLANK date with the local day. Fires on every autosave but
      // stamps at most once (blank-only), and the toast tells the coordinator
      // the board was written on their behalf.
      const beforeStamp = boardRef.current;
      const stamped = designStamp(beforeStamp, rec, todayIso());
      if (stamped) {
        const name = boardRef.current.projects.find((p) => p.id === rec.projectId)?.name ?? 'the linked project';
        // Keep the ref in step immediately: openFromBoard commits twice in one
        // tick, and a stale ref here would rebuild the board WITHOUT this stamp
        // and silently drop it on the second commit.
        stampsRef.current?.note('board', beforeStamp, stamped);
        boardRef.current = stamped;
        // Phase 3: the ref was just advanced, so the diff needs the board as
        // it was before the stamp, explicitly.
        if (isDelta('board')) deltaWrite('board', stamped, beforeStamp);
        else setBoard(stamped);
        toast(`Board: Designed date set to ${isoToUs(todayIso())} for ${name}.`);
      }
    },
    [setRecords, setBoard, toast, isDelta, deltaWrite, composeWrite],
  );

  // Autosave the Compose form (debounced 500 ms). A draft now exists the moment
  // ANY field holds content (Aboud, 2026-09-28) — it used to require a customer
  // name, which meant notes typed before the name existed were never saved.
  useEffect(() => {
    if (!hasContent(current)) return;
    const t = setTimeout(() => commitDraft(current), 500);
    return () => clearTimeout(t);
  }, [current, commitDraft]);

  // Last-resort flush: closing the tab inside the 500 ms autosave window would
  // otherwise drop the most recent keystrokes, so write straight to
  // localStorage synchronously. The next load merges it back to the team store.
  //
  // Page-hide push (2026-12-18): on visibilitychange → hidden and on pagehide,
  // every store with an edit still waiting on its debounce (or a failed push
  // not currently retrying) is pushed NOW instead of when the timer would
  // fire — a phone locked or an app swiped away a moment after an edit used
  // to lose it whenever the cache write had failed too. The Compose flush runs
  // FIRST so the records push carries it. It now also puts the record into
  // memory (recordsRef + state), not only on disk: uploads read memory, and on
  // a full disk the saveRecords() below is refused. Belt and braces: even when
  // only the disk write lands, the next load initialises state from
  // loadRecords() and the mount sync uploads that state, so it still reaches
  // the team.
  useEffect(() => {
    // Writes the open record to disk and, when it is newer than memory, into
    // memory too — marking records dirty, so the leave-flush pushes it.
    const flushCompose = () => {
      const rec = currentRef.current;
      if (!hasContent(rec)) return;
      const next = [...recordsRef.current.filter((r) => r.id !== rec.id), rec];
      const known = recordsRef.current.find((r) => r.id === rec.id);
      if (isDelta('records')) {
        // Phase 3: the same Compose write as the autosave (only the fields
        // changed since Compose's base — no clock comparison); flushPushes
        // below sends it. The cache is an exact copy of memory in this mode.
        composeWrite(rec);
        reportCache('records', saveRecords(recordsRef.current, { replace: true }));
        saveCurrentId(rec.id);
        return;
      }
      if (!known || rec.updatedAt > known.updatedAt) {
        commitRecords(next);
        dirty.current.add('records');
      }
      reportCache('records', saveRecords(next));
      saveCurrentId(rec.id);
    };
    const flushPushes = () => {
      for (const store of SYNC_STORES) {
        // Phase 3: a delta store's unsent ops go now, keepalive (tiny bodies).
        // The whole-store check below still runs: it only acts on a store
        // with a legacy edit or a failed legacy push, which a delta store
        // has not (bar a transition upload still on its debounce).
        if (isDelta(store)) leaveFlushOps(store);
        // A failed push already being retried is left alone — a second copy
        // would only race it.
        const failed = pendingPush.current.has(store) && pushInFlight.current[store] === 0;
        if (!dirty.current.has(store) && !failed) continue;
        clearTimeout(pushTimers.current[store]);
        delete pushTimers.current[store];
        // keepalive only where the body fits the browser's shared 64 KiB
        // budget — see PutOptions in lib/api.ts.
        pushStore(store, { keepalive: true });
      }
      // Team settings (2026-12-18): an admin edit still on its debounce, or a
      // failed push not being retried right now, goes up with the rest.
      if (settingsDirty.current || (settingsPushFailed.current && settingsInFlight.current === 0)) {
        pushSettings({ keepalive: true });
      }
    };
    const onLeave = () => {
      flushCompose();
      flushPushes();
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') onLeave();
      // Back: the next hide sends whatever is still queued again.
      else leaveSent.current.clear();
    };
    // beforeunload only flushes Compose: it can still be cancelled, and
    // pagehide follows it on a real close. The record it merges is dirty, so
    // pagehide pushes it even though it is no longer "newer" by then.
    window.addEventListener('beforeunload', flushCompose);
    window.addEventListener('pagehide', onLeave);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('beforeunload', flushCompose);
      window.removeEventListener('pagehide', onLeave);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [commitRecords, pushStore, pushSettings, reportCache, isDelta, composeWrite, leaveFlushOps]);

  // Another tab of this app wrote to a store. The save* functions merge on
  // write, so the DISK copy holds both tabs' rows; this brings the other tab's
  // rows into THIS tab's memory. MERGED, not assigned (2026-12-18): memory can
  // hold rows the disk refused. And since uploads now read memory (not the
  // merged disk copy, as before 2026-12-18), without these listeners this tab
  // would stop carrying the other tab's board / AHJ / extra-work rows.
  //
  // Each uses the store's own merge — the one the server applies too — so a
  // tombstone (deletedAt, an AHJ's `deleted`, a post's newer updatedAt) wins
  // here exactly as it does on the server; nothing is resurrected that the
  // server would not resurrect. An identical merge commits nothing, so a
  // write that brought nothing new does not re-render.
  //
  // Not marked dirty: the tab that made the edit has its own debounce and
  // leave-flush and uploads it itself. The rows still ride along on this
  // tab's next push of that store, as they did before.
  //
  // Phase 3, switch on: kept exactly as above. The merge goes straight into
  // memory, NOT through the setters, so another tab's write never turns into
  // ops here (that tab queues and sends its own). Whatever it brought is
  // replaced by "server copy + this tab's queue" at the next snapshot — by
  // then the other tab has normally sent it, so it comes back from the server.
  // The queue key itself only refreshes the indicator: each tab sends the ops
  // it holds in memory (lib/opQueue.ts explains the multi-tab limits).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      switch (e.key) {
        case OP_QUEUE_KEY:
          if (delta.current) queue.externalChange();
          return;
        case 'sowpost.records': {
          const merged = mergeRecords(recordsRef.current, loadRecords());
          if (merged.added || merged.updated) commitRecords(merged.records);
          return;
        }
        case 'sowpost.board': {
          const cur = boardRef.current;
          const merged = mergeBoard(cur, loadBoard());
          if (boardSignature(merged) !== boardSignature(cur)) commitBoard(merged);
          return;
        }
        case 'sowpost.ahjs': {
          const cur = ahjsRef.current;
          const merged = mergeAhjs(cur, loadAhjs());
          if (JSON.stringify(merged) !== JSON.stringify(cur)) commitAhjs(merged);
          return;
        }
        case 'sowpost.extrawork': {
          const cur = extraWorkRef.current;
          const merged = mergeExtraWork(cur, loadExtraWork());
          if (JSON.stringify(merged) !== JSON.stringify(cur)) commitExtraWork(merged);
          return;
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [commitRecords, commitBoard, commitAhjs, commitExtraWork, queue]);

  // Phase 3: the network is back → send what waited. Also feeds the
  // indicator's "Offline · N waiting". Not registered with the switch off.
  useEffect(() => {
    if (!delta.current) return;
    const onOnline = () => {
      setOnline(true);
      for (const store of SYNC_STORES) if (queue.pendingCount(store)) flushRef.current(store);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [queue]);

  useEffect(() => {
    health()
      .then((h) => setAiStatus(h.ok && h.hasKey ? 'ok' : 'off'))
      .catch(() => setAiStatus('off'));
  }, []);

  // ---- record lifecycle --------------------------------------------------

  const updateCurrent = useCallback((updater: (r: PostRecord) => PostRecord) => {
    setCurrent((r) => {
      const next = { ...updater(r), updatedAt: new Date().toISOString() };
      // Synchronous, every change, no debounce. This is the copy that survives
      // a power cut; the draft list behind it is still debounced.
      if (hasContent(next)) saveLiveDraft(next);
      return next;
    });
  }, []);

  // Bot-written card address → the open linked draft's Site address
  // (2026-12-20). The rule is lib/botAddress.adoptBotAddress: fill when empty,
  // follow a later bot correction while the field still holds the bot's own
  // value, never replace a typed address unless the bot explicitly asked
  // (`addressOverwriteAt`, taken once). Applied HERE, to the copy on screen,
  // because Compose never takes in remote record changes — a server-side
  // write to the record would be invisible and then overwritten. Re-runs when
  // another draft opens or the row's address/stamp changes (a poll brings the
  // bot's write), never on a keystroke, so clearing the field by hand does
  // not refill it while typing.
  const linkedRow = current.projectId
    ? boardState.projects.find((p) => p.id === current.projectId && !p.deletedAt)
    : undefined;
  const linkedAddress = linkedRow?.address;
  const linkedOverwriteAt = linkedRow?.addressOverwriteAt;
  useEffect(() => {
    const open = currentRef.current;
    if (!open.projectId || open.status !== 'draft' || open.deletedAt) return;
    const row = boardRef.current.projects.find((p) => p.id === open.projectId && !p.deletedAt);
    if (!row || !adoptBotAddress(open, row)) return;
    updateCurrent((r) => adoptBotAddress(r, row) ?? r);
  }, [current.id, current.projectId, linkedAddress, linkedOverwriteAt, updateCurrent]);

  const newPost = useCallback(() => {
    // Force-save before clearing: the 500 ms autosave may not have fired yet,
    // so "New post" must never be able to discard typed work.
    if (hasContent(currentRef.current)) commitDraft(currentRef.current);
    clearLiveDraft();
    const blank = blankRecord(settings.lastAuthor ?? settings.authors[0], settings);
    setComposeBase(blank, null);
    setCurrent(blank);
    saveCurrentId(null);
    setTab('compose');
  }, [settings, commitDraft, setComposeBase]);

  /** Explicit "Save as Draft" — bypasses the debounce and confirms out loud. */
  const saveDraftNow = useCallback(() => {
    const rec = currentRef.current;
    if (!hasContent(rec)) {
      toast('Nothing to save yet — fill in at least one field.');
      return;
    }
    commitDraft(rec);
    toast('Saved to Drafts.');
  }, [commitDraft, toast]);

  /**
   * Freeze a record and move it to History. Works on any draft id, so it can be
   * driven from a Drafts row without opening the draft in Compose first
   * (Aboud, 2026-09-28).
   */
  const markPosted = useCallback(
    (id: string, fromCompose: boolean) => {
      const open = currentRef.current.id === id;
      let rec: PostRecord | undefined;
      /** What the user was looking at when they posted: the frozen text is built from it. */
      let shown: PostRecord | undefined;
      if (isDelta('records')) {
        // Phase 3 (second review, finding 1): the Compose rule holds here too.
        // Compose's copy never takes in remote changes, so it must not become
        // the posted row: its stale fields would be sent back (a teammate's
        // field reverted, a deleted draft brought back).
        const before = recordsRef.current.find((r) => r.id === id);
        if (before?.deletedAt) {
          // Deleted on another device: not posted, nothing sent.
          toast('This draft was deleted on another device.');
          return;
        }
        // 1. The user's own Compose changes, through the Compose rule
        //    (diff base → current). On the phone this is the draft restored
        //    at boot, which the autosave has normally committed already —
        //    then nothing is sent.
        if (open) composeWrite(currentRef.current);
        // 2. The posted row = the LIVE record + the posting fields only.
        rec = recordsRef.current.find((r) => r.id === id && !r.deletedAt);
        // The frozen text is what was on screen: Compose's preview when the
        // Compose button posted, the live row for a Drafts row (web list or
        // phone review screen, both rendered from memory). finalText /
        // finalHtml are posting fields, so neither choice reverts a field.
        shown = fromCompose && open ? currentRef.current : rec;
      } else {
        rec = open ? currentRef.current : recordsRef.current.find((r) => r.id === id && !r.deletedAt);
        shown = rec;
      }
      if (!rec || !shown || rec.status === 'posted') return;
      const now = new Date().toISOString();
      const posted: PostRecord = {
        ...rec,
        status: 'posted',
        finalText: buildPostText(shown, settings, ahjsRef.current),
        finalHtml: buildPostHtml(shown, settings, ahjsRef.current),
        postedAt: now,
        updatedAt: now,
      };
      setRecords([...recordsRef.current.filter((r) => r.id !== posted.id), posted]);
      // Only clear Compose when the record being posted is the one open in it.
      const wasOpen = currentRef.current.id === posted.id;
      if (wasOpen) {
        const blank = blankRecord(rec.author, settings);
        setComposeBase(blank, null);
        setCurrent(blank);
        saveCurrentId(null);
      }
      toast(`Marked as posted${rec.sf.customerName ? ` — ${rec.sf.customerName}` : ''}.`, {
        label: 'Undo',
        fn: () => {
          // From the LIVE record, not the one captured when the toast was
          // raised: a teammate's change made since must survive the Undo.
          const live = recordsRef.current.find((r) => r.id === posted.id) ?? posted;
          const reverted: PostRecord = {
            ...live,
            status: 'draft',
            postedAt: undefined,
            finalText: undefined,
            finalHtml: undefined,
            updatedAt: new Date().toISOString(),
          };
          setRecords([...recordsRef.current.filter((r) => r.id !== posted.id), reverted]);
          if (wasOpen) {
            setComposeBase(reverted, reverted);
            setCurrent(reverted);
            saveCurrentId(reverted.id);
            setTab('compose');
          }
        },
      });
    },
    [settings, setRecords, toast, isDelta, composeWrite, setComposeBase],
  );

  /** A Drafts row (web list, phone review screen): the record as the list shows it. */
  const markPostedById = useCallback((id: string) => markPosted(id, false), [markPosted]);
  /** Compose's own "Mark as posted": the frozen text is Compose's preview. */
  const markAsPosted = useCallback(() => markPosted(currentRef.current.id, true), [markPosted]);

  const openDraft = useCallback(
    (id: string) => {
      // Same rule as newPost: replacing `current` cancels the pending 500 ms
      // autosave, so flush first or the last keystrokes are gone.
      const open = currentRef.current;
      if (hasContent(open)) commitDraft(open);
      // Re-opening the draft already in Compose: use the in-memory copy. The
      // commit above has not reached recordsRef yet, and the stored copy is
      // the stale one we just replaced.
      const rec = open.id === id ? open : recordsRef.current.find((r) => r.id === id);
      if (!rec) return;
      // Compose's base: re-opening the open draft keeps the one the commit
      // above just set; another draft starts from memory's copy.
      if (open.id !== id) setComposeBase(rec, rec);
      setCurrent(rec);
      saveCurrentId(id);
      setTab('compose');
    },
    [commitDraft, setComposeBase],
  );

  const duplicateDraft = useCallback(
    (id: string) => {
      // Duplicating the draft that is open in Compose must copy what is on
      // screen, not the last autosaved version of it.
      const open = currentRef.current;
      if (open.id === id && hasContent(open)) commitDraft(open);
      const rec = open.id === id ? open : recordsRef.current.find((r) => r.id === id);
      if (!rec) return;
      const now = new Date().toISOString();
      const copy: PostRecord = {
        ...rec,
        id: crypto.randomUUID(),
        status: 'draft',
        postedAt: undefined,
        finalText: undefined,
        finalHtml: undefined,
        createdAt: now,
        updatedAt: now,
      };
      setRecords([...recordsRef.current, copy]);
      toast('Draft duplicated.');
    },
    [setRecords, toast, commitDraft],
  );

  // ---- Board → Compose (one-way: the board controls Compose) --------------

  const [boardFocusId, setBoardFocusId] = useState<string | null>(null);
  /** Set by a notification: also open that row's thread or activity log. */
  const [boardFocusTarget, setBoardFocusTarget] = useState<'thread' | 'activity' | null>(null);

  /** The Compose chip's jump back to the board, row highlighted. */
  const openBoardAt = useCallback((projectId: string) => {
    setBoardFocusId(projectId);
    setTab('board');
  }, []);

  /**
   * The Post cell / "Open in Compose": open the project's draft if it has
   * one, go to History if it is posted, otherwise start a prefilled draft
   * already linked to the row.
   */
  const openFromBoard = useCallback(
    (project: BoardProject) => {
      const lp = linkedPosts(recordsRef.current, project.id);
      if (lp.draft) {
        openDraft(lp.draft.id);
        return;
      }
      if (lp.posted) {
        setTab('history');
        toast(`${project.name} is posted — it lives in History.`);
        return;
      }
      // Same flush rule as newPost: never discard what is on screen.
      const open = currentRef.current;
      if (hasContent(open)) commitDraft(open);
      clearLiveDraft();
      const author = session?.displayName ?? settings.lastAuthor ?? settings.authors[0] ?? '';
      const blank = blankRecord(author, settings);
      const prefilled: PostRecord = {
        ...blank,
        projectId: project.id,
        sf: { ...blank.sf, customerName: titleCaseName(project.name) },
      };
      // The bot-written card address (2026-12-20, lib/botAddress) is part of
      // the prefill, so the new draft opens with its Site address filled.
      const rec = adoptBotAddress(prefilled, project) ?? prefilled;
      setComposeBase(rec, null);
      setCurrent(rec);
      // stamp: false — a prefilled record is not design work; stamping here
      // would write today's Designed date on a mere "Open in Compose" click.
      // The first REAL autosave (the user typed something) stamps as usual.
      commitDraft(rec, false);
      setTab('compose');
    },
    [openDraft, commitDraft, settings, session, toast, setComposeBase],
  );

  // Delete = tombstone (deletedAt) so the deletion syncs to every browser
  // instead of the record resurrecting on the next merge.
  const deleteRecord = useCallback(
    (id: string) => {
      const rec = recordsRef.current.find((r) => r.id === id);
      if (!rec) return;
      const now = new Date().toISOString();
      setRecords(
        recordsRef.current.map((r) => (r.id === id ? { ...r, deletedAt: now, updatedAt: now } : r)),
      );
      toast('Deleted.', {
        label: 'Undo',
        fn: () => {
          const undoAt = new Date().toISOString();
          setRecords(
            recordsRef.current.map((r) =>
              r.id === id ? { ...r, deletedAt: undefined, updatedAt: undoAt } : r,
            ),
          );
        },
      });
    },
    [setRecords, toast],
  );

  // The current record appears here once it has a customer name (autosave adds it).
  // Tombstoned (deleted) records are hidden everywhere.
  const allDrafts = useMemo(
    () =>
      records
        .filter((r) => r.status === 'draft' && !r.deletedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [records],
  );

  const history = useMemo(
    () =>
      records
        .filter((r) => r.status === 'posted' && !r.deletedAt)
        .sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? '')),
    [records],
  );

  // ONE sync indicator for both shells (lib/syncIndicator.ts, 2026-12-18):
  // the server round trip and the offline-cache health combined. The phone
  // gets the same two values (MobileApp builds its account button from them).
  //
  // Phase 3: a queue the browser refused to store counts as a refused cache
  // write ("No offline copy"); with the switch on, the queue's own states
  // (Saving…, Offline · N waiting) come from the same file. With it off,
  // `syncQueue` is undefined and the view is the pre-Phase-3 one.
  const cacheShown = cacheOk && queueInfo.stored;
  // After an automatic fallback the view is the legacy one plus a mode line
  // saying the whole-store save is in use (review fix 6).
  const syncQueue: SyncQueueInfo | undefined = deltaLiveShown
    ? {
        deltaOn: true,
        pending: queueInfo.pending,
        // A store waiting for its re-pull (a refused / out-of-step answer)
        // counts as still saving: never "Synced" over an unsaved change.
        inFlight: opsInFlightShown + resyncShown,
        online,
        stored: queueInfo.stored,
        mode: describeDeltaSwitch(true),
      }
    : delta.current
      ? {
          deltaOn: false,
          fellBack: true,
          pending: queueInfo.pending,
          inFlight: opsInFlightShown,
          online,
          stored: queueInfo.stored,
          mode: describeDeltaSwitch(true, true),
        }
      : undefined;
  const indicator = syncIndicator(syncStatus, cacheShown);
  const indicatorView = syncIndicatorView(indicator, cacheShown, syncQueue);

  // iPhone shell (≤480px, design handoff 2026-10-06). Same state and sync as
  // the desktop tree — only the skin changes. Gateless test renders (no
  // session) always use the desktop tree.
  // Cold start on the phone (Phase 2 review S1): a store that is empty and
  // whose first sync has not answered yet is LOADING, not empty — the web's
  // Insights rule (`syncStatus === 'checking'` + empty board), per store.
  // Offline, nothing is coming: show the empty state, not a skeleton forever.
  const phoneBoardLoading = online && !firstSynced.board && boardState.projects.length === 0;
  const phoneReqsLoading = online && !firstSynced.ahjs && ahjs.length === 0;

  if (isMobile && session) {
    return (
      <TeamSettingsSyncContext.Provider value={teamSettingsSync}>
        <MobileApp
          session={session}
          onLogout={onLogout ?? (() => {})}
          board={boardState}
          setBoard={setBoard}
          records={records}
          setRecords={setRecords}
          drafts={allDrafts}
          settings={settings}
          setSettings={setSettings}
          ahjs={ahjs}
          setAhjs={setAhjs}
          extraWork={extraWork}
          setExtraWork={setExtraWork}
          roster={accountRoster}
          markPostedById={markPostedById}
          duplicateDraft={duplicateDraft}
          deleteRecord={deleteRecord}
          sync={indicator}
          cacheOk={cacheShown}
          syncQueue={syncQueue}
          openRotationSignal={rotationPhoneSignal}
          boardLoading={phoneBoardLoading}
          reqsLoading={phoneReqsLoading}
          toast={toast}
        />
        <Toasts toasts={toasts} />
        {session && <NotificationReminder key={session.username} user={session.username} />}
        {gateLayer}
      </TeamSettingsSyncContext.Provider>
    );
  }

  return (
    <TeamSettingsSyncContext.Provider value={teamSettingsSync}>
      <header className="topbar">
        <img src="/dyn-logo.png" alt="Dynamic EcoHome" />
        <span className="title">SOW Operational Tool</span>
        <nav>
          {(
            [
              ['board', 'Board'],
              ['compose', 'Compose'],
              ['ahj', 'Requirements'],
              ['sownotes', 'SOW Notes'],
              // Everyone signed in, SVT included: the channel this rota covers
              // exists to connect the two teams (_PLAN_rotation.md §5).
              ['rotation', 'Rotation'],
              // SOW-team only (Aboud 2026-12-07/08 — lib/teamPerms.canSeeExtraWork):
              // SVT/designer/lead don't see it, even as admin.
              ...(canSeeExtraWork(session) ? [['extrawork', 'Extra Work'] as [MainTab, string]] : []),
              // Admin is visible to admins (and to the gateless test render).
              ...(!session || session.role === 'admin' ? [['admin', 'Admin'] as [MainTab, string]] : []),
            ] as [MainTab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              className={MAIN_OF[tab] === key ? 'active' : ''}
              onClick={() => setTab(MAIN_HOME[key])}
            >
              {label}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        {/* One pill, a dot per service (spec/11 — Option A). The full wording
            stays on each item's title, which is also what the tests read. */}
        <span className="status-pill">
          {/* The label itself has to change, not just the dot. On 2026-10-17
              the board rejected every PUT for 37 hours and this pill still
              read "Synced" with only the dot greyed out, so nobody noticed
              their work was never leaving the browser. Wording and tone come
              from lib/syncIndicator.ts — shared with the phone header — and
              include "No offline copy" (tone `warn`) when the browser refused
              the cache write (audit 4.1, 2026-12-18). */}
          <span className={`status-item ${indicatorView.tone}`} title={indicatorView.detail}>
            <span className="status-dot" />
            {indicatorView.label}
          </span>
          <span
            className={`status-item ${aiStatus === 'ok' ? 'ok' : 'off'}`}
            title={aiStatus === 'checking' ? 'AI…' : aiStatus === 'ok' ? 'AI available' : 'AI offline'}
          >
            <span className="status-dot" />
            AI
          </span>
        </span>
        {/* Aboud 2026-10-17 #10 — see lib/notifications.ts for the decision. */}
        {session && (
          <NotificationBell
            user={session.username}
            projects={boardState.projects}
            onOpen={(projectId, target) => {
              setBoardFocusTarget(target);
              setBoardFocusId(projectId);
              setTab('board');
            }}
          />
        )}
        {session ? (
          // Signed in: identity comes from the login — nobody picks a name.
          <>
            <span className="author-pill author-fixed" title="Posting as">
              {session.displayName}
            </span>
            <button className="btn small secondary logout-btn" onClick={onLogout}>
              Log out
            </button>
          </>
        ) : (
          <select
            className="author-pill"
            title="Posting as"
            aria-label="Posting as"
            value={current.author}
            onChange={(e) => updateCurrent((r) => ({ ...r, author: e.target.value }))}
          >
            {/* An author who has been removed from the roster would otherwise
                make this render blank, which reads as "the control is missing". */}
            {(settings.authors.includes(current.author)
              ? settings.authors
              : [current.author, ...settings.authors].filter(Boolean)
            ).map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        )}
      </header>

      {/* Requirements: one sub-tab per kind. Each is the SAME board UI over a
          different slice of the `ahjs` store — see _PLAN_requirements_split.md. */}
      {MAIN_OF[tab] === 'ahj' && (
        <nav className="subnav">
          {(
            [
              ['ahj', 'AHJ'],
              ['utility', 'Utility'],
              ['funding', 'Solrite / Funding'],
            ] as [Tab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              className={tab === key ? 'active' : ''}
              onClick={() => {
                setTab(key);
                setAhjSelectedId(null); // ids are per-kind; keeping one would select nothing
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}

      {/* Sub strip for the active main tab. */}
      {MAIN_OF[tab] === 'compose' && (
        <nav className="subnav">
          {(
            [
              ['compose', 'New Post', 0],
              ['drafts', 'Drafts', allDrafts.length],
              ['history', 'History', history.length],
            ] as [Tab, string, number][]
          ).map(([key, label, count]) => (
            <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
              {label}
              {count > 0 && <span className="tab-badge">{count}</span>}
            </button>
          ))}
        </nav>
      )}
      {MAIN_OF[tab] === 'admin' && (
        <nav className="subnav">
          {(
            [
              ['settings', 'Settings'],
              ['users', 'Users'],
              ['progress', 'Daily Progress'],
              ['insights', 'Insights'],
              ...((!session || session.role === 'admin' ? [['details', 'Detail Library']] : []) as [Tab, string][]),
            ] as [Tab, string][]
          ).map(([key, label]) => (
            <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </nav>
      )}

      {/* The board gets a wider cap than the form tabs — see .page-wide. So
          does Insights: it is a 6-across KPI grid and side-by-side cards, not
          a reading column. */}
      <main
        className={tab === 'board' || tab === 'insights' ? 'page page-wide' : 'page'}
        // Compose's fields are App state (`current`), written to the live
        // draft on every keystroke and autosaved — they do not hold the
        // layout latch (lib/layoutLatch). Its local-state boxes (post
        // editor, message polisher) opt back in with data-autosaved="false".
        data-autosaved={tab === 'compose' ? '' : undefined}
      >
        {tab === 'board' && (
          <BoardTab
            board={boardState}
            setBoard={setBoard}
            me={session?.displayName ?? settings.lastAuthor ?? settings.authors[0] ?? ''}
            meUsername={session?.username ?? ''}
            isAdmin={!session || session.role === 'admin'}
            // Absent = 'sow' (lib/teamPerms.teamOf) — the no-migration
            // default, and what a session stored before 2026-12-07 carries.
            team={session?.team}
            authors={accountRoster}
            members={teamMembers}
            toast={toast}
            records={records}
            onOpenCompose={openFromBoard}
            focusId={boardFocusId}
            focusTarget={boardFocusTarget}
            onFocusHandled={() => {
              setBoardFocusId(null);
              setBoardFocusTarget(null);
            }}
          />
        )}
        {tab === 'compose' && (
          <ComposeTab
            record={current}
            settings={settings}
            setSettings={setSettings}
            update={updateCurrent}
            onMarkPosted={markAsPosted}
            onNewPost={newPost}
            onSaveDraft={saveDraftNow}
            toast={toast}
            aiAvailable={aiStatus === 'ok'}
            ahjs={ahjs}
            onOpenAhjBoard={(id) => {
              setAhjSelectedId(id);
              setTab('ahj');
            }}
            boardProjects={boardState.projects}
            boardLabels={boardState.labels}
            onOpenBoard={openBoardAt}
            boardUpdates={boardState.updates ?? []}
          />
        )}
        {/* SOW Notes is ONE panel, not a set of boards (Aboud 2026-10-08) —
            it gets its own component rather than the per-board AhjTab. */}
        {tab === 'sownotes' && (
          <SowNotesTab
            ahjs={ahjs}
            setAhjs={setAhjs}
            settings={settings}
            setSettings={setSettings}
            toast={toast}
            lockedAuthor={session?.displayName}
          />
        )}
        {tab === 'rotation' && (
          <RotationTab
            board={boardState}
            setBoard={setBoard}
            session={session}
            roster={accountRoster}
            toast={toast}
          />
        )}
        {(['ahj', 'utility', 'funding'] as const).includes(tab as 'ahj' | 'utility' | 'funding') && (
          <AhjTab
            // Keyed so switching kind remounts with clean local state rather
            // than carrying the previous kind's search/composer across.
            key={tab}
            ahjs={boardsOfKind(ahjs, TAB_KIND[tab as keyof typeof TAB_KIND])}
            // The other kinds come from LIVE memory, not this render: a toast's
            // Undo calls this seconds later (review fix 2026-12-18).
            setAhjs={(next) => setAhjs(replaceKind(ahjsRef.current, TAB_KIND[tab as keyof typeof TAB_KIND], next))}
            // Bulk import writes across every kind from one sheet, so it needs
            // the whole list — replaceKind would drop the other kinds' rows.
            allAhjs={ahjs}
            setAllAhjs={setAhjs}
            // Jurisdiction and utility live on a RECORD, so the match report
            // can only be answered from the drafts, not from the board.
            records={records}
            selectedId={ahjSelectedId}
            onSelect={setAhjSelectedId}
            settings={settings}
            setSettings={setSettings}
            toast={toast}
            lockedAuthor={session?.displayName}
            heading={KIND_LABELS[TAB_KIND[tab as keyof typeof TAB_KIND]].heading}
            itemNoun={KIND_LABELS[TAB_KIND[tab as keyof typeof TAB_KIND]].itemNoun}
            itemPlural={KIND_LABELS[TAB_KIND[tab as keyof typeof TAB_KIND]].itemPlural}
            subtitle={KIND_LABELS[TAB_KIND[tab as keyof typeof TAB_KIND]].subtitle}
          />
        )}
        {/* SOW-team only (lib/teamPerms.canSeeExtraWork) — guarded again here,
            same as Insights below, so the panel cannot render for an
            svt/designer/lead session even if something else ever sets the
            tab. */}
        {tab === 'extrawork' && canSeeExtraWork(session) && (
          <ExtraWorkTab
            state={extraWork}
            setState={setExtraWork}
            me={session?.displayName ?? settings.lastAuthor ?? settings.authors[0] ?? ''}
            myUsername={session?.username ?? ''}
            isAdmin={!session || session.role === 'admin'}
            roster={accountRoster}
            toast={toast}
          />
        )}
        {tab === 'drafts' && (
          <DraftsTab
            onNewPost={newPost}
            drafts={allDrafts}
            onOpen={openDraft}
            onDuplicate={duplicateDraft}
            onDelete={deleteRecord}
            onMarkDone={markPostedById}
          />
        )}
        {tab === 'history' && (
          <HistoryTab
            history={history}
            settings={settings}
            records={records}
            setRecords={setRecords}
            setSettings={setSettings}
            ahjs={ahjs}
            setAhjs={setAhjs}
            toast={toast}
          />
        )}
        {tab === 'users' &&
          (session ? (
            <UsersTab session={session} toast={(t) => toast(t)} />
          ) : (
            <div className="card">Sign in to manage users.</div>
          ))}
        {tab === 'progress' && (
          <DailyProgressTab board={boardState} records={records} toast={toast} />
        )}
        {/* Insights derives everything from the board already in memory — no
            fetch, no poll of its own. Guarded on the same admin test as the
            Admin strip itself, so the view cannot render for a member even if
            something else ever sets the tab. */}
        {tab === 'insights' && (!session || session.role === 'admin') && (
          <InsightsTab
            board={boardState}
            roster={accountRoster}
            loading={syncStatus === 'checking' && boardState.projects.length === 0}
          />
        )}
        {/* Detail Library: admin only, guarded exactly like Insights (the server
            refuses members too). Lazy: it carries the layout model. */}
        {tab === 'details' && (!session || session.role === 'admin') && (
          <Suspense fallback={<DetailLibraryFallback />}>
            <DetailLibraryTab />
          </Suspense>
        )}
        {tab === 'settings' && (
          <SettingsTab
            settings={settings}
            setSettings={setSettings}
            records={records}
            setRecords={setRecords}
            ahjs={ahjs}
            setAhjs={setAhjs}
            toast={toast}
          />
        )}
        {tab === 'settings' && session && (
          <section className="card">
            <h2>Notifications</h2>
            <NotificationSettings user={session.username} projects={boardState.projects.filter((p) => !p.deletedAt)} />
            {session.role === 'admin' && <NotificationSettings user={session.username} scope="defaults" />}
            {session.role === 'admin' && <BotsSettings user={session.username} />}
          </section>
        )}
      </main>

      <Toasts toasts={toasts} />
      {session && <NotificationReminder key={session.username} user={session.username} />}
      {gateLayer}
    </TeamSettingsSyncContext.Provider>
  );
}
