// @mentions and "@bot" requests (item 10).
//
// A comment that mentions @bot is a REQUEST to SOW Bot. Its state lives in the
// server-owned `bot-requests` blob — never on the comment, where a stale
// browser's whole-element write could overwrite "answered". The board also
// carries `bot-request` / `bot-answered` activity entries (visible in
// /changes); the answered entry is written in the SAME board write as the
// bot's note, so it is the atomic record and the blob follows it. No webhooks.

import type { BoardBlob } from './boardMerge';

/** The reserved handle. No account may be addressed by it. */
export const BOT_HANDLE = 'bot';

export const REQUESTS_KEY = 'bot-requests';

export interface BotRequest {
  updateId: string;
  projectId: string;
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
  at: string;
}

const notes = (b: BoardBlob | null) => (b?.updates ?? []) as unknown as Note[];

export function asksBot(u: { deleted?: unknown; mentions?: unknown }): boolean {
  return !u.deleted && Array.isArray(u.mentions) && u.mentions.some((m: { username?: string }) => m?.username === BOT_HANDLE);
}

/** Comments that BECAME a bot request (or stopped being one) in this write. */
export function requestChanges(before: BoardBlob | null, after: BoardBlob): { asked: Note[]; withdrawn: Note[] } {
  const had = new Map(notes(before).map((u) => [u.id, u]));
  const asked: Note[] = [];
  const withdrawn: Note[] = [];
  for (const u of notes(after)) {
    const prior = had.get(u.id);
    const was = prior ? asksBot(prior) : false;
    if (asksBot(u) && !was) asked.push(u);
    else if (!asksBot(u) && was) withdrawn.push(u);
  }
  return { asked, withdrawn };
}

/** The `bot-request` log entries to add to the SAME board write. Deterministic ids: retries don't duplicate. */
export function requestActivity(before: BoardBlob | null, after: BoardBlob, now: string) {
  return requestChanges(before, after).asked.map((u) => ({
    id: `botreq-${u.id}-${now}`,
    projectId: u.projectId,
    actor: u.by ?? '',
    action: 'bot-request',
    updateId: u.id,
    at: now,
  }));
}

/**
 * The truth about every request: the stored records, healed from the board (a
 * lost blob write cannot lose a request), with answers taken from the log.
 */
export function currentRequests(stored: BotRequest[], board: BoardBlob): BotRequest[] {
  const byId = new Map(stored.map((r) => [r.updateId, { ...r }]));
  const live = new Map(notes(board).map((u) => [u.id, u]));
  for (const u of live.values()) {
    if (asksBot(u) && !byId.has(u.id)) {
      byId.set(u.id, { updateId: u.id, projectId: u.projectId, by: u.by ?? '', at: u.at, status: 'open' });
    }
  }
  const answers = new Map<string, Act>();
  for (const a of board.activity as unknown as Act[]) {
    if (a.action === 'bot-answered' && a.updateId) answers.set(a.updateId, a);
  }
  for (const r of byId.values()) {
    const u = live.get(r.updateId);
    const answer = answers.get(r.updateId);
    if (r.status === 'answered') continue;
    if (answer) Object.assign(r, { status: 'answered', answeredAt: answer.at, answeredBy: answer.actor });
    else r.status = u && asksBot(u) ? 'open' : 'withdrawn';
  }
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at));
}

interface RequestStore {
  get(key: string, opts?: unknown): Promise<unknown>;
  getWithMetadata(key: string, opts?: unknown): Promise<unknown>;
  setJSON(key: string, value: unknown, opts?: unknown): Promise<unknown>;
}

export async function loadRequests(store: RequestStore): Promise<BotRequest[]> {
  return ((await store.get(REQUESTS_KEY, { type: 'json' })) as BotRequest[] | null) ?? [];
}

/**
 * Persist the states after a successful board write. Never fails that write:
 * `currentRequests` rebuilds anything missed here from the board itself.
 */
export async function syncBotRequests(store: RequestStore, before: BoardBlob | null, after: BoardBlob): Promise<void> {
  try {
    const { asked, withdrawn } = requestChanges(before, after);
    const seen = new Set((before?.activity ?? []).map((a) => a.id));
    const answered = (after.activity as unknown as Act[]).some((a) => a.action === 'bot-answered' && !seen.has(a.id));
    if (!asked.length && !withdrawn.length && !answered) return;
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = (await store.getWithMetadata(REQUESTS_KEY, { type: 'json' })) as
        | { data: BotRequest[] | null; etag?: string }
        | null;
      const next = currentRequests(existing?.data ?? [], after);
      const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
      const res = (await store.setJSON(REQUESTS_KEY, next, cond)) as { modified?: boolean };
      if (res.modified || (existing && !existing.etag)) return;
    }
  } catch (e) {
    console.error(JSON.stringify({ at: new Date().toISOString(), endpoint: 'mentions', error: String(e) }));
  }
}
