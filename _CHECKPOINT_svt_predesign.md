# CHECKPOINT — SVT onboarding / Pre-Design pairing (branch `feat/svt-predesign`)
> Date: 2026-12-08 | Status: **DEPLOYED TO PRODUCTION** — deploy `6b18396bf8479afbb52c6874`, 2026-12-08 ~17:35 UTC, on Aboud's word
> Backups: `_versions/v63-live-backup-2026-12-08-predeploy/` + `v64-...-postdeploy/` — diff clean (only named teammate edits in the window: Yarob designedDate+new draft, Jaime Lopez record edit, Elizabeth Hamel→Done by Aboud)
> Ships everything since `6b12071c`: this branch (merged ff to main) + the parked 12-04 items (phase API `2129316`, Ctrl+Z `daf3232`, roof rating `8237e2d`, SOW Bot timeline `c66f8f2`, Admin-crash fix `74d727b`)
> STILL OPEN: Aboud creates the 5 users via Admin → Users; paste `_REPLY_sowbot_predesign_api.md` to SOW Bot (it dry-runs first); TELL THE TEAM; server-login ships separately later (his call today: SVT package only)
> Origin: SOW daily meeting 2026-12-07 — SVT joins the tool for pre-design; designers pair with one SVT member; designer keeps ownership.

## Commits (on top of main `74d727b`)
| Commit | What |
|---|---|
| `ab9f7ef` | `team` on users/session (sow·svt·designer·lead, absent=sow, never stored as 'sow'); `svtPartner`+`flagReasons` on BoardProject; `src/lib/teamPerms.ts` + `flagReasons.ts`; Users screen Team column |
| `0c77d33` | Phase 2 plan only: `_PLAN_predesign_checklist.md` (pre-design checklist — awaits Daniel Beier) |
| `b97f8cf` | Bot API: reads/writes `svtPartner` (roster-validated, canonicalised) + `flagReasons` (6 ids, 400 on unknown), `dryRun` on POST /projects (200, no batchId), /api/docs updated, revert skips flagReasons |
| `a3321e7` | Board UI: SVT-partner column (Pre-Design-scoped, one-click **Pick up** for SVT), Flag-reasons multi-select cell, **Person** filter (matches coordinator OR svtPartner) + My projects, full SVT client-side gating desktop, read-only mobile, svtPartner undoable / flagReasons not, FIELD_COLUMN+columnPerms follow-through |
| `0ace5d8` | ~~SVT Guide tab~~ — **GONE FOR GOOD** (Aboud 2026-12-08 "i dont want the whole tab for the SVT btw"): built `0ace5d8` → SVT-only `6828cff` → deleted `7e00752` → restored by misread-fix `4f47115` → deleted again on his explicit word. SVT onboarding happens OUTSIDE the tool; Phase-1 item 5 cancelled by him. Do not re-offer |
| `4752c7b` | **AI full-rewrite button ("🦜 هري ابو روي") REMOVED** — his "entirely remove the هري ابو روي button" meant THIS button (its literal UI label), not the guide. Surface only: rewrite mode/server prompt/NoteBox 🦜 marker stay; absence pinned by test. "✨ Polish with AI" and "✉️ Polish a message" untouched |
| `05dce36` | This checkpoint + `_REPLY_sowbot_predesign_api.md` (brief to paste into the Grok app AFTER deploy) |
| `6d2542c` | **Extra Work is SOW-team-only** (Aboud 2026-12-08: "only the SOW team… designers don't need to see it at all and the SVT don't"). `canSeeExtraWork` = team sow only, TEAM WINS OVER ROLE (an svt/designer/lead admin still doesn't see it). Desktop tab + mobile Hours tab hidden; existing no-team accounts (the 5 SOW + Khaled) unaffected |

## Verified (by the orchestrator, not just the build agents)
- Full suite at final HEAD: **2,443 / 2,445 pass** — the only 2 failures are the
  pre-existing `App.roster.test.tsx` ones (confirmed identical on clean main).
  `tsc --noEmit` clean. eslint clean on all touched files.
- Live smoke on `netlify dev` (store `sowpost-test`, prod untouched): token mint →
  `GET /api/bot/v1/board?section=predesign` → `POST /projects dryRun:true` returned
  the computed row (flags + svtPartner) and wrote nothing → invalid flag id → clean
  400 listing valid ids → real create landed in section `predesign`, sub-status
  auto-seeded "Working on it".
- Demo data in the LOCAL test store only: user `svtdemo`/`svtdemo123` (team svt),
  project "SVT DEMO Chadwick Example".

## Decisions made (flagged, not Aboud-approved yet)
1. **Client-side honest-team enforcement** — same trust model as columnPerms/Extra
   Work. Real server enforcement arrives when `feat/server-login` deploys (recommended
   BEFORE onboarding the 5 new users). Aboud never answered this — ASK AT DEPLOY.
2. Azizi = team `lead` (edit-everything, no admin screens). Flip role to admin if he
   should manage users.
3. Flag ids = Aboud's six (kw15, kw20, multi_story, detached, complex_electrical,
   svt_request) — NOT Daniel's Nov criteria (county/Oncor). Admin-editable list deferred.
4. `coordinator` stays the owner; SVT claims by setting themselves as svtPartner.
5. SOW Bot: may SET flagReasons on create, should only READ svtPartner (in the brief).

## New users — CONFIRMED EMAILS (from Slack directory 2026-12-08), NOT created
Mohammed Azizi mazizi@ (Lead) · Daniel Beier dbeier@ · Axel Flores aflores@ ·
Mohammad Alhawari malhawari@ ("Hawari") · Ibrahim Youssef ihassan@ (all @dynamicecohome.com).
Create via Admin → Users on the live site after deploy, on Aboud's word only.

## Deploy-time list (when Aboud says the word)
1. Decide item 1 above (server-login first?). 2. Merge branch → main (plus the
   standing pending-package items). 3. LIVE DATA BACKUP before/after per CLAUDE.md.
4. Create the 5 users. 5. Paste `_REPLY_sowbot_predesign_api.md` to SOW Bot; it
   dry-runs before going live. 6. Tell the team (this is now MANY deploys' worth).

## Phase 2 (not built)
`_PLAN_predesign_checklist.md` — checklist → generated note → designer verifies.
Blocked on Daniel Beier's review of content.
