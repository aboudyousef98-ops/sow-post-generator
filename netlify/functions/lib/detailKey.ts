// Detail Library: the Anthropic API key an admin saves from the website.
//
// WHERE IT LIVES
// One blob, `details/ai-key`, in the same store as the rest of the library
// (getSowpostStoreStrong, so production and test stay apart as for the board).
// It holds an ENCRYPTED record, never the key itself:
//   { v: 1, iv, ct, tag (base64), last4?, updatedAt (ISO), updatedBy (admin name) }
// AES-256-GCM with a random 12-byte IV per save and a fixed AAD label. The
// 32-byte encryption key is HKDF-SHA256 over SESSION_SECRET with a fixed
// domain-separation label, so it is unrelated to the session and trigger keys
// derived from the same secret.
//
// WHY SESSION_SECRET
// It is the only server-side secret already present and required (sessions,
// and the generation trigger HMAC in detailGenerate.ts). Adding a second
// secret just for this would be one more thing to set on every deploy.
//
// ROTATION CONSEQUENCE
// Rotating SESSION_SECRET already signs everyone out, a visible event. It also
// makes the saved key undecryptable. That is NOT silent: the status then
// reports `unreadable: true`, generation falls back to the env key when there
// is one (else "AI not configured"), and an admin pastes the key again.
// If SESSION_SECRET is missing or too short (sessionSecretOk false), saving is
// refused. Plaintext is never stored.
//
// PRECEDENCE (resolveAi)
// The key saved from the website WINS over env ANTHROPIC_API_KEY. The env key
// is the fallback: used when nothing is saved, when the saved record is
// unreadable, and when the blob read fails. Neither -> source 'none'.
// The mock rules are unchanged (aiMode in detailAi.ts): a saved key counts as
// "has a key", nothing else differs.
//
// SECRECY
// Nothing here throws, logs, or returns the key, except readSavedKey /
// resolveAi handing it to server code that calls Anthropic. keyStatus is the
// only shape that goes to the browser, and it never carries the key. Logs are
// fixed short strings, never an error object (an SDK error can quote headers).

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { aiMode, type AiMode } from './detailAi';
import type { BlobStoreLike } from './detailStore';
import { sessionSecretOk } from './session';

type Env = Record<string, string | undefined>;

export const KEY_BLOB = 'details/ai-key';

/**
 * Every key must start with this. The real format today is sk-ant-api03-...
 * This is the ONE place to relax if Anthropic changes its key format.
 */
export const API_KEY_PREFIX = 'sk-ant-';
export const API_KEY_MIN = 20;
export const API_KEY_MAX = 512;
/** last4 is shown only for keys at least this long, so it never reveals a meaningful share. */
export const LAST4_MIN_LENGTH = 24;

const HKDF_SALT = 'sowpost-detail-library';
const HKDF_INFO = 'detail-anthropic-key-v1';
const AAD = Buffer.from('sowpost/details/ai-key/v1');

export type KeySource = 'saved' | 'env' | 'none';

// ---- validation -------------------------------------------------------------

export type KeyValidation = { ok: true; key: string } | { ok: false; error: string };

/** Plain-words check of a pasted key. The error never includes the value. */
export function validateApiKey(raw: unknown): KeyValidation {
  if (typeof raw !== 'string') return { ok: false, error: 'The key must be text.' };
  const key = raw.trim();
  if (!key) return { ok: false, error: 'Paste the API key.' };
  if (!/^[\x21-\x7e]+$/.test(key)) return { ok: false, error: 'The key cannot contain spaces, line breaks or special characters.' };
  if (!key.startsWith(API_KEY_PREFIX)) return { ok: false, error: `This does not look like an Anthropic API key. It should start with ${API_KEY_PREFIX}` };
  if (key.length < API_KEY_MIN) return { ok: false, error: 'This key is too short.' };
  if (key.length > API_KEY_MAX) return { ok: false, error: 'This key is too long.' };
  return { ok: true, key };
}

/** The last 4 characters, only for a key long enough that 4 reveal nothing useful. */
export function last4Of(key: string): string | undefined {
  return key.length >= LAST4_MIN_LENGTH ? key.slice(-4) : undefined;
}

// ---- encryption -------------------------------------------------------------

interface StoredKeyRecord {
  v: 1;
  iv: string;
  ct: string;
  tag: string;
  last4?: string;
  updatedAt: string;
  updatedBy: string;
}

function encryptionKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, 32));
}

