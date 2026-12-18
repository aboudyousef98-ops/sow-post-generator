// The phone Requirements screen remembers the last kind you looked at (AHJ ·
// Utility · Funding · SOW Notes) — Phase 2.1. Per person, per device, under
// the signed-in USERNAME like lib/mobilePrefs.ts; not synced. Never throws, and
// anything that is not one of the four kinds loads as 'ahj'.

import type { RequirementKind } from '../types';

export const MOBILE_REQ_KIND_PREFIX = 'sowpost.mobileReqKind.v1.';

/** Phone switch order. */
export const REQ_KINDS: readonly RequirementKind[] = ['ahj', 'utility', 'funding', 'general'];

export function sanitizeReqKind(raw: unknown): RequirementKind {
  return typeof raw === 'string' && (REQ_KINDS as readonly string[]).includes(raw) ? (raw as RequirementKind) : 'ahj';
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

const keyFor = (username: string | null | undefined) => {
  const u = (username ?? '').trim();
  return u ? `${MOBILE_REQ_KIND_PREFIX}${u}` : null;
};

export function loadReqKind(
  username: string | null | undefined,
  storage: Storage | null = defaultStorage(),
): RequirementKind {
  const key = keyFor(username);
  if (!key || !storage) return 'ahj';
  try {
    return sanitizeReqKind(storage.getItem(key));
  } catch {
    return 'ahj';
  }
}

export function saveReqKind(
  username: string | null | undefined,
  kind: RequirementKind,
  storage: Storage | null = defaultStorage(),
): boolean {
  const key = keyFor(username);
  if (!key || !storage) return false;
  try {
    storage.setItem(key, kind);
    return true;
  } catch {
    return false;
  }
}
