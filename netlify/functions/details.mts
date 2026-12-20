// /api/<token>/details[/...] — the Detail Library (photo -> CAD detail),
// ADMIN ONLY. Every route below, reads included (list, one entry, photo,
// thumb, config), runs guardSession(cfg, req, { admin: true }) as its very
// first step: a member gets 403, a signed-out caller 401, before any parsing,
// any blob read or any other work. The library holds site photos (house
// numbers, faces), so reads are as private as writes.
//
//   GET    …/details                 list: non-deleted entries, newest first -> { entries }
//   GET    …/details/config          { ai: 'live'|'mock'|'off', keySource: 'saved'|'env'|'none', dailyCap, usedToday }
//                                    ai/keySource come from resolveAi (a key saved from the website counts).
//   GET    …/details/ai-key          the key status (KeyStatus in lib/detailKey.ts):
//                                    { saved, last4?, source, ai, updatedAt?, updatedBy?, unreadable?, readFailed? }
//   PUT|POST …/details/ai-key        Body { apiKey } -> validated, encrypted, saved -> 200 status.
//                                    400 { error } bad value (the value is never echoed); 413 huge body;
//                                    503 { error } when SESSION_SECRET is unusable or the write fails.
//   DELETE …/details/ai-key          remove the saved key (idempotent) -> 200 status.
//   POST   …/details/ai-key/test     test the key generation WOULD use (saved, else env) with one free
//                                    models.list call -> 200 { ok, error?, source }. No key -> ok false.
//                                    Saved key > env ANTHROPIC_API_KEY > none; see lib/detailKey.ts.
//   POST   …/details                 create. Body { photoDataUrl, thumbDataUrl?, knownDimension?, description?, title? }
//                                    -> 201 { entry } with status 'generating', generation started.
//                                    503 { error: 'AI not configured' } (nothing stored) when mode is off;
//                                    429 over the daily cap (nothing stored); 400 bad photo; 413 body > 6 MB.
//   GET    …/details/<id>            { entry, spec } (spec null until ready)
//   GET    …/details/<id>/photo      the image bytes (JPEG/PNG), no-store, nosniff
//   GET    …/details/<id>/thumb      the thumbnail bytes (404 when none was uploaded)
//   PUT    …/details/<id>            update. Body { rev, title?, summary?, category?, referenceProject?,
//                                    approved?, spec? } -> { entry, spec }. `rev` is the revision the editor
//                                    loaded; a stale one is 409 { code: 'rev-conflict', entry } so two admins
//                                    never overwrite each other. `spec` is validated (validateSpec) -> 400.
//                                    409 { code: 'busy' } while generating.
//   POST   …/details/<id>/regenerate Body { knownDimension?, description? } (omitted = keep; '' = clear)
//                                    -> 200 { entry } generating again, approved reset to false (a new
//                                    drawing is unreviewed). Takes a daily-cap slot FIRST, so losing the
//                                    cap race leaves the entry exactly as it was.
//   DELETE …/details/<id>            soft delete -> { ok: true }
//
// THE KEY: no response, error or log line from this file ever contains the
// Anthropic key or a request body. Bad bodies answer fixed words, the key
// test answers a fixed sentence picked from the HTTP status, and nothing here
// console.logs a body, a key or a raw error.
//
// Ids are minted here (d_ + 16 hex) and matched against DETAIL_ID on every
// route; anything else is 404 and never reaches a blob key. 'ai-key' is not a
// DETAIL_ID, so its routes cannot collide with an entry.
// Generation runs in details-generate-background.mts; see lib/detailGenerate.ts
// for how it is triggered and why that cannot be forged.
// A `generating` entry older than 12 minutes is reported as failed
// ("Generation timed out. Try again."), and PUT / DELETE persist that
// (persistEffective) so a run that still finishes late cannot overwrite them.
// A photo the AI would resize (src/lib/detail/imageSize.ts) is refused with 400.

import { z } from 'zod';
import { DETAIL_CATEGORIES, SPEC_LIMITS, SpecError, validateSpec } from '../../src/lib/detail/spec';
import type { DetailEntry, DetailSpec } from '../../src/lib/detail/spec';
import { MAX_PHOTO_BYTES, MAX_PHOTO_EDGE, MAX_THUMB_BYTES, MAX_THUMB_EDGE, parseImageDataUrl, sniffImageType } from './lib/detailImage';
import { fitsModelImage } from '../../src/lib/detail/imageSize';
import { NOT_CONFIGURED, cleanDescription, cleanKnownDimension } from './lib/detailAi';
import { deleteApiKey, keyStatus, resolveAi, saveApiKey, testApiKey, validateApiKey } from './lib/detailKey';
import { startRun, triggerGeneration } from './lib/detailGenerate';
import {
  type BlobStoreLike,
  effectiveEntry,
  getBytes,
  isDetailId,
  keyPhoto,
  keyThumb,
  newDetailId,
  persistEffective,
  readIndex,
  readSpec,
  readUsage,
  releaseGeneration,
  reserveGeneration,
  dailyCap,
  setBytes,
  updateIndex,
  writeSpec,
} from './lib/detailStore';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { getSowpostStoreStrong } from './lib/store';