function encrypt(secret: string, plain: string): { iv: string; ct: string; tag: string } {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', encryptionKey(secret), iv, { authTagLength: 16 });
  c.setAAD(AAD);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64') };
}

/** The plaintext, or null when anything is off (wrong secret, tampered, malformed). Never throws. */
function decrypt(secret: string, r: StoredKeyRecord): string | null {
  try {
    const iv = Buffer.from(r.iv, 'base64');
    const tag = Buffer.from(r.tag, 'base64');
    const ct = Buffer.from(r.ct, 'base64');
    if (iv.length !== 12 || tag.length !== 16 || ct.length === 0) return null;
    const d = createDecipheriv('aes-256-gcm', encryptionKey(secret), iv, { authTagLength: 16 });
    d.setAAD(AAD);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string';

function asRecord(v: unknown): StoredKeyRecord | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (r.v !== 1 || !isStr(r.iv) || !isStr(r.ct) || !isStr(r.tag) || !isStr(r.updatedAt) || !isStr(r.updatedBy)) return null;
  if (r.last4 !== undefined && !isStr(r.last4)) return null;
  return r as unknown as StoredKeyRecord;
}

// ---- store ------------------------------------------------------------------

export type SavedKey =
  | { state: 'none' }
  | { state: 'ok'; key: string; last4?: string; updatedAt: string; updatedBy: string }
  | { state: 'unreadable'; updatedAt?: string; updatedBy?: string }
  | { state: 'error' };

/** SavedKey without the key: safe to keep around and to build a status from. */
export type SavedKeyInfo = Exclude<SavedKey, { state: 'ok' }> | { state: 'ok'; last4?: string; updatedAt: string; updatedBy: string };

/**
 * The saved key, decrypted. 'unreadable' = a record exists but is malformed,
 * fails authentication (other SESSION_SECRET, tampering) or SESSION_SECRET is
 * unusable. 'error' = the blob read itself failed. Never throws.
 */
export async function readSavedKey(store: BlobStoreLike, env: Env): Promise<SavedKey> {
  let raw: unknown;
  try {
    raw = await store.get(KEY_BLOB, { type: 'json' });
  } catch {
    console.error('details: ai-key read failed');
    return { state: 'error' };
  }
  if (raw === null || raw === undefined) return { state: 'none' };
  const meta = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const unreadable: SavedKey = {
    state: 'unreadable',
    ...(isStr(meta.updatedAt) ? { updatedAt: meta.updatedAt } : {}),
    ...(isStr(meta.updatedBy) ? { updatedBy: meta.updatedBy } : {}),
  };
  const rec = asRecord(raw);
  const secret = env.SESSION_SECRET;
  if (!rec || !sessionSecretOk(secret)) return unreadable;
  const plain = decrypt(secret, rec);
  const valid = plain === null ? null : validateApiKey(plain);
  if (!valid || !valid.ok) {
    console.error('details: ai-key could not be decrypted');
    return unreadable;
  }
  return { state: 'ok', key: valid.key, ...(last4Of(valid.key) ? { last4: last4Of(valid.key) } : {}), updatedAt: rec.updatedAt, updatedBy: rec.updatedBy };
}

export type SaveResult = { ok: true } | { ok: false; reason: 'secret' | 'write' };

/** Encrypts and stores `key` (already validated). Refuses without a usable SESSION_SECRET. Never throws. */
export async function saveApiKey(store: BlobStoreLike, env: Env, key: string, by: string, now: Date = new Date()): Promise<SaveResult> {
  const secret = env.SESSION_SECRET;
  if (!sessionSecretOk(secret)) return { ok: false, reason: 'secret' };
  const last4 = last4Of(key);
  const record: StoredKeyRecord = {
    v: 1,
    ...encrypt(secret, key),
    ...(last4 ? { last4 } : {}),
    updatedAt: now.toISOString(),
    // eslint-disable-next-line no-control-regex
    updatedBy: (by || 'admin').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100),
  };
  try {
    await store.setJSON(KEY_BLOB, record);
    return { ok: true };
  } catch {
    console.error('details: ai-key write failed');
    return { ok: false, reason: 'write' };
  }
}

/** Removes the saved key. Idempotent. False only when the delete call failed. Never throws. */
export async function deleteApiKey(store: BlobStoreLike): Promise<boolean> {
  try {
    await store.delete(KEY_BLOB);
    return true;
  } catch {
    console.error('details: ai-key delete failed');
    return false;
  }
}

