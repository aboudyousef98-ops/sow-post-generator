// Web Push (11b): the same pop-ups as an open tab, for when there is no tab.
//
// Nothing here decides who hears what — lib/notify.ts already did, and
// lib/popPlan.ts picks the moment. This file only stores each person's devices
// and delivers. Server only: it imports `web-push`.
//
// Off unless all three VAPID env vars are set and well-formed; then every
// entry point is a quiet no-op. Delivery never fails the write behind it.
// A push endpoint is a capability URL: never log one.

import webpush from 'web-push';
import { type InboxItem, type NotifyStore, type NotifyUser, type StoredPrefs, inboxKey, loadPrefs, prefsKey } from './notify';
import { type Pop, type PopState, planPops, zoneClock } from './popPlan';
import { getSowpostStoreStrong } from './store';

type Env = Record<string, string | undefined>;

export interface PushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const base64urlBytes = (s: string) => (/^[A-Za-z0-9_-]+$/.test(s) ? Buffer.from(s, 'base64url').length : 0);

/** null = push is not configured (any var missing or malformed). */
export function pushConfig(env: Env = process.env): PushConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? '';
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? '';
  const subject = env.VAPID_SUBJECT?.trim() ?? '';
  if (base64urlBytes(publicKey) !== 65 || base64urlBytes(privateKey) !== 32) return null;
  if (!/^(mailto:.+@.+|https:\/\/.+)$/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

/**
 * The server POSTs to whatever URL a subscription names, and the browser lane
 * has no real login — so only the real push services are ever accepted.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com'];
const PUSH_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

export function allowedEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  return PUSH_HOSTS.includes(url.hostname) || PUSH_SUFFIXES.some((s) => url.hostname.endsWith(s));
}

export interface PushSub {
  /** Random id the browser keeps: one subscription per device. */
  deviceId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  timezone?: string;
  createdAt: string;
}

export const MAX_DEVICES = 10;
export const subsKey = (username: string) => `push-subs:${username}`;
export const pushStateKey = (username: string) => `push-state:${username}`;

/** Compare-and-swap one JSON blob. `change` may return null for "no write". */
async function casUpdate<T>(store: NotifyStore, key: string, change: (current: T | null) => T | null): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata(key, { type: 'json' })) as { data: T | null; etag?: string } | null;
    const next = change(existing?.data ?? null);
    if (next === null) return;
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = (await store.setJSON(key, next, cond)) as { modified?: boolean };
    if (res.modified || (existing && !existing.etag)) return;
  }
  throw new Error('push write conflict');
}

export async function loadSubs(store: NotifyStore, username: string): Promise<PushSub[]> {
  return ((await store.get(subsKey(username), { type: 'json' })) as PushSub[] | null) ?? [];
}

async function dropSubs(store: NotifyStore, username: string, drop: (s: PushSub) => boolean): Promise<void> {
  await casUpdate<PushSub[]>(store, subsKey(username), (subs) => (subs?.some(drop) ? subs.filter((s) => !drop(s)) : null));
}

export const removeDevice = (store: NotifyStore, username: string, deviceId: string) =>
  dropSubs(store, username, (s) => s.deviceId === deviceId);

export async function saveSubscription(
  store: NotifyStore,
  username: string,
  sub: PushSub,
  now: Date = new Date(),
): Promise<void> {
  // A browser belongs to whoever last enabled push on it.
  const users = ((await store.get('users', { type: 'json' })) as NotifyUser[] | null) ?? [];
  for (const u of users) {
    if (u.username !== username) await dropSubs(store, u.username, (s) => s.endpoint === sub.endpoint);
  }
  // First device: what is already in the inbox is not news. Anything quiet
  // hours are still holding stays queued.
  if (!(await loadSubs(store, username)).length) {
    const items = ((await store.get(inboxKey(username), { type: 'json' })) as InboxItem[] | null) ?? [];
    const seen = items.filter((i) => !i.popAfter || Date.parse(i.popAfter) <= now.getTime()).map((i) => i.popKey);
    await casUpdate<PopState>(store, pushStateKey(username), (state) => ({ ...state, popped: seen.slice(0, 600) }));
  }
  await casUpdate<PushSub[]>(store, subsKey(username), (subs) =>
    [...(subs ?? []).filter((s) => s.deviceId !== sub.deviceId && s.endpoint !== sub.endpoint), sub].slice(-MAX_DEVICES),
  );
}

