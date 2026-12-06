# PLAN — Server-verified login (replaces "Origin + public path token" as the gate)

> Branch: `feat/server-login` (git worktree, cut from `main` @ `74d727b`, 2026-12-06).
> Status: **Phase A committed (additive). Phase B built on this branch (server guards, server-side user actions, client login/401 handling) — NOT pushed, NOT deployed. Phase C not started.**
> Author: review session 2026-12-06, agreed with Aboud.

## 1. Problem (verified 2026-12-06, not assumed)

- The production homepage is public (HTTP 200, no gate).
- `VITE_API_PATH_TOKEN` is compiled into the public JS bundle. Pulled out of
  `/assets/index-*.js`, it worked against `/api/<token>/health` with
  `Origin: https://sow-post-generator.netlify.app` → **200**. A wrong token → **403**.
  `Origin` is a header any script can set, so the "gate" is: *anyone who opens the site*.
- Every data endpoint (`board`, `records`, `extrawork`, `ahjs`, `users`, `tokens`,
  `botconfig`, `run-sow-bot`, `pollsync`, the AI functions) uses only that gate.
- `GET /users` returns every salt + SHA-256 hash. `PUT /users` merges "newer
  `updatedAt` wins", so a forged admin record is accepted. `POST /tokens` mints a
  bot bearer token for **any** username without checking the caller.
- Netlify cannot fix this from outside: on Personal there is no Password option and a
  Private project is visible only to the Team Owner; and SOW Bot must reach `/api/bot/*`.

## 2. Goal and honest limits

After this change, an unauthenticated request can load the static app and the
login endpoint — **nothing else**. Every data endpoint answers 401 without a valid
session cookie. Admin-only operations (users, tokens, bot config) are enforced
**on the server** by role.

Still true afterwards (accepted, same as today): the team is trusted; per-column
board permissions and "members see only their own extra work" are enforced in
the client plus the extra-work server filter shipped in `74d727b`. This plan does
not turn the board into a per-field-ACL system.

## 3. Design

### 3.1 Session
- Signed token: `v1.<base64url(payload)>.<base64url(HMAC-SHA256)>`; payload
  `{ u: username, iat, exp }`. Key = env `SESSION_SECRET` (≥ 32 bytes). Pure
  `node:crypto`, constant-time compare.