// eslint-disable-next-line no-control-regex
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

const CreateSchema = z
  .object({
    photoDataUrl: z.string().max(6 * 1024 * 1024),
    thumbDataUrl: z.string().max(6 * 1024 * 1024).optional(),
    knownDimension: z.string().max(2000).optional(),
    description: z.string().max(5000).optional(),
    title: z.string().max(SPEC_LIMITS.title * 2).optional(),
  })
  .strict();

const UpdateSchema = z
  .object({
    rev: z.number().int().min(0),
    title: z.string().max(SPEC_LIMITS.title * 2).optional(),
    summary: z.string().max(SPEC_LIMITS.summary * 2).optional(),
    category: z.enum(DETAIL_CATEGORIES).optional(),
    referenceProject: z.string().max(SPEC_LIMITS.text * 2).optional(),
    approved: z.boolean().optional(),
    spec: z.unknown().optional(),
  })
  .strict();

/** apiKey max 2000: an absurd body is a plain 400, the real limits are in validateApiKey. */
const KeySchema = z.object({ apiKey: z.string().max(2000) }).strict();

const RegenSchema = z.object({ knownDimension: z.string().max(2000).optional(), description: z.string().max(5000).optional() }).strict();

type UpdateOutcome = { kind: 'gone' } | { kind: 'busy' | 'conflict' | 'ok'; entry: DetailEntry };

const NOT_FOUND = { error: 'not found' };
export const PHOTO_TOO_LARGE_FOR_AI = 'Photo is too large for the AI; resize it and try again.';

function binaryResponse(bytes: Buffer, cors: string): Response {
  const type = sniffImageType(bytes);
  if (!type) return new Response(JSON.stringify(NOT_FOUND), { status: 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': cors,
      Vary: 'Origin',
    },
  });
}

