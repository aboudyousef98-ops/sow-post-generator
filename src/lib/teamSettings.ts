// Team settings — the pure half of settings sync (audit 4.2, Phase 1.1,
// 2026-12-18). App.tsx owns the timing (fetch, poll, debounce, retry); this
// file owns what is compared, sent and applied, so it can be unit-tested.
//
// The server keeps ONE team copy (netlify/functions/settings.mts). This
// device keeps its own `Settings`, which is that team copy plus two parts
// that never leave the device:
//   - `lastAuthor` — who is signed in here;
//   - the signed-in user's own name appended to `authors` (App does this so
//     "Posting as" always offers you). It is added back on top of every team
//     copy received, and stripped before anything is compared or sent.
//
// A save sends only what changed (diffSettings), and the server applies it to
// its CURRENT copy — region leads / default phrases / chip lists per key, and
// rosters as "these names added, these removed" (the patch carries the list
// the edit STARTED from in `base`; see mergeRoster). Before the review fix of
// 2026-12-18 a roster was replaced whole, so two admins each adding one
// designer within a poll interval silently lost one of the two names. MUST
// MIRROR applyPatch / mergeRoster in netlify/functions/lib/teamSettings.ts.
//
// Chips are not user-editable yet (see loadSettings in lib/storage.ts), so a
// chip list received from the server is not used: this device keeps the
// built-in chips, exactly as it ignores a stored local copy of them. They are
// still part of the team copy so the day chip editing ships, nothing changes
// on the server.

import type { PolishKey, Region, Settings, WolisItem } from '../types';
import { defaultSettings } from './storage';

export type TeamSettings = Omit<Settings, 'lastAuthor'>;

export const ROSTER_KEYS = ['authors', 'fixedTags', 'designers', 'clrAgents', 'projectManagers', 'utilities'] as const;
type RosterKey = (typeof ROSTER_KEYS)[number];
const REGIONS: Region[] = ['HOU', 'DFW', 'OTHER'];
const PHRASE_KEYS = ['siteSurvey', 'design', 'homeowner'] as const;

export type SettingsPatch = Partial<Pick<TeamSettings, RosterKey>> & {
  /** WOLIS catalog (Aboud 2026-12-29) — merged by item id via mergeWolis. */
  wolis?: WolisItem[];
  /**
   * Per roster key in this patch: the list the edit started from. With it the
   * roster is merged (names added / removed) instead of replaced; without it
   * ("use my backup for the team", a patch saved by an older build) it is replaced whole.
   */
  base?: Partial<Record<RosterKey, string[]>> & { wolis?: WolisItem[] };
  regionLead?: Partial<Record<Region, string | null>>;
  defaults?: Partial<Settings['defaults']>;
  chips?: Partial<Record<PolishKey, string[]>>;
};

/** What GET/PUT /settings and the pollsync `settings` key carry. */
export interface TeamSettingsDoc {
  settings: TeamSettings;
  rev: number;
  updatedAt?: string;
  updatedBy?: string;
}

const strings = (v: unknown, fallback: string[]): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : fallback;

const WOLIS_CATS = ['site', 'mount', 'elec', 'close'] as const;
const isWolisItem = (x: unknown): x is WolisItem => {
  if (!x || typeof x !== 'object') return false;
  const w = x as Partial<WolisItem>;
  return (
    typeof w.id === 'string' && w.id.trim() !== '' &&
    typeof w.name === 'string' && w.name.trim() !== '' &&
    (WOLIS_CATS as readonly string[]).includes(w.cat as string) &&
    typeof w.hours === 'number' && w.hours > 0 &&
    (w.diff === 'E' || w.diff === 'M' || w.diff === 'H')
  );
};
/** A stored/received catalog → valid items only; no array at all → the defaults. */
const wolisList = (v: unknown, fallback: WolisItem[]): WolisItem[] =>
  Array.isArray(v) ? v.filter(isWolisItem) : fallback;

/**
 * Any stored, received or imported copy → a complete TeamSettings: missing
 * parts fall back to the built-in defaults, and chips are always the
 * built-in ones (see the header).
 */
