// Detail Library — generation, as pure injectable functions.
//
// HOW GENERATION IS TRIGGERED AND PROTECTED
// details.mts (admin-guarded) creates/regenerates an entry, then calls
// triggerGeneration(), which POSTs to the background function
// /.netlify/functions/details-generate-background on the same site. That URL
// is reachable by anyone on the internet (Netlify exposes every function), so
// it has NO HTTP redirect and does not rely on Origin/cookies. Instead the
// request carries an HMAC (signTrigger) over (entry id, run id, expiry) keyed
// from SESSION_SECRET: only code holding the server secret can mint one, it is
// good for 2 minutes, and it names one specific run. The background function
// verifies it before doing anything, then CLAIMS the run (claimRun: an
// etag compare-and-swap on details/<id>/gen), so a replayed or retried
// trigger does nothing, and re-checks the entry is still `generating`.
// A forged request therefore cannot start a paid call.
// (Alternative considered: the browser calls the background function through
// its own /api/:token redirect with the admin session. Rejected: a closed tab
// between "create" and "generate" would leave the entry stuck, and it needs a
// second client round trip. The cost of the chosen way: the function calls its
// own site, which a password-protected preview would block; that case marks
// the entry failed at once rather than leaving it spinning.)
//
// Local dev: DETAIL_GENERATE_INLINE=1 makes details.mts run generateDetail()
// inside the request instead (no background function needed). Honoured only
// where mock is allowed (mockAllowed in detailAi.ts: a non-production store
// AND a positive local/preview signal); anywhere else it is ignored and the
// background function is used, so a stray flag cannot run a paid call inside
// a 10-second synchronous request in production.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { SpecError, validateSpec } from '../../../src/lib/detail/spec';
import type { DetailEntry, DetailSpec } from '../../../src/lib/detail/spec';
import {
  DETAIL_ID,
  RUN_ID,
  getBytes,
  keyGen,
  keyPhoto,
  newRunId,
  readIndex,
  updateIndex,
  writeSpec,
  type BlobStoreLike,
} from './detailStore';
import {
  NOT_CONFIGURED,
  callDetailModel,
  createAnthropicClient,
  describeProviderError,
  detailModel,
  mockAllowed,
  mockSpec,
  type AiMode,
  type AnthropicLike,
} from './detailAi';
import { imageSize, sniffImageType } from './detailImage';
import { fitsModelImage } from '../../../src/lib/detail/imageSize';
import { sessionSecretOk } from './session';
import { resolveAi } from './detailKey';

type Env = Record<string, string | undefined>;

export const TRIGGER_HEADER = 'x-detail-trigger';
export const TRIGGER_TTL_MS = 2 * 60 * 1000;
export const BACKGROUND_PATH = '/.netlify/functions/details-generate-background';

// ---- trigger signature ------------------------------------------------------

function triggerKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('detail-generate-trigger-v1').digest();
}
const mac = (secret: string, id: string, runId: string, exp: number): string =>
  createHmac('sha256', triggerKey(secret)).update(`${id}.${runId}.${exp}`).digest('hex');

/** `<expiryMs>.<hex hmac>` for the header. */
export function signTrigger(secret: string, id: string, runId: string, nowMs: number = Date.now()): string {
  const exp = nowMs + TRIGGER_TTL_MS;
  return `${exp}.${mac(secret, id, runId, exp)}`;
}

export function verifyTrigger(
  secret: string | undefined,
  header: string | null,
  id: string,
  runId: string,
  nowMs: number = Date.now(),
): boolean {
  if (!sessionSecretOk(secret) || !header) return false;
  if (!DETAIL_ID.test(id) || !RUN_ID.test(runId)) return false;
  const m = /^(\d{10,16})\.([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > nowMs) || exp > nowMs + TRIGGER_TTL_MS + 1000) return false;
  const want = Buffer.from(mac(secret as string, id, runId, exp), 'hex');
  const got = Buffer.from(m[2], 'hex');
  return want.length === got.length && timingSafeEqual(want, got);
}

// ---- run claim --------------------------------------------------------------

export interface GenClaim {
  runId: string;
  startedAt: string;
  claimed: boolean;
}