export default async (req: Request): Promise<Response> => {
  // 1. THE GUARD. Nothing above this line touches the request.
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req, { admin: true });
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const author = guard.user.displayName;
  const env = process.env;
  const store = getSowpostStoreStrong() as unknown as BlobStoreLike;
  const now = () => new Date();

  const url = new URL(req.url);
  const m = /^\/api\/[^/]+\/details(?:\/(.*))?$/.exec(url.pathname);
  if (!m) return jsonResponse(404, NOT_FOUND, cors);
  const rest = (m[1] ?? '').split('/').filter((s) => s !== '');
  if (m[1] !== undefined && m[1].endsWith('/') && rest.length === 0) return jsonResponse(404, NOT_FOUND, cors);
  const method = req.method;

  const findLive = async (id: string): Promise<DetailEntry | null> => {
    const e = (await readIndex(store)).find((x) => x.id === id && !x.deletedAt);
    return e ? effectiveEntry(e, Date.now()) : null;
  };
  const answerEntry = async (id: string, status = 200, extra: Record<string, unknown> = {}) => {
    const e = await findLive(id);
    return jsonResponse(status, { entry: e, ...extra }, cors);
  };

  // ---- collection ----
  if (rest.length === 0) {
    if (method === 'GET') {
      const list = (await readIndex(store))
        .filter((e) => !e.deletedAt)
        .map((e) => effectiveEntry(e, Date.now()))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      return jsonResponse(200, { entries: list }, cors);
    }
    if (method === 'POST') return create();
    return jsonResponse(405, { error: 'method not allowed' }, cors);
  }

  if (rest.length === 1 && rest[0] === 'config') {
    if (method !== 'GET') return jsonResponse(405, { error: 'method not allowed' }, cors);
    const ai = await resolveAi(store, env);
    return jsonResponse(200, { ai: ai.mode, keySource: ai.source, dailyCap: dailyCap(env), usedToday: await readUsage(store, now()) }, cors);
  }

  // ---- the Anthropic key (admin only, like everything here) ----
  if (rest[0] === 'ai-key') {
    if (rest.length === 1) {
      if (method === 'GET') return keyStatusResponse();
      if (method === 'PUT' || method === 'POST') return saveKey();
      if (method === 'DELETE') return removeKey();
      return jsonResponse(405, { error: 'method not allowed' }, cors);
    }
    if (rest.length === 2 && rest[1] === 'test') {
      if (method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);
      return testKey();
    }
    return jsonResponse(404, NOT_FOUND, cors);
  }

  // ---- one entry ----
  const id = rest[0];
  if (!isDetailId(id) || rest.length > 2) return jsonResponse(404, NOT_FOUND, cors);
  const sub = rest[1];

  if (sub === undefined) {
    if (method === 'GET') {
      const entry = await findLive(id);
      if (!entry) return jsonResponse(404, NOT_FOUND, cors);
      const spec = await readSpec(store, id);
      return jsonResponse(200, { entry, spec: entry.status === 'ready' || spec ? spec : null }, cors);
    }
    if (method === 'PUT') return update(id);
    if (method === 'DELETE') return remove(id);
    return jsonResponse(405, { error: 'method not allowed' }, cors);
  }
  if (sub === 'photo' || sub === 'thumb') {
    if (method !== 'GET') return jsonResponse(405, { error: 'method not allowed' }, cors);
    if (!(await findLive(id))) return jsonResponse(404, NOT_FOUND, cors);
    const bytes = await getBytes(store, sub === 'photo' ? keyPhoto(id) : keyThumb(id));
    return bytes ? binaryResponse(bytes, cors) : jsonResponse(404, NOT_FOUND, cors);
  }
  if (sub === 'regenerate') {
    if (method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);
    return regenerate(id);
  }
  return jsonResponse(404, NOT_FOUND, cors);

  // ---------------------------------------------------------------------------

  async function keyStatusResponse(): Promise<Response> {
    return jsonResponse(200, keyStatus(await resolveAi(store, env)), cors);
  }

  async function saveKey(): Promise<Response> {
    // The body holds the key: it is parsed, validated and encrypted, never logged or echoed.
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = KeySchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'Send the key as { apiKey } and nothing else.' }, cors);
    const v = validateApiKey(parsed.data.apiKey);
    if (!v.ok) return jsonResponse(400, { error: v.error }, cors);
    const saved = await saveApiKey(store, env, v.key, author, now());
    if (!saved.ok) {
      const error = saved.reason === 'secret' ? 'The server cannot store a key: its session secret is not set up.' : 'Could not save the key. Try again.';
      return jsonResponse(503, { error }, cors);
    }
    return keyStatusResponse();
  }

  async function removeKey(): Promise<Response> {
    if (!(await deleteApiKey(store))) return jsonResponse(503, { error: 'Could not remove the key. Try again.' }, cors);
    return keyStatusResponse();
  }

  async function testKey(): Promise<Response> {
    const ai = await resolveAi(store, env);
    if (!ai.apiKey) return jsonResponse(200, { ok: false, error: 'No key to test.', source: ai.source }, cors);
    const r = await testApiKey(ai.apiKey);
    return jsonResponse(200, { ...r, source: ai.source }, cors);
  }

  async function start(entryId: string): Promise<boolean> {
    const runId = await startRun(store, entryId, now());
    const ok = await triggerGeneration({ store, env, origin: url.origin }, entryId, runId);
    if (!ok) {
      await updateIndex(store, (list) => {
        const i = list.findIndex((e) => e.id === entryId);
        if (i < 0 || list[i].status !== 'generating') return { list: null, result: false };
        const next = list.slice();
        next[i] = { ...list[i], status: 'failed', error: 'Could not start generation. Try again.', rev: list[i].rev + 1, updatedAt: now().toISOString() };
        return { list: next, result: true };
      });
    }
    return ok;
  }

  async function create(): Promise<Response> {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = CreateSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    const photo = parseImageDataUrl(parsed.data.photoDataUrl, { maxBytes: MAX_PHOTO_BYTES, maxEdge: MAX_PHOTO_EDGE, what: 'Photo' });
    if (!photo.ok) return jsonResponse(400, { error: photo.error }, cors);
    if (!fitsModelImage(photo.image.width, photo.image.height)) return jsonResponse(400, { error: PHOTO_TOO_LARGE_FOR_AI }, cors);
    let thumb = null;
    if (parsed.data.thumbDataUrl !== undefined) {
      const t = parseImageDataUrl(parsed.data.thumbDataUrl, { maxBytes: MAX_THUMB_BYTES, maxEdge: MAX_THUMB_EDGE, what: 'Thumbnail' });
      if (!t.ok) return jsonResponse(400, { error: t.error }, cors);
      thumb = t.image;
    }
    // Nothing is stored (and no credit spent) unless generation can run.
    if ((await resolveAi(store, env)).mode === 'off') return jsonResponse(503, { error: NOT_CONFIGURED }, cors);
    const cap = dailyCap(env);
    const slot = await reserveGeneration(store, cap, now());
    if (slot.ok === 'busy') return jsonResponse(503, { error: 'conflict, retry' }, cors);
    if (!slot.ok) return capResponse(cap, slot.used);

    const entryId = newDetailId();
    await setBytes(store, keyPhoto(entryId), photo.image.bytes);
    if (thumb) await setBytes(store, keyThumb(entryId), thumb.bytes);
    const stamp = now().toISOString();
    const entry: DetailEntry = {
      id: entryId,
      title: clean(parsed.data.title ?? '').slice(0, SPEC_LIMITS.title) || 'New detail',
      summary: '',
      category: 'BOS',
      referenceProject: '',
      status: 'generating',
      approved: false,
      author,
      createdAt: stamp,
      updatedAt: stamp,
      rev: 1,
      ...(cleanKnownDimension(parsed.data.knownDimension) ? { knownDimension: cleanKnownDimension(parsed.data.knownDimension) } : {}),
      ...(cleanDescription(parsed.data.description) ? { description: cleanDescription(parsed.data.description) } : {}),
    };
    const saved = await updateIndex(store, (list) => ({ list: [...list, entry], result: true }));
    if (!saved) {
      await Promise.all([store.delete(keyPhoto(entryId)), store.delete(keyThumb(entryId))]);
      return jsonResponse(503, { error: 'conflict, retry' }, cors);
    }
    await start(entryId);
    return answerEntry(entryId, 201);
  }

  function capResponse(cap: number, used: number): Response {
    return jsonResponse(
      429,
      { error: `The daily limit of ${cap} generations has been reached (${used} used today). Try again tomorrow.`, dailyCap: cap, usedToday: used },
      cors,
    );
  }

  async function regenerate(entryId: string): Promise<Response> {
    const raw = await readJsonBody(req);
    if (raw === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = RegenSchema.safeParse(raw ?? {});
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    const entry = await findLive(entryId);
    if (!entry) return jsonResponse(404, NOT_FOUND, cors);
    if (entry.status === 'generating') return jsonResponse(409, { error: 'Already generating.', code: 'busy', entry }, cors);
    if ((await resolveAi(store, env)).mode === 'off') return jsonResponse(503, { error: NOT_CONFIGURED }, cors);
    if (!(await getBytes(store, keyPhoto(entryId)))) return jsonResponse(404, NOT_FOUND, cors);
    // The slot first (as create does): losing the cap race must leave the
    // entry exactly as it was, never turn a good drawing into `failed`.
    const cap = dailyCap(env);
    const slot = await reserveGeneration(store, cap, now());
    if (slot.ok === 'busy') return jsonResponse(503, { error: 'conflict, retry' }, cors);
    if (!slot.ok) return capResponse(cap, slot.used);

    const known = parsed.data.knownDimension === undefined ? undefined : cleanKnownDimension(parsed.data.knownDimension);
    const desc = parsed.data.description === undefined ? undefined : cleanDescription(parsed.data.description);
    const moved = await updateIndex(store, (list) => {
      const i = list.findIndex((e) => e.id === entryId && !e.deletedAt);
      if (i < 0) return { list: null, result: 'gone' as const };
      const cur = effectiveEntry(list[i], Date.now());
      if (cur.status === 'generating') return { list: null, result: 'busy' as const };
      const { error: _e, mock: _m, knownDimension: oldKnown, description: oldDesc, ...keep } = list[i];
      void _e;
      void _m;
      const kd = known === undefined ? oldKnown : known;
      const dd = desc === undefined ? oldDesc : desc;
      const next = list.slice();
      // A new drawing is unreviewed: approval does not carry over.
      next[i] = { ...keep, ...(kd ? { knownDimension: kd } : {}), ...(dd ? { description: dd } : {}), status: 'generating', approved: false, rev: list[i].rev + 1, updatedAt: now().toISOString() };
      return { list: next, result: 'ok' as const };
    });
    if (!moved || moved.result !== 'ok') await releaseGeneration(store, now());
    if (!moved) return jsonResponse(503, { error: 'conflict, retry' }, cors);
    if (moved.result === 'gone') return jsonResponse(404, NOT_FOUND, cors);
    if (moved.result === 'busy') return jsonResponse(409, { error: 'Already generating.', code: 'busy' }, cors);

    await start(entryId);
    return answerEntry(entryId);
  }

  async function update(entryId: string): Promise<Response> {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = UpdateSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);
    const p = parsed.data;
    const current = await findLive(entryId);
    if (!current) return jsonResponse(404, NOT_FOUND, cors);
    if (current.status === 'generating') return jsonResponse(409, { error: 'Still generating.', code: 'busy', entry: current }, cors);

    const stored = await readSpec(store, entryId);
    let incoming: DetailSpec | null = null;
    if (p.spec !== undefined) {
      if (!stored) return jsonResponse(400, { error: 'There is no drawing to edit yet.' }, cors);
      try {
        // The photo's size is fixed by the stored spec; an edit cannot move it.
        const asObj = p.spec && typeof p.spec === 'object' ? (p.spec as Record<string, unknown>) : {};
        incoming = validateSpec({ ...asObj, image: stored.image });
      } catch (err) {
        return jsonResponse(400, { error: err instanceof SpecError ? err.message : 'bad spec' }, cors);
      }
    }
    const title = p.title === undefined ? undefined : clean(p.title).slice(0, SPEC_LIMITS.title);
    if (title !== undefined && !title) return jsonResponse(400, { error: 'Title cannot be empty.' }, cors);
    const summary = p.summary === undefined ? undefined : clean(p.summary).slice(0, SPEC_LIMITS.summary);
    const reference = p.referenceProject === undefined ? undefined : clean(p.referenceProject).slice(0, SPEC_LIMITS.text);

    // Meta fields win over the spec's copy; otherwise an edited spec's own values carry into the entry.
    const pick = <T,>(meta: T | undefined, fromSpec: T | undefined, old: T): T => (meta !== undefined ? meta : fromSpec !== undefined ? fromSpec : old);
    const result = await updateIndex<UpdateOutcome>(store, (list) => {
      const i = list.findIndex((e) => e.id === entryId && !e.deletedAt);
      if (i < 0) return { list: null, result: { kind: 'gone' } };
      // Store what the admin was shown: a timed-out run becomes `failed` for
      // good, so its late finish() is refused and cannot overwrite this edit.
      const cur = persistEffective(list[i], Date.now());
      if (cur.status === 'generating') return { list: null, result: { kind: 'busy', entry: cur } };
      if (list[i].rev !== p.rev) return { list: null, result: { kind: 'conflict', entry: effectiveEntry(list[i], Date.now()) } };
      const next = list.slice();
      const updated: DetailEntry = {
        ...cur,
        title: pick(title, incoming?.title, cur.title),
        summary: pick(summary, incoming?.summary, cur.summary),
        category: pick(p.category, incoming?.category, cur.category),
        referenceProject: pick(reference, incoming?.referenceProject, cur.referenceProject),
        approved: p.approved ?? cur.approved,
        rev: cur.rev + 1,
        updatedAt: now().toISOString(),
      };
      next[i] = updated;
      return { list: next, result: { kind: 'ok', entry: updated } };
    });
    if (!result) return jsonResponse(503, { error: 'conflict, retry' }, cors);
    const r = result.result;
    if (r.kind === 'gone') return jsonResponse(404, NOT_FOUND, cors);
    if (r.kind === 'busy') return jsonResponse(409, { error: 'Still generating.', code: 'busy', entry: r.entry }, cors);
    if (r.kind === 'conflict') {
      return jsonResponse(409, { error: 'Someone else changed this detail. Reload to see their version.', code: 'rev-conflict', entry: r.entry }, cors);
    }
    // The spec carries the same title/summary/category/reference as the entry.
    const base = incoming ?? stored;
    let spec = base;
    if (base) {
      spec = { ...base, title: r.entry.title, summary: r.entry.summary, category: r.entry.category, referenceProject: r.entry.referenceProject };
      // Skipped when a newer write (higher rev) already landed; answer with that one.
      if (!(await writeSpec(store, entryId, spec, r.entry.rev))) spec = await readSpec(store, entryId);
    }
    return jsonResponse(200, { entry: r.entry, spec: spec ?? null }, cors);
  }

  async function remove(entryId: string): Promise<Response> {
    const out = await updateIndex(store, (list) => {
      const i = list.findIndex((e) => e.id === entryId && !e.deletedAt);
      if (i < 0) return { list: null, result: false };
      const next = list.slice();
      const cur = persistEffective(list[i], Date.now());
      next[i] = { ...cur, deletedAt: now().toISOString(), rev: cur.rev + 1, updatedAt: now().toISOString() };
      return { list: next, result: true };
    });
    if (!out) return jsonResponse(503, { error: 'conflict, retry' }, cors);
    if (!out.result) return jsonResponse(404, NOT_FOUND, cors);
    return jsonResponse(200, { ok: true }, cors);
  }
};
