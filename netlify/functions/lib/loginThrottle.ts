// Failed-login throttle — PLAN_server_login.md §3.3.
//
// Pure functions over a plain object persisted by login.mts under the Blobs key
// `loginattempts`. 5 failures inside 15 minutes lock that username for the rest
// of the window. Keyed by the (normalised) username the caller TYPED — including
// names that do not exist — so a lockout does not reveal which accounts are real.
//
// Known trade-off, accepted for a 5-person team: someone who knows a username can
// lock that person out for up to 15 minutes. That is the cheaper failure than
// unthrottled password guessing.

export const MAX_FAILS = 5;
export const WINDOW_MS = 15 * 60 * 1000;
/** Bound the stored object — an attacker must not be able to grow it forever. */
export const MAX_KEYS = 500;

/** key → failure timestamps (ms since epoch), oldest first */
export type Attempts = Record<string, number[]>;

export function normaliseKey(username: string): string {
  return username.trim().toLowerCase().slice(0, 64);
}

/** Drop failures older than the window, and any key left empty. */
export function prune(attempts: Attempts, now: number): Attempts {
  const out: Attempts = {};
  for (const [key, times] of Object.entries(attempts)) {
    const live = times.filter((t) => typeof t === 'number' && now - t < WINDOW_MS);
    if (live.length > 0) out[key] = live;
  }
  return out;
}

export function isLocked(attempts: Attempts, key: string, now: number): { locked: boolean; retryAfterS: number } {
  const times = (attempts[key] ?? []).filter((t) => now - t < WINDOW_MS);
  if (times.length < MAX_FAILS) return { locked: false, retryAfterS: 0 };
  // Locked until the oldest of the counted failures ages out of the window.
  const unlockAt = times[times.length - MAX_FAILS] + WINDOW_MS;
  return { locked: true, retryAfterS: Math.max(1, Math.ceil((unlockAt - now) / 1000)) };
}

export function recordFailure(attempts: Attempts, key: string, now: number): Attempts {
  const next = prune(attempts, now);
  next[key] = [...(next[key] ?? []), now].slice(-MAX_FAILS * 2);
  const keys = Object.keys(next);
  if (keys.length > MAX_KEYS) {
    // Evict the keys whose newest failure is oldest.
    keys
      .sort((a, b) => next[a][next[a].length - 1] - next[b][next[b].length - 1])
      .slice(0, keys.length - MAX_KEYS)
      .forEach((k) => delete next[k]);
  }
  return next;
}

export function clearFailures(attempts: Attempts, key: string): Attempts {
  const next = { ...attempts };
  delete next[key];
  return next;
}