// ---- resolution -------------------------------------------------------------

export interface ResolvedAi {
  mode: AiMode;
  /** The key generation would use: saved, else env. Server-side only. */
  apiKey?: string;
  source: KeySource;
  saved: SavedKeyInfo;
}

/** Which key and mode to use. Saved key > env ANTHROPIC_API_KEY > none (see the header). Never throws. */
export async function resolveAi(store: BlobStoreLike, env: Env): Promise<ResolvedAi> {
  const s = await readSavedKey(store, env);
  const savedKey = s.state === 'ok' ? s.key : undefined;
  const envKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
  const apiKey = savedKey ?? envKey;
  const source: KeySource = savedKey ? 'saved' : envKey ? 'env' : 'none';
  let saved: SavedKeyInfo;
  if (s.state === 'ok') {
    const { key: _k, ...rest } = s;
    void _k;
    saved = rest;
  } else {
    saved = s;
  }
  return { mode: aiMode(env, !!savedKey), ...(apiKey ? { apiKey } : {}), source, saved };
}

export interface KeyStatus {
  /** A record exists (readable or not). */
  saved: boolean;
  /** Only when the saved key is readable and long enough. */
  last4?: string;
  source: KeySource;
  ai: AiMode;
  updatedAt?: string;
  updatedBy?: string;
  /** A record exists but cannot be decrypted (SESSION_SECRET changed, or damaged). Paste the key again. */
  unreadable?: true;
  /** The saved-key blob could not be read just now (transient). */
  readFailed?: true;
}

/** The public status object. NEVER the key. */
export function keyStatus(r: ResolvedAi): KeyStatus {
  const s = r.saved;
  const out: KeyStatus = { saved: s.state === 'ok' || s.state === 'unreadable', source: r.source, ai: r.mode };
  if (s.state === 'ok') {
    if (s.last4) out.last4 = s.last4;
    out.updatedAt = s.updatedAt;
    out.updatedBy = s.updatedBy;
  } else if (s.state === 'unreadable') {
    if (s.updatedAt) out.updatedAt = s.updatedAt;
    if (s.updatedBy) out.updatedBy = s.updatedBy;
    out.unreadable = true;
  } else if (s.state === 'error') {
    out.readFailed = true;
  }
  return out;
}

// ---- test connection --------------------------------------------------------

/** The slice of the SDK the key test uses (models.list is free and cheap). */
export interface ModelsClientLike {
  models: { list(params: { limit: number }, options?: { signal?: AbortSignal }): PromiseLike<unknown> };
}

export const KEY_TEST_TIMEOUT_MS = 8000;

export async function createModelsClient(apiKey: string): Promise<ModelsClientLike> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic({ apiKey, timeout: KEY_TEST_TIMEOUT_MS, maxRetries: 0 }) as unknown as ModelsClientLike;
}

export const KEY_TEST_ERRORS = {
  rejected: 'Anthropic rejected this key.',
  rateLimited: 'Anthropic is rate limiting this key. Try again in a minute.',
  unreachable: 'Could not reach Anthropic. Try again.',
  provider: 'Anthropic had a problem. Try again.',
  generic: 'The key test failed. Try again.',
} as const;

export type KeyTestResult = { ok: true } | { ok: false; error: string };

/**
 * One cheap, free call (list one model) to see whether Anthropic accepts the
 * key. The answer is a fixed sentence picked from the HTTP status: the
 * provider's own error text is never echoed. `makeClient` is injectable so
 * tests never touch the network.
 */
export async function testApiKey(apiKey: string, makeClient: (k: string) => Promise<ModelsClientLike> = createModelsClient): Promise<KeyTestResult> {
  try {
    const client = await makeClient(apiKey);
    await client.models.list({ limit: 1 }, { signal: AbortSignal.timeout(KEY_TEST_TIMEOUT_MS + 2000) });
    return { ok: true };
  } catch (err) {
    const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 0;
    const name = (err as { name?: unknown })?.name;
    if (status === 401 || status === 403) return { ok: false, error: KEY_TEST_ERRORS.rejected };
    if (status === 429) return { ok: false, error: KEY_TEST_ERRORS.rateLimited };
    if (status >= 500) return { ok: false, error: KEY_TEST_ERRORS.provider };
    if (typeof name === 'string' && /timeout|connection|abort/i.test(name)) return { ok: false, error: KEY_TEST_ERRORS.unreachable };
    return { ok: false, error: KEY_TEST_ERRORS.generic };
  }
}
