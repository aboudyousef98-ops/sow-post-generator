// GET/PUT /api/<token>/botconfig — outgoing-webhook settings (Aboud 2026-11-23,
// item 18). Browser-facing (Origin + path-token guard), edited from Admin →
// Settings. ONE object, merged by updatedAt like board prefs.
//
// The webhook SECRET is write-only over the wire: GET reports `hasSecret` but
// never the value (it signs outgoing calls — a real secret, unlike the path
// token). A PUT that omits `webhookSecret` keeps the stored one; `''` clears it.

import { z } from 'zod';
import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { getSowpostStoreStrong } from './lib/store';
import { getDeliveries, sendTestWebhook } from './lib/webhook';

export interface BotConfig {
  enabled: boolean;
  webhookUrl: string;
  webhookSecret: string;
  /** Which events fire: 'project.created', 'project.status_changed', 'project.archived'. */
  events: string[];
  updatedAt: string;
  updatedBy: string;
}

// MUST stay in sync with BOT_EVENTS in src/components/SettingsTab.tsx — that
// list draws the checkboxes, this one validates what they save.
//
// `project.archived` added 2026-12-01 (Aboud): without it the bot is told a
// project was created and never told it went away, so it can sit there
// refreshing a row that no longer exists. NOTE for anyone reading a saved
// config: adding an event here does NOT switch it on for a config that was
// already saved — sendWebhook gates on `events.includes(...)`, so a new event
// stays off until someone ticks it in Admin → Settings and saves.
const EVENTS = ['project.created', 'project.status_changed', 'project.archived'] as const;

const PutSchema = z
  .object({
    enabled: z.boolean().optional(),
    webhookUrl: z.string().max(2000).optional(),
    webhookSecret: z.string().max(400).optional(),
    events: z.array(z.enum(EVENTS)).optional(),
    updatedBy: z.string().max(80).optional(),
  })
  .strict();

const EMPTY: BotConfig = { enabled: false, webhookUrl: '', webhookSecret: '', events: [...EVENTS], updatedAt: '', updatedBy: '' };

function publicView(c: BotConfig) {
  return { enabled: c.enabled, webhookUrl: c.webhookUrl, events: c.events, hasSecret: !!c.webhookSecret, updatedAt: c.updatedAt, updatedBy: c.updatedBy };
}

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req, { admin: true });
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;
  const store = getSowpostStoreStrong();

  if (req.method === 'GET') {
    const c = ((await store.get('botconfig', { type: 'json' })) as BotConfig | null) ?? EMPTY;
    // Newest first — a diagnostic tail, not an audit log to page through.
    const deliveries = (await getDeliveries(store)).slice().reverse();
    return jsonResponse(200, { config: publicView(c), deliveries }, cors);
  }

  // "Send test event" (Aboud 2026-11-30) — same {action} convention as
  // tokens.mts's revoke. Tests the CURRENTLY SAVED config, not an unsaved
  // draft in the form, and bypasses enabled/events (see lib/webhook).
  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    if (!body || typeof body !== 'object' || (body as { action?: string }).action !== 'test') {
      return jsonResponse(400, { error: 'bad payload' }, cors);
    }
    const result = await sendTestWebhook(store);
    if ('error' in result) return jsonResponse(400, { error: result.error }, cors);
    return jsonResponse(200, { delivery: result }, cors);
  }

  if (req.method === 'PUT') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = PutSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);

    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = (await store.getWithMetadata('botconfig', { type: 'json' })) as
        | { data: BotConfig | null; etag?: string }
        | null;
      const cur = existing?.data ?? EMPTY;
      const now = new Date().toISOString();
      const next: BotConfig = {
        enabled: parsed.data.enabled ?? cur.enabled,
        webhookUrl: parsed.data.webhookUrl ?? cur.webhookUrl,
        // Omitted secret keeps the stored one; '' clears it (write-only).
        webhookSecret: parsed.data.webhookSecret === undefined ? cur.webhookSecret : parsed.data.webhookSecret,
        events: parsed.data.events ?? cur.events,
        updatedAt: now,
        updatedBy: parsed.data.updatedBy ?? cur.updatedBy,
      };
      const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
      const res = await store.setJSON('botconfig', next, cond);
      if (res.modified || (existing && !existing.etag)) {
        console.log(JSON.stringify({ at: now, endpoint: 'botconfig', enabled: next.enabled, hasUrl: !!next.webhookUrl }));
        return jsonResponse(200, { config: publicView(next) }, cors);
      }
    }
    return jsonResponse(503, { error: 'conflict, retry' }, cors);
  }

  return jsonResponse(405, { error: 'method not allowed' }, cors);
};