export function normaliseTeam(raw: Partial<Settings> | null | undefined): TeamSettings {
  const d = defaultSettings();
  const s = raw ?? {};
  const lead = (s.regionLead ?? {}) as Partial<Record<Region, string | null>>;
  const phrases = (s.defaults ?? {}) as Partial<Settings['defaults']>;
  return {
    authors: strings(s.authors, d.authors),
    fixedTags: strings(s.fixedTags, d.fixedTags),
    designers: strings(s.designers, d.designers),
    clrAgents: strings(s.clrAgents, d.clrAgents),
    projectManagers: strings(s.projectManagers, d.projectManagers),
    utilities: strings(s.utilities, d.utilities),
    wolis: wolisList((s as Partial<Settings>).wolis, d.wolis ?? []),
    regionLead: {
      HOU: lead.HOU === undefined ? d.regionLead.HOU : lead.HOU,
      DFW: lead.DFW === undefined ? d.regionLead.DFW : lead.DFW,
      OTHER: lead.OTHER === undefined ? d.regionLead.OTHER : lead.OTHER,
    },
    defaults: {
      siteSurvey: typeof phrases.siteSurvey === 'string' ? phrases.siteSurvey : d.defaults.siteSurvey,
      design: typeof phrases.design === 'string' ? phrases.design : d.defaults.design,
      homeowner: typeof phrases.homeowner === 'string' ? phrases.homeowner : d.defaults.homeowner,
    },
    chips: d.chips,
    schemaVersion: 1,
  };
}

/**
 * This device's settings → the team part. `me` is the signed-in display
 * name; it is removed from `authors` when `teamAuthors` (the team copy's
 * list, or the defaults before any team copy arrived) does not have it —
 * that is the local auto-append, not a team roster entry.
 */
export function toTeam(s: Settings, me?: string, teamAuthors?: string[]): TeamSettings {
  const t = normaliseTeam(s);
  if (me && !(teamAuthors ?? defaultSettings().authors).includes(me)) {
    t.authors = t.authors.filter((a) => a !== me);
  }
  return t;
}

