# RELEASE RUNBOOK — server-verified login (Phase C)

> Branch `feat/server-login`. Written 2026-12-07 so the production part can be done in one sitting.
> **Nothing in this file has been executed.** Every remote step below was blocked by Cursor's
> auto-review (it protects production config and secrets), so it was left for a human. All local
> gates are green (see §0).

Site: `sow-post-generator` · id `33229d76-e599-4aab-88b9-f63c9897cb4e` · prod store `sowpost` · test store `sowpost-test`.
Run everything from `Project submission notes\sow-post-generator` (the main repo, already linked to the site).

## 0. Already verified locally (2026-12-07)
| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `eslint src netlify` | clean |
| `vitest run netlify` (server) | 470 / 470 |
| `vitest run` (full) | all pass except 2 `App.roster.test.tsx` tests that **also fail on `main`** (checked) |
| `npm run build` | OK |
| `npm run check:nosecrets` (needs `dist/`) | OK |
| Built bundle contains `passHash` / `subtle.digest` / the old seed password | **0 matches** (client no longer hashes or holds credentials) |

## 0a. What else ships in this deploy (it is a PACKAGE deploy, not only login)
The branch sits on `main` @ `74d727b`, and `main` has commits that are pushed but not yet live. Shipping this also ships:
- **`74d727b` — fixes the LIVE Admin crash** (Admin › Settings/Users has been broken for every admin since deploy `6b12071c`) and makes Extra Work members-own-only.
- Parked on 2026-12-04 ("we wont deploy now"): bot phase API (`2129316`), SVT roof rating (`8237e2d`), SOW-Bot note timeline (`c66f8f2`), board Ctrl+Z undo (`daf3232`).
If any of those should NOT go out with login, say so before §4 — the clean alternative is a branch with only `74d727b` + this work.
Check `git log --oneline origin/main..` vs the last deploy before trusting this list; deploys have been unrecorded before.

## 0b. NOT verified — this is what the rehearsal (§2) is for
Unit tests use an in-memory fake store. Never exercised against the real platform: real Netlify Blobs
compare-and-swap (`onlyIfMatch` / `onlyIfNew`), scrypt inside the Functions runtime, `Secure` cookie over
https, strong-consistency reads, the sign-in overlay and offline mode in a real browser, and whether unsynced
local changes are retried after a re-login.

## 1. Secrets — two DIFFERENT values (a preview cookie must never verify in production)
Generate without printing, then set. Do not paste either value anywhere.
```powershell
function New-Secret { $b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Fill($b); [Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_') }
$prod = New-Secret; $other = New-Secret
npx netlify env:set SESSION_SECRET $prod  --context production --secret *> $null
foreach ($c in 'deploy-preview','branch-deploy','dev') { npx netlify env:set SESSION_SECRET $other --context $c --secret *> $null }
npx netlify env:list --json | Select-String SESSION_SECRET   # names only; confirm it exists for all four contexts
```
Setting it is harmless before the deploy: the currently deployed code ignores it. It only takes effect on the **next** deploy, so it must be set before §2 (previews) and before §4 (production).

## 2. Rehearsal on the TEST store (mandatory)
```powershell
git merge --ff-only feat/server-login        # main has not moved since 74d727b; if this refuses, STOP
npx netlify deploy --build --context deploy-preview --message "server-login rehearsal"   # NO --prod
```
Open the draft URL it prints. **First check — before anything that writes:**
`GET /api/<token>/health` → must report store `sowpost-test`. If it says `sowpost`, **STOP** (a draft is pointing at live data).

Then, on the draft URL only (sign in as an account that exists in `sowpost-test`; a brand-new empty test store seeds `aboudyousef`):
| Check | Expect |
|---|---|
| `GET records` / `GET users` with no cookie | 401 |
| any endpoint with no `Origin` | 403 |
| login wrong password | 401, text `Wrong username or password.` |
| login right password | 200, `Set-Cookie` has `HttpOnly; Secure; SameSite=Lax`, no `Domain` |
| `GET me` with the cookie / after logout | 200 / 401 |
| `GET users` response | **no** `passHash`, `salt`, `pw`, `sessionsValidAfter` anywhere |
| member account `PUT users`, `POST tokens`, `PUT botconfig` | 403 |
| admin creates a user, then creates the same username again | 200, then 409 (proves real-Blobs CAS) |
| admin resets that user's password | that user's old session → 401 on next call |
| 6 wrong passwords for one username | 6th = 429 with `Retry-After` |
| legacy account (has `salt`+`passHash`, no `pw`) logs in | 200; record now ALSO has `pw`; `salt`/`passHash` still present |
| In a browser: sign in, edit something, expire the session (delete the `sow_session` cookie in DevTools), keep editing | sign-in **overlay** appears over the app; after signing in the edit is still there |
| In a browser: signed in, go offline (DevTools → Offline), reload | app still opens with the cached session |
| Same, but make an edit while the session is dead, then sign in again | **find out whether the edit syncs** (unverified assumption in the plan) |

Any failure → fix on the branch, redo §2. Do not continue to §3 on a red rehearsal.

## 3. Live-data backup (mandatory — `CLAUDE.md` deploy rule)
Convention: `_versions/vNN-live-backup-DATE-predeploy/` (gitignored; the users blob holds credentials). Next number is **v63**.
```powershell
$dir = "_versions\v63-live-backup-2026-12-07-predeploy"; New-Item -ItemType Directory $dir | Out-Null
$keys = (npx netlify blobs:list sowpost --json | Out-String | ConvertFrom-Json) | ForEach-Object { if ($_.key) { $_.key } else { $_ } }
$keys
foreach ($k in $keys) { npx netlify blobs:get sowpost $k -O "$dir\$k.json" }
Get-ChildItem $dir | Select Name, Length
```
All five of `records, ahjs, board, extrawork, users` must be present and non-empty (v61 had exactly these). If the list shows other keys (e.g. `tokens`, `botconfig`), they must be backed up too. **No backup ⇒ no deploy.**

