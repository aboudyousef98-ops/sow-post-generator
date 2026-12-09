// @vitest-environment jsdom
// Web Push in the browser (11b): the service worker, the settings button, the
// tab/push de-duplication and click routing — all with fake browser APIs.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePrefs } from '../../netlify/functions/lib/notify';
import { planBesidePush } from '../lib/desktopNotify';
import type { InboxItem } from '../lib/notifications';
import { disablePush, pushDevice } from '../lib/webPush';
import NotificationBell from './NotificationBell';
import PushControl from './PushControl';

const publicFile = (name: string) => readFileSync(resolve(process.cwd(), 'public', name), 'utf8');

// ---- service worker --------------------------------------------------------

interface FakeWindow {
  url: string;
  focused: boolean;
  visibilityState: string;
  focus: () => Promise<void>;
  postMessage: ReturnType<typeof vi.fn>;
}
const win = (over: Partial<FakeWindow> = {}): FakeWindow => ({
  url: 'https://example.test/',
  focused: false,
  visibilityState: 'hidden',
  focus: vi.fn(() => Promise.resolve()),
  postMessage: vi.fn(),
  ...over,
});

function loadWorker(windows: FakeWindow[], endpoint = 'https://fcm.googleapis.com/x') {
  const listeners: Record<string, (e: unknown) => void> = {};
  const self = {
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
    clients: { matchAll: () => Promise.resolve(windows), openWindow: vi.fn(() => Promise.resolve()) },
    registration: {
      showNotification: vi.fn(() => Promise.resolve()),
      pushManager: { getSubscription: () => Promise.resolve({ endpoint }) },
    },
  };
  new Function('self', publicFile('sw.js'))(self);
  const fire = async (type: string, event: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return { self, listeners, fire };
}

const payload = { title: 'Omar moved Smith', body: 'Smith', tag: 'n1', projectId: 'p1', target: 'thread', itemId: 'n1' };
const pushEvent = { data: { json: () => payload } };

describe('service worker', () => {
  it('caches nothing: only push and click handlers', () => {
    expect(Object.keys(loadWorker([]).listeners).sort()).toEqual(['notificationclick', 'push']);
  });

  it('shows a push with the shared tag when nobody is looking', async () => {
    const { self, fire } = loadWorker([win({ visibilityState: 'visible' })]);
    await fire('push', pushEvent);
    expect(self.registration.showNotification).toHaveBeenCalledWith('Omar moved Smith', expect.objectContaining({ tag: 'n1' }));
  });

  it('stays quiet when a visible tab has focus — except on Apple, which requires showing', async () => {
    const watching = [win({ focused: true, visibilityState: 'visible' })];
    const chrome = loadWorker(watching);
    await chrome.fire('push', pushEvent);
    expect(chrome.self.registration.showNotification).not.toHaveBeenCalled();
    const apple = loadWorker(watching, 'https://web.push.apple.com/x');
    await apple.fire('push', pushEvent);
    expect(apple.self.registration.showNotification).toHaveBeenCalledTimes(1);
  });

  it('click focuses the open tab and tells it where to go', async () => {
    const docs = win({ url: 'https://example.test/api/docs' });
    const app = win();
    const { self, fire } = loadWorker([docs, app]);
    const close = vi.fn();
    await fire('notificationclick', { notification: { data: payload, close } });
    expect(close).toHaveBeenCalled();
    expect(app.focus).toHaveBeenCalled();
    expect(app.postMessage).toHaveBeenCalledWith({ type: 'sow-open', projectId: 'p1', target: 'thread', itemId: 'n1' });
    expect(docs.postMessage).not.toHaveBeenCalled();
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  it('click with no tab open opens the card; a summary opens the list', async () => {
    const { self, fire } = loadWorker([]);
    await fire('notificationclick', { notification: { data: payload, close: () => {} } });
    expect(self.clients.openWindow).toHaveBeenLastCalledWith('/?open=p1&target=thread&item=n1');
    await fire('notificationclick', { notification: { data: {}, close: () => {} } });
    expect(self.clients.openWindow).toHaveBeenLastCalledWith('/?open=list');
  });
});

describe('manifest', () => {
  it('is installable and every icon it names exists', () => {
    const manifest = JSON.parse(publicFile('manifest.webmanifest')) as { display: string; icons: { src: string }[] };
    expect(manifest.display).toBe('standalone');
    for (const icon of manifest.icons) expect(() => publicFile(icon.src.slice(1))).not.toThrow();
  });
});

// ---- tab side ---------------------------------------------------------------

describe('a focused tab beside push', () => {
  const now = new Date('2026-12-09T12:00:00.000Z');
  const item = (id: string, secondsAgo: number) =>
    ({
      id, popKey: id, popup: 'instant', text: id, projectName: 'Smith', projectId: 'p1', target: 'activity',
      at: new Date(now.getTime() - secondsAgo * 1000).toISOString(),
    }) as InboxItem;

  it('pops only what arrived while it had focus; older items were push\'s to show', () => {
    const plan = planBesidePush([item('new', 5), item('old', 600)], { popped: [] }, resolvePrefs(), now.getTime() - 60_000, now);
    expect(plan.pops.map((p) => p.tag)).toEqual(['new']);
    expect(plan.state.popped.sort()).toEqual(['new', 'old']);
  });
});

describe('settings button and click routing', () => {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  let configured = true;
  let subscribed = false;
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/x',
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: vi.fn(() => {
      subscribed = false;
      return Promise.resolve(true);
    }),
  };
  const registration = {
    pushManager: {
      getSubscription: () => Promise.resolve(subscribed ? subscription : null),
      subscribe: vi.fn(() => {
        subscribed = true;
        return Promise.resolve(subscription);
      }),
    },
  };
  let worker: EventTarget & { register: ReturnType<typeof vi.fn>; ready: unknown; getRegistration: () => unknown };
  const requestPermission = vi.fn(() => Promise.resolve('granted'));
  const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);

  beforeEach(() => {
    calls.length = 0;
    configured = true;
    subscribed = false;
    localStorage.clear();
    requestPermission.mockClear();
    worker = Object.assign(new EventTarget(), {
      register: vi.fn(() => Promise.resolve(registration)),
      ready: Promise.resolve(registration),
      getRegistration: () => Promise.resolve(registration),
    });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    vi.stubGlobal('PushManager', function () {});
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'default', requestPermission }));
    vi.stubGlobal('fetch', (url: string, init?: { method: string; body: string }) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init && JSON.parse(init.body) });
      if (url.includes('push-config')) return reply({ configured, publicKey: configured ? 'QUJD' : null });
      if (url.includes('/prefs')) return reply({ prefs: resolvePrefs(), stored: {} });
      return reply({ items: [], unread: 0, nextBefore: null });
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    window.history.replaceState(null, '', '/');
  });

  it('registers nothing until the button is pressed, then subscribes this device', async () => {
    render(<PushControl user="aboud" />);
    const enable = await screen.findByRole('button', { name: 'Enable push on this device' });
    expect(worker.register).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(enable);
    await screen.findByRole('button', { name: 'Turn off push on this device' });
    expect(worker.register).toHaveBeenCalledWith('/sw.js');
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({
      body: { endpoint: subscription.endpoint, keys: { p256dh: 'p', auth: 'a' } },
    });
    expect(pushDevice('aboud')).toMatchObject({ apple: false });
    expect(pushDevice('omar')).toBeNull();
  });

  it('turning it off (and logout) unsubscribes the browser and the server', async () => {
    render(<PushControl user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable push on this device' }));
    await screen.findByRole('button', { name: 'Turn off push on this device' });
    subscription.unsubscribe.mockClear();
    await disablePush('aboud');
    expect(subscription.unsubscribe).toHaveBeenCalled();
    expect(calls.some((c) => c.method === 'DELETE' && c.url.includes('push-subscription'))).toBe(true);
    expect(pushDevice('aboud')).toBeNull();
  });

  it('says "Push not configured" and offers no button', async () => {
    configured = false;
    render(<PushControl user="aboud" />);
    expect(await screen.findByText('Push not configured.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('tells an iPhone browser tab to Add to Home Screen first', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    render(<PushControl user="aboud" />);
    expect(await screen.findByText(/Add to Home Screen/)).toBeTruthy();
    vi.restoreAllMocks();
  });

  it('a message from the service worker opens that card', async () => {
    const onOpen = vi.fn();
    render(<NotificationBell user="aboud" onOpen={onOpen} />);
    worker.dispatchEvent(new MessageEvent('message', { data: { type: 'sow-open', projectId: 'p1', target: 'thread' } }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('p1', 'thread'));
  });

  it('?open= from a freshly opened window opens the card once and leaves the URL clean', async () => {
    window.history.replaceState(null, '', '/?open=p2&target=activity&item=n9');
    const onOpen = vi.fn();
    render(<NotificationBell user="aboud" onOpen={onOpen} />);
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(onOpen).toHaveBeenCalledWith('p2', 'activity');
    expect(window.location.search).toBe('');
  });
});
