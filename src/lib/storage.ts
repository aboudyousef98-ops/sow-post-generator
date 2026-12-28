// localStorage persistence — spec/02-data-model.md. Keys: sowpost.records,
// sowpost.settings, sowpost.currentId, sowpost.ahjs (+ the team-settings sync
// keys sowpost.settings.pending / .presync / .synced, 2026-12-18). No
// credentials are ever stored.

import { STARTER_WOLIS } from './implementationPlan';
import type { BoardState } from '../board/types';
import type { ExtraWorkState } from '../extrawork/types';
import type { Ahj, ExportFile, InstallNotes, PostRecord, Settings, SvtNotes } from '../types';
import { emptyBoard, mergeBoard } from './board';
import { emptyExtraWork, mergeExtraWork } from './extraWork';
import { emptyInstallNotes } from './installNotes';
import { renameLegacyNames } from './renames';

const KEY_RECORDS = 'sowpost.records';
const KEY_SETTINGS = 'sowpost.settings';
const KEY_CURRENT = 'sowpost.currentId';
const KEY_AHJS = 'sowpost.ahjs';
/** The Compose record as it is this instant — see saveLiveDraft(). */
const KEY_LIVE = 'sowpost.live';

export function defaultSettings(): Settings {
  return {
    authors: ['Aboud Yousef', 'Omar Rajab', 'Mohammad Refai'],
    fixedTags: ['Tarek Abu Hseini', 'Mohammed Azizi'],
    regionLead: { HOU: 'Diego Banegas', DFW: 'Wesley Bomfim', OTHER: null },
    designers: [
      'Abdel Rahman Al Khalaileh',
      'Ahmad AlSarayreh',
      'Hamzah Musamih',
      'Khaled Mattar',
      'Rashed Kteshat',
      'Ihab Huwaidi',
      'Khader Alnajjar',
      'Khaled Kurik',
      'Abdallah Aljamal',
      'Ahmad Awad',
    ],
    // CLR agents + project managers (SF "Fulfillment Coordinator") — meeting
    // 2026-10-04, names from Aboud's Salesforce screenshots.
    clrAgents: ['Adam Hallett', 'Blake Armstrong', 'Alexandria Mullen', 'Tre Goodloe', 'Austen Hallett'],
    projectManagers: ['Mirna Jamalieh', 'Joud Samardali', 'Ghawi Mahmoud', 'Yasmeen Momani', "Mua'ath Ali"],
    // Starter list for the Texas metros the team works in — Aboud should
    // correct it in Admin › Settings › Utilities; it is a plain roster.
    utilities: ['CenterPoint Energy', 'Oncor', 'TNMP', 'AEP Texas'],
    // WOLIS catalog seed (Aboud 2026-12-29) — hours/difficulty are
    // placeholders until Issam's grading; admins edit in Settings.
    wolis: STARTER_WOLIS,
    defaults: { siteSurvey: 'All good.', design: 'All good.', homeowner: 'No feedback.' },
    chips: {
      // Installation Notes — spec/10 §7. The 1-story / 2-story / two-walls
      // chips are gone: those are dropdowns now.
      'install.other': ['Back-to-back installation.', 'Attic run.'],
      'install.specialCases': [
        'Window to be closed off.',
        'Small junction boxes to be relocated.',
        'Existing equipment to be moved.',
      ],
      // Battery installation analysis (Aboud 2026-11-03). Lowercase fragments,
      // not sentences: these boxes are joined INTO a sentence — "Battery base
      // extra work: cut the ground …" / "… on the existing ground — inside the
      // garage on concrete ground." A capitalised chip would read mid-sentence.
      'install.batteryBaseWork': [
        'cut the ground to fit the concrete pad',
        'clean the ground',
        'level the ground',
      ],
      'install.batteryGround': ['inside the garage on concrete ground', 'concrete ground'],
      siteSurvey: [
        'Some of the uploaded photos in Salesforce appear to belong to another project.',
        'Please take sufficient measurements of all walls.',
        'Please provide the wall height.',
        'Please add a wide-angle photo of each wall.',
      ],
      design: [
        'The conduit material for the service path should be 2" PVC instead of 2" EMT.',
        'The solar tag, currently listed as #3 AWG Cu THWN in 1-1/4" EMT conduit, should instead read 1-1/4" PVC conduit.',
        'Please specify the conduit size for the solar portion of the installation.',
        'The AC disconnect rating must be 200A.',
        'This project is in {jurisdiction}; please confirm the AC disconnect brand required by the AHJ (Square D vs Eaton).',
        'We suggest using Cu instead of AL for this run, as it is short and requires several bends.',
        'The elevation drawing shows an expansion unit; this is not reflected in the one-line diagram.',
        'The wiring between the meter and inverter, and between the inverter and MDP, was changed from SER to THHN Cu because SER is used for attic runs only.',
        'The BOS covers both scenarios, with calculations provided for 1-1/4" PVC and 2" PVC.',
        'Please review the one-line diagram against the elevation.',
        'The one-line diagram is missing the {component}.',
      ],
      homeowner: [
        'The installation wall must be cleaned and prepared before installation.',
        'The wood fence/door will need to be drilled to accommodate the conduit routing.',
        'Homeowner confirmation is required before drilling through {area}, and confirmation that all affected areas will be properly restored.',
        'Only limited time will be available for garage clearing prior to installation.',
      ],
    },
    schemaVersion: 1,
  };
}

