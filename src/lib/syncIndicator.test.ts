// The sync indicator (lib/syncIndicator.ts) — one definition for the web top
// bar and the phone header / account sheet.
//
// Two halves:
//  1. Switch OFF parity: for every input, the output must equal what the
//     function returned at commit d4e763c (before Phase 3). The old body is
//     copied below, verbatim, as the oracle.
//  2. Switch ON (Phase 3, plan §2.6): the edit queue's states.

import { describe, expect, it } from 'vitest';
import {
  syncIndicator,
  syncIndicatorView,
  type SyncIndicator,
  type SyncIndicatorView,
  type SyncQueueInfo,
} from './syncIndicator';

// ---- the oracle: src/lib/syncIndicator.ts at d4e763c, verbatim ---------------
function oracleSyncIndicator(server: 'checking' | 'synced' | 'local', cacheOk: boolean): SyncIndicator {
  if (server === 'local') return 'not-saved';
  if (!cacheOk) return 'no-offline-copy';
  return server === 'checking' ? 'checking' : 'synced';
}

function oracleSyncIndicatorView(state: SyncIndicator, cacheOk = true): SyncIndicatorView {
  switch (state) {
    case 'checking':
      return { label: 'Synced', detail: 'Sync…', tone: 'off' };
    case 'synced':
      return { label: 'Synced', detail: 'Team synced', tone: 'ok' };
    case 'no-offline-copy':
      return {
        label: 'No offline copy',
        detail:
          'Saved to the team, but this device’s storage is full, so there is no offline copy here. Stay online while you work and tell Aboud.',
        tone: 'warn',
      };
    case 'not-saved':
      return {
        label: 'Not saved',
        detail: cacheOk
          ? 'NOT SAVED — your changes are only in this browser. Do not clear your cache; tell Aboud.'
          : 'NOT SAVED — your changes are not reaching the team, and this device’s storage is full, so they exist only on this open page. Do not close or reload it; tell Aboud.',
        tone: 'danger',
      };
  }
}
// -----------------------------------------------------------------------------

const STATES: SyncIndicator[] = ['checking', 'synced', 'no-offline-copy', 'not-saved'];
const SERVERS = ['checking', 'synced', 'local'] as const;
const BOOLS = [true, false];

/** Every queue shape a switch-OFF tab could conceivably pass (deltaOn false). */
const OFF_QUEUES: (SyncQueueInfo | undefined)[] = [undefined];
for (const pending of [0, 1, 5])
  for (const inFlight of [0, 2])
    for (const online of BOOLS)
      for (const stored of [true, false, undefined])
        OFF_QUEUES.push({ deltaOn: false, pending, inFlight, online, stored, mode: 'Sync mode: x' });

describe('switch OFF: identical to d4e763c for every input', () => {
  it('syncIndicator()', () => {
    for (const s of SERVERS) for (const c of BOOLS) expect(syncIndicator(s, c)).toBe(oracleSyncIndicator(s, c));
  });

  it('syncIndicatorView() — default argument, explicit cacheOk, and any deltaOn:false queue', () => {
    let checked = 0;
    for (const state of STATES) {
      expect(syncIndicatorView(state)).toStrictEqual(oracleSyncIndicatorView(state));
      for (const cacheOk of BOOLS) {
        for (const q of OFF_QUEUES) {
          expect(syncIndicatorView(state, cacheOk, q)).toStrictEqual(oracleSyncIndicatorView(state, cacheOk));
          checked++;
        }
      }
    }
    expect(checked).toBe(STATES.length * 2 * OFF_QUEUES.length);
  });

  it('carries no phone banner (the phone keeps building its own strip text)', () => {
    for (const state of STATES) for (const c of BOOLS) expect(syncIndicatorView(state, c)).not.toHaveProperty('banner');
  });
});

const on = (over: Partial<SyncQueueInfo> = {}): SyncQueueInfo => ({
  deltaOn: true,
  pending: 0,
  inFlight: 0,
  online: true,
  stored: true,
  ...over,
});

