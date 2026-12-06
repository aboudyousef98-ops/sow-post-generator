// POST /api/<token>/logout — PLAN_server_login.md §3.3.
// Expires the session cookie. Origin + path-token only (no session needed to
// sign out). Does not touch `sessionsValidAfter`: that is for "end every session
// of this user" (password reset / archive), not for one browser leaving.

import { guardRequest, jsonResponse, readGuardConfig } from './lib/guard';
import { clearSessionCookie, isSecureRequest } from './lib/session';
import { withCookies } from './lib/sessionGuard';

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = guardRequest(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status ?? 403, { error: 'forbidden' }, guard.corsOrigin);
  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' }, guard.corsOrigin);
  return withCookies(jsonResponse(200, { ok: true }, guard.corsOrigin), clearSessionCookie({ secure: isSecureRequest(req) }));
};
