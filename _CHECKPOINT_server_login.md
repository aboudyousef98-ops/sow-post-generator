# CHECKPOINT — server-verified login

Branch `feat/server-login` (git worktree `Cowork Database\_worktrees\sow-login`), cut from `main` @ `74d727b`.
Plan: `_PLAN_server_login.md` · Release steps: `_RELEASE_server_login.md`.

## Built
- **Phase A** — `lib/session.ts` (HMAC-signed cookie), `lib/password.ts` (scrypt + legacy sha256 read), `lib/loginThrottle.ts`, `lib/sessionGuard.ts`, `login` / `logout` / `me` functions, redirects + a test that every function has one.
- **Phase B (server)** — all data endpoints behind `guardSession`; `tokens` + `botconfig` admin-only; `GET users` strips credentials; `PUT users` is metadata-only with server-enforced rules (no self-archive, never zero admins); `POST users` `create` / `setPassword` hash on the server.
- **Phase B (client)** — `apiFetch` (401 ⇒ `sowpost:unauthorized`), `login` / `me` / `logout`, server-verified `Login`, `AuthGate` (boot `me()`, offline keeps the cached session, mid-session sign-in overlay that keeps unsaved work), `UsersTab` uses the server for create/reset, self-service password change removed, no hashing code or credentials left in the browser.
- **Rollback safety (2026-12-07)** — lazy upgrade now ADDS `pw` and KEEPS legacy `salt`/`passHash` (it used to delete them, which would have locked out upgraded users after a rollback). `pw` still wins once present, so the legacy pair is inert.

## Tested
- server `vitest run netlify`: 470 / 470 · `tsc` clean · `eslint` clean · `vite build` OK · `check:nosecrets` OK.
- full suite: all pass except 2 `App.roster.test.tsx` tests that also fail on `main` (confirmed there).
- built bundle: 0 matches for `passHash`, `subtle.digest`, the old seed password.

## NOT tested (needs the real platform — `_RELEASE` §2)
Real Blobs CAS, scrypt in the Functions runtime, `Secure` cookie over https, the overlay and offline mode in a real browser, and whether unsynced edits retry after re-login.

## Pending (needs Aboud — every remote step was blocked by Cursor auto-review, deliberately not worked around)
1. Set `SESSION_SECRET` (two different values: production vs everything else) — `_RELEASE` §1.
2. Rehearse on `sowpost-test` — §2. 3. Live backup (v63) — §3. 4. Deploy — §4. 5. Smoke test — §5. 6. Post backup + diff (v64) — §6.
7. Tell the team; rotate the 5 known passwords; later drop legacy `salt`/`passHash` and the hard-coded seed admin.

## Not done / deferred
- Branch pushed to GitHub as `origin/feat/server-login` (backup only; `main` untouched, nothing deployed).
- Not merged to `main`; `main` has not moved, so `git merge --ff-only feat/server-login` will work.
- Phase D (shared compare-and-swap helper for the six store functions; login audit log).
- Wider review items: the 2 failing `App.roster` tests, CI, splitting large files, trimming `_CHECKPOINT_pending_package.md`, stale branches.