describe('switch ON: the queue states', () => {
  it('nothing queued, nothing wrong: the plain states (plus the mode line)', () => {
    expect(syncIndicatorView('synced', true, on())).toMatchObject({ label: 'Synced', detail: 'Team synced', tone: 'ok' });
    const v = syncIndicatorView('synced', true, on({ mode: 'Sync mode: changed fields' }));
    expect(v.detail).toBe('Team synced\nSync mode: changed fields');
    expect(syncIndicatorView('checking', true, on())).toMatchObject({ label: 'Synced', tone: 'off' });
  });

  it('"Saving…" while ops are in flight', () => {
    const v = syncIndicatorView('synced', true, on({ inFlight: 1, pending: 2 }));
    expect(v).toMatchObject({ label: 'Saving…', tone: 'off' });
    expect(v.detail).toMatch(/Saving 2 changes/);
    expect(syncIndicatorView('synced', true, on({ inFlight: 1 })).label).toBe('Saving…');
  });

  it('"Saving…" while queued and about to go (online, nothing failed)', () => {
    expect(syncIndicatorView('synced', true, on({ pending: 1 }))).toMatchObject({ label: 'Saving…', tone: 'off' });
    expect(syncIndicatorView('synced', true, on({ pending: 1 })).detail).toMatch(/Saving 1 change\b/);
  });

  it('"Offline · N waiting" (warn) when ops wait and the device is offline', () => {
    const v = syncIndicatorView('synced', true, on({ pending: 3, online: false }));
    expect(v).toMatchObject({ label: 'Offline · 3 waiting', tone: 'warn' });
    expect(v.detail).toMatch(/3 changes saved on this device, waiting for a connection/);
    expect(v.banner).toMatch(/^Offline · 3 waiting/);
    // Outranks a failed poll (offline means every request fails).
    expect(syncIndicatorView('not-saved', true, on({ pending: 1, online: false }))).toMatchObject({
      label: 'Offline · 1 waiting',
      tone: 'warn',
    });
    expect(syncIndicatorView('synced', true, on({ pending: 1, online: false })).detail).toMatch(/^1 change saved/);
  });

  it('offline with nothing waiting is just the plain state', () => {
    expect(syncIndicatorView('synced', true, on({ online: false }))).toMatchObject({ label: 'Synced', tone: 'ok' });
  });

  it('offline AND the queue could not be stored: danger, do not close the page', () => {
    const v = syncIndicatorView('no-offline-copy', false, on({ pending: 2, online: false, stored: false }));
    expect(v).toMatchObject({ label: 'Offline · 2 waiting', tone: 'danger' });
    expect(v.detail).toMatch(/exist only on this open page/);
    expect(v.detail).toMatch(/Do not close or reload/);
    expect(v.banner).toMatch(/do not close this page/);
  });

  it('"Not saved · N waiting" (danger) after a failed send', () => {
    const v = syncIndicatorView('not-saved', true, on({ pending: 4 }));
    expect(v).toMatchObject({ label: 'Not saved · 4 waiting', tone: 'danger' });
    expect(v.detail).toMatch(/4 changes are waiting on this device and are retried automatically/);
    expect(syncIndicatorView('not-saved', true, on({ pending: 1 })).detail).toMatch(/1 change is waiting on this device and is retried/);
    expect(v.banner).toMatch(/^Not saved · 4 waiting/);
  });

  it('"Not saved" with the queue also unstored: closing would lose them', () => {
    const v = syncIndicatorView('not-saved', false, on({ pending: 1, stored: false }));
    expect(v).toMatchObject({ label: 'Not saved · 1 waiting', tone: 'danger' });
    expect(v.detail).toMatch(/only on this open page/);
  });

  it('"Not saved" with nothing queued (e.g. a failed poll) keeps the old words', () => {
    const v = syncIndicatorView('not-saved', true, on());
    expect(v).toMatchObject({ label: 'Not saved', tone: 'danger' });
    expect(v.detail).toBe(oracleSyncIndicatorView('not-saved', true).detail);
  });

  it('"No offline copy": says clearly when unsent ops could not be stored', () => {
    const lost = syncIndicatorView('no-offline-copy', false, on({ pending: 2, stored: false }));
    expect(lost).toMatchObject({ label: 'No offline copy', tone: 'warn' });
    expect(lost.detail).toMatch(/2 changes not sent yet/);
    expect(lost.detail).toMatch(/Closing or reloading this page now would lose them/);
    expect(lost.banner).toMatch(/do not close this page until your changes are sent/);
    expect(syncIndicatorView('no-offline-copy', false, on({ pending: 1, stored: false })).banner).toMatch(/your change is sent/);
    // Nothing waiting: the old sentence (the team has everything).
    const plain = syncIndicatorView('no-offline-copy', false, on({ stored: true }));
    expect(plain.detail).toBe(oracleSyncIndicatorView('no-offline-copy', false).detail);
    expect(plain.banner).toMatch(/storage is full/);
    // A full disk outranks "Saving…": it is the warning that matters.
    expect(syncIndicatorView('no-offline-copy', false, on({ inFlight: 1, pending: 1 })).label).toBe('No offline copy');
  });
});
