// POST /api/<token>/ops — Phase 3 "save only what changed" (2026-12-18).
// Design: /workspace/sow/mobile_web_audit/phase3/plan.md §2.3. The logic lives
// in lib/opsApply.ts (unit-tested); this file is only the HTTP shell.
//
// Request  { store: 'board'|'records'|'ahjs'|'extrawork', clientId, ops: Op[] }
//          (1..500 ops, each op's store = the envelope store; Op = src/lib/deltaOps.ts)
// Answer   200 { results: OpResult[] (same order as ops), touched, prevEtag?, etag? }
//   400 {error:'bad payload'}      broken ENVELOPE only — a malformed op is
//                                  answered per-op `invalid`, never fails the batch
//   401/403/503                    exactly as guardSession answers
//   404 {error:'delta sync off'}   kill switch (below)
//   405 non-POST · 413 body over the size cap
//   503 {error:'conflict, retry'}  MAX_WRITE_ATTEMPTS refused compare-and-swap writes
//
// Board writes run EXACTLY the side effects the whole-board PUT runs (status
// webhooks, @bot requests, notifications + push, mention webhook) through the
// shared lib/boardEffects.ts — once per successful write, never on a refused
// attempt, never when nothing changed.
//
// KILL SWITCH: env DELTA_SYNC_KILL = '1' or 'true' makes this endpoint answer
// 404 {error:'delta sync off'} to every signed-in request; clients then fall
// back to the legacy whole-store save by themselves (plan §2.5). Read from
// process.env on every request — no code change needed to flip it (Netlify
// applies an environment-variable change from the next deploy on). NOTHING
// sets it today; it is off unless someone sets it.
//
// Lives at the top level (it is a function); its tests live in lib/ — same
// netlify-dev phantom-function reason as every other *.test.ts.

import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { deltaSyncKilled, parseEnvelope, runOps } from './lib/opsApply';
import { getSowpostStoreStrong } from './lib/store';

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;

  if (deltaSyncKilled(process.env)) return jsonResponse(404, { error: 'delta sync off' }, cors);
  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, cors);

  const body = await readJsonBody(req);
  if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
  const envelope = parseEnvelope(body);
  if (!envelope) return jsonResponse(400, { error: 'bad payload' }, cors);

  // Strong reads, same as the four store endpoints: the compare-and-swap below
  // needs the latest etag.
  const store = getSowpostStoreStrong();
  const out = await runOps(store, envelope, { user: guard.user.username });
  return jsonResponse(out.status, out.body, cors);
};
