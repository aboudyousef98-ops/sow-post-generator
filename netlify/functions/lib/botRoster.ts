// Roster name resolution for the bot API's people fields (`coordinator`,
// `svtPartner`). Pure — no store, no network — so the same functions the
// handler uses can be run against any list of names (see `checkRosterNames`).

import { nameSimilarity } from './botBoard';

/** The roster rows the bot lane reads — the same shape `authenticate` is given. */
export interface RosterUser {
  username: string;
  displayName?: string;
  role?: string;
  deletedAt?: string;
}

/**
 * Resolve a people-field value against the LIVE roster (Aboud 2026-12-07 for
 * `svtPartner`; `coordinator` joined it 2026-12-09). Returns the roster's own
 * spelling of the name, `''` for a clear, or `null` when nobody live answers
 * to it.
 *
 * Matched case-insensitively (and trimmed) against DISPLAY NAMES of users
 * with no `deletedAt`, then canonicalised to the roster's spelling — the same
 * courtesy `resolveLabelName` extends to status/phase names. One spelling
 * reaches the blob whatever the bot sent, so teamPerms' exact-match pairing
 * and the `?coordinator=` filter both hold.
 */
export function resolveRosterName(users: RosterUser[], raw: string): string | null {
  const want = raw.trim().toLowerCase();
  if (!want) return '';
  const hit = users.find((u) => !u.deletedAt && (u.displayName ?? '').trim().toLowerCase() === want);
  return hit?.displayName?.trim() ?? null;
}

/** Every live display name, roster order. */
export function liveRosterNames(users: RosterUser[]): string[] {
  return users.filter((u) => !u.deletedAt && (u.displayName ?? '').trim()).map((u) => (u.displayName ?? '').trim());
}

/** The live roster display names as one string, for an error message. */
export function rosterNames(users: RosterUser[]): string {
  const names = liveRosterNames(users);
  return names.length ? names.join(', ') : '(the roster is empty)';
}

const CLOSEST_MIN = 0.5;

/** Up to `limit` live names that look like `raw`, best first; [] when none do. */
export function closestRosterNames(users: RosterUser[], raw: string, limit = 3): string[] {
  return liveRosterNames(users)
    .map((name) => ({ name, score: nameSimilarity(raw, name) }))
    .filter((x) => x.score >= CLOSEST_MIN)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((x) => x.name);
}

/** The 400 text for a name nobody live answers to — closest matches first. */
export function unknownRosterName(field: string, raw: string, users: RosterUser[]): string {
  const closest = closestRosterNames(users, raw);
  const hint = closest.length ? ` Closest: ${closest.join(', ')}.` : '';
  return `unknown ${field} "${raw}" — it must be a live team member's display name.${hint} Roster: ${rosterNames(users)}`;
}

export interface RosterCheck {
  /** Names the API would accept, with the spelling it would store. */
  ok: { input: string; resolved: string }[];
  /** Names the API would refuse with a 400, with the closest live names. */
  unknown: { input: string; closest: string[] }[];
}

/**
 * Check a list of names against a roster exactly the way the API will
 * (item 6) — for vetting a coordinator list BEFORE sending writes. Feed it
 * the `users` array from wherever the roster was read and the names to test.
 * Blank names are reported as `ok` with `resolved: ''` (they clear the field).
 */
export function checkRosterNames(users: RosterUser[], names: string[]): RosterCheck {
  const out: RosterCheck = { ok: [], unknown: [] };
  for (const input of names) {
    const resolved = resolveRosterName(users, input);
    if (resolved === null) out.unknown.push({ input, closest: closestRosterNames(users, input) });
    else out.ok.push({ input, resolved });
  }
  return out;
}