/** The team copy + this device's local parts. */
export function withLocal(team: TeamSettings, local: { lastAuthor?: string; me?: string }): Settings {
  const authors = local.me && !team.authors.includes(local.me) ? [...team.authors, local.me] : team.authors;
  const out: Settings = { ...team, authors };
  if (local.lastAuthor !== undefined) out.lastAuthor = local.lastAuthor;
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A roster edit (`base` → `next`) applied onto `current`. Nobody else touched
 * the list (or no base is known) → `next` as it is, order included. Otherwise
 * only the names this edit removed are taken out of `current` and the names
 * it added are appended — someone else's added name survives.
 */
export function mergeRoster(current: string[], base: string[] | undefined, next: string[]): string[] {
  if (!base || same(current, base)) return next;
  const removed = base.filter((n) => !next.includes(n));
  const out = current.filter((n) => !removed.includes(n));
  for (const n of next) if (!base.includes(n) && !out.includes(n)) out.push(n);
  return out;
}

/** Same ceiling as the server schema — a merge must not grow the catalog past it. */
const WOLIS_MAX = 200;

/**
 * mergeRoster's idea for the WOLIS catalog, BY ID (Aboud 2026-12-29). An item
 * is only replaced when THIS edit changed it versus its base, so two admins
 * editing different items both land; a removal by either side wins (a
 * modify never resurrects a deleted item). An absent `current` — a server
 * copy from before the catalog existed — takes the edit's list verbatim.
 * MUST MIRROR mergeWolis in netlify/functions/lib/teamSettings.ts.
 */
export function mergeWolis(current: WolisItem[] | undefined, base: WolisItem[] | undefined, next: WolisItem[]): WolisItem[] {
  if (current === undefined) return next.slice(0, WOLIS_MAX);
  if (!base || same(current, base)) return next.slice(0, WOLIS_MAX);
  const nextIds = new Set(next.map((i) => i.id));
  const removed = new Set(base.filter((i) => !nextIds.has(i.id)).map((i) => i.id));
  const out = current.filter((i) => !removed.has(i.id));
  const baseById = new Map(base.map((i) => [i.id, i]));
  for (const n of next) {
    const b = baseById.get(n.id);
    if (!b) {
      if (!out.some((o) => o.id === n.id)) out.push(n);
    } else if (!same(n, b)) {
      const at = out.findIndex((o) => o.id === n.id);
      if (at >= 0) out[at] = n;
    }
  }
  return out.slice(0, WOLIS_MAX);
}

/** Only the parts of `next` that differ from `prev`. Chips are never sent (see header). */
export function diffSettings(prev: TeamSettings, next: TeamSettings): SettingsPatch {
  const p: SettingsPatch = {};
  for (const k of ROSTER_KEYS) {
    if (!same(prev[k], next[k])) {
      p[k] = next[k];
      p.base = { ...p.base, [k]: prev[k] };
    }
  }
  for (const r of REGIONS) {
    if ((prev.regionLead[r] ?? null) !== (next.regionLead[r] ?? null)) {
      p.regionLead = { ...p.regionLead, [r]: next.regionLead[r] ?? null };
    }
  }
  for (const k of PHRASE_KEYS) {
    if (prev.defaults[k] !== next.defaults[k]) p.defaults = { ...p.defaults, [k]: next.defaults[k] };
  }
  if (!same(prev.wolis, next.wolis) && next.wolis !== undefined) {
    p.wolis = next.wolis;
    p.base = { ...p.base, wolis: prev.wolis };
  }
  return p;
}

/** A patch that replaces every part `team` covers — "use this copy for the team". */
export function fullPatch(team: TeamSettings): SettingsPatch {
  const p: SettingsPatch = { regionLead: { ...team.regionLead }, defaults: { ...team.defaults } };
  for (const k of ROSTER_KEYS) p[k] = team[k];
  if (team.wolis !== undefined) p.wolis = team.wolis;
  return p;
}

export function isPatchEmpty(p: SettingsPatch | null | undefined): boolean {
  if (!p) return true;
  // `base` only describes roster keys that are in the patch — never a change by itself.
  const { base: _base, ...parts } = p;
  return Object.values(parts).every((v) => v === undefined || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0));
}

/** The patch applied onto `base` (never mutated). */
export function applyPatch(base: TeamSettings, patch: SettingsPatch | null | undefined): TeamSettings {
  if (!patch) return base;
  const out: TeamSettings = { ...base };
  for (const k of ROSTER_KEYS) if (patch[k] !== undefined) out[k] = mergeRoster(base[k], patch.base?.[k], patch[k]!);
  if (patch.wolis !== undefined) out.wolis = mergeWolis(base.wolis, patch.base?.wolis, patch.wolis);
  if (patch.regionLead) out.regionLead = { ...base.regionLead, ...patch.regionLead } as TeamSettings['regionLead'];
  if (patch.defaults) out.defaults = { ...base.defaults, ...patch.defaults };
  if (patch.chips) out.chips = { ...base.chips, ...patch.chips };
  return out;
}

/** Two pending patches → one; `newer` wins per part. */
export function mergePatch(older: SettingsPatch | null | undefined, newer: SettingsPatch): SettingsPatch {
  if (!older) return newer;
  const out: SettingsPatch = { ...older };
  const bases: NonNullable<SettingsPatch['base']> = { ...older.base };
  for (const k of ROSTER_KEYS) {
    if (newer[k] === undefined) continue;
    out[k] = newer[k];
    // The older edit has not landed: both edits together started from ITS
    // base. An older whole-list replace (no base) stays a replace; a newer
    // one makes it a replace.
    if (older[k] === undefined) {
      if (newer.base?.[k]) bases[k] = newer.base[k];
    } else if (!newer.base?.[k]) {
      delete bases[k];
    }
  }
  if (Object.keys(bases).length) out.base = bases;
  else delete out.base;
  if (newer.wolis !== undefined) {
    out.wolis = newer.wolis;
    if (older.wolis === undefined) {
      if (newer.base?.wolis) bases.wolis = newer.base.wolis;
    } else if (!newer.base?.wolis) {
      delete bases.wolis;
    }
    if (Object.keys(bases).length) out.base = bases;
    else delete out.base;
  }
  if (newer.regionLead) out.regionLead = { ...older.regionLead, ...newer.regionLead };
  if (newer.defaults) out.defaults = { ...older.defaults, ...newer.defaults };
  if (newer.chips) out.chips = { ...older.chips, ...newer.chips };
  return out;
}

