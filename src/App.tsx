import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  pollSync,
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
import { isoToUs, todayIso } from './lib/dates';
import { permission as popPermission, showPop } from './lib/desktopNotify';
import { dutyNotice } from './lib/rotation';
import { designStamp } from './lib/designStamp';
import { mergeExtraWork } from './lib/extraWork';
import type { ExtraWorkEntry, ExtraWorkState } from './extrawork/types';
import MobileApp from './mobile/MobileApp';
import { useIsMobile } from './mobile/useIsMobile';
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
import { syncIndicator, syncIndicatorView } from './lib/syncIndicator';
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
  | 'insights';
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
  const isMobile = useIsMobile();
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
          saveCachedUsers(users);
          setUsersStamp((n) => n + 1);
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

  const [current, setCurrent] = useState<PostRecord>(() => {
    const stored = loadRecords();
    const id = loadCurrentId();
    const found = id ? stored.find((r) => r.id === id && r.status === 'draft') : undefined;
    // Crash recovery: the live key is written on every keystroke, the draft
    // list on a 500 ms debounce. After a power cut the live copy is the newer
    // of the two, and it is the one with the work in it.
    const live = loadLiveDraft();
    if (live && live.status === 'draft' && !live.deletedAt) {
      const onDisk = stored.find((r) => r.id === live.id);
      if (!onDisk || live.updatedAt > onDisk.updatedAt) return live;
    }
    return found ?? blankRecord(session?.displayName ?? loadSettings().lastAuthor ?? 'Aboud Yousef', loadSettings());
  });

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
  const reportSync = useCallback(
    (store: SyncStore, ok: boolean) => {
      storeSync.current[store] = ok;
      pillDecided.current = true;
      recomputePill();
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
  const commitRecords = useCallback((next: PostRecord[]) => {
    recordsRef.current = next;
    setRecordsState(next);
  }, []);
  const commitAhjs = useCallback((next: Ahj[]) => {
    ahjsRef.current = next;
    setAhjsState(next);
  }, []);
  const commitBoard = useCallback((next: BoardState) => {
    boardRef.current = next;
    setBoardState(next);
  }, []);
  const commitExtraWork = useCallback((next: ExtraWorkState) => {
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
      const { records: merged } = mergeRecords(recordsRef.current, server);
      commitRecords(merged);
      reportCache('records', saveRecords(merged));
    },
    [commitRecords, reportCache],
  );
  const applyServerAhjs = useCallback(
    (server: Ahj[]) => {
      if (!mounted.current) return;
      const merged = mergeAhjs(ahjsRef.current, server);
      commitAhjs(merged);
      reportCache('ahjs', saveAhjs(merged));
    },
    [commitAhjs, reportCache],
  );

  // The Project Board syncs the same way: localStorage cache + debounced push;
  // the server merges and returns the authoritative state.
  const applyServerBoard = useCallback(
    (server: Partial<BoardState>) => {
      if (!mounted.current) return;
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
    [commitBoard, reportCache],
  );
  // Extra Work syncs the same way: localStorage cache + debounced push.
  const applyServerExtraWork = useCallback(
    (server: ExtraWorkEntry[]) => {
      if (!mounted.current) return;
      const merged = mergeExtraWork(extraWorkRef.current, { entries: server });
      commitExtraWork(merged);
      reportCache('extrawork', saveExtraWork(merged));
    },
    [commitExtraWork, reportCache],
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
      switch (store) {
        case 'records':
          return putSharedRecords(recordsRef.current, opts).then(applyServerRecords);
        case 'ahjs':
          return putSharedAhjs(ahjsRef.current, opts).then(applyServerAhjs);
        case 'board':
          return putSharedBoard(trimCachedActivity(boardRef.current), opts).then(applyServerBoard);
        case 'extrawork':
          return putSharedExtraWork(extraWorkRef.current.entries, opts).then(applyServerExtraWork);
      }
    },
    [applyServerRecords, applyServerAhjs, applyServerBoard, applyServerExtraWork],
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
        if (seq !== pushSeq.current[store]) return; // superseded — the newer push reports
        if (ok) pendingPush.current.delete(store);
        else pendingPush.current.add(store);
        reportSync(store, ok);
      };
      uploadBody(store, opts).then(
        () => settle(true),
        () => settle(false),
      );
    },
    [uploadBody, reportSync],
  );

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
      commitRecords(r);
      reportCache('records', saveRecords(r));
      dirty.current.add('records');
      schedulePush('records');
    },
    [commitRecords, reportCache, schedulePush],
  );

  const setExtraWork = useCallback(
    (s: ExtraWorkState) => {
      commitExtraWork(s);
      reportCache('extrawork', saveExtraWork(s));
      dirty.current.add('extrawork');
      schedulePush('extrawork');
    },
    [commitExtraWork, reportCache, schedulePush],
  );

  const setBoard = useCallback(
    (b: BoardState) => {
      commitBoard(b);
      reportCache('board', saveBoard(b));
      dirty.current.add('board');
      schedulePush('board');
    },
    [commitBoard, reportCache, schedulePush],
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
      const p = pollSync()
        .then((changed) => {
          if (changed.records) applyServerRecords(changed.records);
          if (changed.ahjs) applyServerAhjs(changed.ahjs);
          if (changed.board) applyServerBoard(changed.board);
          if (changed.extrawork) applyServerExtraWork(changed.extrawork);
          if (changed.settings !== undefined) applyServerSettings(changed.settings);
          for (const store of ['records', 'ahjs', 'board', 'extrawork'] as const) {
            if (pendingPush.current.has(store)) pushStore(store);
            else reportSync(store, true);
          }
          // A failed settings push is retried on the tick like the stores.
          if (settingsPushFailed.current && settingsInFlight.current === 0) pushSettings();
          return true;
        })
        .catch(() => {
          // The poll itself failed — nothing round-tripped, say so for all four.
          for (const store of ['records', 'ahjs', 'board', 'extrawork'] as const) reportSync(store, false);
          return false;
        })
        .finally(() => {
          if (mine === pullToken) {
            pullStartedAt = 0;
            inFlight = null;
          }
        });
      inFlight = p;
      return p;
    };
    pullRef.current = pull;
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
      commitAhjs(a);
      reportCache('ahjs', saveAhjs(a));
      dirty.current.add('ahjs');
      schedulePush('ahjs');
    },
    [commitAhjs, reportCache, schedulePush],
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
    (async () => {
      const results = await Promise.allSettled(
        (['records', 'ahjs', 'board', 'extrawork'] as const).map(async (store) => {
          if (store === 'records') applyServerRecords(await fetchSharedRecords());
          else if (store === 'ahjs') applyServerAhjs(await fetchSharedAhjs());
          else if (store === 'board') applyServerBoard(await fetchSharedBoard());
          else applyServerExtraWork(await fetchSharedExtraWork());
          await uploadBody(store);
        }),
      );
      (['records', 'ahjs', 'board', 'extrawork'] as const).forEach((store, i) => {
        const ok = results[i].status === 'fulfilled';
        // A failed mount sync means the PUSH half died too — book a retry on
        // the poll tick so local-only work still reaches the team (2026-12-03).
        if (!ok) pendingPush.current.add(store);
        reportSync(store, ok);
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
  const commitDraft = useCallback(
    (rec: PostRecord, stamp = true) => {
      setRecords([...recordsRef.current.filter((r) => r.id !== rec.id), rec]);
      saveCurrentId(rec.id);
      if (!stamp) return;
      // Designed-date auto-stamp: a saved draft linked to a board project fills
      // the project's BLANK date with the local day. Fires on every autosave but
      // stamps at most once (blank-only), and the toast tells the coordinator
      // the board was written on their behalf.
      const stamped = designStamp(boardRef.current, rec, todayIso());
      if (stamped) {
        const name = boardRef.current.projects.find((p) => p.id === rec.projectId)?.name ?? 'the linked project';
        // Keep the ref in step immediately: openFromBoard commits twice in one
        // tick, and a stale ref here would rebuild the board WITHOUT this stamp
        // and silently drop it on the second commit.
        boardRef.current = stamped;
        setBoard(stamped);
        toast(`Board: Designed date set to ${isoToUs(todayIso())} for ${name}.`);
      }
    },
    [setRecords, setBoard, toast],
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
      if (!known || rec.updatedAt > known.updatedAt) {
        commitRecords(next);
        dirty.current.add('records');
      }
      reportCache('records', saveRecords(next));
      saveCurrentId(rec.id);
    };
    const flushPushes = () => {
      for (const store of SYNC_STORES) {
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
  }, [commitRecords, pushStore, pushSettings, reportCache]);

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
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      switch (e.key) {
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
  }, [commitRecords, commitBoard, commitAhjs, commitExtraWork]);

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

  const newPost = useCallback(() => {
    // Force-save before clearing: the 500 ms autosave may not have fired yet,
    // so "New post" must never be able to discard typed work.
    if (hasContent(currentRef.current)) commitDraft(currentRef.current);
    clearLiveDraft();
    setCurrent(blankRecord(settings.lastAuthor ?? settings.authors[0], settings));
    saveCurrentId(null);
    setTab('compose');
  }, [settings, commitDraft]);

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
  const markPostedById = useCallback(
    (id: string) => {
      const rec =
        currentRef.current.id === id
          ? currentRef.current
          : recordsRef.current.find((r) => r.id === id && !r.deletedAt);
      if (!rec || rec.status === 'posted') return;
      const now = new Date().toISOString();
      const posted: PostRecord = {
        ...rec,
        status: 'posted',
        finalText: buildPostText(rec, settings, ahjsRef.current),
        finalHtml: buildPostHtml(rec, settings, ahjsRef.current),
        postedAt: now,
        updatedAt: now,
      };
      setRecords([...recordsRef.current.filter((r) => r.id !== posted.id), posted]);
      // Only clear Compose when the record being posted is the one open in it.
      const wasOpen = currentRef.current.id === posted.id;
      if (wasOpen) {
        setCurrent(blankRecord(rec.author, settings));
        saveCurrentId(null);
      }
      toast(`Marked as posted${rec.sf.customerName ? ` — ${rec.sf.customerName}` : ''}.`, {
        label: 'Undo',
        fn: () => {
          const reverted: PostRecord = {
            ...posted,
            status: 'draft',
            postedAt: undefined,
            finalText: undefined,
            finalHtml: undefined,
            updatedAt: new Date().toISOString(),
          };
          setRecords([...recordsRef.current.filter((r) => r.id !== posted.id), reverted]);
          if (wasOpen) {
            setCurrent(reverted);
            saveCurrentId(reverted.id);
            setTab('compose');
          }
        },
      });
    },
    [settings, setRecords, toast],
  );

  const markAsPosted = useCallback(() => markPostedById(currentRef.current.id), [markPostedById]);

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
      setCurrent(rec);
      saveCurrentId(id);
      setTab('compose');
    },
    [commitDraft],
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
      const rec: PostRecord = {
        ...blank,
        projectId: project.id,
        sf: { ...blank.sf, customerName: titleCaseName(project.name) },
      };
      setCurrent(rec);
      // stamp: false — a prefilled record is not design work; stamping here
      // would write today's Designed date on a mere "Open in Compose" click.
      // The first REAL autosave (the user typed something) stamps as usual.
      commitDraft(rec, false);
      setTab('compose');
    },
    [openDraft, commitDraft, settings, session, toast],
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
  const indicator = syncIndicator(syncStatus, cacheOk);
  const indicatorView = syncIndicatorView(indicator, cacheOk);

  // iPhone shell (≤480px, design handoff 2026-10-06). Same state and sync as
  // the desktop tree — only the skin changes. Gateless test renders (no
  // session) always use the desktop tree.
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
          cacheOk={cacheOk}
          openRotationSignal={rotationPhoneSignal}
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
      <main className={tab === 'board' || tab === 'insights' ? 'page page-wide' : 'page'}>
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
            setAhjs={(next) => setAhjs(replaceKind(ahjs, TAB_KIND[tab as keyof typeof TAB_KIND], next))}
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
