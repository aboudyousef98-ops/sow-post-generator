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

/**
 * Phase 3 ("save only what changed", plan §2.6) — the edit queue's side of
 * the story. Passed ONLY by a tab whose switch is on; without it (or with
 * `deltaOn: false`) the view is exactly the pre-Phase-3 one.
 */
export interface SyncQueueInfo {
  deltaOn: boolean;
  /** Edits saved on this device, not yet answered by the server. */
  pending: number;
  /** `/ops` requests on their way. */
  inFlight: number;
  /** navigator.onLine — false means the device knows it has no connection. */
  online: boolean;
  /** False while the browser refuses to store the queue itself. */
  stored?: boolean;
  /** "Sync mode: …" line (lib/deltaSwitch.describeDeltaSwitch). */
  mode?: string;
  /**
   * The switch is on but this tab fell back to the whole-store save for the
   * session (the server has no /ops). With `deltaOn: false`, this is the only
   * thing that changes the pre-Phase-3 view: the mode line is appended.
   */
  fellBack?: boolean;
}

export interface SyncIndicatorViewWithBanner extends SyncIndicatorView {
  /** Phone strip text (set only in delta mode; the phone builds its own otherwise). */
  banner?: string;
}

const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`;
const isAre = (n: number) => (n === 1 ? 'is' : 'are');

export function syncIndicatorView(state: SyncIndicator, cacheOk = true, queue?: SyncQueueInfo): SyncIndicatorViewWithBanner {
  if (queue?.deltaOn) return deltaView(state, cacheOk, queue);
  if (queue?.fellBack && queue.mode) {
    const v = legacyView(state, cacheOk);
    return { ...v, detail: `${v.detail}\n${queue.mode}` };
  }
  return legacyView(state, cacheOk);
}

function deltaView(state: SyncIndicator, cacheOk: boolean, q: SyncQueueInfo): SyncIndicatorViewWithBanner {
  const n = Math.max(0, q.pending | 0);
  const withMode = (v: SyncIndicatorViewWithBanner): SyncIndicatorViewWithBanner =>
    q.mode ? { ...v, detail: `${v.detail}\n${q.mode}` } : v;
  const lost = n > 0 && q.stored === false;
  if (n > 0 && !q.online) {
    return withMode({
      label: `Offline · ${n} waiting`,
      detail: lost
        ? `${changes(n)} waiting for a connection — and this device’s storage is full, so they exist only on this open page. Do not close or reload it until you are back online.`
        : `${changes(n)} saved on this device, waiting for a connection. They will be sent automatically.`,
      tone: lost ? 'danger' : 'warn',
      banner: lost
        ? `Offline · ${n} waiting — do not close this page`
        : `Offline · ${n} waiting — they will be sent when you are back online`,
    });
  }
  if (state === 'not-saved') {
    const base = legacyView(state, cacheOk);
    if (!n) return withMode({ ...base, banner: `${base.label} — your changes are only on this device` });
    return withMode({
      label: `Not saved · ${n} waiting`,
      detail: lost
        ? `NOT SAVED — ${changes(n)} ${isAre(n)} not reaching the team, and this device’s storage is full, so they exist only on this open page. Do not close or reload it; tell Aboud.`
        : `NOT SAVED — ${changes(n)} ${isAre(n)} waiting on this device and ${isAre(n)} retried automatically. Do not clear your cache; tell Aboud.`,
      tone: 'danger',
      banner: `Not saved · ${n} waiting — your changes are only on this device`,
    });
  }
  // A full disk stays on screen while saving: it is the warning that matters.
  if (state === 'no-offline-copy') {
    const base = legacyView(state, cacheOk);
    if (lost) {
      return withMode({
        ...base,
        detail: `${changes(n)} not sent yet, and this device’s storage is full, so they could not be stored here. Closing or reloading this page now would lose them — stay on it until they are sent, and tell Aboud.`,
        banner: `${base.label} — do not close this page until ${n === 1 ? 'your change is' : 'your changes are'} sent`,
      });
    }
    return withMode({ ...base, banner: `${base.label} — this device’s storage is full` });
  }
  // In flight, or queued and about to go (the short edit debounce): not yet
  // on the team copy, so never "Synced".
  if (q.inFlight > 0 || n > 0) {
    return withMode({ label: 'Saving…', detail: n ? `Saving ${changes(n)} to the team…` : 'Saving to the team…', tone: 'off' });
  }
  return withMode(legacyView(state, cacheOk));
}

function legacyView(state: SyncIndicator, cacheOk: boolean): SyncIndicatorView {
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
