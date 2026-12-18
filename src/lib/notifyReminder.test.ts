// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REMIND_EVERY_MS, loadSnooze, reminderDue, reminderKind, saveSnooze } from './notifyReminder';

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
