// /api/<token>/users — the shared team roster (PLAN_server_login.md §3.3, Phase B).
//
// GET   any signed-in member → the roster WITHOUT password material.
// PUT   admin → metadata-only merge (display name, email, role, team, archive).
//       Credentials are never accepted from the browser; the stored ones are kept.
// POST  admin → { action:'create', … } or { action:'setPassword', … }.
//       Passwords are hashed here (scrypt) and never stored in plain text.
//
// Every write is a compare-and-swap on the `users` blob, as before.

import { z } from 'zod';
import { guardSession } from './lib/sessionGuard';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { hashPassword, MAX_PASSWORD_LENGTH } from './lib/password';
import { applyRosterPut, createUser, publicUser, setUserPassword, MIN_PASSWORD_LENGTH } from './lib/users';
import { TEAMS, type StoredUser } from './lib/sessionGuard';
import { type Bot, DEFAULT_BOTS, isReservedName } from './lib/bots';
import { getSowpostStoreStrong } from './lib/store';

const RosterUser = z
  .object({
    username: z.string().min(1).max(64),
    displayName: z.string().min(1).max(120),
    role: z.enum(['admin', 'member']),
    email: z.string().max(254).optional(),
    // A typo'd team is a 400, never a silent fall-back to SOW: the browser
    // gates SVT/Designer/Lead views on this value.
    team: z.enum(TEAMS).optional(),
    deletedAt: z.string().max(64).optional(),
    updatedAt: z.string().min(1).max(64),
  })
  .loose();
const PutSchema = z.object({ users: z.array(RosterUser).max(1000) }).strict();

const PasswordField = z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH);
const CreateSchema = z
  .object({
    action: z.literal('create'),
    username: z.string().min(1).max(64),
    displayName: z.string().min(1).max(120),
    role: z.enum(['admin', 'member']),
    email: z.string().max(254).optional(),
    team: z.enum(TEAMS).optional(),
    password: PasswordField,
  })
  .strict();
const SetPasswordSchema = z
  .object({
    action: z.literal('setPassword'),
    username: z.string().min(1).max(64),
    password: PasswordField,
  })
  .strict();
const PostSchema = z.discriminatedUnion('action', [CreateSchema, SetPasswordSchema]);

type Store = ReturnType<typeof getSowpostStoreStrong>;

async function readRoster(store: Store): Promise<{ data: StoredUser[]; etag?: string } | null> {
  const got = (await store.getWithMetadata('users', { type: 'json' })) as
    | { data: StoredUser[] | null; etag?: string }
    | null;
  return got ? { data: got.data ?? [], etag: got.etag } : null;
}

/**
 * "@sowbot" must always mean the bot, so no person may take a bot's handle (or
 * the "bot" alias). Only a NEW or CHANGED name is refused, so a roster that
 * somehow already holds one can still be saved.
 *
 * Used by BOTH write paths on purpose: item 10 only guarded PUT, because back
 * then PUT was also how accounts were created. sec/0 moved creation to
 * POST {action:'create'}, so guarding PUT alone would let a bot-named account
 * in through the front door.
 */
function reservedNameHit(
  rows: { username: string; displayName?: string }[],
  before: Map<string, StoredUser>,
  bots: Bot[],
): { value: string; field: 'username' | 'displayName' } | null {
  for (const row of rows) {
    const prev = before.get(row.username);
    for (const field of ['username', 'displayName'] as const) {
      const value = row[field];
      if (typeof value === 'string' && isReservedName(value, bots) && prev?.[field] !== value) return { value, field };
    }
  }
  return null;
}

/** The bot registry + the stored roster keyed by username, for the check above. */
async function nameContext(store: Store): Promise<{ bots: Bot[]; before: Map<string, StoredUser> }> {
  const bots = ((await store.get('bots', { type: 'json' })) as Bot[] | null) ?? DEFAULT_BOTS;
  const before = new Map(((await readRoster(store))?.data ?? []).map((u) => [u.username, u] as const));
  return { bots, before };
}

/** Read-modify-write with compare-and-swap. `apply` returns the value to answer with, or an error. */
async function casUsers<T>(
  store: Store,
  apply: (current: StoredUser[]) => { ok: true; users: StoredUser[]; value: T } | { ok: false; status: number; error: string },
): Promise<{ ok: true; value: T } | { ok: false; status: number; error: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await readRoster(store);
    const result = apply(existing?.data ?? []);
    if (!result.ok) return result;
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('users', result.users, cond);
    if (res.modified || (existing && !existing.etag)) return { ok: true, value: result.value };
  }
  return { ok: false, status: 503, error: 'conflict, retry' };
}

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const store = getSowpostStoreStrong();

  if (req.method === 'GET') {
    const roster = (await readRoster(store))?.data ?? [];
    return jsonResponse(200, { users: roster.map(publicUser) }, cors);
  }

  if (guard.user.role !== 'admin') return jsonResponse(403, { error: 'admin only' }, cors);

  if (req.method === 'PUT') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = PutSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    const { bots, before } = await nameContext(store);
    const hit = reservedNameHit(parsed.data.users, before, bots);
    if (hit) {
      return jsonResponse(400, { error: `"${hit.value}" is reserved for a bot`, code: 'reserved_name', field: hit.field }, cors);
    }

    const now = new Date().toISOString();
    const out = await casUsers(store, (current) => {
      const r = applyRosterPut(current, parsed.data.users, guard.user.username, now);
      return r.ok ? { ok: true, users: r.users, value: r.users } : { ok: false, status: r.status, error: r.error };
    });
    if (!out.ok) return jsonResponse(out.status, { error: out.error }, cors);
    console.log(JSON.stringify({ at: now, endpoint: 'users', op: 'roster-put', by: guard.user.username, n: parsed.data.users.length }));
    return jsonResponse(200, { users: out.value.map(publicUser) }, cors);
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = PostSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    const input = parsed.data;

    // Creating an account is the other way a person could end up bot-named.
    if (input.action === 'create') {
      const { bots, before } = await nameContext(store);
      const hit = reservedNameHit([{ username: input.username, displayName: input.displayName }], before, bots);
      if (hit) {
        return jsonResponse(400, { error: `"${hit.value}" is reserved for a bot`, code: 'reserved_name', field: hit.field }, cors);
      }
    }

    const now = new Date().toISOString();
    const pw = await hashPassword(input.password);

    const out =
      input.action === 'create'
        ? await casUsers(store, (current) => {
            const r = createUser(
              current,
              { username: input.username, displayName: input.displayName, role: input.role, email: input.email, team: input.team, pw },
              now,
            );
            return r.ok ? { ok: true, users: r.users, value: r.value } : { ok: false, status: r.status, error: r.error };
          })
        : await casUsers(store, (current) => {
            const r = setUserPassword(current, input.username, pw, now);
            return r.ok ? { ok: true, users: r.users, value: r.value } : { ok: false, status: r.status, error: r.error };
          });

    if (!out.ok) return jsonResponse(out.status, { error: out.error }, cors);
    console.log(JSON.stringify({ at: now, endpoint: 'users', op: input.action, by: guard.user.username, username: input.username }));
    return jsonResponse(200, { user: publicUser(out.value as StoredUser) }, cors);
  }

  return jsonResponse(405, { error: 'method not allowed' }, cors);
};
