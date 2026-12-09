// Web Push, browser side (11b): turn it on or off for THIS device. Nothing here
// runs on page load — the service worker is registered by the button only.

import { pushRequest } from './notifications';

const DEVICE_KEY = 'sowpost.device.v1';
/** Present while push is on in this browser; read by the tab pop-ups. */
const ON_KEY = 'sowpost.push.v1';

export interface PushDevice {
  user: string;
  deviceId: string;
  /** Apple: the service worker shows every push, so tabs stay quiet. */
  apple: boolean;
}

export function pushDevice(user: string): PushDevice | null {
  try {
    const on = JSON.parse(localStorage.getItem(ON_KEY) ?? 'null') as PushDevice | null;
    return on?.user === user ? on : null;
  } catch {
    return null;
  }
}

export const pushSupported = () =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** iPhone / iPad in a browser tab, where push needs Add to Home Screen first. */
export function needsHomeScreen(): boolean {
  // iPadOS calls itself a Mac; the touch points give it away.
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1);
  const installed =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true;
  return ios && !installed;
}

function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export const fetchPushConfig = (user: string) =>
  pushRequest<{ configured: boolean; publicKey: string | null }>('push-config', user);

/** Call straight from a click: the permission prompt needs the gesture. */
export async function enablePush(user: string, publicKey: string): Promise<'on' | 'denied'> {
  if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  // A subscription made with an older key cannot be reused.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const { endpoint, keys } = sub.toJSON();
  const id = deviceId();
  try {
    await pushRequest('push-subscription', user, {
      method: 'POST',
      body: { deviceId: id, endpoint, keys, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    });
  } catch (e) {
    await sub.unsubscribe();
    throw e;
  }
  const on: PushDevice = { user, deviceId: id, apple: new URL(sub.endpoint).hostname.endsWith('.push.apple.com') };
  localStorage.setItem(ON_KEY, JSON.stringify(on));
  return 'on';
}

/** Also run on logout. Does nothing where push was never on. */
export async function disablePush(user: string): Promise<void> {
  const on = pushDevice(user);
  if (!on) return;
  localStorage.removeItem(ON_KEY);
  // Tab pop-ups start over silently instead of replaying what push delivered.
  localStorage.removeItem(`sowpost.popped.v1.${user}`);
  // Browser first: even if the server call fails, nothing can arrive.
  const registration = await navigator.serviceWorker?.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
  await pushRequest('push-subscription', user, { method: 'DELETE', body: { deviceId: on.deviceId } });
}
