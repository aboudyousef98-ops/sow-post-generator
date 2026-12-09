// The bot registry, browser side (multi-bot handles). The server owns it
// (netlify/functions/bots.mts); this keeps a cached copy so the @ autocomplete
// and the highlighting work synchronously, and offline, with the seeded default
// until the first fetch lands.

import { type Bot, DEFAULT_BOTS, canonicalHandle, isReservedName } from '../../netlify/functions/lib/bots';

export type { Bot };
export { DEFAULT_BOTS, canonicalHandle, isReservedName };

const KEY = 'sowpost.bots.v1';
const TOKEN = import.meta.env.VITE_API_PATH_TOKEN ?? 'changeme';

export function loadCachedBots(): Bot[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Bot[] | null;
    return Array.isArray(raw) && raw.length ? raw : DEFAULT_BOTS;
  } catch {
    return DEFAULT_BOTS;
  }
}

function saveCachedBots(bots: Bot[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(bots));
  } catch {
    // Private mode: the default (and the next fetch) still work.
  }
}

async function call<T>(path: string, user: string | null, init?: { method: string; body?: unknown }): Promise<T> {
  const query = user ? `?${new URLSearchParams({ user })}` : '';
  const res = await fetch(`/api/${TOKEN}/bots${path}${query}`, {
    method: init?.method ?? 'GET',
    ...(init?.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function fetchBots(): Promise<Bot[]> {
  const { bots } = await call<{ bots: Bot[] }>('', null);
  saveCachedBots(bots);
  return bots;
}

let lastRefresh = 0;
/** Refresh the cache at most every few minutes; never throws. Returns whether it changed. */
export async function refreshBots(force = false): Promise<boolean> {
  if (!force && Date.now() - lastRefresh < 5 * 60_000) return false;
  lastRefresh = Date.now();
  try {
    const before = JSON.stringify(loadCachedBots());
    return JSON.stringify(await fetchBots()) !== before;
  } catch {
    return false;
  }
}

/** The token is in this response and nowhere else: show it, do not keep it. */
export async function createBot(user: string, input: { name: string; handle: string }) {
  const out = await call<{ bot: Bot; token: string }>('', user, { method: 'POST', body: input });
  await refreshBots(true);
  return out;
}

export async function removeBot(user: string, handle: string): Promise<void> {
  await call(`/${encodeURIComponent(handle)}`, user, { method: 'DELETE' });
  await refreshBots(true);
}

/** Is "@label" (without the @) one of the bots, or an old alias? Drives the distinct highlight. */
export const isBotLabel = (label: string, bots: Bot[] = loadCachedBots()) => canonicalHandle(label, bots) !== null;
