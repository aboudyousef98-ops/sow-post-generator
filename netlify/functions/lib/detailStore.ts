// Detail Library — storage layer (Photo → CAD Detail Library, admin only).
//
// Everything lives in the shared `sowpost` store (so test and production stay
// separate exactly as for the board):
//
//   details/index            DetailEntry[]   the library list; etag compare-and-swap
//   details/<id>/spec        DetailSpec + { rev }  the drawing spec; `rev` = the entry
//                                           rev it belongs to (readSpec/writeSpec)
//   details/<id>/photo       bytes           JPEG or PNG as uploaded
//   details/<id>/thumb       bytes           small JPEG/PNG for the list (optional)
//   details/<id>/gen         GenClaim        the current generation run (see detailGenerate.ts)
//   details/usage/<YYYY-MM-DD>  { count }    generations started that UTC day (spend cap)
//   details/ai-key           encrypted Anthropic key saved from the website (detailKey.ts)
//
// Ids are minted here, server side, and re-validated by DETAIL_ID on EVERY
// route — a client-supplied id never reaches a blob key unchecked.

import { randomBytes } from 'node:crypto';
import type { DetailEntry, DetailSpec } from '../../../src/lib/detail/spec';
import { MAX_WRITE_ATTEMPTS, pauseAfterConflict } from './retry';

/** The slice of a Netlify Blobs store this feature uses (so tests can fake it). */
export interface BlobStoreLike {
  get(key: string, opts?: { type?: string }): Promise<unknown>;
  getWithMetadata(key: string, opts?: { type?: string }): Promise<{ data: unknown; etag?: string } | null>;
  set(key: string, value: string | ArrayBuffer): Promise<unknown>;
  setJSON(key: string, value: unknown, opts?: { onlyIfMatch?: string; onlyIfNew?: boolean }): Promise<{ modified?: boolean; etag?: string } | unknown>;
  delete(key: string): Promise<unknown>;
}

/** `d_` + 16 lowercase hex. Strict on purpose: no slashes, dots or case tricks. */
export const DETAIL_ID = /^d_[0-9a-f]{16}$/;
export const isDetailId = (s: unknown): s is string => typeof s === 'string' && DETAIL_ID.test(s);
export const newDetailId = (): string => `d_${randomBytes(8).toString('hex')}`;
/** Run ids tie one generation attempt to one trigger. */
export const RUN_ID = /^[0-9a-f]{24}$/;
export const newRunId = (): string => randomBytes(12).toString('hex');

export const INDEX_KEY = 'details/index';
export const keySpec = (id: string) => `details/${id}/spec`;
export const keyPhoto = (id: string) => `details/${id}/photo`;
export const keyThumb = (id: string) => `details/${id}/thumb`;
export const keyGen = (id: string) => `details/${id}/gen`;
export const keyUsage = (day: string) => `details/usage/${day}`;

/**
 * A `generating` entry older than this has lost its background run. The
 * whole AI call is aborted at AI_CALL_DEADLINE_MS (10 min, detailAi.ts), so a
 * healthy run is done before this, and this is inside Netlify's 15-minute
 * background limit. Once an entry is past it, any write that touches the
 * entry (PUT, DELETE, regenerate) persists it as failed (persistEffective),
 * so a run that still finishes late is refused by finish().
 */
export const STALE_GENERATING_MS = 12 * 60 * 1000;
export const TIMED_OUT_MESSAGE = 'Generation timed out. Try again.';

export const DEFAULT_DAILY_CAP = 40;

export function dailyCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.DETAIL_DAILY_CAP?.trim();
  if (!raw) return DEFAULT_DAILY_CAP;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 100000 ? n : DEFAULT_DAILY_CAP;
}

export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** The entry as callers should see it: a stuck `generating` reads as failed. */
export function effectiveEntry(e: DetailEntry, now: number): DetailEntry {
  if (e.status === 'generating') {
    const t = Date.parse(e.updatedAt);
    if (Number.isFinite(t) && now - t > STALE_GENERATING_MS) {
      return { ...e, status: 'failed', error: TIMED_OUT_MESSAGE };
    }
  }
  return e;
}

/**
 * effectiveEntry, persisted: what callers were shown becomes what is stored.
 * A timed-out entry becomes `failed` with its own rev bump (so it outranks
 * anything the lost run writes for the old rev). Use inside updateIndex.
 */
export function persistEffective(e: DetailEntry, now: number): DetailEntry {
  const eff = effectiveEntry(e, now);
  return eff === e ? e : { ...eff, rev: e.rev + 1 };
}

export async function readIndex(store: BlobStoreLike): Promise<DetailEntry[]> {
  const v = await store.get(INDEX_KEY, { type: 'json' });
  return Array.isArray(v) ? (v as DetailEntry[]) : [];
}

export type IndexMutation<T> = { list: DetailEntry[] | null; result: T };

/**
 * Read -> mutate -> conditional write on the index, retried like settings.mts.
 * `mutate` returns the new list (or `list: null` to write nothing) and a
 * result handed back to the caller; it may run several times, so it must be
 * pure. Returns null when every attempt lost the race.
 */