/**
 * What is still pending once `sent` has landed: every part whose value is
 * still exactly what was sent is done; a part edited again while the save was
 * on its way stays. Null when nothing is left.
 */
export function subtractPatch(pending: SettingsPatch | null | undefined, sent: SettingsPatch): SettingsPatch | null {
  if (!pending) return null;
  const out: SettingsPatch = {};
  for (const k of ROSTER_KEYS) {
    if (pending[k] === undefined || same(pending[k], sent[k])) continue;
    out[k] = pending[k];
    // What was sent has landed, so what is left started from the sent list
    // (a part that was never sent keeps its own base).
    const from = sent[k] ?? pending.base?.[k];
    if (from) out.base = { ...out.base, [k]: from };
  }
  const sub = <T extends Record<string, unknown>>(a: T | undefined, b: T | undefined): T | undefined => {
    if (!a) return undefined;
    const left = Object.fromEntries(
      Object.entries(a).filter(([k, v]) => v !== undefined && !(b && k in b && same(b[k], v))),
    ) as T;
    return Object.keys(left).length ? left : undefined;
  };
  const lead = sub(pending.regionLead, sent.regionLead);
  if (lead) out.regionLead = lead;
  const phrases = sub(pending.defaults, sent.defaults);
  if (phrases) out.defaults = phrases;
  const chips = sub(pending.chips as Record<string, unknown> | undefined, sent.chips as Record<string, unknown> | undefined);
  if (chips) out.chips = chips as SettingsPatch['chips'];
  return isPatchEmpty(out) ? null : out;
}

/**
 * A comparison key for "is this the same team copy?". Leaves out chips
 * (always the built-in ones here) and the signed-in user's own name in
 * `authors` (the local auto-append — present on one side and not the other
 * would otherwise always read as "different").
 */
function teamKey(t: TeamSettings, me?: string): string {
  return JSON.stringify([
    ...ROSTER_KEYS.map((k) => (k === 'authors' && me ? t.authors.filter((a) => a !== me) : t[k])),
    REGIONS.map((r) => t.regionLead[r] ?? null),
    PHRASE_KEYS.map((k) => t.defaults[k]),
  ]);
}

export function sameTeam(a: TeamSettings, b: TeamSettings, me?: string): boolean {
  return teamKey(a, me) === teamKey(b, me);
}

/** Does this device hold real changes to the built-in defaults (local-only parts ignored)? */
export function isCustomised(s: Settings, me?: string): boolean {
  const d = normaliseTeam(defaultSettings());
  // `me` is only ignored when it is not a default author: Aboud IS one, so
  // removing him from his own list is a real change.
  const ignore = me && !d.authors.includes(me) ? me : undefined;
  return !sameTeam(normaliseTeam(s), d, ignore);
}

/**
 * First copy: an admin device seeds the team only with real changes. A device
 * still on the built-in defaults does not — the first real admin edit seeds
 * then. Members never seed. Nothing is invented.
 */
export function shouldSeed(local: Settings, isAdmin: boolean, me?: string): boolean {
  return isAdmin && isCustomised(local, me);
}

/**
 * When this device receives the team copy for the first time: keep its own
 * earlier settings as a backup if they were customised AND differ from the
 * team's — the safety net if the wrong device seeded first.
 */
export function shouldKeepBackup(localBefore: Settings, team: TeamSettings, me?: string): boolean {
  return isCustomised(localBefore, me) && !sameTeam(normaliseTeam(localBefore), team, me);
}
