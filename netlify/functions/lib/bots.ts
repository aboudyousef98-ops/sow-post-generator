// The bot registry (multi-bot handles, item 10 follow-up).
//
// A bot is an @handle that people can ask, linked to ONE bot user (a normal
// roster account that owns an API token). `@bot` used to be hard-coded to SOW
// Bot; now `@sowbot` is simply the seeded entry and `@bot` stays as an alias
// for it, so old comments and old habits keep working.
//
// Pure and import-free on purpose: the browser bundle uses it too (autocomplete,
// reserved-name checks), and so must agree with the server by construction.

export interface Bot {
  /** Lowercase [a-z0-9_-], 2–30. What people type after "@". */
  handle: string;
  /** Display name, e.g. "SOW Bot". */
  name: string;
  /** The bot user this handle acts as — its API token belongs to that user. */
  username: string;
  /**
   * Requests older than this do not count for the bot. Set when a handle is
   * (re-)added, so re-using a removed handle never revives its old requests.
   * Absent on the seeded bot.
   */
  createdAt?: string;
  createdBy?: string;
}

export const BOTS_KEY = 'bots';

/** What the registry is while no `bots` blob exists — computed, never migrated. */
export const DEFAULT_BOTS: Bot[] = [{ handle: 'sowbot', name: 'SOW Bot', username: 'sow_bot' }];

/** Old spellings that still address a bot. */
export const LEGACY_ALIASES: Record<string, string> = { bot: 'sowbot' };

export const HANDLE_PATTERN = /^[a-z0-9_-]{2,30}$/;

/** Names no person may take: every handle, and every alias. */
export function reservedNames(bots: Bot[]): Set<string> {
  return new Set([...bots.map((b) => b.handle), ...Object.keys(LEGACY_ALIASES)]);
}

const norm = (s: string | undefined | null) => (s ?? '').trim().toLowerCase();

/** Would this username / display name collide with a bot handle? */
export function isReservedName(name: string, bots: Bot[] = DEFAULT_BOTS): boolean {
  return !!norm(name) && reservedNames(bots).has(norm(name));
}

/** "@Bot", "bot", "SowBot" → the registry handle they address, or null. */
export function canonicalHandle(raw: string | undefined | null, bots: Bot[]): string | null {
  const h = norm(raw);
  const target = LEGACY_ALIASES[h] ?? h;
  return bots.some((b) => b.handle === target) ? target : null;
}

export const botOfUser = (username: string | undefined, bots: Bot[]): Bot | undefined =>
  bots.find((b) => b.username === username);

export type HandleProblem = 'format' | 'reserved' | 'taken' | 'person';

/** Why a new bot may not use this handle (or null). `users` are the roster rows. */
export function handleProblem(
  handle: string,
  bots: Bot[],
  users: { username: string; displayName?: string; deletedAt?: string }[],
): HandleProblem | null {
  if (!HANDLE_PATTERN.test(handle)) return 'format';
  if (LEGACY_ALIASES[handle]) return 'reserved';
  if (bots.some((b) => b.handle === handle)) return 'taken';
  if (users.some((u) => !u.deletedAt && (norm(u.username) === handle || norm(u.displayName) === handle))) return 'person';
  return null;
}

/** The roster username a new bot's account gets. */
export const botUsernameFor = (handle: string) => `bot_${handle.replace(/-/g, '_')}`;
