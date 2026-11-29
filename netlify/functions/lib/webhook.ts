// Outgoing Bot API webhook — shared by bot.mts (real events), board.mts
// (human status changes made in the browser), and botconfig.mts ("Send test
// event"). Pulled out of bot.mts (Aboud 2026-11-30) once a second caller
// needed it, rather than duplicating the fetch/signing logic.
//
// SOW Bot's endpoint accepts one of three schemes; we send the first:
// GitHub-style `X-Hub-Signature-256: sha256=<hex>` (HMAC-SHA256 of the raw
// body with the webhook secret). Previously this sent a non-standard
// `X-SOW-Signature` header SOW Bot's endpoint never recognized — Omar's
// 2026-11-29 status changes never landed because of this, not a config
// problem (see the delivery log this file also adds: there was no record
// of the attempt at all before this change, which was the other half of
// that bug).

import { createHmac } from 'node:crypto';
import type { BotConfig } from '../botconfig.mts';
import type { getSowpostStore } from './store';

type Store = ReturnType<typeof getSowpostStore>;

export interface Delivery {
  id: string;
  at: string;
  event: string;
  /** 0 = request never got a response (timeout/network error), never a real HTTP status. */
  status: number;
  ok: boolean;
}

const WEBHOOK_TIMEOUT_MS = 3000;
// A diagnostic tail, not an audit trail — "a small delivery log" (Aboud
// 2026-11-30). Capped the same way as every other append-only array in this
// app (redesignHistory, idempotency) so the blob never grows unbounded.
const DELIVERY_LOG_CAP = 30;

async function postToWebhook(cfg: BotConfig, event: string, payload: unknown): Promise<Delivery> {
  const at = new Date().toISOString();
  const body = JSON.stringify({ event, at, data: payload });
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-SOW-Event': event };
  if (cfg.webhookSecret) {
    headers['X-Hub-Signature-256'] = 'sha256=' + createHmac('sha256', cfg.webhookSecret).update(body).digest('hex');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const res = await fetch(cfg.webhookUrl, { method: 'POST', headers, body, signal: ctrl.signal });
    return { id: crypto.randomUUID(), at, event, status: res.status, ok: res.status >= 200 && res.status < 300 };
  } catch {
    return { id: crypto.randomUUID(), at, event, status: 0, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

async function appendDelivery(store: Store, entry: Delivery): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata('webhookDeliveries', { type: 'json' })) as
      | { data: Delivery[] | null; etag?: string }
      | null;
    const next = [...(existing?.data ?? []), entry].slice(-DELIVERY_LOG_CAP);
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = await store.setJSON('webhookDeliveries', next, cond);
    if (res.modified || (existing && !existing.etag)) return;
  }
  // Losing a log entry to a write race must never fail the real request.
}

/** Oldest-first, capped at DELIVERY_LOG_CAP. Callers reverse for "most recent first" display. */
export async function getDeliveries(store: Store): Promise<Delivery[]> {
  return ((await store.get('webhookDeliveries', { type: 'json' })) as Delivery[] | null) ?? [];
}

/**
 * Real event path (bot.mts, board.mts). Gated on enabled/url/subscribed
 * events — a gated-out call is not a delivery attempt and is not logged.
 * Fire-and-forget: never throws, so a webhook failure can never fail the
 * caller's own request.
 */
export async function sendWebhook(store: Store, event: string, payload: unknown): Promise<void> {
  try {
    const cfg = (await store.get('botconfig', { type: 'json' })) as BotConfig | null;
    if (!cfg || !cfg.enabled || !cfg.webhookUrl || !cfg.events?.includes(event)) return;
    const delivery = await postToWebhook(cfg, event, payload);
    await appendDelivery(store, delivery);
  } catch {
    // Same contract as above — never surfaces to the caller.
  }
}

/**
 * "Send test event" (Aboud 2026-11-30) — bypasses the enabled/events gate
 * (the point is testing connectivity/signing BEFORE flipping it on), but
 * still needs a saved URL. Unlike sendWebhook, the result is returned
 * directly so the UI can show it immediately, not just the log.
 */
export async function sendTestWebhook(store: Store): Promise<Delivery | { error: string }> {
  const cfg = (await store.get('botconfig', { type: 'json' })) as BotConfig | null;
  if (!cfg?.webhookUrl) return { error: 'no webhook URL saved yet' };
  const delivery = await postToWebhook(cfg, 'test', { message: 'Test event from the SOW Operational Tool' });
  await appendDelivery(store, delivery);
  return delivery;
}