/** Called by details.mts when it puts an entry into `generating`. Returns the new run id. */
export async function startRun(store: BlobStoreLike, id: string, now: Date = new Date()): Promise<string> {
  const runId = newRunId();
  const claim: GenClaim = { runId, startedAt: now.toISOString(), claimed: false };
  await store.setJSON(keyGen(id), claim);
  return runId;
}

/** True when THIS caller now owns the run; false for a stale, unknown, replayed or already-claimed one. */
async function claimRun(store: BlobStoreLike, id: string, runId: string): Promise<boolean> {
  const got = await store.getWithMetadata(keyGen(id), { type: 'json' });
  const c = got?.data as GenClaim | undefined;
  if (!c || c.runId !== runId || c.claimed) return false;
  const next: GenClaim = { ...c, claimed: true };
  const res = (await store.setJSON(keyGen(id), next, got?.etag ? { onlyIfMatch: got.etag } : {})) as { modified?: boolean } | undefined;
  return got?.etag ? res?.modified === true : true;
}

async function stillCurrent(store: BlobStoreLike, id: string, runId: string): Promise<boolean> {
  const c = (await store.get(keyGen(id), { type: 'json' })) as GenClaim | null;
  return !!c && c.runId === runId;
}

// ---- trigger (called by details.mts) ----------------------------------------

export interface TriggerDeps {
  store: BlobStoreLike;
  env: Env;
  origin: string;
  fetchImpl?: typeof fetch;
  generate?: (id: string, runId: string) => Promise<unknown>;
}

