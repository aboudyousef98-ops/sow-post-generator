// What the "Synced" indicator says — ONE definition for the web top bar and
// the phone header (Phase 0, 2026-12-18).
//
// Two things can go wrong with a save, and they are not the same problem:
//   - the upload to the team store failed  → the edit exists only on this
//     device ("Not saved");
//   - the upload worked but the browser refused the offline copy (storage
//     full — the iPhone ~5 MB ceiling) → the team has it, this device has no
//     copy to fall back on ("No offline copy").
// Before this file the second case showed "Synced", and — because uploads
// then read from storage — nothing was uploaded either (audit 4.1).

export type SyncIndicator = 'checking' | 'synced' | 'no-offline-copy' | 'not-saved';

export type SyncTone = 'ok' | 'warn' | 'danger' | 'off';

export interface SyncIndicatorView {
  /** Short text beside the dot. */
  label: string;
  /** Full sentence: the `title` on the web, the body text in the phone sheet. */
  detail: string;
  tone: SyncTone;
}

/**
 * `server` is the existing three-way sync status; `cacheOk` is false when the
 * last write of any offline cache was refused by the browser. A failed upload
 * outranks a failed cache write: it is the one that can lose work.
 */
export function syncIndicator(server: 'checking' | 'synced' | 'local', cacheOk: boolean): SyncIndicator {
  if (server === 'local') return 'not-saved';
  if (!cacheOk) return 'no-offline-copy';
  return server === 'checking' ? 'checking' : 'synced';
}

export function syncIndicatorView(state: SyncIndicator, cacheOk = true): SyncIndicatorView {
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
