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
  health,
  pollSync,
  type PutOptions,
  type SyncStore,
  putSharedAhjs,
  putSharedBoard,
  putSharedExtraWork,
  putSharedRecords,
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
} from './lib/storage';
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

  // The signed-in identity IS the author (Phase 9). Pinning lastAuthor keeps
  // every author consumer (blankRecord, AhjTab's "posting as") on the session
  // name without threading the session through them all.
  useEffect(() => {
    if (!session) return;
    setSettingsState((s) => {
      if (s.lastAuthor === session.displayName && s.authors.includes(session.displayName)) return s;
      const next = {
        ...s,
        lastAuthor: session.displayName,
        authors: s.authors.includes(session.displayName) ? s.authors : [...s.authors, session.displayName],
      };
      saveSettings(next);
      return next;
    });
  }, [session]);

  // ---- persistence -------------------------------------------------------

  const setSettings = useCallback((s: Settings) => {
    setSettingsState(s);
    saveSettings(s);
  }, []);

  // Per-store sync health; the pill is green only when ALL stores are ok.
  const storeSync = useRef<Record<SyncStore, boolean>>({
    records: false,
    ahjs: false,
    board: false,
    extrawork: false,
  });
  const reportSync = useCallback((store: SyncStore, ok: boolean) => {
    storeSync.current[store] = ok;
    const s = storeSync.current;
    setSyncStatus(s.records && s.ahjs && s.board && s.extrawork ? 'synced' : 'local');
  }, []);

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
  useEffect(() => {
    let pullStartedAt = 0;
    let pullToken = 0;
    const pull = () => {
      if (document.visibilityState !== 'visible') return;
      if (pullStartedAt && Date.now() - pullStartedAt < POLL_GUARD_MS) return;
      pullStartedAt = Date.now();
      const mine = ++pullToken;
      pollSync()
        .then((changed) => {
          if (changed.records) applyServerRecords(changed.records);
          if (changed.ahjs) applyServerAhjs(changed.ahjs);
          if (changed.board) applyServerBoard(changed.board);
          if (changed.extrawork) applyServerExtraWork(changed.extrawork);
          for (const store of ['records', 'ahjs', 'board', 'extrawork'] as const) {
            if (pendingPush.current.has(store)) pushStore(store);
            else reportSync(store, true);
          }
        })
        .catch(() => {
          // The poll itself failed — nothing round-tripped, say so for all four.
          for (const store of ['records', 'ahjs', 'board', 'extrawork'] as const) reportSync(store, false);
        })
        .finally(() => {
          if (mine === pullToken) pullStartedAt = 0;
        });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') pull();
    };
    const interval = setInterval(pull, 10000);
    window.addEventListener('focus', pull);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', pull);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [applyServerRecords, applyServerAhjs, applyServerBoard, applyServerExtraWork, pushStore, reportSync]);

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
  }, [commitRecords, pushStore, reportCache]);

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
      <>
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
      </>
    );
  }

  return (
    <>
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
    </>
  );
}
