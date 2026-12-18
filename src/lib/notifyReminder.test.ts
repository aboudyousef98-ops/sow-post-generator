// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  REMIND_EVERY_MS,
  blockedHelp,
  iosDeviceName,
  loadSnooze,
  noAnswerHelp,
  reminderDue,
  reminderKind,
  reminderPlatform,
  saveSnooze,
} from './notifyReminder';

const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('reminderKind', () => {
  const on = { pushAvailable: false, pushOn: false };
  it('unsupported -> nothing, even with push "available"', () => {
    expect(reminderKind({ permission: 'unsupported', pushAvailable: true, pushOn: false })).toBeNull();
  });
  it('default -> ask', () => {
    expect(reminderKind({ permission: 'default', ...on })).toBe('ask');
    expect(reminderKind({ permission: 'default', pushAvailable: true, pushOn: false })).toBe('ask');
  });
  it('denied -> blocked', () => {
    expect(reminderKind({ permission: 'denied', ...on })).toBe('blocked');
  });
  it('granted: push variant only when push is available and off', () => {
    expect(reminderKind({ permission: 'granted', pushAvailable: true, pushOn: false })).toBe('push');
    expect(reminderKind({ permission: 'granted', pushAvailable: true, pushOn: true })).toBeNull();
    expect(reminderKind({ permission: 'granted', pushAvailable: false, pushOn: false })).toBeNull();
    expect(reminderKind({ permission: 'granted', pushAvailable: false, pushOn: true })).toBeNull();
  });
});

describe('reminderKind install variant', () => {
  it('unsupported + needs Home Screen + push configured -> install', () => {
    expect(reminderKind({ permission: 'unsupported', pushAvailable: true, pushOn: false, needsHomeScreen: true })).toBe('install');
  });
  it('stays silent when push is not configured or the device is not an uninstalled iOS one', () => {
    expect(reminderKind({ permission: 'unsupported', pushAvailable: false, pushOn: false, needsHomeScreen: true })).toBeNull();
    expect(reminderKind({ permission: 'unsupported', pushAvailable: true, pushOn: false, needsHomeScreen: false })).toBeNull();
    expect(reminderKind({ permission: 'unsupported', pushAvailable: true, pushOn: false })).toBeNull();
  });
  it('the flag never changes a supported browser', () => {
    expect(reminderKind({ permission: 'default', pushAvailable: true, pushOn: false, needsHomeScreen: true })).toBe('ask');
  });
});

describe('reminderPlatform and wording', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
  const IPADOS = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36';
  const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0 Safari/537.36';
  it('picks the platform', () => {
    expect(reminderPlatform({ userAgent: IPHONE, maxTouchPoints: 5, coarsePointer: true })).toBe('ios');
    expect(reminderPlatform({ userAgent: IPADOS, maxTouchPoints: 5, coarsePointer: true })).toBe('ios');
    expect(reminderPlatform({ userAgent: ANDROID, maxTouchPoints: 5, coarsePointer: true })).toBe('android');
    expect(reminderPlatform({ userAgent: WIN, maxTouchPoints: 0, coarsePointer: false })).toBe('desktop');
    // A real Mac has no touch points.
    expect(reminderPlatform({ userAgent: IPADOS, maxTouchPoints: 0, coarsePointer: false })).toBe('desktop');
    // Touch-first with an unknown UA still gets phone steps.
    expect(reminderPlatform({ userAgent: WIN, maxTouchPoints: 1, coarsePointer: true })).toBe('android');
  });
  it('names the device', () => {
    expect(iosDeviceName(IPHONE)).toBe('iPhone');
    expect(iosDeviceName(IPADOS)).toBe('iPad');
    expect(iosDeviceName('Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X)')).toBe('iPad');
  });
  it('phones never mention the address bar or clicking; desktop keeps its text', () => {
    for (const p of ['ios', 'android'] as const) {
      for (const t of [blockedHelp(p), noAnswerHelp(p)]) {
        expect(t).not.toMatch(/address bar|click|sliders/i);
        expect(t).toMatch(/[Tt]ap|Settings/);
      }
    }
    expect(blockedHelp('ios')).toContain('Allow Notifications');
    expect(blockedHelp('android')).toContain('Site settings');
    expect(blockedHelp('desktop')).toContain('click the icon to the left of the address bar (lock or sliders)');
    expect(noAnswerHelp('desktop')).toContain('Click Yes again');
  });
});

describe('reminderDue', () => {
  const now = 1_800_000_000_000;
  it('never snoozed -> due', () => expect(reminderDue(null, now)).toBe(true));
  it('14 days ago -> not due', () => expect(reminderDue(now - 14 * DAY, now)).toBe(false));
  it('exactly 15 days ago -> due', () => {
    expect(REMIND_EVERY_MS).toBe(15 * DAY);
    expect(reminderDue(now - REMIND_EVERY_MS, now)).toBe(true);
    expect(reminderDue(now - REMIND_EVERY_MS + 1, now)).toBe(false);
  });
  it('a timestamp in the future (clock changed) -> due', () => expect(reminderDue(now + DAY, now)).toBe(true));
});

describe('snooze storage', () => {
  it('round-trips and is per user', () => {
    expect(loadSnooze('aboud')).toBeNull();
    saveSnooze('aboud', 123);
    expect(loadSnooze('aboud')).toBe(123);
    expect(loadSnooze('omar')).toBeNull();
    expect(localStorage.getItem('sowpost.notifReminder.v1.aboud')).toBe('{"at":123}');
  });
  it('corrupt or non-finite entries read as never snoozed', () => {
    for (const raw of ['{nope', 'null', '{"at":"x"}', '{"at":null}', '[]', '42']) {
      localStorage.setItem('sowpost.notifReminder.v1.aboud', raw);
      expect(loadSnooze('aboud')).toBeNull();
    }
  });
  it('storage that throws is swallowed', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(loadSnooze('aboud')).toBeNull();
    expect(() => saveSnooze('aboud', 1)).not.toThrow();
  });
});
