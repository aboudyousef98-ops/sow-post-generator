// /api/<token>/notifications — one person's inbox and settings (11a).
//
//   GET  /notifications?user=&before=&limit=&etag=   list, newest first
//   POST /notifications/read?user=     {ids:[…]} | {all:true}
//   GET|PUT /notifications/prefs?user=
//   GET|PUT /notifications/defaults?user=            PUT is admin-only
//   GET  /notifications/push-config?user=            {configured, publicKey}
//   POST|DELETE /notifications/push-subscription?user=   this device (11b)
//
// Same guard as the rest of the browser lane: a server session (sec/0). WHO is
// asking comes from that session and nowhere else — `?user=` is ignored.

import { z } from 'zod';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { getSowpostStoreStrong } from './lib/store';
import {
  DEFAULTS_KEY,
  type InboxItem,
  type NotifyStore,
  type NotifyUser,
  type StoredPrefs,
  inboxKey,
  prefsKey,
  resolvePrefs,
  updateInbox,
} from './lib/notify';
import { allowedEndpoint, pushConfig, removeDevice, saveSubscription } from './lib/push';

/**
 * Whose inbox this request is for. Every route reads, marks and configures
 * ONLY this user.
 *
 * The username comes from the verified session, never from the request. It
 * used to be read from `?user=`, which — with only the shared team token on the
 * browser lane — let anyone holding that token read, mark or reconfigure any
 * teammate's inbox, and subscribe their devices to push. `?user=` is now
 * ignored entirely; the client still sends it, harmlessly.
 */
export async function inboxUserFrom(username: string, store: NotifyStore): Promise<NotifyUser | null> {
  const users = ((await store.get('users', { type: 'json' })) as NotifyUser[] | null) ?? [];
  return users.find((u) => u.username === username && !u.deletedAt) ?? null;
}

const Channel = z
  .object({ inbox: z.boolean(), popup: z.enum(['instant', 'digest', 'off']) })
  .partial()
  .strict();
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const PrefsSchema = z
  .object({
    types: z.object({ assigned: Channel, status: Channel, mention: Channel, comment: Channel, card: Channel }).partial().strict(),
    mutedProjects: z.array(z.string().min(1).max(80)).max(500),
    quietHours: z.object({ enabled: z.boolean(), start: HHMM, end: HHMM }).strict(),
    timezone: z.string().min(1).max(60),
    digestHour: z.number().int().min(0).max(23),
    botChanges: z.boolean(),
  })
  .partial()
  .strict();
