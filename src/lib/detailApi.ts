// Client wrapper for the admin-only Detail Library functions
// (netlify/functions/details.mts). Same conventions as api.ts: tokenized path
// /api/<VITE_API_PATH_TOKEN>/details…, the HttpOnly session cookie goes along
// by default (same origin), a 401 fires UNAUTHORIZED_EVENT. The server refuses
// every route (reads included) for non-admins, so callers only ever see 401/403
// if the role changed under them. NO UI here, and no AI key anywhere near the
// browser: generation happens on the server.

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

/** For <img src>. Same-origin, so the session cookie authorises it; the server sends it no-store. */
export const detailPhotoUrl = (id: string): string => `${base()}/${encodeURIComponent(id)}/photo`;
/** The list thumbnail. 404 when the entry was created without one: fall back to detailPhotoUrl. */
export const detailThumbUrl = (id: string): string => `${base()}/${encodeURIComponent(id)}/thumb`;
