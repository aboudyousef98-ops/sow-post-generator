// GET /api/<token>/me — PLAN_server_login.md §3.3.
// "Who am I?" The client calls this on boot: 200 + the live session, or 401 and
// the login screen. Role comes from the users blob (not the cookie), so this is
// also how a browser learns it was demoted or archived. Renews a sliding session.

import { jsonResponse, readGuardConfig } from './lib/guard';
import { guardSession, withCookies } from './lib/sessionGuard';

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  if (req.method !== 'GET') return jsonResponse(405, { error: 'method not allowed' }, guard.corsOrigin);
  return withCookies(jsonResponse(200, { session: guard.user }, guard.corsOrigin), guard.renewCookie);
};
