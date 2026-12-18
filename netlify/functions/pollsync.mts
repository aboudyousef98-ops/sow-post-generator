// POST /api/<token>/pollsync — the ETag poll (Aboud 2026-12-03).
//
// Before this, "live" sync was the client GETting the full board + extrawork
// blobs every 15 s — ~2.1 MB per tick per open tab whether anything changed
// or not (~170 GB/month, the site's entire bandwidth problem), and records/
// ahjs never polled at all, so a teammate's Post column stayed stale until a
// full page reload.
//
// Now the client sends the etags it last saw for all four shared stores in
// ONE request. For each store we read blob METADATA only (no body transfer);
// a matching etag answers etag-only (~a few hundred bytes for an idle tick),
// and only a store that actually changed is fetched and returned in full.
//
// Strong-consistency reads (2026-12-18; this used to be deliberately eventual).
// An eventual read can return a copy older than the write that just happened,
// so device B's poll answered "unchanged" or old data after device A saved.
// The poll is still cheap: metadata first, body only for a store that changed.
//
// Team settings (2026-12-18, Phase 1.1) ride along as a fifth key, but only
// for a client that ASKS by sending `etags.settings` (an empty string when it
// has none yet). A tab opened before this deploy never sends it, so it gets
// exactly the four stores it always got and costs no extra blob read.

import { z } from 'zod';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { getSowpostStoreStrong } from './lib/store';

const KEYS = ['records', 'ahjs', 'board', 'extrawork', 'settings'] as const;
type Key = (typeof KEYS)[number];

const PostSchema = z
  .object({
    etags: z
      .object({
        records: z.string().optional(),
        ahjs: z.string().optional(),
        board: z.string().optional(),
        extrawork: z.string().optional(),
        // Optional: an old open tab does not send it (see the header).
        settings: z.string().max(200).optional(),
      })
      .strict(),
  })
  .strict();

// What a store "contains" when its blob doesn't exist yet — must stay in step
// with the matching GET endpoint's default so a fresh deployment answers the
// same shape either way.
const DEFAULTS: Record<Key, unknown> = {
  records: [],
  ahjs: [],
  board: { projects: [], labels: [], activity: [], updates: [] },
  extrawork: { entries: [] },
  // Same as GET /settings with no team copy yet.
  settings: { settings: null },
};

interface StoreAnswer {
  etag?: string;
  data?: unknown;
}

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;

  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);

  const body = await readJsonBody(req);
  if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
  const parsed = PostSchema.safeParse(body);
  if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);

  const store = getSowpostStoreStrong();
  const stores: Partial<Record<Key, StoreAnswer>> = {};
  const wanted = KEYS.filter((key) => key !== 'settings' || parsed.data.etags.settings !== undefined);

  await Promise.all(
    wanted.map(async (key) => {
      const clientEtag = parsed.data.etags[key];
      const meta = await store.getMetadata(key).catch(() => null);
      const etag = meta?.etag;
      if (etag && clientEtag && etag === clientEtag) {
        // Unchanged — the whole point: answer without touching the body.
        stores[key] = { etag };
        return;
      }
      const full = (await store.getWithMetadata(key, { type: 'json' })) as { data: unknown; etag?: string } | null;
      const answer: StoreAnswer = { data: full?.data ?? DEFAULTS[key] };
      // No etag (blob missing, or local emulator) → omit it; the client will
      // simply ask again next tick, and the default payloads are tiny.
      const freshEtag = full?.etag ?? etag;
      if (freshEtag) answer.etag = freshEtag;
      stores[key] = answer;
    }),
  );

  return jsonResponse(200, { stores }, cors);
};
