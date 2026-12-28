// Team settings — the shared copy of Admin › Settings (audit 4.2, Phase 1.1,
// 2026-12-18). Schema + patch logic for settings.mts, kept here so it can be
// unit-tested (same reason boardMerge.ts lives in lib/).
//
// Until 2026-12-18 Settings lived only in each browser's localStorage: a
// region lead changed on the laptop never reached the phone, and every
// member device ran on the built-in defaults. Now there is ONE team copy.
//
// MUST MIRROR src/lib/teamSettings.ts (functions never import from src/): the
// TeamSettings shape is src/types.ts `Settings` minus `lastAuthor`, which is
// "who is signed in on this device" and never leaves it.
//
// Saves are PATCHES, not whole copies: only the parts that changed are sent,
// and they are applied to the server's CURRENT copy. Top-level keys are the
// unit, except regionLead / defaults / chips, which are patched per sub-key —
// so a stale device changing the HOU lead cannot undo another device's DFW
// change, and editing one default phrase cannot revert another.
//
// Rosters (review fix, 2026-12-18): a patch may carry `base` — per roster key,
// the list the edit started from. The roster is then MERGED (names the edit
// removed are taken out, names it added are appended) when the stored list is
// no longer that base; before, the whole list was replaced and two admins
// each adding one designer within a poll interval lost one of the names. A
// patch without a base for a key (an older client, "use my backup")
// still replaces that roster whole.

import { z } from 'zod';

export const SETTINGS_KEY = 'settings';

/** The roster keys — merged when the patch has a `base` for the key, else replaced whole. */
export const ROSTER_KEYS = ['authors', 'fixedTags', 'designers', 'clrAgents', 'projectManagers', 'utilities'] as const;
export const REGIONS = ['HOU', 'DFW', 'OTHER'] as const;
export const PHRASE_KEYS = ['siteSurvey', 'design', 'homeowner'] as const;

// Generous ceilings — the real lists are tens of names; these only stop a
// runaway or hostile body from being stored and served to every device.
const NAME = z.string().max(120);
const ROSTER = z.array(NAME).max(300);
const LEAD = NAME.nullable();
const PHRASE = z.string().max(500);
const CHIP_KEY = z.string().min(1).max(60);
const CHIP_LIST = z.array(z.string().max(1000)).max(100);
const CHIPS = z.record(CHIP_KEY, CHIP_LIST).refine((c) => Object.keys(c).length <= 60, 'too many chip lists');

const RegionLeadPartial = z.object({ HOU: LEAD, DFW: LEAD, OTHER: LEAD }).partial().strict();

// WOLIS catalog (Aboud 2026-12-29) — admin-edited in Settings, merged by id.
export const WolisItemSchema = z
  .object({
    id: z.string().min(1).max(60),
    name: z.string().min(1).max(120),
    cat: z.enum(['site', 'mount', 'elec', 'close']),
    hours: z.number().positive().max(100),
    diff: z.enum(['E', 'M', 'H']),
  })
  .strict();
const WOLIS_LIST = z.array(WolisItemSchema).max(200);
export type WolisItem = z.infer<typeof WolisItemSchema>;
const DefaultsFull = z.object({ siteSurvey: PHRASE, design: PHRASE, homeowner: PHRASE }).strict();

export const TeamSettingsSchema = z
  .object({
    authors: ROSTER,
    fixedTags: ROSTER,
    designers: ROSTER,
    clrAgents: ROSTER,
    projectManagers: ROSTER,
    utilities: ROSTER,
    // Partial on the way in (a copy saved before OTHER existed lacks it);
    // normalised to all three regions before it is stored.
    // Optional: team copies seeded before 2026-12-29 have no catalog.
    wolis: WOLIS_LIST.optional(),
    regionLead: RegionLeadPartial,
    defaults: DefaultsFull,
    chips: CHIPS,
    schemaVersion: z.literal(1),
  })
  .strict();

export const SettingsPatchSchema = z
  .object({
    authors: ROSTER,
    fixedTags: ROSTER,
    designers: ROSTER,
    clrAgents: ROSTER,
    projectManagers: ROSTER,
    utilities: ROSTER,
    wolis: WOLIS_LIST,
    regionLead: RegionLeadPartial,
    defaults: DefaultsFull.partial(),
    chips: CHIPS,
    base: z
      .object({
        authors: ROSTER,
        fixedTags: ROSTER,
        designers: ROSTER,
        clrAgents: ROSTER,
        projectManagers: ROSTER,
        utilities: ROSTER,
        wolis: WOLIS_LIST,
      })
      .partial()
      .strict(),
  })
  .partial()
  .strict();