/** Migration stub — guard on schemaVersion (02 §Rules). */
export function migrate<T extends { schemaVersion?: number }>(value: T): T {
  // schemaVersion 1 is current; future migrations chain here.
  return value;
}

/**
 * Phase 7 (spec/10 §2.2): the free-text `Installation Layout` note became the
 * guided Installation Notes section. A record written before Phase 7 carries
 * its text in `notes.layout` — move it to `installNotes.other` so a reopened
 * draft shows it under "Anything else", and re-key its polished version.
 *
 * Runs on every load AND inside mergeRecords(), so records pulled from the
 * shared Blobs store or from a JSON import are migrated too.
 */
/**
 * Every shape the UI dereferences without guarding first. A record from the
 * shared team store or a hand-edited export file can be missing any of them;
 * `records.mts` only validates `id` + `updatedAt`. When one was missing the app
 * white-screened — and because the bad record had already been cached, the
 * reload crashed too, so the only way out was clearing localStorage by hand.
 */
function isWellFormed(r: PostRecord): boolean {
  return (
    !!r.notes &&
    !!r.sf &&
    typeof r.sf.customerName === 'string' &&
    typeof r.level === 'number' &&
    r.level >= 1 &&
    r.level <= 4
  );
}

/** Levels outside 1..4 have no LEVEL_NAMES / LEVEL_INFO entry — clamp, never index blindly. */
function clampLevel(level: unknown): PostRecord['level'] {
  const n = typeof level === 'number' && Number.isFinite(level) ? Math.round(level) : 1;
  return Math.min(4, Math.max(1, n)) as PostRecord['level'];
}

/**
 * HO-first battery flow migration (Aboud 2026-11-24). The pre-2026-11-24
 * `hoAgrees` answer maps forward into `hoHasPreference`/`sowAgrees`:
 * - `false` ("HO wanted a different spot, we disagreed") → the disagree branch,
 *   preserving the stored `hoLocation`/`hoReason`;
 * - `'unknown'` ("no stated preference") → `hoHasPreference: false`;
 * - `true` (legacy "agreed with our spot") → also `hoHasPreference: false` —
 *   that case carried no HO location to show, so "no stated preference" is the
 *   least-wrong landing; such drafts are listed in the checkpoint for a glance.
 * A no-op once the new keys are present, so it is safe to run on every load.
 */
export function migrateSvt(svt: SvtNotes | undefined): SvtNotes | undefined {
  if (!svt || svt.hoAgrees === undefined) return svt;
  const { hoAgrees, ...rest } = svt;
  if (rest.hoHasPreference !== undefined || rest.sowAgrees !== undefined) return rest; // already new-model; drop dead key
  if (hoAgrees === false) return { ...rest, hoHasPreference: true, sowAgrees: false };
  return { ...rest, hoHasPreference: false };
}