/** Starts generation for an entry already in `generating`. Never throws; false = could not start. */
export async function triggerGeneration(d: TriggerDeps, id: string, runId: string): Promise<boolean> {
  try {
    if (d.env.DETAIL_GENERATE_INLINE === '1' && mockAllowed(d.env)) {
      await (d.generate ?? ((i, r) => generateDetail({ store: d.store, id: i, runId: r, env: d.env })))(id, runId);
      return true;
    }
    const secret = d.env.SESSION_SECRET;
    if (!sessionSecretOk(secret)) return false;
    const res = await (d.fetchImpl ?? fetch)(`${d.origin}${BACKGROUND_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [TRIGGER_HEADER]: signTrigger(secret as string, id, runId) },
      body: JSON.stringify({ id, runId }),
    });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

// ---- the work ---------------------------------------------------------------

export interface GenerateDeps {
  store: BlobStoreLike;
  id: string;
  runId: string;
  env?: Env;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Injected in tests; real mode builds the Anthropic client from the key. */
  client?: AnthropicLike;
  /** Builds the client from the resolved key (default createAnthropicClient); tests assert WHICH key. */
  createClient?: (apiKey: string) => Promise<AnthropicLike>;
  /** Forced mode (tests); default is resolveAi(store, env).mode (saved key counts). */
  mode?: AiMode;
  log?: (o: Record<string, unknown>) => void;
}

export type GenerateOutcome = 'skipped' | 'ready' | 'failed';

async function finish(
  store: BlobStoreLike,
  id: string,
  now: Date,
  patch: (e: DetailEntry) => DetailEntry,
): Promise<boolean> {
  const out = await updateIndex(store, (list) => {
    const i = list.findIndex((e) => e.id === id);
    if (i < 0 || list[i].deletedAt || list[i].status !== 'generating') return { list: null, result: false };
    const next = list.slice();
    next[i] = { ...patch(list[i]), rev: list[i].rev + 1, updatedAt: now.toISOString() };
    return { list: next, result: true };
  });
  return out?.result === true;
}

/**
 * Runs one generation: claim -> check entry -> (mock | live) -> validateSpec ->
 * store spec -> entry `ready`; any failure -> entry `failed` with plain words.
 * Idempotent: a second call for the same run, or for an entry no longer
 * `generating`, returns 'skipped' without spending anything.
 */
export async function generateDetail(d: GenerateDeps): Promise<GenerateOutcome> {
  const env = d.env ?? process.env;
  const now = d.now ?? (() => new Date());
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = d.log ?? ((o: Record<string, unknown>) => console.log(JSON.stringify(o)));
  const { store, id, runId } = d;
  if (!DETAIL_ID.test(id) || !RUN_ID.test(runId)) return 'skipped';

  if (!(await claimRun(store, id, runId))) return 'skipped';
  const entry = (await store.get('details/index', { type: 'json' }) as DetailEntry[] | null)?.find((e) => e.id === id);
  if (!entry || entry.deletedAt || entry.status !== 'generating') return 'skipped';

  const started = Date.now();
  const fail = async (message: string): Promise<GenerateOutcome> => {
    await finish(store, id, now(), (e) => ({ ...e, status: 'failed', error: message }));
    log({ at: now().toISOString(), endpoint: 'details-generate', id, outcome: 'failed', error: message, ms: Date.now() - started });
    return 'failed';
  };

  try {
    const photo = await getBytes(store, keyPhoto(id));
    const type = photo ? sniffImageType(photo) : null;
    const size = photo && type ? imageSize(photo, type) : null;
    if (!photo || !type || !size) return await fail('The stored photo could not be read.');
    if (!fitsModelImage(size.width, size.height)) return await fail('Photo is too large for the AI; resize it and try again.');

    // Saved key (details/ai-key) > env ANTHROPIC_API_KEY > none; see detailKey.ts.
    const resolved = await resolveAi(store, env);
    const mode = d.mode ?? resolved.mode;
    if (mode === 'off') return await fail(NOT_CONFIGURED);

    let spec: DetailSpec;
    let isMock = false;
    if (mode === 'mock') {
      const delay = Number(env.DETAIL_MOCK_DELAY_MS ?? 1500);
      await sleep(Number.isFinite(delay) && delay >= 0 ? Math.min(delay, 30000) : 1500);
      spec = mockSpec(size.width, size.height, entry.knownDimension ?? '');
      isMock = true;
      log({ at: now().toISOString(), endpoint: 'details-generate', id, mode: 'mock' });
    } else {
      const apiKey = resolved.apiKey;
      const client = d.client ?? (apiKey ? await (d.createClient ?? createAnthropicClient)(apiKey) : null);
      if (!client) return await fail(NOT_CONFIGURED);
      const model = detailModel(env);
      const res = await callDetailModel({
        client,
        model,
        image: { bytes: photo, type, width: size.width, height: size.height },
        knownDimension: entry.knownDimension ?? '',
        description: entry.description ?? '',
      });
      // Counts only: never the prompt, the photo, the answer or the key.
      log({ at: now().toISOString(), endpoint: 'details-generate', id, mode: 'live', model: res.model, ...res.usage, ms: Date.now() - started });
      const raw = res.raw && typeof res.raw === 'object' ? (res.raw as Record<string, unknown>) : {};
      // The server knows the real size; the model's idea of it is never used.
      spec = validateSpec({ ...raw, version: 1, image: { width: size.width, height: size.height } });
    }

    // Still this run's turn, and the entry still waiting for it? (A PUT or
    // DELETE on a timed-out entry persists it as failed; then we write nothing.)
    if (!(await stillCurrent(store, id, runId))) return 'skipped';
    const live = (await readIndex(store)).find((e) => e.id === id);
    if (!live || live.deletedAt || live.status !== 'generating') return 'skipped';
    // The spec belongs to the rev finish() will give the entry. Anything that
    // changed the entry meanwhile has a higher rev and wins (writeSpec).
    if (!(await writeSpec(store, id, spec, live.rev + 1))) return 'skipped';
    const ok = await finish(store, id, now(), (e) => {
      const { error: _drop, ...rest } = e;
      void _drop;
      return {
        ...rest,
        status: 'ready',
        title: spec.title,
        summary: spec.summary,
        category: spec.category,
        referenceProject: spec.referenceProject,
        mock: isMock,
      };
    });
    return ok ? 'ready' : 'skipped';
  } catch (err) {
    // describeProviderError keeps to plain words; SpecError text is ours and safe.
    const msg = err instanceof SpecError ? `The AI's drawing was not usable (${err.message}). Try again.` : describeProviderError(err);
    return await fail(msg);
  }
}
