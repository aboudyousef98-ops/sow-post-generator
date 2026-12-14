// Mention webhook (2026-12-14): a human comment that NEWLY asks @sowbot (or
// the legacy @bot alias) pings SOW Bot at the same endpoint the "Run SOW Bot"
// button uses (run-sow-bot.mts: SOW_BOT_WEBHOOK_URL / SOW_BOT_WEBHOOK_AUTH),
// so it no longer has to poll GET /mentions to notice. The feed stays the
// source of truth — this body carries ids only, never comment text.
//
// Not lib/webhook.ts: that is the botconfig-driven event webhook.
//
// Contract: best-effort and bounded. Never throws, never fails the save,
// never logs or returns the URL or the auth value. At most one call per
// updateId ever: ids are recorded in a capped blob (compare-and-set) BEFORE
// sending; if that record cannot be written we do not send (fail safe).

import { type Bot, botOfUser } from './bots';
import type { BoardBlob } from './boardMerge';
import { requestChanges } from './mentions';
import { isBotActor } from './notify';

export const SENT_KEY = 'mention-webhook-sent';
export const SENT_CAP = 200;
const TIMEOUT_MS = 4000;
const SOWBOT = 'sowbot';

interface Store {
  get(key: string, opts?: unknown): Promise<unknown>;
  getWithMetadata(key: string, opts?: unknown): Promise<unknown>;
  setJSON(key: string, value: unknown, opts?: unknown): Promise<unknown>;
}

export interface MentionItem {
  updateId: string;
  projectId: string;
  projectName: string;
  by: string;
  at: string;
}

type RosterUser = { username?: string; displayName?: string; deletedAt?: string };

/** Is this comment author a bot account (by name convention or via the registry)? */
export function isBotAuthor(by: string | undefined, bots: Bot[], users: RosterUser[]): boolean {
  if (isBotActor(by)) return true;
  const n = (by ?? '').trim().toLowerCase();
  if (!n) return false;
  if (bots.some((b) => b.username.toLowerCase() === n)) return true;
  return users.some(
    (u) =>
      (u.displayName?.trim().toLowerCase() === n || u.username?.toLowerCase() === n) && !!botOfUser(u.username, bots),
  );
}

/** Newly asked @sowbot requests in this write, by humans only. Pure. */
export function newSowbotMentions(
  before: BoardBlob | null,
  after: BoardBlob,
  bots: Bot[],
  users: RosterUser[],
): MentionItem[] {
  const names = new Map((after.projects as unknown as { id: string; name?: string }[]).map((p) => [p.id, p.name ?? '']));
  return requestChanges(before, after, bots)
    .asked.filter(({ bot, note }) => bot === SOWBOT && !isBotAuthor(note.by, bots, users))
    .map(({ note }) => ({
      updateId: note.id,
      projectId: note.projectId,
      projectName: names.get(note.projectId) ?? '',
      by: note.by ?? '',
      at: note.at,
    }));
}

/** Record ids not yet sent; returns the ones this call now owns, or null if the store failed. */
async function claim(store: Store, ids: string[]): Promise<string[] | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata(SENT_KEY, { type: 'json' })) as
      | { data: string[] | null; etag?: string }
      | null;
    const sent = Array.isArray(existing?.data) ? existing.data : [];
    const fresh = ids.filter((id) => !sent.includes(id));
    if (!fresh.length) return [];
    const next = [...sent, ...fresh].slice(-SENT_CAP);
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = (await store.setJSON(SENT_KEY, next, cond)) as { modified?: boolean };
    if (res.modified || (existing && !existing.etag)) return fresh;
  }
  return null;
}

/** Call after a successful board write. Never throws; bounded by TIMEOUT_MS for the POST. */
export async function notifyMentionWebhook(
  store: Store,
  before: BoardBlob | null,
  after: BoardBlob,
  bots: Bot[],
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const url = env.SOW_BOT_WEBHOOK_URL;
  const auth = env.SOW_BOT_WEBHOOK_AUTH;
  if (!url || !auth) return;
  const log = (o: Record<string, unknown>) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), endpoint: 'mention-webhook', ...o }));
  try {
    if (!requestChanges(before, after, bots).asked.some((a) => a.bot === SOWBOT)) return;
    const users = ((await store.get('users', { type: 'json' })) as RosterUser[] | null) ?? [];
    const items = newSowbotMentions(before, after, bots, users);
    if (!items.length) return;
    let owned: string[] | null;
    try {
      owned = await claim(store, items.map((i) => i.updateId));
    } catch {
      owned = null;
    }
    if (owned === null) return log({ event: 'skipped', reason: 'dedupe store unavailable', count: items.length });
    const mentions = items.filter((i) => owned.includes(i.updateId));
    if (!mentions.length) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: auth },
        body: JSON.stringify({ source: 'mention', mentions, requestedBy: mentions[0].by }),
        signal: ctrl.signal,
      });
      log({ event: 'sent', count: mentions.length, webhookStatus: res.status });
    } catch {
      log({ event: 'failed', count: mentions.length, error: 'timeout or network error' });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    log({ event: 'failed', error: 'internal' });
  }
}
