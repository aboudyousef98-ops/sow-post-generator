// Client wrapper for the admin-only Detail Library functions
// (netlify/functions/details.mts). Same conventions as api.ts: tokenized path
// /api/<VITE_API_PATH_TOKEN>/details…, the HttpOnly session cookie goes along
// by default (same origin), a 401 fires UNAUTHORIZED_EVENT. The server refuses
// every route (reads included) for non-admins, so callers only ever see 401/403
// if the role changed under them. NO UI here. Generation happens on the server;
// the Anthropic key passes through the browser exactly once, when an admin
// pastes it (saveAiKey): it goes straight to the server and is never read
// back (the status only carries the last 4 characters). Never store it, log
// it or put it in a URL.

import type { DetailCategory, DetailEntry, DetailSpec } from './detail/spec';
import { UNAUTHORIZED_EVENT, type ApiError } from './api';

const TOKEN = import.meta.env.VITE_API_PATH_TOKEN ?? 'changeme';
const base = (): string => `/api/${TOKEN}/details`;

/** Thrown for every non-2xx answer. `code` is the server's machine word ('rev-conflict', 'busy'); `entry` is the server's current copy on a 409. */
export type DetailApiError = ApiError & { code?: string; entry?: DetailEntry };

export interface DetailConfig {
  /** 'live' = real AI, 'mock' = canned sample, 'off' = "AI not configured" (uploads are refused). */
  ai: 'live' | 'mock' | 'off';
  dailyCap: number;
  usedToday: number;
  /** Which key generation would use (a saved key wins over the server environment key). */
  keySource?: 'saved' | 'env' | 'none';
}

/** What the server says about the Anthropic key. It NEVER contains the key. */
export interface DetailAiKeyStatus {
  saved: boolean;
  last4?: string;
  source: 'saved' | 'env' | 'none';
  ai: 'live' | 'mock' | 'off';
  updatedAt?: string;
  updatedBy?: string;
  /** A saved key exists but the server can no longer decrypt it: paste it again. */
  unreadable?: true;
  /** The server could not read the saved-key record just now (transient): `saved` is unknown, not "none". */
  readFailed?: true;
}

export interface DetailCreate {
  /** data:image/jpeg|png;base64,… — longest side <= 2576 px, <= ~4.5 MB. */
  photoDataUrl: string;
  /** Optional small preview (<= 800 px, <= 300 KB) for the list. */
  thumbDataUrl?: string;
  /** e.g. "gutter box = 48 in" (max 200 chars kept). Passed to the AI as data. */
  knownDimension?: string;
  /** What the detail is (max 500 chars kept, multi-line). Passed to the AI as data. */
  description?: string;
  title?: string;
}

export interface DetailPatch {
  /** The `rev` of the entry the editor loaded. A stale one is a 409 with code 'rev-conflict'. */
  rev: number;
  title?: string;
  summary?: string;
  category?: DetailCategory;
  referenceProject?: string;
  approved?: boolean;
  /** A full edited spec (validated server side). */
  spec?: DetailSpec;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base()}${path}`, init);
  if (res.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const j = json as { error?: string; code?: string; entry?: DetailEntry } | null;
    throw { status: res.status, message: j?.error || `HTTP ${res.status}`, code: j?.code, entry: j?.entry } satisfies DetailApiError;
  }
  return json as T;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Non-deleted entries, newest first. A stuck 'generating' entry already reads as failed. */
export async function listDetails(): Promise<DetailEntry[]> {
  return (await call<{ entries: DetailEntry[] }>('')).entries;
}

/** `spec` is null until generation finishes. */
export function getDetail(id: string): Promise<{ entry: DetailEntry; spec: DetailSpec | null }> {
  return call(`/${encodeURIComponent(id)}`);
}

/** Starts a generation; resolves with the new entry (status 'generating', or 'failed' if it could not start). Poll getDetail until it leaves 'generating'. */
export async function createDetail(input: DetailCreate): Promise<DetailEntry> {
  return (await call<{ entry: DetailEntry }>('', jsonInit('POST', input))).entry;
}

export function updateDetail(id: string, patch: DetailPatch): Promise<{ entry: DetailEntry; spec: DetailSpec | null }> {
  return call(`/${encodeURIComponent(id)}`, jsonInit('PUT', patch));
}

/** `knownDimension` / `description` omitted keep the old one; '' clears it. */
export async function regenerateDetail(id: string, knownDimension?: string, description?: string): Promise<DetailEntry> {
  const body = { ...(knownDimension === undefined ? {} : { knownDimension }), ...(description === undefined ? {} : { description }) };
  return (await call<{ entry: DetailEntry }>(`/${encodeURIComponent(id)}/regenerate`, jsonInit('POST', body))).entry;
}

/** Soft delete. */
export async function removeDetail(id: string): Promise<void> {
  await call<{ ok: true }>(`/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getDetailConfig(): Promise<DetailConfig> {
  return call('/config');
}

export function getAiKeyStatus(): Promise<DetailAiKeyStatus> {
  return call('/ai-key');
}

/** The one place the key travels (request body, never the URL). 400 = wrong shape, 503 = the server cannot store it. */
export function saveAiKey(apiKey: string): Promise<DetailAiKeyStatus> {
  return call('/ai-key', jsonInit('PUT', { apiKey }));
}

export function removeAiKey(): Promise<DetailAiKeyStatus> {
  return call('/ai-key', { method: 'DELETE' });
}

/** Always HTTP 200 for a completed test: `ok:false` carries the reason. */
export function testAiKey(): Promise<{ ok: boolean; error?: string }> {
  return call('/ai-key/test', { method: 'POST' });
}

/** For <img src>. Same-origin, so the session cookie authorises it; the server sends it no-store. */
export const detailPhotoUrl = (id: string): string => `${base()}/${encodeURIComponent(id)}/photo`;
/** The list thumbnail. 404 when the entry was created without one: fall back to detailPhotoUrl. */
export const detailThumbUrl = (id: string): string => `${base()}/${encodeURIComponent(id)}/thumb`;