- Cookie `sow_session`: `HttpOnly; Secure; SameSite=Lax; Path=/`, host-only (no
  `Domain`, so a preview subdomain can never read production's cookie).
  Lifetime **30 days, sliding** (re-issued when < 15 days remain). Today sessions
  never expire; 30 sliding days keeps "nobody ever signs out" workable.
- **Live re-validation on every request:** the user is re-read from the `users`
  blob (strong read, small blob). Archived/deleted user ⇒ 401. Role comes from the
  blob, never from the token, so a demotion bites immediately — the same philosophy
  `botAuth.ts` already uses for bearer tokens.
- **Force-logout:** `sessionsValidAfter` (ISO) on the user; a token with `iat` before
  it is rejected. Set on password reset/change and on archive.
- Fail **closed**: if `SESSION_SECRET` is missing/short, session-gated endpoints
  answer 503 (this is a deliberate exception to "missing optional env degrades";
  a missing signing key must never mean "open"). `/health` reports
  `sessionConfigured` so the deploy gate can check it.

### 3.2 Passwords
- New format on the user record: `pw = "scrypt$N=16384,r=8,p=1$<salt-b64>$<hash-b64>"`.
- **No forced reset.** Login accepts either `pw` (scrypt) or the legacy
  `salt`+`passHash` (SHA-256). On a successful legacy login the server writes `pw`
  and removes `salt`/`passHash` (lazy upgrade). Everyone keeps their password.
- Hashes are never sent to a browser again (`GET /users` strips `pw`, `salt`,
  `passHash`, `sessionsValidAfter`).
- Password changes/resets/creates move to the server (`POST /users` actions) —
  no more client-side hashing in `UsersTab.tsx` (3 call sites).

### 3.3 New endpoints (same `/api/:token/<name>` shape, so no client routing change)
- `POST login` `{ username, password }` → sets cookie, returns `{ session: {username, displayName, role} }`.
  One generic error for unknown user and bad password. Per-IP `rateLimit` in the
  function `config`, plus a per-username failure counter (5 fails / 15 min ⇒ 429).
- `POST logout` → clears cookie.
- `GET me` → current session or 401 (client boot check; drives the login screen).

### 3.4 Guard
- `guardSession(cfg, req, { admin?: boolean })` sits beside `guardRequest`. It keeps
  the Origin allow-list (CSRF defence on top of `SameSite=Lax`) and adds the cookie
  check. Returns `{ ok, user, corsOrigin }` or `401 / 403 / 503`.
- Phase B replaces `guardRequest` with `guardSession` in the 16 data functions.
  Left alone: `health` (no data), `botdocs` (public docs), `bot` (bearer lane).
- `CORS`: add `Access-Control-Allow-Credentials: true` when a matched origin is
  echoed (never `*`).

### 3.5 Client
- `Login.tsx` posts to `login`; offline *first* login is no longer possible
  (needs the server). An already-signed-in browser keeps working offline.
- One shared fetch wrapper: any `401` ⇒ clear the UI session, show Login, and
  **keep every local draft / pending push** (must never route through
  `ErrorBoundary.localStorage.clear()`). Pending pushes retry after re-login.
- Old cached roster in `localStorage` (`sowpost.users`) may contain hashes from the
  past; wipe the field values on first run of the new build.

## 4. Phases — each ends at a checkpoint

| Phase | Scope | Behaviour change on prod? |
|---|---|---|
| **A** (built) | `lib/session.ts`, `lib/password.ts`, `guardSession` (unused yet), `login` / `logout` / `me` functions + redirects, a test that every function has a redirect, unit tests | **None** — nothing calls the new guard |
| **B** | Swap guards, strip hashes from `GET users`, server-side user actions + admin gates, client Login/401 handling, `UsersTab` refactor, update affected tests | Yes — ships only as a package deploy |
| **C** | Set `SESSION_SECRET` in all deploy contexts (dashboard, Aboud), rehearse on `sowpost-test` with `--context deploy-preview`, live backup → deploy → diff, tell the team (they will each sign in once), then rotate passwords (now meaningful), later drop legacy `salt/passHash` and the hard-coded seed admin | Yes |
| **D** | Shared CAS-merge helper for the 6 near-identical store functions; audit log of logins | No |

## 5. Rollout and rollback (Phase C)
- A deploy invalidates nobody's data: the `users` blob only **gains** a `pw` field;
  legacy fields stay until every account has logged in once.
- Existing browsers hold a UI session but no cookie → first API call 401 → login
  screen → one sign-in with the existing password. Local unsynced work survives.
- **Rollback:** re-publish the previous Netlify deploy (instant; no data restore
  needed). Do **not** delete `salt/passHash` in the same deploy — that is what keeps
  rollback harmless.
- Deploy rule applies in full: live-data backup before, diff after
  (`CLAUDE.md` §"Deploy rule").

## 6. Env Required
| Var | Where | Notes |
|---|---|---|
| `SESSION_SECRET` | Netlify dashboard, **all contexts** | ≥ 32 random bytes. New. Aboud sets it; never commit; add to `_stacks/env/ENV-CATALOG.md`. |
| `ALLOWED_ORIGINS`, `API_PATH_TOKEN` | existing | unchanged |

Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`

## 7. Test plan (edge cases are the point)
Empty body, wrong content type, missing fields, unknown user vs wrong password (same
message), 6th failed attempt ⇒ 429, expired token, tampered signature, token signed
with another secret, archived user mid-session, demoted admin mid-session, token
issued before `sessionsValidAfter`, legacy-hash login upgrades to scrypt exactly once,
scrypt login after upgrade, missing `SESSION_SECRET` ⇒ 503 (never open), cookie
attributes, duplicate/replayed login, `OPTIONS` preflight with credentials.

## 8. Decisions — ANSWERED 2026-12-06 by Aboud
1. Session length: **30 days, renewed while in use** (sliding). ✔
2. First sign-in on a new browser needs internet; already-signed-in browsers keep working offline. **Accepted.** ✔
3. Members may NOT change their own password in-app; **only admins reset passwords** (Admin → Users). ✔ (overrides the earlier default — Phase B must not add a self-service change screen.)
4. `/health` stays reachable with token + Origin (it reports only store name and build context). ✔
