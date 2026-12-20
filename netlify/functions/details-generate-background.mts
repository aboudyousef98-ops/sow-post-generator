// Netlify BACKGROUND function (the `-background` suffix: 202 immediately, up
// to 15 minutes of run time). Generates the drawing spec for one Detail
// Library entry. See lib/detailGenerate.ts for the full explanation; the short
// version:
//
//  * Netlify exposes every function at /.netlify/functions/<name>, so this is
//    reachable by anyone. It deliberately has NO /api/:token redirect.
//  * It does nothing unless the request carries a valid x-detail-trigger HMAC
//    (verifyTrigger) minted by details.mts after ITS admin-session guard. The
//    HMAC is keyed from SESSION_SECRET, binds one entry id + one run id, and
//    expires in 2 minutes. No valid signature -> 403 and no work, no credit.
//  * The run is claimed once (replays and Netlify retries are no-ops) and only
//    proceeds while the entry is still `generating`.
//  * No key handling here: generateDetail resolves the Anthropic key from the
//    store it is given (resolveAi in lib/detailKey.ts: the key saved from the
//    website, else env ANTHROPIC_API_KEY). The trigger body carries ids only.

import { TRIGGER_HEADER, generateDetail, verifyTrigger } from './lib/detailGenerate';
import { getSowpostStoreStrong } from './lib/store';
import type { BlobStoreLike } from './lib/detailStore';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
  let body: { id?: unknown; runId?: unknown } = {};
  try {
    const text = await req.text();
    if (text.length > 1000) return json(413, { error: 'payload too large' });
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'bad payload' });
  }
  const id = typeof body.id === 'string' ? body.id : '';
  const runId = typeof body.runId === 'string' ? body.runId : '';
  if (!verifyTrigger(process.env.SESSION_SECRET, req.headers.get(TRIGGER_HEADER), id, runId)) {
    return json(403, { error: 'forbidden' });
  }
  const outcome = await generateDetail({ store: getSowpostStoreStrong() as unknown as BlobStoreLike, id, runId });
  return json(202, { outcome });
};
