// POST /api/<token>/sowbotrun — triggers SOW Bot's "notes on demand" routine
// (Aboud / SOW Bot, 2026-11-27): for specific projects, or — with no ids —
// every in-scope project that doesn't have a note yet. Browser-facing
// (Origin + path-token guard), NOT the bearer-token bot lane: a human clicks
// the board button, this proxies the call server-side.
//
// The webhook URL and its Authorization header live ONLY in Netlify env
// vars (`SOW_BOT_WEBHOOK_URL` / `SOW_BOT_WEBHOOK_AUTH`), pasted in directly
// by Aboud from what the Grok Bot app shows him — never typed into this
// codebase, never logged, never returned to the browser.

import { z } from 'zod';
import { guardRequest, jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';

// SOW Bot's own stated limit: "up to 40 per click."
const BodySchema = z
  .object({
    projectIds: z.array(z.string()).max(40).optional(),
    requestedBy: z.string().min(1).max(80),
  })
  .strict();

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = guardRequest(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status ?? 403, { error: 'forbidden' }, guard.corsOrigin);
  const cors = guard.corsOrigin;

  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);

  // Absent env vars degrade to a clear error, never a crash (house rule) —
  // the button simply can't be used until Aboud pastes these in.
  const url = process.env.SOW_BOT_WEBHOOK_URL;
  const auth = process.env.SOW_BOT_WEBHOOK_AUTH;
  if (!url || !auth) return jsonResponse(503, { error: 'SOW Bot webhook is not configured yet' }, cors);

  const body = await readJsonBody(req);
  if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);

  const { requestedBy } = parsed.data;
  const projectIds = parsed.data.projectIds ?? [];
  const now = new Date().toISOString();
  const log = (extra: Record<string, unknown>) =>
    console.log(JSON.stringify({ at: now, endpoint: 'sowbotrun', requestedBy, count: projectIds.length, ...extra }));

  // This call only waits for SOW Bot's webhook to ACK the request, not for
  // it to actually write the notes — that still takes a few minutes on its
  // side, which is why the browser shows "Queued" rather than "Done."
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ projectIds, requestedBy }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      log({ error: `webhook responded ${res.status}` });
      return jsonResponse(502, { error: 'SOW Bot did not accept the request' }, cors);
    }
    log({});
    return jsonResponse(200, { queued: true }, cors);
  } catch (e) {
    clearTimeout(timer);
    log({ error: String(e) });
    return jsonResponse(502, { error: 'Could not reach SOW Bot' }, cors);
  }
};
