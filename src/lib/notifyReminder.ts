// "Turn on notifications?" reminder: which variant a device needs, and when it
// may come back after a "No". Pure logic; the card itself is a component.

import type { Permission } from './desktopNotify';

export const REMIND_EVERY_MS = 15 * 24 * 60 * 60 * 1000;

export type ReminderKind = 'ask' | 'push' | 'blocked' | 'install';

/**
 * What to remind about on this device, or null when notifications are on / cannot be turned on.
 * 'install' (2026-12-18, phone parity): iPhone/iPad in a Safari tab have no Notification API at
 * all until the site is on the Home Screen, so `permission` reads 'unsupported' and the card used
 * to say nothing to exactly the people nobody had told. It needs the server to have push set up
 * (`pushAvailable`), otherwise an installed app could not be notified when closed either.
 */
export function reminderKind(s: {
  permission: Permission;
  pushAvailable: boolean;
  pushOn: boolean;
  needsHomeScreen?: boolean;
}): ReminderKind | null {
  if (s.permission === 'unsupported') return s.needsHomeScreen && s.pushAvailable ? 'install' : null;
  if (s.permission === 'default') return 'ask';
  if (s.permission === 'denied') return 'blocked';
  if (s.permission === 'granted') return s.pushAvailable && !s.pushOn ? 'push' : null;
  return null;
}

// ---- platform wording (2026-12-18) -------------------------------------------
// "Click the icon left of the address bar" is desktop Chrome. On a phone there is
// no such icon, so the blocked / no-answer hints name the phone's own steps.

export type ReminderPlatform = 'desktop' | 'android' | 'ios';

/** Pure: the device facts in, the wording family out. iPadOS calls itself a Mac; touch points give it away. */
export function reminderPlatform(d: { userAgent: string; maxTouchPoints: number; coarsePointer: boolean }): ReminderPlatform {
  const ua = d.userAgent;
  if (/iPad|iPhone|iPod/.test(ua) || (ua.includes('Mac') && d.maxTouchPoints > 1)) return 'ios';
  // Any other touch-first device (Android, or a phone that hides its UA) gets the Android steps.
  if (/Android/i.test(ua) || d.coarsePointer) return 'android';
  return 'desktop';
}

export function detectReminderPlatform(): ReminderPlatform {
  if (typeof navigator === 'undefined') return 'desktop';
  return reminderPlatform({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    coarsePointer: typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true,
  });
}

/** "iPad" for iPadOS, otherwise "iPhone". */
export function iosDeviceName(userAgent: string): 'iPhone' | 'iPad' {
  return /iPad/.test(userAgent) || (!/iPhone|iPod/.test(userAgent) && userAgent.includes('Mac')) ? 'iPad' : 'iPhone';
}

/** The "blocked" sentence, with the steps for this kind of device. The desktop text is unchanged. */
export function blockedHelp(platform: ReminderPlatform): string {
  if (platform === 'ios') {
    return 'Notifications are turned off for this app. To allow them: open the iPhone Settings app → Notifications → this app → Allow Notifications.';
  }
  if (platform === 'android') {
    return 'Your browser is blocking notifications for this site. To allow them: tap the lock icon (or ⋮ menu) → Permissions or Site settings → Notifications → Allow, then reload this page.';
  }
  return 'Your browser is blocking notifications for this site. To allow them: click the icon to the left of the address bar (lock or sliders) → Site settings → Notifications → Allow, then reload this page.';
}

/** Shown when Yes was tapped and the browser still did not turn them on. */
export function noAnswerHelp(platform: ReminderPlatform): string {
  if (platform === 'ios') {
    return 'It did not turn on. Tap Yes again and choose Allow — or open the Settings app → Notifications → this app → Allow Notifications.';
  }
  if (platform === 'android') {
    return 'The browser did not turn them on. Tap Yes again and choose Allow — or tap the lock icon (or ⋮ menu) → Site settings → Notifications.';
  }
  return 'The browser did not turn them on. Click Yes again and choose Allow — or use the icon to the left of the address bar → Site settings → Notifications.';
}

export function reminderDue(snoozedAt: number | null, now: number): boolean {
  if (snoozedAt === null) return true;
  // A timestamp in the future means the clock moved; do not stay silent for years.
  if (snoozedAt > now) return true;
  return now - snoozedAt >= REMIND_EVERY_MS;
}

// Per user AND per browser: the permission and the push subscription are both per browser.
const snoozeKey = (user: string) => `sowpost.notifReminder.v1.${user}`;

export function loadSnooze(user: string): number | null {
  try {
    const raw = localStorage.getItem(snoozeKey(user));
    if (!raw) return null;
    const at = (JSON.parse(raw) as { at?: unknown } | null)?.at;
    return typeof at === 'number' && Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

export function saveSnooze(user: string, now: number): void {
  try {
    localStorage.setItem(snoozeKey(user), JSON.stringify({ at: now }));
  } catch {
    // Private mode: the component keeps the snooze in memory for the page's life.
  }
}
