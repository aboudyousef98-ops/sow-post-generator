// GET/PUT /api/<token>/settings — the team's shared Settings (audit 4.2,
// Phase 1.1, 2026-12-18). Rosters, region leads, default phrases and chips;
// before this they lived only in each browser, so a change made on the
// laptop never reached the phone and member devices ran on the defaults.
//
//   GET  any signed-in session → { settings, rev, updatedAt, updatedBy, etag }
//        or { settings: null } when no team copy exists yet.
//   PUT  admin sessions only (403 otherwise — the live role from the users
//        blob, same test as guardSession's `admin` option). Body is one of
//        { seed } | { patch } | { patch, seed } — see lib/teamSettings.ts:
//          seed   creates the first copy ONLY if none exists (onlyIfNew); an
//                 existing copy is never overwritten: 200 with it + seeded:false.
//          patch  applies only the changed parts onto the CURRENT copy, server
//                 clock + rev+1, etag compare-and-swap with retry (board.mts
//                 pattern). No copy yet and no seed → 409 { code: 'not-seeded' }.
//   Every 200 answers the full current doc (+ etag, so the writer's own
//   pollsync can skip re-downloading it).
//
// Blob key `settings` in the same store as the board, strong reads.

import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { MAX_WRITE_ATTEMPTS, pauseAfterConflict } from './lib/retry';
import { getSowpostStoreStrong } from './lib/store';
import {
  PutSchema,
  SETTINGS_KEY,
  type SettingsDoc,
  applyPatch,
  normaliseSettings,
} from './lib/teamSettings';

type Got = { data: SettingsDoc | null; etag?: string } | null;

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const store = getSowpostStoreStrong();

  const read = async (): Promise<Got> => (await store.getWithMetadata(SETTINGS_KEY, { type: 'json' })) as Got;
  const answer = (got: Got, extra: Record<string, unknown> = {}) =>
    got?.data
      ? jsonResponse(200, { ...got.data, ...(got.etag ? { etag: got.etag } : {}), ...extra }, cors)
      : jsonResponse(200, { settings: null, ...extra }, cors);

  if (req.method === 'GET') return answer(await read());

  if (req.method !== 'PUT') return jsonResponse(405, { error: 'method not allowed' }, cors);
  if (guard.user.role !== 'admin') return jsonResponse(403, { error: 'admin only' }, cors);

  const body = await readJsonBody(req);
  if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
  const parsed = PutSchema.safeParse(body);
  if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
  const seed = 'seed' in parsed.data ? normaliseSettings(parsed.data.seed) : null;
  const patch = 'patch' in parsed.data ? parsed.data.patch : null;
  const by = guard.user.displayName;

  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const existing = await read();
    let next: SettingsDoc;
    let cond: { onlyIfNew: true } | { onlyIfMatch: string } | Record<string, never>;
    if (existing?.data) {
      // A seed never overwrites: the first copy wins, whoever sent it.
      if (!patch) return answer(existing, { seeded: false });
      next = {
        settings: applyPatch(existing.data.settings, patch),
        rev: (existing.data.rev ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: by,
      };
      // No etag (local emulator) → cannot compare; write as board.mts does.
      cond = existing.etag ? { onlyIfMatch: existing.etag } : {};
    } else {
      if (!seed) return jsonResponse(409, { error: 'no team settings yet', code: 'not-seeded' }, cors);
      next = {
        settings: patch ? applyPatch(seed, patch) : seed,
        rev: 1,
        updatedAt: new Date().toISOString(),
        updatedBy: by,
      };
      cond = { onlyIfNew: true };
    }
    const res = (await store.setJSON(SETTINGS_KEY, next, cond)) as { modified?: boolean; etag?: string };
    if (res.modified || (existing?.data && !existing.etag)) {
      console.log(JSON.stringify({ at: next.updatedAt, endpoint: 'settings', rev: next.rev, seeded: next.rev === 1, attempt }));
      return answer({ data: next, etag: res.etag }, existing?.data ? {} : { seeded: true });
    }
    // Someone else wrote (or seeded) first — re-read and go again on THEIR copy.
    await pauseAfterConflict(attempt, MAX_WRITE_ATTEMPTS);
  }
  return jsonResponse(503, { error: 'conflict, retry' }, cors);
};
