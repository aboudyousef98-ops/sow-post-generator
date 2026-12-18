// The phone board's remembered view (Phase 1 item 1.6, 2026-12-18).
//
// WHY. The web board has always remembered its filters, open sections and
// column widths in the browser (BoardTab.tsx, board/types.ts "per device"),
// while the phone forgot every one of them each time the screen was left —
// audit §4.11. Decided for Phase 1: remembered PER PERSON, PER DEVICE, under
// the signed-in username, the same scope the web uses. Not synced: the phone
// and web filter sets are different shapes (one status vs many) until Phase
// 2.3, and a per-person server store belongs on the Phase 3 save path.
//
// Rules this file keeps:
//   • it never throws — private mode, a full disk, a refused or missing
//     `localStorage`, or a corrupt value all fall back to the defaults;
//   • it validates on load: a value of the wrong shape is dropped field by
//     field, and `dropStalePrefs` removes a remembered status / Design-Schedule
//     / coordinator that no longer exists, so nobody returns to a list
//     filtered by something they can no longer see or untick;
//   • the search text is NOT remembered (a stale search silently hides rows).
//   • Phase 2.3 (2026-12-18) added `staleOnly` ("Needs attention") and `sort`
//     (the "Scheduled" preset's install-date order); prefs stored before then
//     have neither key and load with both off.
//   • keyed by USERNAME, like column permissions — a display-name rename must
//     not lose (or leak) someone's view.

export const MOBILE_PREFS_PREFIX = 'sowpost.mobileBoardPrefs.v1.';

/** The collapsible cards under the phone table. */
export type MobileSectionKey = 'predesign' | 'review' | 'scope' | 'done' | 'archived';

export interface MobileBoardPrefs {
  mine: boolean;
  statusId: string | null;
  coordinator: string | null;
  phaseId: string | null;
  open: Record<MobileSectionKey, boolean>;
  /** Column key → width in px. Only keys the caller knows survive clampWidths. */
  widths: Record<string, number>;
  /**
   * "Needs attention" — the web's `Filters.staleOnly` (Phase 2.3,
   * 2026-12-18). Absent in prefs stored before then → false.
   */
  staleOnly: boolean;
  /**
   * The list order a view preset chose — only the "Scheduled" preset's
   * soonest-install-first exists (lib/boardViews.viewPresets). null = the
   * board's own order. Absent in older prefs → null.
   */
  sort: MobileSortKey | null;
}

/** The sorts a view preset can ask the phone for. */
export type MobileSortKey = 'installDate';
const SORT_KEYS: readonly MobileSortKey[] = ['installDate'];

/**
 * Installation Review starts open, as on the desktop (Aboud 2026-11-03: "live
 * work waiting on someone, not a parking space"); everything else collapsed.
 */
export const DEFAULT_OPEN: Record<MobileSectionKey, boolean> = {
  predesign: false,
  review: true,
  scope: false,
  done: false,
  archived: false,
};

export function defaultMobileBoardPrefs(): MobileBoardPrefs {
  return {
    mine: false,
    statusId: null,
    coordinator: null,
    phaseId: null,
    open: { ...DEFAULT_OPEN },
    widths: {},
    staleOnly: false,
    sort: null,
  };
}

/** null = nobody signed in: nothing is read or written. */
export function mobilePrefsKey(username: string | null | undefined): string | null {
  const u = (username ?? '').trim();
  return u ? `${MOBILE_PREFS_PREFIX}${u}` : null;
}

/** Storage, or null when the browser refuses it (Safari private mode, sandboxed frames). */
function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** Structural validation: anything of the wrong shape becomes its default. */
export function sanitizeMobileBoardPrefs(raw: unknown): MobileBoardPrefs {
  const out = defaultMobileBoardPrefs();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  out.mine = r.mine === true;
  out.statusId = str(r.statusId);
  out.coordinator = str(r.coordinator);
  out.phaseId = str(r.phaseId);
  out.staleOnly = r.staleOnly === true;
  out.sort = SORT_KEYS.includes(r.sort as MobileSortKey) ? (r.sort as MobileSortKey) : null;
  if (r.open && typeof r.open === 'object' && !Array.isArray(r.open)) {
    const o = r.open as Record<string, unknown>;
    for (const k of Object.keys(DEFAULT_OPEN) as MobileSectionKey[]) {
      if (typeof o[k] === 'boolean') out.open[k] = o[k] as boolean;
    }
  }
  if (r.widths && typeof r.widths === 'object' && !Array.isArray(r.widths)) {
    for (const [k, v] of Object.entries(r.widths as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out.widths[k] = v;
    }
  }
  return out;
}

export function loadMobileBoardPrefs(
  username: string | null | undefined,
  storage: Storage | null = defaultStorage(),
): MobileBoardPrefs {
  const key = mobilePrefsKey(username);
  if (!key || !storage) return defaultMobileBoardPrefs();
  try {
    const text = storage.getItem(key);
    return text ? sanitizeMobileBoardPrefs(JSON.parse(text)) : defaultMobileBoardPrefs();
  } catch {
    return defaultMobileBoardPrefs();
  }
}

/** True when written. A refusal (quota, private mode) is swallowed: losing a filter is not worth a crash. */
export function saveMobileBoardPrefs(
  username: string | null | undefined,
  prefs: MobileBoardPrefs,
  storage: Storage | null = defaultStorage(),
): boolean {
  const key = mobilePrefsKey(username);
  if (!key || !storage) return false;
  try {
    storage.setItem(key, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/**
 * Drop remembered filter values that no longer exist: a status or
 * Design/Schedule label archived since, a coordinator who is neither on the
 * roster nor on any row. An EMPTY known-list means "not known yet" and keeps
 * the value — a board that has not arrived must not wipe someone's filter.
 */
export function dropStalePrefs(
  prefs: MobileBoardPrefs,
  known: { statusIds: string[]; phaseIds: string[]; coordinators: string[] },
): MobileBoardPrefs {
  const keep = (v: string | null, list: string[]) => (v && list.length && !list.includes(v) ? null : v);
  return {
    ...prefs,
    statusId: keep(prefs.statusId, known.statusIds),
    phaseId: keep(prefs.phaseId, known.phaseIds),
    coordinator: keep(prefs.coordinator, known.coordinators),
  };
}

/**
 * Remembered widths, limited to the columns that exist today and clamped to
 * each column's minimum and the resize maximum; a missing one is its default.
 */
export function clampWidths(
  remembered: Record<string, number>,
  defaults: Record<string, number>,
  mins: Record<string, number>,
  max: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, d] of Object.entries(defaults)) {
    const v = remembered[k];
    out[k] = typeof v === 'number' && Number.isFinite(v) ? Math.max(mins[k] ?? 0, Math.min(max, v)) : d;
  }
  return out;
}