const ReadSchema = z.union([
  z.object({ ids: z.array(z.string()).min(1).max(500) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

const DeviceId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const PushKey = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).max(200);
const SubscribeSchema = z
  .object({
    deviceId: DeviceId,
    endpoint: z.string().max(1000),
    keys: z.object({ p256dh: PushKey, auth: PushKey }).strict(),
    timezone: z.string().min(1).max(60).optional(),
  })
  .strict();
const UnsubscribeSchema = z.object({ deviceId: DeviceId }).strict();

const PAGE = 50;

export default async (req: Request): Promise<Response> => {
  const guard = await guardSession(readGuardConfig(process.env), req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const url = new URL(req.url);
  const op = url.pathname.replace(/\/+$/, '').split('/notifications')[1]?.replace(/^\//, '') ?? '';

  // Strong reads: "mark read" followed by a poll must not resurrect the item.
  const store = getSowpostStoreStrong() as unknown as NotifyStore;
  const user = await inboxUserFrom(guard.user.username, store);
  if (!user) return jsonResponse(401, { error: 'unknown user' }, cors);

  const body = async () => {
    const b = await readJsonBody(req);
    return b === 'too-large' ? null : b;
  };

  if (op === '' && req.method === 'GET') {
    const got = (await store.getWithMetadata(inboxKey(user.username), { type: 'json' })) as
      | { data: InboxItem[] | null; etag?: string }
      | null;
    const before = url.searchParams.get('before');
    const etag = got?.etag;
    if (!before && etag && url.searchParams.get('etag') === etag) {
      return jsonResponse(200, { unchanged: true, etag }, cors);
    }
    const all = got?.data ?? [];
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || PAGE, 1), 500);
    const older = before ? all.filter((i) => i.at < before) : all;
    const items = older.slice(0, limit);
    return jsonResponse(
      200,
      {
        // `sources` is bookkeeping; the client has no use for it.
        items: items.map((item) => ({ ...item, sources: undefined })),
        unread: all.filter((i) => !i.readAt).length,
        nextBefore: older.length > items.length ? items[items.length - 1].at : null,
        etag,
      },
      cors,
    );
  }

  if (op === 'read' && req.method === 'POST') {
    const parsed = ReadSchema.safeParse(await body());
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    const ids = 'ids' in parsed.data ? new Set(parsed.data.ids) : null;
    const now = new Date().toISOString();
    const items = await updateInbox(store, user.username, (current) => {
      if (!current.some((i) => !i.readAt && (!ids || ids.has(i.id)))) return null;
      return current.map((i) => (!i.readAt && (!ids || ids.has(i.id)) ? { ...i, readAt: now } : i));
    });
    return jsonResponse(200, { unread: items.filter((i) => !i.readAt).length }, cors);
  }

  if (op === 'push-config' && req.method === 'GET') {
    const config = pushConfig();
    // The public key is public by design; the private one never leaves here.
    return jsonResponse(200, { configured: !!config, publicKey: config?.publicKey ?? null }, cors);
  }

  if (op === 'push-subscription' && req.method === 'POST') {
    if (!pushConfig()) return jsonResponse(503, { error: 'push not configured' }, cors);
    const parsed = SubscribeSchema.safeParse(await body());
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    if (!allowedEndpoint(parsed.data.endpoint)) return jsonResponse(400, { error: 'unknown push service' }, cors);
    await saveSubscription(store, user.username, { ...parsed.data, createdAt: new Date().toISOString() });
    return jsonResponse(200, { ok: true }, cors);
  }

  // Works even when push is unconfigured: turning it off must always succeed.
  if (op === 'push-subscription' && req.method === 'DELETE') {
    const parsed = UnsubscribeSchema.safeParse(await body());
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    await removeDevice(store, user.username, parsed.data.deviceId);
    return jsonResponse(200, { ok: true }, cors);
  }

  if (op === 'prefs' || op === 'defaults') {
    const isDefaults = op === 'defaults';
    const storeKey = isDefaults ? DEFAULTS_KEY : prefsKey(user.username);
    // The stored layer and its etag, read together so `version` always names
    // exactly the `stored` we answer with. `version` is null when nothing is
    // stored yet or the store gives no etag (local emulator).
    const current = async () => {
      const got = (await store.getWithMetadata(storeKey, { type: 'json' })) as
        | { data: StoredPrefs | null; etag?: string }
        | null;
      const stored = got?.data ?? {};
      const defaults = isDefaults ? null : ((await store.get(DEFAULTS_KEY, { type: 'json' })) as StoredPrefs | null);
      return {
        prefs: isDefaults ? resolvePrefs(stored) : resolvePrefs(defaults, stored),
        stored,
        version: got?.etag ?? null,
        exists: !!got,
      };
    };

    if (req.method === 'PUT') {
      if (isDefaults && user.role !== 'admin') return jsonResponse(403, { error: 'admin only' }, cors);
      const parsed = PrefsSchema.safeParse(await body());
      if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
      // `?base=` is the version the sheet was loaded from (2026-12-18); it is a
      // query parameter because CORS only allows Content-Type as a header and
      // the JSON body is the stored object itself. `base=none` means "nothing
      // was stored when I loaded". No `base` = an older open tab: write as
      // before, so a deploy never breaks a sheet that is already open.
      const base = url.searchParams.get('base');
      if (base === null || base === '') {
        // The PUT is the whole stored layer: omitted keys fall back to defaults.
        await store.setJSON(storeKey, parsed.data);
      } else {
        const res = (await store.setJSON(
          storeKey,
          parsed.data,
          base === 'none' ? { onlyIfNew: true } : { onlyIfMatch: base },
        )) as { modified?: boolean };
        if (!res.modified) {
          const now = await current();
          // A blob that exists but carries no etag (local emulator) cannot be
          // compared: fall back to the unconditional write instead of locking
          // the sheet out forever.
          if (now.exists && !now.version) {
            await store.setJSON(storeKey, parsed.data);
          } else {
            return jsonResponse(409, { error: 'stale', prefs: now.prefs, stored: now.stored, version: now.version }, cors);
          }
        }
      }
    } else if (req.method !== 'GET') {
      return jsonResponse(405, { error: 'method not allowed' }, cors);
    }
    const { prefs, stored, version } = await current();
    return jsonResponse(200, { prefs, stored, version }, cors);
  }

  return jsonResponse(404, { error: 'not found' }, cors);
};