## 4. Production deploy
Best done when few people are using it (the team is US-based; Sunday evening US time is quiet).
```powershell
npx netlify deploy --build --prod --message "server-verified login (phase B+C)"
```
Note the previous published deploy id first (dashboard → Deploys) — that is the rollback target.
**Always `--build --prod`. Never upload a locally built `dist/`** — a plain `npm run build` has no `VITE_API_PATH_TOKEN`, bakes in the `'changeme'` fallback, and every API call 403s while `/` still returns 200 (learned 2026-10-19). Verify right after the deploy:
```powershell
$js = (Invoke-WebRequest "https://sow-post-generator.netlify.app/" -UseBasicParsing).Content | Select-String -Pattern 'assets/index-[A-Za-z0-9_-]+\.js' | % { $_.Matches[0].Value }
$body = (Invoke-WebRequest "https://sow-post-generator.netlify.app/$js" -UseBasicParsing).Content
"changeme occurrences: " + ([regex]::Matches($body, 'changeme')).Count      # must be 0
"overlay text present:  " + ([regex]::Matches($body, 'Your session ended')).Count   # must be >= 1 (new build is live)
```

## 5. Smoke test (a 401/403 here is the PASS — see `_stacks/runbooks/netlify-deploy.md`)
```powershell
$site = "https://sow-post-generator.netlify.app"; $tok = "<API_PATH_TOKEN>"   # read it yourself; do not paste it into chat
$h = @{ Origin = $site }
(Invoke-WebRequest "$site/" -UseBasicParsing).StatusCode                                   # 200
try { Invoke-WebRequest "$site/api/$tok/records" -Headers $h -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }  # 401  (was 200 before)
try { Invoke-WebRequest "$site/api/$tok/users"   -Headers $h -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }  # 401
try { Invoke-WebRequest "$site/api/$tok/me"      -Headers $h -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }  # 401
try { Invoke-WebRequest "$site/api/$tok/login" -Method Post -Headers $h -ContentType 'application/json' -Body '{"username":"smoke-test-nobody","password":"x"}' -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }  # 401, NOT 503
```
`503` on login/records = `SESSION_SECRET` missing for the production context → set it (§1) **and redeploy** (an env var change only takes effect on the next deploy). Nobody can sign in until then, so if it happens, either fix it fast or roll back (§7).
Then **sign in yourself in a browser**: board loads, Admin → Users loads, DevTools → Network → `users` has no hashes.
Bot lane `/api/bot/*` is untouched; confirm SOW Bot's next call still works.

## 6. Post-deploy backup and diff (mandatory)
Repeat §3 into `_versions\v64-live-backup-2026-12-07-postdeploy\`, then:
```powershell
Get-ChildItem _versions\v63-live-backup-2026-12-07-predeploy | ForEach-Object {
  $a = Get-FileHash $_.FullName; $b = Get-FileHash "_versions\v64-live-backup-2026-12-07-postdeploy\$($_.Name)"
  "{0,-18} {1}" -f $_.Name, $(if ($a.Hash -eq $b.Hash) { 'SAME' } else { 'DIFF' }) }
```
Expected: `records, ahjs, board, extrawork` SAME unless a teammate wrote during the window. `users` DIFF **only** by an added `pw`
on accounts that have signed in since (their `salt`/`passHash` remain). A new `loginattempts` key is expected (your smoke test).
**Any other difference = STOP, tell the team not to use the tool, roll back (§7).**

## 7. Rollback
Dashboard → Deploys → the deploy noted in §4 → **Publish deploy** (instant, no rebuild).
- Accounts that only **signed in** keep working on the old build (legacy `salt`/`passHash` were deliberately kept).
- An account whose password was **reset or created through the new Admin screen** after the deploy has no legacy hash,
  so it cannot sign in on the old build. After a rollback, restore `users` from the §3 backup if any such account exists:
  `npx netlify blobs:set sowpost users --input "_versions\v63-live-backup-2026-12-07-predeploy\users.json"`
  (this discards accounts created after the backup — re-create them).

## 8. After it is live
1. Tell the team (draft below). Everyone signs in once; open tabs from before the deploy need a reload.
2. **Rotate the 5 known passwords** (Admin → Users → Reset password), now that it protects something. The seeded admin password is in git history and must not stay.
3. Later release: drop the legacy `salt`/`passHash` and the hard-coded seed admin (`lib/users.ts` `seedAdmin`), once rollback is moot.
4. Rotate `SESSION_SECRET` if it ever appears in a chat or a log.

### Draft message to the team (not sent)
> The SOW tool now has a real sign-in. Open it, reload the page, and sign in once with your usual username and password —
> you'll stay signed in for 30 days. If it says "Too many attempts", wait 15 minutes. Nothing you saved is lost.
> Admins will reset passwords soon; you'll be told your new one directly.

## 9. Known limits (accepted, from the plan)
- Members cannot change their own password in-app; only an admin reset.
- First sign-in on a new browser needs internet; an already signed-in browser works offline.
- A password reset signs that user out everywhere (including an admin resetting their own).
- The team is trusted: per-column board permissions are enforced in the client, not as server ACLs.