/** What public/sw.js receives. */
export interface PushPayload {
  title: string;
  body: string;
  tag: string;
  projectId?: string;
  target?: InboxItem['target'];
  itemId?: string;
}

const payloadOf = (pop: Pop<InboxItem>): PushPayload => ({
  title: pop.title.slice(0, 200),
  body: pop.body.slice(0, 300),
  tag: pop.tag,
  ...(pop.item ? { projectId: pop.item.projectId, target: pop.item.target, itemId: pop.item.id } : {}),
});

const log = (now: Date, error: string) => console.error(JSON.stringify({ at: now.toISOString(), endpoint: 'push', error }));

async function deliverTo(
  store: NotifyStore,
  username: string,
  config: PushConfig,
  now: Date,
  digest: boolean,
): Promise<void> {
  const subs = await loadSubs(store, username);
  if (!subs.length) return;
  const [prefs, own, items] = await Promise.all([
    loadPrefs(store, username),
    store.get(prefsKey(username), { type: 'json' }) as Promise<StoredPrefs | null>,
    store.get(inboxKey(username), { type: 'json' }) as Promise<InboxItem[] | null>,
  ]);
  // Their saved zone, else the zone of the newest device.
  const timezone = own?.timezone ?? [...subs].reverse().find((s) => s.timezone)?.timezone ?? prefs.timezone;

  // Claim BEFORE sending: a write and the scheduled flush can run at once, and
  // a missed push (it is still in the inbox) beats a repeated one.
  let pops: Pop<InboxItem>[] = [];
  await casUpdate<PopState>(store, pushStateKey(username), (state) => {
    const plan = planPops(items ?? [], state, { ...prefs, timezone }, now, { clock: zoneClock(timezone), digest });
    pops = plan.pops;
    return JSON.stringify(plan.state) === JSON.stringify(state) ? null : plan.state;
  });
  if (!pops.length) return;

  const dead = new Set<string>();
  await Promise.all(
    subs.flatMap((sub) =>
      pops.map(async (pop) => {
        if (!allowedEndpoint(sub.endpoint)) return void dead.add(sub.endpoint);
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: sub.keys },
            JSON.stringify(payloadOf(pop)),
            { vapidDetails: config, TTL: 24 * 60 * 60, timeout: 5000 },
          );
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          // Gone: the browser unsubscribed or the subscription expired.
          if (status === 404 || status === 410) dead.add(sub.endpoint);
          else log(now, `send failed (${status ?? 'no response'})`);
        }
      }),
    ),
  );
  if (dead.size) await dropSubs(store, username, (s) => dead.has(s.endpoint));
}

/** Push whatever is due to these people. Never throws. */
export async function deliverPush(
  store: NotifyStore,
  usernames: string[],
  opts: { now?: Date; digest?: boolean; env?: Env } = {},
): Promise<void> {
  const config = pushConfig(opts.env);
  if (!config) return;
  const now = opts.now ?? new Date();
  await Promise.all(
    usernames.map((u) => deliverTo(store, u, config, now, opts.digest ?? false).catch((e) => log(now, String(e)))),
  );
}

/** The write lanes' hook: instant items only, for the inboxes that changed. */
export async function pushAfterWrite(usernames: string[]): Promise<void> {
  try {
    if (!usernames.length || !pushConfig()) return;
    // Strong: the inbox was written a moment ago.
    await deliverPush(getSowpostStoreStrong() as unknown as NotifyStore, usernames);
  } catch (e) {
    log(new Date(), String(e));
  }
}

/** The scheduled run: quiet-hour queues that have opened, and digests. */
export async function flushPush(store: NotifyStore, opts: { now?: Date; env?: Env } = {}): Promise<void> {
  if (!pushConfig(opts.env)) return;
  const users = ((await store.get('users', { type: 'json' })) as NotifyUser[] | null) ?? [];
  await deliverPush(store, users.filter((u) => !u.deletedAt).map((u) => u.username), { ...opts, digest: true });
}