export async function updateIndex<T>(
  store: BlobStoreLike,
  mutate: (list: DetailEntry[]) => IndexMutation<T>,
): Promise<{ result: T } | null> {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const got = await store.getWithMetadata(INDEX_KEY, { type: 'json' });
    const current = Array.isArray(got?.data) ? (got!.data as DetailEntry[]) : [];
    const out = mutate(current);
    if (out.list === null) return { result: out.result };
    const cond = got?.data ? (got.etag ? { onlyIfMatch: got.etag } : {}) : { onlyIfNew: true };
    const res = (await store.setJSON(INDEX_KEY, out.list, cond)) as { modified?: boolean } | undefined;
    // No etag (local emulator) -> cannot compare; the write is taken as made.
    if (res?.modified || (got?.data && !got.etag)) return { result: out.result };
    await pauseAfterConflict(attempt, MAX_WRITE_ATTEMPTS);
  }
  return null;
}

export async function readUsage(store: BlobStoreLike, now: Date): Promise<number> {
  const v = (await store.get(keyUsage(utcDay(now)), { type: 'json' })) as { count?: number } | null;
  return typeof v?.count === 'number' ? v.count : 0;
}

/**
 * Takes one generation from today's allowance (counted per UTC day, atomically
 * so two admins cannot both take the last one). Regenerations count too.
 */
export async function reserveGeneration(
  store: BlobStoreLike,
  cap: number,
  now: Date,
): Promise<{ ok: true; used: number } | { ok: false; used: number } | { ok: 'busy' }> {
  const key = keyUsage(utcDay(now));
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const got = await store.getWithMetadata(key, { type: 'json' });
    const used = typeof (got?.data as { count?: number } | null)?.count === 'number' ? (got!.data as { count: number }).count : 0;
    if (used >= cap) return { ok: false, used };
    const cond = got?.data ? (got.etag ? { onlyIfMatch: got.etag } : {}) : { onlyIfNew: true };
    const res = (await store.setJSON(key, { count: used + 1 }, cond)) as { modified?: boolean } | undefined;
    if (res?.modified || (got?.data && !got.etag)) return { ok: true, used: used + 1 };
    await pauseAfterConflict(attempt, MAX_WRITE_ATTEMPTS);
  }
  return { ok: 'busy' };
}

/** Binary write (Blobs wants an ArrayBuffer, not a Node Buffer view). */
export async function setBytes(store: BlobStoreLike, key: string, bytes: Uint8Array): Promise<void> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await store.set(key, ab);
}

export async function getBytes(store: BlobStoreLike, key: string): Promise<Buffer | null> {
  const v = await store.get(key, { type: 'arrayBuffer' });
  if (v === null || v === undefined) return null;
  return Buffer.from(v as ArrayBuffer);
}

/** Gives back a slot reserveGeneration took (best effort; never below 0). */
export async function releaseGeneration(store: BlobStoreLike, now: Date): Promise<void> {
  const key = keyUsage(utcDay(now));
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const got = await store.getWithMetadata(key, { type: 'json' });
    const used = typeof (got?.data as { count?: number } | null)?.count === 'number' ? (got!.data as { count: number }).count : 0;
    if (!got?.data || used <= 0) return;
    const res = (await store.setJSON(key, { count: used - 1 }, got.etag ? { onlyIfMatch: got.etag } : {})) as { modified?: boolean } | undefined;
    if (res?.modified || !got.etag) return;
    await pauseAfterConflict(attempt, MAX_WRITE_ATTEMPTS);
  }
}

// ---- spec blob, guarded by rev ----------------------------------------------
// The spec is written after the index (it is a separate blob), so two writers
// can land out of order: a late PUT after a regenerate's result, or two PUTs.
// Each write carries the entry rev it belongs to; a write OLDER than what is
// stored is skipped (compare-and-swap on the blob's etag, retried).

type StoredSpec = DetailSpec & { rev?: number };

/** The stored spec without its bookkeeping rev (the API shape stays DetailSpec). */
export async function readSpec(store: BlobStoreLike, id: string): Promise<DetailSpec | null> {
  const v = (await store.get(keySpec(id), { type: 'json' })) as StoredSpec | null;
  if (!v || typeof v !== 'object') return null;
  const { rev: _rev, ...spec } = v;
  void _rev;
  return spec as DetailSpec;
}

/** Stores `spec` for entry rev `rev` unless a newer one is already there. True = written. */
export async function writeSpec(store: BlobStoreLike, id: string, spec: DetailSpec, rev: number): Promise<boolean> {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const got = await store.getWithMetadata(keySpec(id), { type: 'json' });
    const cur = got?.data as StoredSpec | null | undefined;
    const curRev = cur && typeof cur.rev === 'number' ? cur.rev : -1;
    if (curRev > rev) return false;
    const cond = cur ? (got?.etag ? { onlyIfMatch: got.etag } : {}) : { onlyIfNew: true };
    const res = (await store.setJSON(keySpec(id), { ...spec, rev }, cond)) as { modified?: boolean } | undefined;
    if (res?.modified || (cur && !got?.etag)) return true;
    await pauseAfterConflict(attempt, MAX_WRITE_ATTEMPTS);
  }
  return false;
}
