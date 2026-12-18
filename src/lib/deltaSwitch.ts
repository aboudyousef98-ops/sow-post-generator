// Phase 3 — the "save only what changed" switch (plan §2.5). Default OFF.
//
// Per device, decided ONCE when the app starts:
//   1. the address bar: `?deltaSync=on` / `?deltaSync=off` — stored on this
//      device (so it sticks), then removed from the address bar so the
//      address shown afterwards no longer carries it.
//      BY DESIGN: whichever device OPENS a link that carries the parameter is
//      switched — the link itself is the switch. Sending someone a link with
//      `?deltaSync=on` flips THEIR device when they open it. Only the address
//      bar is cleaned, so copying the address after the page loaded does not
//      pass the switch on; a link copied BEFORE it loaded (or typed by hand)
//      does;
//   2. the stored device value (`sowpost.deltaSync` = 'on' | 'off');
//   3. the build default `VITE_DELTA_SYNC_DEFAULT === 'on'`;
//   4. otherwise OFF.
// If the browser refuses to store the query value (storage full, private
// mode) it is still honoured for this page load.
//
// OFF means the whole-store save that shipped before Phase 3, byte for byte.

export const DELTA_SWITCH_KEY = 'sowpost.deltaSync';
const PARAM = 'deltaSync';

let cached: boolean | undefined;

function readStored(): 'on' | 'off' | null {
  try {
    const v = localStorage.getItem(DELTA_SWITCH_KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
}

function fromQuery(): 'on' | 'off' | null {
  if (typeof window === 'undefined' || !window.location) return null;
  let url: URL;
  try {
    url = new URL(window.location.href);
  } catch {
    return null;
  }
  if (!url.searchParams.has(PARAM)) return null;
  const raw = (url.searchParams.get(PARAM) ?? '').trim().toLowerCase();
  const v = raw === 'on' ? 'on' : raw === 'off' ? 'off' : null;
  if (v) {
    try {
      localStorage.setItem(DELTA_SWITCH_KEY, v);
    } catch {
      /* refused — honoured for this page load only */
    }
  }
  // Strip the parameter (even an unrecognised value) so it is not shared on.
  url.searchParams.delete(PARAM);
  try {
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* sandboxed / odd embedder — harmless */
  }
  return v;
}

function buildDefault(): boolean {
  try {
    return import.meta.env.VITE_DELTA_SYNC_DEFAULT === 'on';
  } catch {
    return false;
  }
}

/** Is "save only what changed" on for this page load? Evaluated once, then cached. */
export function deltaSyncEnabled(): boolean {
  if (cached !== undefined) return cached;
  const q = fromQuery();
  const v = q ?? readStored();
  cached = v === 'on' ? true : v === 'off' ? false : buildDefault();
  return cached;
}

/** Test-only: forget the cached decision so the next call re-reads URL / storage / env. */
export function resetDeltaSwitchForTests(): void {
  cached = undefined;
}

/**
 * One line for the sync indicator's tooltip / the phone account sheet.
 * `fellBack`: the switch is on but this server has no delta endpoint, so the
 * tab is using the whole-store save for this session.
 */
export function describeDeltaSwitch(on: boolean = deltaSyncEnabled(), fellBack = false): string {
  if (on && fellBack) return 'Sync mode: whole store (this server does not support changed fields yet)';
  return on ? 'Sync mode: changed fields' : 'Sync mode: whole store (default)';
}
