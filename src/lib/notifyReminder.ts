// "Turn on notifications?" reminder: which variant a device needs, and when it
// may come back after a "No". Pure logic; the card itself is a component.

import type { Permission } from './desktopNotify';

export const REMIND_EVERY_MS = 15 * 24 * 60 * 60 * 1000;

export type ReminderKind = 'ask' | 'push' | 'blocked';

/** What to remind about on this device, or null when notifications are on / cannot be turned on. */
export function reminderKind(s: { permission: Permission; pushAvailable: boolean; pushOn: boolean }): ReminderKind | null {
  if (s.permission === 'default') return 'ask';
  if (s.permission === 'denied') return 'blocked';
  if (s.permission === 'granted') return s.pushAvailable && !s.pushOn ? 'push' : null;
  return null;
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