export function migrateRecord(r: PostRecord): PostRecord {
  const legacyText = r.notes?.layout ?? '';
  const legacyPolished = (r.polished as Record<string, string> | undefined)?.layout;
  const legacyUse = (r.usePolished as Record<string, boolean> | undefined)?.layout;
  if (
    r.installNotes &&
    !legacyText &&
    legacyPolished === undefined &&
    legacyUse === undefined &&
    r.svt?.hoAgrees === undefined &&
    isWellFormed(r)
  ) {
    return r; // already migrated and sound — same object, so callers can cheaply compare
  }

  const installNotes: InstallNotes = { ...emptyInstallNotes(), ...r.installNotes };
  if (legacyText && !installNotes.other) installNotes.other = legacyText;

  const polished: Record<string, string> = { ...(r.polished as Record<string, string> | undefined) };
  if (legacyPolished !== undefined && polished['install.other'] === undefined) {
    polished['install.other'] = legacyPolished;
  }
  delete polished.layout;

  const usePolished: Record<string, boolean> = { ...(r.usePolished as Record<string, boolean>) };
  if (legacyUse !== undefined && usePolished['install.other'] === undefined) {
    usePolished['install.other'] = legacyUse;
  }
  delete usePolished.layout;

  // Spread first, then guarantee the fields the UI dereferences — a stored
  // record can be missing any of them (see isWellFormed above).
  const storedSf = (r.sf ?? {}) as Partial<PostRecord['sf']>;
  const storedNotes = (r.notes ?? {}) as Partial<PostRecord['notes']>;

  return {
    ...r,
    level: clampLevel(r.level),
    sf: {
      ...storedSf,
      customerName: storedSf.customerName ?? '',
      installScheduledDate: storedSf.installScheduledDate ?? '',
      region: storedSf.region ?? 'HOU',
      source: storedSf.source ?? 'manual',
    },
    svt: migrateSvt(r.svt),
    installNotes,
    notes: {
      ...storedNotes,
      siteSurvey: storedNotes.siteSurvey ?? '',
      design: storedNotes.design ?? '',
      homeowner: storedNotes.homeowner ?? '',
      layout: '',
    },
    polished: Object.keys(polished).length ? (polished as PostRecord['polished']) : undefined,
    usePolished: usePolished as PostRecord['usePolished'],
  };
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

// ---- Quota-safe writes (Aboud, 2026-12-01) ----------------------------------
//
// On 2026-12-01 the app was dead on every phone: the caches had grown to
// 7.19 MB (board 3.81, records 2.96) against iOS Safari's ~5 MB ceiling, and
// not one setItem in this file was wrapped — the QuotaExceededError escaped
// mid-render and the error boundary swallowed the whole app. Desktop Chrome's
// ~10 MB cap is the only reason laptops survived.
//
// Two rules now:
//  1. A cache write may FAIL but may never THROW. The server is the source of
//     truth and the in-memory state is intact, so a failed cache write only
//     costs offline durability — the app keeps working online.
//  2. If a write fails, evict the board cache and retry once. The board is the
//     most re-fetchable store (polled every 10 s), and the thing we must not
//     lose to a full disk is RECORDS — the team's drafts.
//
// Evicting the board cache is safe for the SERVER copy because uploads read
// from memory, not from this cache (audit 4.1, 2026-12-18). Until then
// App.pushStore uploaded `loadBoard()` — so an evicted or refused board cache
// became an EMPTY upload that "succeeded", the pill said Synced, and the edit
// was gone on reload. What eviction still costs is offline durability on this
// device only, and the save* functions now return false so App can say so
// ("No offline copy" — lib/syncIndicator.ts).

type EvictionListener = () => void;
const evictionListeners = new Set<EvictionListener>();

/**
 * Called whenever safeWrite throws an existing board cache away to make room
 * for ANOTHER key (2026-12-18). That write then reports success, so without this
 * nothing would tell App that the board has just lost its offline copy and
 * the pill would keep saying "Synced". Returns an unsubscribe function.
 * Listeners run synchronously inside safeWrite — which can itself run inside
 * a React state updater (saveSettings does) — so they must not set React
 * state directly.
 */
export function onBoardCacheEvicted(listener: EvictionListener): () => void {
  evictionListeners.add(listener);
  return () => {
    evictionListeners.delete(listener);
  };
}

/** True when the write landed; false means "cache skipped", never an error.
 * The save* functions below pass this through so App can show the user that
 * this device holds no offline copy (2026-12-18). Eviction of the board cache
 * is reported separately, through onBoardCacheEvicted(). */
export function safeWrite(key: string, json: string): boolean {
  try {
    localStorage.setItem(key, json);
    return true;
  } catch {
    try {
      // Reported only when there WAS a board copy to lose — an absent key
      // means it was already gone (and already reported) or never written
      // (an empty board has nothing to keep offline). Not for a board write
      // itself: its own result already says whether the board copy landed.
      // The getItem is on the failure path only.
      const hadBoard = key !== KEY_BOARD && localStorage.getItem(KEY_BOARD) !== null;
      localStorage.removeItem(KEY_BOARD);
      if (hadBoard) for (const l of evictionListeners) l();
      localStorage.setItem(key, json);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * How much activity history the LOCAL cache keeps. The server caps the log at
 * 5000 entries (~2 MB as UTF-16 — the single biggest reason phones died); the
 * cache only needs enough to cover entries written offline and not yet synced,
 * which are by definition the newest. The full log still lives on the server
 * and is back in memory on the first poll after load.
 */
export const CACHE_ACTIVITY_CAP = 300;

/**
 * Exported (2026-12-18) because the UPLOAD applies the same cap: uploads now
 * read from memory, which holds up to the server's 5000 entries (~2 MB), where
 * the old storage-read edit upload carried at most these 300. The server
 * unions activity by id, so the older entries it already has are not lost.
 * The cap is NOT airtight: a bulk action can write more than 300 entries in
 * one go (many sharing a timestamp), and anything beyond the newest 300 that
 * is still unsynced is dropped. That limit is unchanged from the previous
 * cache-based upload; Phase 3 (field-level saves) removes it.
 */
export function trimCachedActivity(board: BoardState): BoardState {
  if (board.activity.length <= CACHE_ACTIVITY_CAP) return board;
  // Keep the newest N by `at`, preserving the array's original order.
  const keep = new Set(
    [...board.activity]
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, CACHE_ACTIVITY_CAP)
      .map((a) => a.id),
  );
  return { ...board, activity: board.activity.filter((a) => keep.has(a.id)) };
}

export function loadRecords(): PostRecord[] {
  const arr = read<PostRecord[]>(KEY_RECORDS);
  return Array.isArray(arr) ? arr.map((r) => migrateRecord(migrate(r))) : [];
}

/**
 * Phase 3 ("save only what changed", switch on): the cache is written as an
 * exact copy of memory instead of merged over the disk copy. In that mode the
 * server stamps rows with ITS clock and memory is "server copy + this
 * device's queued ops" — a newest-`updatedAt` merge would let this device's
 * own older edit (stamped by the device clock) beat the server's answer, e.g.
 * keep a row the server refused because it was deleted elsewhere. Unsent work
 * of another tab is not lost by the overwrite: it lives in the persisted op
 * queue (lib/opQueue.ts), which every boot re-applies on top of the cache.
 * Absent / false = the merge-on-write below, unchanged.
 */
export interface CacheWriteOptions {
  replace?: boolean;
}

/**
 * Merge-on-write, never overwrite.
 *
 * This used to be a plain `setItem` of the in-memory array, which meant any
 * writer holding a stale array silently deleted everyone else's work — a second
 * tab, or this tab a moment after a background sync landed. Now the array is
 * merged over what is actually on disk, newest `updatedAt` per id winning, so
 * a write can add and update but never remove. Deletes still work: they are
 * tombstones (`deletedAt`) carrying a newer timestamp, so they win the merge.
 */
export function saveRecords(records: PostRecord[], opts?: CacheWriteOptions): boolean {
  if (opts?.replace) return safeWrite(KEY_RECORDS, JSON.stringify(records));
  const onDisk = read<PostRecord[]>(KEY_RECORDS);
  const base = Array.isArray(onDisk) ? onDisk : [];
  const merged = mergeRecords(base, records).records;
  return safeWrite(KEY_RECORDS, JSON.stringify(merged));
}

/**
 * The record open in Compose, written synchronously on every single change.
 *
 * The draft list is written on a 500 ms debounce, and the unload flush only
 * covers a tab or window closing — neither survives a power cut or a forced
 * shutdown. This key does: it is one small synchronous write per keystroke, so
 * the worst case is losing nothing rather than the last half second. It is
 * cleared once the record is safely in the draft list.
 */
export function saveLiveDraft(record: PostRecord): void {
  try {
    localStorage.setItem(KEY_LIVE, JSON.stringify(record));
  } catch {
    // Quota or private-mode failure must never break typing.
  }
}

export function loadLiveDraft(): PostRecord | null {
  const r = read<PostRecord>(KEY_LIVE);
  return r && typeof r === 'object' && 'id' in r ? migrateRecord(migrate(r)) : null;
}

export function clearLiveDraft(): void {
  localStorage.removeItem(KEY_LIVE);
}

export function loadSettings(): Settings {
  const stored = read<Settings>(KEY_SETTINGS);
  const d = defaultSettings();
  if (!stored) return d;
  const s = migrate(stored);
  return {
    ...d,
    ...s,
    // Per-key, so an edited phrase wins but a newly added key still arrives.
    defaults: { ...d.defaults, ...s.defaults },
    // Chips are NOT user-editable yet (the chip editor is Phase 2), so a stored
    // `chips` can only ever be a stale copy of an older default — taking it
    // would hide every new suggestion from everyone except a fresh browser
    // (spec/10 §7.1). When chip editing ships, change this to a per-key merge.
    chips: d.chips,
  };
}

export function saveSettings(settings: Settings): void {
  safeWrite(KEY_SETTINGS, JSON.stringify(settings));
}

// ---- Team settings sync bookkeeping (Phase 1.1, 2026-12-18) -----------------
// `sowpost.settings` stays the offline copy of the TEAM settings (+ this
// device's lastAuthor). These three keys are the sync's own state — see
// lib/teamSettings.ts and the team-settings block in App.tsx.

/** Unsent admin edits, as a patch. Survives a reload so an edit made offline still goes up. */
const KEY_SETTINGS_PENDING = 'sowpost.settings.pending';
/** This device's own settings from before it first received the team copy. Written once. */
const KEY_SETTINGS_PRESYNC = 'sowpost.settings.presync';
/** Set once this device has received a team copy — the backup is only ever taken before that. */
const KEY_SETTINGS_SYNCED = 'sowpost.settings.synced';

export function loadPendingSettingsPatch<T>(): T | null {
  const p = read<T>(KEY_SETTINGS_PENDING);
  return p && typeof p === 'object' ? p : null;
}

export function savePendingSettingsPatch(patch: unknown): void {
  if (patch === null || patch === undefined) {
    try {
      localStorage.removeItem(KEY_SETTINGS_PENDING);
    } catch {
      /* ignore */
    }
    return;
  }
  safeWrite(KEY_SETTINGS_PENDING, JSON.stringify(patch));
}

export function loadSettingsBackup<T>(): T | null {
  const b = read<T>(KEY_SETTINGS_PRESYNC);
  return b && typeof b === 'object' ? b : null;
}

/** Writes the backup only if none exists — a later sync never replaces it. */
export function saveSettingsBackupOnce(backup: unknown): boolean {
  if (read(KEY_SETTINGS_PRESYNC) !== null) return false;
  return safeWrite(KEY_SETTINGS_PRESYNC, JSON.stringify(backup));
}

export function clearSettingsBackup(): void {
  try {
    localStorage.removeItem(KEY_SETTINGS_PRESYNC);
  } catch {
    /* ignore */
  }
}

export function hasReceivedTeamSettings(): boolean {
  try {
    return localStorage.getItem(KEY_SETTINGS_SYNCED) !== null;
  } catch {
    return false;
  }
}

export function markTeamSettingsReceived(): void {
  safeWrite(KEY_SETTINGS_SYNCED, '1');
}

export function loadCurrentId(): string | null {
  return localStorage.getItem(KEY_CURRENT);
}

export function saveCurrentId(id: string | null): void {
  if (id === null) localStorage.removeItem(KEY_CURRENT);
  else localStorage.setItem(KEY_CURRENT, id);
}

// ---- Project Board cache ----------------------------------------------------

const KEY_BOARD = 'sowpost.board';

/** Offline cache of the shared board — merged on load, same contract as records. */
export function loadBoard(): BoardState {
  const stored = read<BoardState>(KEY_BOARD);
  if (!stored || !Array.isArray(stored.projects)) return emptyBoard();
  return mergeBoard(emptyBoard(), stored);
}

/**
 * Merge-on-write, never overwrite — same rationale as saveRecords().
 * Like every save* here, returns whether the cache write landed (2026-12-18).
 */
export function saveBoard(board: BoardState, opts?: CacheWriteOptions): boolean {
  if (opts?.replace) return safeWrite(KEY_BOARD, JSON.stringify(trimCachedActivity(board)));
  const onDisk = read<BoardState>(KEY_BOARD);
  const base = onDisk && Array.isArray(onDisk.projects) ? mergeBoard(emptyBoard(), onDisk) : emptyBoard();
  // Trimmed BEFORE stringify — the full log stays in memory and on the server;
  // only the cache carries less. See CACHE_ACTIVITY_CAP above.
  return safeWrite(KEY_BOARD, JSON.stringify(trimCachedActivity(mergeBoard(base, board))));
}

// ---- Extra Work cache -------------------------------------------------------

const KEY_EXTRAWORK = 'sowpost.extrawork';

/** Offline cache of the shared Extra Work entries — merged on load, same contract as records. */
export function loadExtraWork(): ExtraWorkState {
  const stored = read<ExtraWorkState>(KEY_EXTRAWORK);
  if (!stored || !Array.isArray(stored.entries)) return emptyExtraWork();
  return mergeExtraWork(emptyExtraWork(), stored);
}

/** Merge-on-write, never overwrite — same rationale as saveRecords(). */
export function saveExtraWork(state: ExtraWorkState, opts?: CacheWriteOptions): boolean {
  if (opts?.replace) return safeWrite(KEY_EXTRAWORK, JSON.stringify(state));
  const onDisk = read<ExtraWorkState>(KEY_EXTRAWORK);
  const base =
    onDisk && Array.isArray(onDisk.entries) ? mergeExtraWork(emptyExtraWork(), onDisk) : emptyExtraWork();
  return safeWrite(KEY_EXTRAWORK, JSON.stringify(mergeExtraWork(base, state)));
}

export function loadAhjs(): Ahj[] {
  const arr = read<Ahj[]>(KEY_AHJS);
  return Array.isArray(arr) ? arr.map((a) => migrate(a)) : [];
}

export function saveAhjs(ahjs: Ahj[]): boolean {
  return safeWrite(KEY_AHJS, JSON.stringify(ahjs));
}

export function buildExport(settings: Settings, records: PostRecord[], ahjs: Ahj[] = []): ExportFile {
  return { exportedAt: new Date().toISOString(), schemaVersion: 1, settings, records, ahjs };
}

export function exportFileName(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `sowpost-backup-${y}-${m}-${d}.json`;
}

/**
 * Merge two record sets by id; when both exist the newer `updatedAt` wins.
 * Used by import, and by the Phase-4 shared-history sync (both directions).
 */
export function mergeRecords(
  current: PostRecord[],
  incoming: PostRecord[],
): { records: PostRecord[]; added: number; updated: number } {
  const byId = new Map(renameLegacyNames(current).map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  for (const rec of renameLegacyNames(incoming ?? [])) {
    if (!rec?.id) continue;
    const existing = byId.get(rec.id);
    if (!existing) {
      byId.set(rec.id, migrateRecord(migrate(rec)));
      added++;
    } else if (rec.updatedAt > existing.updatedAt) {
      byId.set(rec.id, migrateRecord(migrate(rec)));
      updated++;
    }
  }
  return { records: [...byId.values()], added, updated };
}

/**
 * Import merge (02 §Rules). Settings are applied only when `importSettings`
 * is true (handled by the caller).
 */
export function mergeImport(
  current: PostRecord[],
  incoming: ExportFile,
): { records: PostRecord[]; added: number; updated: number } {
  return mergeRecords(current, incoming.records ?? []);
}