/** Same ceiling as the ROSTER schema — a merge must not grow a list past it. */
const ROSTER_MAX = 300;
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const WOLIS_MAX = 200;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** MUST MIRROR mergeWolis in src/lib/teamSettings.ts (pinned by src/lib/teamSettingsWolis.test.ts). */
export function mergeWolis(current: WolisItem[] | undefined, base: WolisItem[] | undefined, next: WolisItem[]): WolisItem[] {
  if (current === undefined) return next.slice(0, WOLIS_MAX);
  if (!base || sameJson(current, base)) return next.slice(0, WOLIS_MAX);
  const nextIds = new Set(next.map((i) => i.id));
  const removed = new Set(base.filter((i) => !nextIds.has(i.id)).map((i) => i.id));
  const out = current.filter((i) => !removed.has(i.id));
  const baseById = new Map(base.map((i) => [i.id, i]));
  for (const n of next) {
    const b = baseById.get(n.id);
    if (!b) {
      if (!out.some((o) => o.id === n.id)) out.push(n);
    } else if (!sameJson(n, b)) {
      const at = out.findIndex((o) => o.id === n.id);
      if (at >= 0) out[at] = n;
    }
  }
  return out.slice(0, WOLIS_MAX);
}

/** MUST MIRROR mergeRoster in src/lib/teamSettings.ts. */
export function mergeRoster(current: string[], base: string[] | undefined, next: string[]): string[] {
  if (!base || sameList(current, base)) return next;
  const removed = base.filter((n) => !next.includes(n));
  const out = current.filter((n) => !removed.includes(n));
  for (const n of next) if (!base.includes(n) && !out.includes(n)) out.push(n);
  return out.slice(0, ROSTER_MAX);
}

/**
 * PUT body. `seed` alone: create the team copy only if none exists yet.
 * `patch` alone: apply to the current copy (409 `not-seeded` if none exists).
 * Both: the patch is applied to the current copy, or — when none exists —
 * the seed (with the patch on top) becomes the first copy, in one atomic write.
 */
export const PutSchema = z.union([
  z.object({ seed: TeamSettingsSchema }).strict(),
  z.object({ patch: SettingsPatchSchema }).strict(),
  z.object({ patch: SettingsPatchSchema, seed: TeamSettingsSchema }).strict(),
]);

export type TeamSettingsIn = z.infer<typeof TeamSettingsSchema>;
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export interface TeamSettings extends Omit<TeamSettingsIn, 'regionLead'> {
  regionLead: Record<(typeof REGIONS)[number], string | null>;
}

export interface SettingsDoc {
  settings: TeamSettings;
  /** +1 per accepted write; the client ignores a copy older than one it has. */
  rev: number;
  /** Server clock — never the device's. */
  updatedAt: string;
  /** Display name of the session that wrote it. */
  updatedBy: string;
}

export function normaliseSettings(s: TeamSettingsIn): TeamSettings {
  return {
    ...s,
    regionLead: { HOU: s.regionLead.HOU ?? null, DFW: s.regionLead.DFW ?? null, OTHER: s.regionLead.OTHER ?? null },
  };
}

/** The patch applied onto `base`. Never mutates `base`. */
export function applyPatch(base: TeamSettings, patch: SettingsPatch): TeamSettings {
  const out: TeamSettings = { ...base };
  for (const key of ROSTER_KEYS) {
    const v = patch[key];
    if (v !== undefined) out[key] = mergeRoster(base[key], patch.base?.[key], v);
  }
  if (patch.wolis !== undefined) out.wolis = mergeWolis(base.wolis, patch.base?.wolis, patch.wolis);
  if (patch.regionLead) {
    const lead = { ...base.regionLead };
    for (const r of REGIONS) if (patch.regionLead[r] !== undefined) lead[r] = patch.regionLead[r] ?? null;
    out.regionLead = lead;
  }
  if (patch.defaults) {
    const d = { ...base.defaults };
    for (const k of PHRASE_KEYS) {
      const v = patch.defaults[k];
      if (v !== undefined) d[k] = v;
    }
    out.defaults = d;
  }
  if (patch.chips) out.chips = { ...base.chips, ...patch.chips };
  return out;
}
