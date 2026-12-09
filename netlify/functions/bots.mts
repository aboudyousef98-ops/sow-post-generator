// /api/<token>/bots — the bot registry (multi-bot handles).
//
//   GET    /bots                    the registry (any signed-in browser: autocomplete needs it)
//   POST   /bots?user=   {name, handle}     ADMIN: create a bot = its account + its token
//   DELETE /bots/<handle>?user=             ADMIN: remove a bot
//
// Creating a bot makes a roster account for it (nobody knows its password: it
// cannot sign in) and mints an API token for that account with the existing
// token mechanism — SHA-256 at rest, prefix for display. The token VALUE is in
// the POST response exactly once; it is stored nowhere and logged nowhere.
//
// Removing a bot revokes its tokens, deactivates its account and drops it from
// the registry. Its open requests read as WITHDRAWN (not orphaned): nobody is
// left to answer them, and a bot later re-added under the same handle starts
// with an empty queue instead of inheriting old ones.
//
// The seeded `sowbot` (SOW Bot's existing account and tokens) cannot be removed
// here: that would cut off the live integration. Manage its tokens in Users.

import { z } from 'zod';
import { type Bot, BOTS_KEY, DEFAULT_BOTS, botUsernameFor, handleProblem } from './lib/bots';
import { generateTokenValue, mergeTokens, newTokenRecord, type TokenRecord } from './lib/botAuth';
import { generateTempPassword, hashPassword } from './lib/botUsers';
import { guardRequest, jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { getSowpostStoreStrong } from './lib/store';

interface UserRow {
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  deletedAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

type Store = ReturnType<typeof getSowpostStoreStrong>;

const CreateSchema = z.object({ name: z.string().trim().min(1).max(40), handle: z.string().trim().toLowerCase() }).strict();

/** Read-change-CAS one JSON blob. `change` returns the next value. */
async function cas<T>(store: Store, key: string, change: (current: T | null) => T): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata(key, { type: 'json' })) as { data: T | null; etag?: string } | null;
    const next = change(existing?.data ?? null);
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON(key, next, cond);
    if (res.modified || (existing && !existing.etag)) return next;
  }
  throw new Error(`write conflict on ${key}`);
}

/**
 * Who is asking, when it has to be an admin.
 *
 * TODO(sec/0-session-auth): like inboxUserFrom in notifications.mts, this trusts
 * the username the browser CLAIMS (?user=) — the browser lane has only the
 * shared team token. When sec/0-session-auth merges this MUST return the
 * session user from guardSession() and ignore ?user= entirely.
 */
async function adminFrom(req: Request, store: Store): Promise<UserRow | null> {
  const claimed = (new URL(req.url).searchParams.get('user') ?? '').trim().toLowerCase();
  const users = ((await store.get('users', { type: 'json' })) as UserRow[] | null) ?? [];
  const me = users.find((u) => u.username === claimed && !u.deletedAt);
  return me?.role === 'admin' ? me : null;
}

