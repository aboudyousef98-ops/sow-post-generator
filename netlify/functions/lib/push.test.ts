import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxItem } from './notify';
import { zoneClock } from './popPlan';
import { MAX_DEVICES, allowedEndpoint, deliverPush, flushPush, pushConfig, saveSubscription, type PushSub } from './push';
import { TEST_SESSION_SECRET, sessionCookie } from './testSession';

const send = vi.hoisted(() => vi.fn());
vi.mock('web-push', () => ({ default: { sendNotification: send } }));

class FakeStore {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `e-${key}-${JSON.stringify(this.data.get(key))}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}
const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));
vi.mock('./webhook', () => ({ sendWebhook: () => Promise.resolve() }));

// Placeholders of the right shape — NOT keys. web-push is mocked.
const ENV = { VAPID_PUBLIC_KEY: 'A'.repeat(87), VAPID_PRIVATE_KEY: 'B'.repeat(43), VAPID_SUBJECT: 'mailto:ops@example.test' };
const stubVapid = () => Object.entries(ENV).forEach(([k, v]) => vi.stubEnv(k, v));
const unstubbed = () => Object.keys(ENV).forEach((k) => vi.stubEnv(k, ''));

const NOW = new Date('2026-12-09T12:00:00.000Z'); // 15:00 in Amman
const iso = (min = 0) => new Date(NOW.getTime() + min * 60_000).toISOString();
const USERS = [
  { username: 'aboud', displayName: 'Aboud', role: 'admin' },
  { username: 'omar', displayName: 'Omar', role: 'member' },
];
const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  id, type: 'status', projectId: 'p1', projectName: 'Smith', projectIds: ['p1'], actor: 'Omar', bot: false,
  text: `text ${id}`, at: iso(-1), firstAt: iso(-1), count: 1, sources: [id], popup: 'instant', popKey: id,
  target: 'activity', ...over,
});
const FCM = 'https://fcm.googleapis.com/fcm/send/one';
const sub = (deviceId: string, endpoint = FCM): PushSub => ({ deviceId, endpoint, keys: { p256dh: 'p', auth: 'a' }, createdAt: iso(-60) });
const sent = () => send.mock.calls.map(([to, body]) => ({ to: to.endpoint, ...JSON.parse(body) }));
const subsOf = (u: string) => ((store.data.get(`push-subs:${u}`) as PushSub[] | undefined) ?? []).map((s) => s.deviceId);

/** A subscribed person whose inbox is then filled. */
async function subscribed(items: InboxItem[], user = 'aboud') {
  await saveSubscription(store, user, sub('device-01'), NOW);
  store.data.set(`inbox:${user}`, items);
}

beforeEach(() => {
  store.data.clear();
  store.data.set('users', USERS);
  send.mockReset();
  send.mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('configuration', () => {
  it('needs all three env vars, well-formed', () => {
    expect(pushConfig(ENV)).toEqual({ publicKey: ENV.VAPID_PUBLIC_KEY, privateKey: ENV.VAPID_PRIVATE_KEY, subject: ENV.VAPID_SUBJECT });
    for (const name of Object.keys(ENV)) expect(pushConfig({ ...ENV, [name]: '' })).toBeNull();
    expect(pushConfig({ ...ENV, VAPID_PUBLIC_KEY: 'short' })).toBeNull();
    expect(pushConfig({ ...ENV, VAPID_SUBJECT: 'ops@example.test' })).toBeNull();
  });

  it('unconfigured: delivery and the flush are silent no-ops', async () => {
    await subscribed([]);
    store.data.set('inbox:aboud', [item('n1')]);
    await deliverPush(store, ['aboud'], { now: NOW, env: {} });
    await flushPush(store, { now: NOW, env: {} });
    expect(send).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('endpoint allowlist', () => {
  it('accepts the four real push services', () => {
    for (const url of [
      FCM,
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
    ]) {
      expect(allowedEndpoint(url), url).toBe(true);
    }
  });

  it('rejects everything else, look-alikes included', () => {
    for (const url of [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://evil.test/x',
      'https://fcm.googleapis.com.evil.test/x',
      'https://evilpush.apple.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://user:pw@fcm.googleapis.com/x',
      'https://127.0.0.1/x',
      'not a url',
    ]) {
      expect(allowedEndpoint(url), url).toBe(false);
    }
  });
});

describe('delivery', () => {
  it('sends instant items only, with the same tag a tab would use, once', async () => {
    await subscribed([item('n1'), item('n2', { popup: 'digest' }), item('n3', { popup: 'off' }), item('n4', { readAt: iso() })]);
    await deliverPush(store, ['aboud'], { now: NOW, env: ENV });
    expect(sent()).toEqual([{ to: FCM, title: 'text n1', body: 'Smith', tag: 'n1', projectId: 'p1', target: 'activity', itemId: 'n1' }]);
    expect(send.mock.calls[0][2]).toMatchObject({ vapidDetails: { subject: ENV.VAPID_SUBJECT }, timeout: 5000 });
    await deliverPush(store, ['aboud'], { now: NOW, env: ENV });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not replay what was already in the inbox when push was first enabled', async () => {
    store.data.set('inbox:aboud', [item('old')]);
    await saveSubscription(store, 'aboud', sub('device-01'), NOW);
    await deliverPush(store, ['aboud'], { now: NOW, env: ENV });
    expect(send).not.toHaveBeenCalled();
  });

  it('drops a subscription the service reports gone (404/410), keeps it on other errors', async () => {
    await saveSubscription(store, 'aboud', sub('device-01'), NOW);
    await saveSubscription(store, 'aboud', sub('device-02', `${FCM}-two`), NOW);
    await saveSubscription(store, 'aboud', sub('device-03', `${FCM}-three`), NOW);
    store.data.set('inbox:aboud', [item('n1')]);
    send.mockImplementation(async (to: { endpoint: string }) => {
      if (to.endpoint === FCM) throw Object.assign(new Error('gone'), { statusCode: 410 });
      if (to.endpoint.endsWith('two')) throw Object.assign(new Error('missing'), { statusCode: 404 });
      throw Object.assign(new Error('busy'), { statusCode: 500 });
    });
    await expect(deliverPush(store, ['aboud'], { now: NOW, env: ENV })).resolves.toBeUndefined();
    expect(subsOf('aboud')).toEqual(['device-03']);
    expect(String(vi.mocked(console.error).mock.calls)).not.toContain('https://');
  });

  it('one subscription per device, capped, and a browser moves to whoever enabled it last', async () => {
    await saveSubscription(store, 'aboud', sub('device-01'), NOW);
    await saveSubscription(store, 'aboud', sub('device-01', `${FCM}-renewed`), NOW);
    expect(subsOf('aboud')).toEqual(['device-01']);
    await saveSubscription(store, 'omar', sub('device-09', `${FCM}-renewed`), NOW);
    expect(subsOf('aboud')).toEqual([]);
    for (let i = 0; i < MAX_DEVICES + 2; i++) await saveSubscription(store, 'omar', sub(`device-1${i}`, `${FCM}-${i}`), NOW);
    expect(subsOf('omar')).toHaveLength(MAX_DEVICES);
  });
});

describe('scheduled flush', () => {
  it('holds a quiet-hour queue, then sends one summary when it ends', async () => {
    store.data.set('notify-prefs:aboud', { quietHours: { enabled: true, start: '14:00', end: '16:00' }, timezone: 'Asia/Amman' });
    await subscribed([item('n1', { popAfter: iso(60) }), item('n2', { popAfter: iso(60) })]);
    await flushPush(store, { now: NOW, env: ENV });
    await deliverPush(store, ['aboud'], { now: NOW, env: ENV });
    expect(send).not.toHaveBeenCalled();
    const after = new Date(iso(61));
    await flushPush(store, { now: after, env: ENV });
    expect(sent()).toMatchObject([{ title: '2 new notifications', tag: 'sow-summary' }]);
    await flushPush(store, { now: after, env: ENV });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends the digest once a day, after the digest hour in the person\'s zone', async () => {
    store.data.set('notify-prefs:aboud', { digestHour: 16, timezone: 'Asia/Amman' });
    await subscribed([item('c1', { popup: 'digest' }), item('c2', { popup: 'digest' })]);
    await flushPush(store, { now: NOW, env: ENV }); // 15:00
    expect(send).not.toHaveBeenCalled();
    await flushPush(store, { now: new Date(iso(70)), env: ENV });
    expect(sent()).toMatchObject([{ title: 'Daily digest: 2 updates', tag: 'sow-digest' }]);
    store.data.set('inbox:aboud', [item('c3', { popup: 'digest', at: iso(75) })]);
    await flushPush(store, { now: new Date(iso(80)), env: ENV });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('judges the day in the given zone', () => {
    expect(zoneClock('Asia/Amman')(new Date('2026-12-09T22:30:00Z'))).toEqual({ day: '2026-12-10', hour: 1 });
  });

  it('the scheduled function runs on a cron and survives missing env', async () => {
    unstubbed();
    const mod = await import('../push-flush.mts');
    expect(mod.config.schedule).toBe('*/5 * * * *');
    expect((await mod.default()).status).toBe(204);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('routes and the write hook', () => {
  const SITE = 'https://example.test';
  // `as` is who is signed in (null = nobody). Both lanes are session-guarded,
  // and the notifications routes take the user from the session, not ?user=.
  const request = (path: string, method = 'GET', body?: unknown, as: string | null = 'omar') =>
    new Request(`${SITE}/api/tok/${path}`, {
      method,
      headers: {
        origin: SITE,
        'Content-Type': 'application/json',
        ...(as ? { cookie: sessionCookie(as) } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const call = async (path: string, method?: string, body?: unknown, as: string | null = 'omar') =>
    (await import('../notifications.mts')).default(request(`notifications/${path}`, method, body, as));
  const body = { deviceId: 'device-01', endpoint: FCM, keys: { p256dh: 'abc', auth: 'def' }, timezone: 'Europe/Paris' };

  beforeEach(() => {
    vi.stubEnv('ALLOWED_ORIGINS', SITE);
    vi.stubEnv('API_PATH_TOKEN', 'tok');
    vi.stubEnv('SESSION_SECRET', TEST_SESSION_SECRET);
  });

  it('serves the public key only — never the private one', async () => {
    stubVapid();
    const text = await (await call('push-config?user=aboud')).text();
    expect(JSON.parse(text)).toEqual({ configured: true, publicKey: ENV.VAPID_PUBLIC_KEY });
    expect(text).not.toContain(ENV.VAPID_PRIVATE_KEY);
  });

  it('missing env: says so, refuses to subscribe, still lets you unsubscribe', async () => {
    unstubbed();
    expect(await (await call('push-config?user=aboud')).json()).toEqual({ configured: false, publicKey: null });
    expect((await call('push-subscription?user=aboud', 'POST', body)).status).toBe(503);
    expect((await call('push-subscription?user=aboud', 'DELETE', { deviceId: 'device-01' })).status).toBe(200);
  });

  it('subscribes and unsubscribes only the signed-in user, and rejects unknown services', async () => {
    stubVapid();
    expect((await call('push-subscription', 'POST', { ...body, endpoint: 'https://evil.test/x' }, 'aboud')).status).toBe(400);
    expect((await call('push-subscription', 'POST', body, null)).status).toBe(401);
    expect((await call('push-subscription', 'POST', body, 'nobody')).status).toBe(401);
    expect((await call('push-subscription', 'POST', body, 'aboud')).status).toBe(200);
    expect(subsOf('aboud')).toEqual(['device-01']);
    // Omar cannot unsubscribe Aboud's device — even by naming him.
    await call('push-subscription?user=aboud', 'DELETE', { deviceId: 'device-01' }, 'omar');
    expect(subsOf('aboud')).toEqual(['device-01']);
    await call('push-subscription', 'DELETE', { deviceId: 'device-01' }, 'aboud');
    expect(subsOf('aboud')).toEqual([]);
  });

  it('ignores ?user= on subscribe — a device is bound to the session, not the query', async () => {
    stubVapid();
    expect((await call('push-subscription?user=aboud', 'POST', body, 'omar')).status).toBe(200);
    expect(subsOf('omar')).toEqual(['device-01']);
    expect(subsOf('aboud')).toEqual([]);
  });

  it('a board PUT pushes to the person it concerns — and succeeds if the push fails', async () => {
    stubVapid();
    send.mockRejectedValue(new Error('offline'));
    await saveSubscription(store, 'aboud', sub('device-01'));
    const row = { id: 'p1', name: 'Smith', coordinator: 'Aboud', statusId: 's1', updatedAt: '2026-01-01T00:00:00.000Z' };
    const t = new Date().toISOString();
    store.data.set('board', { projects: [row], labels: [], activity: [], updates: [] });
    const res = await (await import('../board.mts')).default(
      request('board', 'PUT', {
        projects: [{ ...row, statusId: 's2', updatedAt: t }],
        labels: [],
        activity: [{ id: 'a1', projectId: 'p1', actor: 'Omar', action: 'update', changes: {}, at: t }],
        updates: [],
      }),
    );
    expect(res.status).toBe(200);
    // Quiet hours are off by default, so this is due at once.
    expect(sent()).toMatchObject([{ to: FCM, projectId: 'p1', target: 'activity' }]);
  });
});
