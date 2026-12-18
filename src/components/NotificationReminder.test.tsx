// @vitest-environment jsdom
// The "turn on notifications" reminder card, with fake browser APIs as in webPush.test.tsx.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMIND_EVERY_MS } from '../lib/notifyReminder';
import NotificationReminder from './NotificationReminder';

const KEY = 'sowpost.notifReminder.v1.aboud';

describe('NotificationReminder', () => {
  const calls: { url: string; method: string }[] = [];
  let configured = true;
  let subscribeFails = false;
  let subscribed = false;
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/x',
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: vi.fn(() => Promise.resolve(true)),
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
  let worker: { register: ReturnType<typeof vi.fn>; ready: unknown };
  let requestPermission: ReturnType<typeof vi.fn>;
  const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);

  /** Install a fake Notification whose requestPermission answers `answer` and sets `permission` to it. */
  const fakeNotification = (permission: string, answer = 'granted') => {
    const N = Object.assign(function () {}, { permission });
    requestPermission = vi.fn(() => {
      N.permission = answer;
      return Promise.resolve(answer);
    });
    (N as unknown as { requestPermission: unknown }).requestPermission = requestPermission;
    vi.stubGlobal('Notification', N);
  };
  const daysAgo = (d: number) => localStorage.setItem(KEY, JSON.stringify({ at: Date.now() - d * 24 * 60 * 60 * 1000 }));
  const card = () => screen.queryByRole('region', { name: 'Notification reminder' });

  beforeEach(() => {
    calls.length = 0;
    configured = true;
    subscribeFails = false;
    subscribed = false;
    localStorage.clear();
    worker = { register: vi.fn(() => Promise.resolve(registration)), ready: Promise.resolve(registration) };
    registration.pushManager.subscribe.mockClear();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    vi.stubGlobal('PushManager', function () {});
    fakeNotification('default');
    vi.stubGlobal('fetch', (url: string, init?: { method: string }) => {
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.includes('push-config')) return reply({ configured, publicKey: configured ? 'QUJD' : null });
      if (url.includes('push-subscription') && subscribeFails) return Promise.reject(new Error('server down'));
      return reply({});
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    localStorage.clear();
  });

  it('default: shows the ask card; No hides it and stores the snooze', async () => {
    render(<NotificationReminder user="aboud" />);
    await screen.findByText('Turn on notifications?');
    expect(screen.getByRole('button', { name: 'Yes, turn on' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    expect(card()).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY)!).at).toBeTypeOf('number');
  });

  it('No still hides the card when localStorage throws', async () => {
    render(<NotificationReminder user="aboud" />);
    await screen.findByText('Turn on notifications?');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('private mode');
    });
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    expect(card()).toBeNull();
    vi.restoreAllMocks();
  });

  it('stays hidden inside 15 days and returns at 15 days, per user', async () => {
    daysAgo(14);
    const first = render(<NotificationReminder user="aboud" />);
    await act(() => Promise.resolve());
    expect(card()).toBeNull();
    first.unmount();
    daysAgo(15);
    render(<NotificationReminder user="aboud" />);
    await screen.findByText('Turn on notifications?');
    cleanup();
    daysAgo(1);
    render(<NotificationReminder user="omar" />);
    await screen.findByText('Turn on notifications?');
    expect(REMIND_EVERY_MS).toBe(15 * 24 * 60 * 60 * 1000);
  });

  it('snoozed: no card and no push-config request', async () => {
    daysAgo(1);
    render(<NotificationReminder user="aboud" />);
    await act(() => Promise.resolve());
    expect(card()).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('Yes asks for permission synchronously in the click, then subscribes and POSTs', async () => {
    render(<NotificationReminder user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn on' }));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await screen.findByText('Notifications are on.');
    expect(screen.getByRole('status').textContent).toBe('Notifications are on.');
    expect(worker.register).toHaveBeenCalledWith('/sw.js');
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('push-subscription'))).toBe(true);
  });

  it('the done message removes the card after a few seconds', async () => {
    render(<NotificationReminder user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn on' }));
    await screen.findByText('Notifications are on.');
    await waitFor(() => expect(card()).toBeNull(), { timeout: 6000 });
  }, 10000);

  it('Yes with push not configured only asks permission', async () => {
    configured = false;
    render(<NotificationReminder user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn on' }));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await screen.findByText('Notifications are on.');
    expect(worker.register).not.toHaveBeenCalled();
  });

  it('Yes answered "denied" switches to the blocked text', async () => {
    fakeNotification('default', 'denied');
    render(<NotificationReminder user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn on' }));
    await screen.findByText('Notifications are blocked');
    expect(screen.getByText(/Site settings/)).toBeTruthy();
  });

  it('a closed prompt (still default) leaves the ask card as it was', async () => {
    fakeNotification('default', 'default');
    render(<NotificationReminder user="aboud" />);
    const yes = await screen.findByRole('button', { name: 'Yes, turn on' });
    fireEvent.click(yes);
    await waitFor(() => expect((yes as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText('Turn on notifications?')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/did not turn them on/);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('No stays usable while the browser prompt is still open', async () => {
    render(<NotificationReminder user="aboud" />);
    const yes = await screen.findByRole('button', { name: 'Yes, turn on' });
    requestPermission.mockImplementation(() => new Promise(() => {})); // never answered
    fireEvent.click(yes);
    expect((yes as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    expect(card()).toBeNull();
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it('denied at load: blocked text; Got it snoozes', async () => {
    fakeNotification('denied');
    render(<NotificationReminder user="aboud" />);
    await screen.findByText(/Site settings/);
    // Blocked needs no push key, so it neither asks for one nor waits on one.
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(card()).toBeNull();
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it('granted + push on, or push unconfigured: nothing', async () => {
    fakeNotification('granted');
    localStorage.setItem('sowpost.push.v1', JSON.stringify({ user: 'aboud', deviceId: 'd', apple: false }));
    const first = render(<NotificationReminder user="aboud" />);
    await act(() => Promise.resolve());
    expect(card()).toBeNull();
    // Fully on is the everyday state: it must cost no request per page load.
    expect(calls).toEqual([]);
    first.unmount();
    localStorage.clear();
    configured = false;
    render(<NotificationReminder user="aboud" />);
    await waitFor(() => expect(calls.some((c) => c.url.includes('push-config'))).toBe(true));
    await act(() => Promise.resolve());
    expect(card()).toBeNull();
  });

  it('granted + push available but off: the push variant, and Yes subscribes', async () => {
    fakeNotification('granted');
    render(<NotificationReminder user="aboud" />);
    await screen.findByText('Get notifications when the tool is closed?');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, turn on' }));
    await screen.findByText('Notifications are on.');
    expect(registration.pushManager.subscribe).toHaveBeenCalled();
  });

  it('no Notification global: nothing rendered and no push-config request', async () => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis, 'Notification');
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    render(<NotificationReminder user="aboud" />);
    await act(() => Promise.resolve());
    expect(card()).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('push subscribe failing after grant: fallback message, snoozed', async () => {
    subscribeFails = true;
    render(<NotificationReminder user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn on' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Pop-ups are on while the tool is open.');
    expect(localStorage.getItem(KEY)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(card()).toBeNull();
  });

  it('a failure with permission not granted says try again and keeps the card', async () => {
    fakeNotification('default');
    requestPermission.mockImplementation(() => Promise.reject(new Error('boom')));
    configured = false;
    render(<NotificationReminder user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn on' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That did not work — try again.');
    expect(screen.getByRole('button', { name: 'Yes, turn on' })).toBeTruthy();
  });

  it('re-reads on focus: the card vanishes once notifications are fixed elsewhere', async () => {
    render(<NotificationReminder user="aboud" />);
    await screen.findByText('Turn on notifications?');
    fakeNotification('granted');
    configured = false;
    localStorage.setItem('sowpost.push.v1', JSON.stringify({ user: 'aboud', deviceId: 'd', apple: false }));
    fireEvent.focus(window);
    await waitFor(() => expect(card()).toBeNull());
  });
});
