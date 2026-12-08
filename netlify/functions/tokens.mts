// GET/POST /api/<token>/tokens — API-token management for the Users screen
// (Aboud 2026-11-23, item 14). Browser-facing (not the bearer lane — that is
// for machine clients).
//
// ADMIN SESSION REQUIRED, on every method (2026-12-09). The Origin + path token
// are public — the token ships in the JS bundle — so on their own they prove
// nothing; until the session guard, anyone who opened the site could mint a
// bearer token for ANY username, an admin's included. Now the caller must hold
// a signed session cookie whose LIVE role is admin (lib/sessionGuard).
//
// GET    → list every token, display-safe (prefix/username/dates). Never a hash.
// POST   { username, label? }  → mint a token, store its hash, return the VALUE
//          exactly once (`{ token }`). The value is never retrievable again.
//          `username` must be a LIVE roster user (an unknown or archived name is
//          a 400 — such a token could never authenticate, and a typo would
//          otherwise mint a dead credential nobody notices). `createdBy` is the
//          signed-in admin, taken from the session, never from the body.
// POST   { action:'revoke', id } → tombstone a token (revokedAt).

import { z } from 'zod';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { type StoredUser, findActiveUser, guardSession } from './lib/sessionGuard';
import { getSowpostStore, getSowpostStoreStrong } from './lib/store';
import {
  type TokenRecord,
  generateTokenValue,
  mergeTokens,
  newTokenRecord,
  toDisplay,
} from './lib/botAuth';

const GenerateSchema = z.object({ username: z.string().min(1), label: z.string().max(80).optional() }).strict();
const RevokeSchema = z.object({ action: z.literal('revoke'), id: z.string().min(1) }).strict();

async function readTokens(store: ReturnType<typeof getSowpostStore>) {
  return ((await store.get('tokens', { type: 'json' })) as TokenRecord[] | null) ?? [];
}

/** Read-merge-CAS write, mirroring board.mts. Returns the merged list or null on conflict. */
async function writeTokens(
  store: ReturnType<typeof getSowpostStore>,
  incoming: TokenRecord[],
): Promise<TokenRecord[] | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('tokens', { type: 'json' })) as
      | { data: TokenRecord[] | null; etag?: string }
      | null;
    const merged = mergeTokens(existing?.data ?? [], incoming);
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('tokens', merged, cond);
    if (res.modified || (existing && !existing.etag)) return merged;
  }
  return null;
}

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req, { admin: true });
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const store = getSowpostStoreStrong();

  if (req.method === 'GET') {
    const tokens = await readTokens(store);
    return jsonResponse(200, { tokens: tokens.map(toDisplay) }, cors);
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);

    const revoke = RevokeSchema.safeParse(body);
    if (revoke.success) {
      const existing = await readTokens(store);
      const rec = existing.find((t) => t.id === revoke.data.id);
      if (!rec) return jsonResponse(404, { error: 'no such token' }, cors);
      const now = new Date().toISOString();
      const merged = await writeTokens(store, [{ ...rec, revokedAt: now, updatedAt: now }]);
      if (!merged) return jsonResponse(503, { error: 'conflict, retry' }, cors);
      console.log(JSON.stringify({ at: now, endpoint: 'tokens', op: 'revoke', id: revoke.data.id.slice(0, 8), by: guard.user.username }));
      const out = merged.find((t) => t.id === revoke.data.id);
      return jsonResponse(200, { record: out ? toDisplay(out) : null }, cors);
    }

    const gen = GenerateSchema.safeParse(body);
    if (!gen.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    // The token acts AS this user, so it must be somebody who exists right now.
    // Stored under the roster's own spelling of the username: bearer auth
    // (lib/botAuth.authenticate) matches it exactly.
    const roster = ((await store.get('users', { type: 'json' })) as StoredUser[] | null) ?? [];
    const target = findActiveUser(roster, gen.data.username);
    if (!target) return jsonResponse(400, { error: 'no such active user — a token can only be created for a current team member' }, cors);
    const now = new Date().toISOString();
    const token = generateTokenValue();
    const record = newTokenRecord(token, target.username, guard.user.username, gen.data.label, now);
    const merged = await writeTokens(store, [record]);
    if (!merged) return jsonResponse(503, { error: 'conflict, retry' }, cors);
    // The token VALUE is logged NOWHERE — only its prefix, who it is for, and who minted it.
    console.log(JSON.stringify({ at: now, endpoint: 'tokens', op: 'generate', username: target.username, by: guard.user.username, prefix: record.prefix }));
    return jsonResponse(200, { token, record: toDisplay(record) }, cors);
  }

  return jsonResponse(405, { error: 'method not allowed' }, cors);
};