export default async (req: Request): Promise<Response> => {
  const guard = guardRequest(readGuardConfig(process.env), req);
  if (!guard.ok) return jsonResponse(guard.status ?? 403, { error: 'forbidden' }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const store = getSowpostStoreStrong();
  const handleInPath = decodeURIComponent(new URL(req.url).pathname.replace(/\/+$/, '').split('/bots')[1]?.replace(/^\//, '') ?? '');
  const registry = async () => ((await store.get(BOTS_KEY, { type: 'json' })) as Bot[] | null) ?? DEFAULT_BOTS;

  if (req.method === 'GET') return jsonResponse(200, { bots: await registry() }, cors);

  const admin = await adminFrom(req, store);
  if (!admin) return jsonResponse(403, { error: 'admin only' }, cors);

  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = CreateSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'name and handle are required' }, cors);
    const { name, handle } = parsed.data;

    const bots = await registry();
    const users = ((await store.get('users', { type: 'json' })) as UserRow[] | null) ?? [];
    const problem = handleProblem(handle, bots, users);
    if (problem === 'format') return jsonResponse(400, { error: 'handle: 2–30 characters, a–z 0–9 _ - only', code: 'handle_format' }, cors);
    if (problem === 'reserved') return jsonResponse(409, { error: `"${handle}" is reserved`, code: 'handle_reserved' }, cors);
    if (problem === 'taken') return jsonResponse(409, { error: `@${handle} is already a bot`, code: 'handle_taken' }, cors);
    if (problem === 'person') return jsonResponse(409, { error: `@${handle} is already a person's name`, code: 'handle_person' }, cors);
    const username = botUsernameFor(handle);
    const nameLower = name.toLowerCase();
    // A removed bot's own (deactivated) account may be reused by the same handle.
    const reusable = (u: UserRow) => u.username === username && !!u.deletedAt && u.bot === true;
    if (users.some((u) => !reusable(u) && (u.username === username || (!u.deletedAt && u.displayName?.trim().toLowerCase() === nameLower)))) {
      return jsonResponse(409, { error: `"${name}" is already used by an account`, code: 'name_taken' }, cors);
    }

    const now = new Date().toISOString();
    const token = generateTokenValue();
    const record = newTokenRecord(token, username, admin.username, `@${handle}`, now);
    const bot: Bot = { handle, name, username, createdAt: now, createdBy: admin.username };
    try {
      // The account's password is random and thrown away: bots do not sign in.
      // `pw` is the scrypt field sec/0 introduced; the legacy salt/passHash pair
      // is deliberately NOT written, so a bot account has no old-format
      // credential to fall back to.
      const pw = await hashPassword(generateTempPassword(32));
      const row: UserRow = { username, displayName: name, role: 'member', pw, bot: true, createdAt: now, updatedAt: now, schemaVersion: 1 };
      await cas<UserRow[]>(store, 'users', (current) => [...(current ?? []).filter((u) => u.username !== username), row]);
      await cas<TokenRecord[]>(store, 'tokens', (current) => mergeTokens(current ?? [], [record]));
      await cas<Bot[]>(store, BOTS_KEY, (current) => [...(current ?? DEFAULT_BOTS), bot]);
    } catch (e) {
      // Leave nothing half-made: no live token for a bot that does not exist.
      await cas<TokenRecord[]>(store, 'tokens', (current) => mergeTokens(current ?? [], [{ ...record, revokedAt: now }])).catch(() => {});
      await cas<UserRow[]>(store, 'users', (current) => (current ?? []).map((u) => (u.username === username ? { ...u, deletedAt: now, updatedAt: now } : u))).catch(() => {});
      console.error(JSON.stringify({ at: now, endpoint: 'bots', op: 'create', error: String(e) }));
      return jsonResponse(503, { error: 'conflict, retry' }, cors);
    }
    // The VALUE is logged nowhere — only its prefix.
    console.log(JSON.stringify({ at: now, endpoint: 'bots', op: 'create', handle, prefix: record.prefix }));
    return jsonResponse(200, { bot, token }, cors);
  }

  if (req.method === 'DELETE') {
    const bots = await registry();
    const bot = bots.find((b) => b.handle === handleInPath);
    if (!bot) return jsonResponse(404, { error: 'no such bot' }, cors);
    if (DEFAULT_BOTS.some((d) => d.handle === bot.handle)) {
      return jsonResponse(409, { error: 'the built-in SOW Bot cannot be removed here', code: 'builtin' }, cors);
    }
    const now = new Date().toISOString();
    await cas<TokenRecord[]>(store, 'tokens', (current) =>
      mergeTokens(
        current ?? [],
        (current ?? []).filter((t) => t.username === bot.username && !t.revokedAt).map((t) => ({ ...t, revokedAt: now, updatedAt: now })),
      ),
    );
    await cas<UserRow[]>(store, 'users', (current) =>
      (current ?? []).map((u) => (u.username === bot.username ? { ...u, deletedAt: now, updatedAt: now } : u)),
    );
    await cas<Bot[]>(store, BOTS_KEY, (current) => (current ?? DEFAULT_BOTS).filter((b) => b.handle !== bot.handle));
    console.log(JSON.stringify({ at: now, endpoint: 'bots', op: 'remove', handle: bot.handle, by: admin.username }));
    return jsonResponse(200, { ok: true }, cors);
  }

  return jsonResponse(405, { error: 'method not allowed' }, cors);
};
