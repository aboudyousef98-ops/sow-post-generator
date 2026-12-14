// @mentions and bot requests (item 10; multi-bot handles).
//
// A comment that mentions a bot's @handle is a REQUEST to that bot. Its state
// lives in the server-owned `bot-requests` blob — never on the comment, where a
// stale browser's whole-element write could overwrite "answered". The board
// also carries `bot-request` / `bot-answered` activity entries (visible in
// /changes), each tagged with the bot's handle; the answered entry is written
// in the SAME board write as the bot's note, so it is the atomic record and the
// blob follows it. New human @sowbot requests also ping SOW Bot via
// lib/mentionWebhook.ts (board.mts only); the feed stays the source of truth.
//
// One comment can address several bots: that is one request PER BOT, each with
// its own queue and its own answer. `@bot` (the old spelling) means `@sowbot`;
// requests and answers stored before handles existed carry no `bot` and read as
// `sowbot`.

import { type Bot, BOTS_KEY, DEFAULT_BOTS, canonicalHandle } from './bots';
import type { BoardBlob } from './boardMerge';

export const REQUESTS_KEY = 'bot-requests';

/** The bot that predates handles: what an untagged request or answer belongs to. */
const LEGACY_BOT = 'sowbot';

export interface BotRequest {
  updateId: string;
  projectId: string;
  /** The bot's handle. */
  bot: string;
  by: string;
  at: string;
  status: 'open' | 'answered' | 'withdrawn';
  answeredAt?: string;
  answeredBy?: string;
}

interface Note {
  id: string;
  projectId: string;
  by?: string;
  at: string;
  text?: string;
  deleted?: unknown;
  mentions?: { username?: string }[];
}
interface Act {
  id: string;
  projectId?: string;
  actor?: string;
  action?: string;
  updateId?: string;
  bot?: string;
  at: string;
}

const notes = (b: BoardBlob | null) => (b?.updates ?? []) as unknown as Note[];
const requestKey = (updateId: string, bot: string) => `${updateId}|${bot}`;

/** A request only counts for a bot that exists and was registered before it was made. */
function counts(bot: Bot | undefined, at: string): boolean {
  return !!bot && (!bot.createdAt || at >= bot.createdAt);
}

/** The handles a comment asks (aliases resolved, unknown or removed bots ignored). */
export function botsAsked(u: { deleted?: unknown; mentions?: unknown; at?: string }, bots: Bot[]): string[] {
  if (u.deleted || !Array.isArray(u.mentions)) return [];
  const out = new Set<string>();
  for (const m of u.mentions as { username?: string }[]) {
    const handle = canonicalHandle(m?.username, bots);
    if (handle && counts(bots.find((b) => b.handle === handle), u.at ?? '9999')) out.add(handle);
  }
  return [...out];
}

/** Requests that BECAME open (or stopped being) in this write, one per comment and bot. */
export function requestChanges(
  before: BoardBlob | null,
  after: BoardBlob,
  bots: Bot[],
): { asked: { note: Note; bot: string }[]; withdrawn: { note: Note; bot: string }[] } {
  const had = new Map(notes(before).map((u) => [u.id, u]));
  const asked: { note: Note; bot: string }[] = [];
  const withdrawn: { note: Note; bot: string }[] = [];
  for (const u of notes(after)) {
    const now = botsAsked(u, bots);
    const was = had.get(u.id) ? botsAsked(had.get(u.id)!, bots) : [];
    for (const bot of now) if (!was.includes(bot)) asked.push({ note: u, bot });
    for (const bot of was) if (!now.includes(bot)) withdrawn.push({ note: u, bot });
  }
  return { asked, withdrawn };
}

/** The `bot-request` log entries to add to the SAME board write. Deterministic ids: retries don't duplicate. */
export function requestActivity(before: BoardBlob | null, after: BoardBlob, now: string, bots: Bot[]) {
  return requestChanges(before, after, bots).asked.map(({ note, bot }) => ({
    id: `botreq-${note.id}-${bot}-${now}`,
    projectId: note.projectId,
    actor: note.by ?? '',
    action: 'bot-request',
    updateId: note.id,
    bot,
    at: now,
  }));
}

/**
 * The truth about every request: the stored records, healed from the board (a
 * lost blob write cannot lose a request), with answers taken from the log.
 * A request for a bot that was removed reads as withdrawn.
 */
export function currentRequests(stored: BotRequest[], board: BoardBlob, bots: Bot[] = DEFAULT_BOTS): BotRequest[] {
  const byKey = new Map<string, BotRequest>();
  for (const r of stored) {
    const bot = r.bot ?? LEGACY_BOT;
    byKey.set(requestKey(r.updateId, bot), { ...r, bot });
  }
  const live = new Map(notes(board).map((u) => [u.id, u]));
  for (const u of live.values()) {
    for (const bot of botsAsked(u, bots)) {
      const key = requestKey(u.id, bot);
      if (!byKey.has(key)) byKey.set(key, { updateId: u.id, projectId: u.projectId, bot, by: u.by ?? '', at: u.at, status: 'open' });
    }
  }
  const answers = new Map<string, Act>();
  for (const a of board.activity as unknown as Act[]) {
    if (a.action === 'bot-answered' && a.updateId) answers.set(requestKey(a.updateId, a.bot ?? LEGACY_BOT), a);
  }
  for (const [key, r] of byKey) {
    if (r.status === 'answered') continue;
    const answer = answers.get(key);
    const u = live.get(r.updateId);
    if (answer) Object.assign(r, { status: 'answered', answeredAt: answer.at, answeredBy: answer.actor });
    else r.status = u && botsAsked(u, bots).includes(r.bot) ? 'open' : 'withdrawn';
  }
  return [...byKey.values()].sort((a, b) => b.at.localeCompare(a.at));
}

interface RequestStore {
  get(key: string, opts?: unknown): Promise<unknown>;
  getWithMetadata(key: string, opts?: unknown): Promise<unknown>;
  setJSON(key: string, value: unknown, opts?: unknown): Promise<unknown>;
}

export async function loadRequests(store: RequestStore): Promise<BotRequest[]> {
  return ((await store.get(REQUESTS_KEY, { type: 'json' })) as BotRequest[] | null) ?? [];
}

/** The registry, or the seeded default while no `bots` blob exists. */
export async function loadBots(store: RequestStore): Promise<Bot[]> {
  return ((await store.get(BOTS_KEY, { type: 'json' })) as Bot[] | null) ?? DEFAULT_BOTS;
}

/**
 * Persist the states after a successful board write. Never fails that write:
 * `currentRequests` rebuilds anything missed here from the board itself.
 */
export async function syncBotRequests(store: RequestStore, before: BoardBlob | null, after: BoardBlob): Promise<void> {
  try {
    const bots = await loadBots(store);
    const { asked, withdrawn } = requestChanges(before, after, bots);
    const seen = new Set((before?.activity ?? []).map((a) => a.id));
    const answered = (after.activity as unknown as Act[]).some((a) => a.action === 'bot-answered' && !seen.has(a.id));
    if (!asked.length && !withdrawn.length && !answered) return;
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = (await store.getWithMetadata(REQUESTS_KEY, { type: 'json' })) as
        | { data: BotRequest[] | null; etag?: string }
        | null;
      const next = currentRequests(existing?.data ?? [], after, bots);
      const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
      const res = (await store.setJSON(REQUESTS_KEY, next, cond)) as { modified?: boolean };
      if (res.modified || (existing && !existing.etag)) return;
    }
  } catch (e) {
    console.error(JSON.stringify({ at: new Date().toISOString(), endpoint: 'mentions', error: String(e) }));
  }
}
