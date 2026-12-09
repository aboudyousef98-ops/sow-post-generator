# Pending feature package — 4 PENDING items (bot API phase, board Ctrl+Z undo, SVT roof rating, SOW Bot timeline), everything else below is SHIPPED

> **PENDING, NOT DEPLOYED:** the bot API `phase` field — see
> **"2026-12-04 (cont.) — Bot API: `phase` on read, create and PATCH"** —
> **Ctrl+Z on the board** — see **"2026-12-04 (cont.) — Ctrl+Z on the board:
> undo your own last edit"** — **Roof rating on the SVT card** — see
> **"2026-12-04 (cont.) — Roof rating on the SVT pre-design card"** — and the
> **SOW Bot timeline** (`headline` + `events` on the two update routes, and the
> card that draws them) — see **"2026-12-04 (cont.) — The SOW Bot note as an
> event TIMELINE"** — all four at the bottom of this file. Built and gated
> after the 00:19 UTC deploy below, so none of them is in
> `6b12071cbc7e6c5a03d7100c`. They hold for Aboud's deploy word.

> **2026-12-04: THE WHOLE PACKAGE SHIPPED** in deploy
> `6b12071cbc7e6c5a03d7100c` (00:19 UTC) on Aboud's "finalize everything…
> deploy" — sync/pollsync fix (`923bacd`), Scanifly checkbox (`3d83d91`),
> SVT form round (`ec67aea`), Insights tab (`8a56881`+`e3ee787`), SOW Bot
> sfNotes API (`c848b9d`+`0034dfe`), deploy-day tweaks (`d482fe8`: Scanifly
> tags **Sara + Ayman Kutkut** — Aboud's call at deploy; Source placeholder
> "Slack or Salesforce link…" after he approved SOW Bot putting the SF
> record link in `sourceUrl`), and the parallel session's `company-launch/`
> docs merged (`3444726`). Backups `_versions/v61-…-predeploy/` /
> `v62-…-postdeploy/`: **4 of 5 stores byte-identical**; records.json had
> ONE additive live edit during the window (`svt.hoHasPreference: true` on
> the William David Jr Stewart draft, 00:21 UTC — presumed Aboud checking
> the site, he was online; confirm). Verified live: bundle
> `index-Dc9Bs6k4.js` carries all markers, health → `"store":"sowpost"`,
> **pollsync idle tick = 241 bytes** (the 170 GB/mo fix confirmed on prod),
> bot lane 401 without a token. Full gate pre-deploy: 2,093/2,095, only the
> 2 known App.roster failures. `main` pushed (`3444726`). The deploy-time
> gather step below is DONE (branch was docs-only, merged).
>
> **⚠ Another unrecorded deploy found first: `6b0f313eff1a1a530d1ab418`,
> 2026-12-01 20:42 UTC** — production CLI deploy, no git metadata, no note
> anywhere. It evidently carried the 2026-12-01 bot-API round (batch
> `GET /projects?ids=`, redesign history, archive webhook) — SOW Bot was
> already using those endpoints before today. Second time the notes missed
> a deploy; `getSite → published_deploy` before every deploy remains the
> only trustworthy record.

> **2026-11-19: item 18 SHIPPED** in deploy `6afe18f4b4a8888ef9f98abd` on his
> "deploy". Backups `_versions/v46-live-backup-2026-11-19-predeploy/` and
> `v47-…-postdeploy/` — **all 5 stores byte-identical**. Verified on prod:
> published deploy is `6afe18f4…` (context production), bundle
> `index-Bbw6apvd.js` contains `alu-banner` and **no `changeme`**, site 200,
> functions 403 to unauthorized callers (both `/.netlify/functions/records`
> and a wrong `/api/<token>/` path). `main` pushed (`375564c`).
>
> **⚠ CORRECTION — items 12–17 were ALREADY LIVE before this deploy.** They
> say "PENDING" below and that is WRONG: a production deploy went out on
> **2026-11-17 20:27 UTC — `6afcb8a284167b7266288970`** (bracketed by the
> `v43`/`v44` backups, whose "postdeploy" name is the only trace that was
> left) and nobody updated this file. Verified by `getSite` →
> `published_deploy` plus marker strings in the live bundle (`Pre-Design
> status` ×5, `Export board`). So this deploy shipped **the aluminum banner
> and nothing else** — prod was exactly `bcbebed`. Lesson: record the deploy
> id in this file at deploy time, not after; the backup folder name is not a
> record.

> Aboud 2026-11-06: "dont deploy btw, we will save this, do a package of
> features, then we deploy."

Running list of work that is finished and tested locally but deliberately
**not shipped**. Deploy the whole package at once, following the live-data
backup rule in `CLAUDE.md` §"Deploy rule".

> **2026-11-11: items 1 and 2 SHIPPED** in deploy `6af42a21` ("yalla
> deployyyy") — all 5 stores byte-identical, `main` merged and pushed. They
> stay below as the record of that package. **Item 3 onward is the NEW
> pending package.**

> **2026-11-15: items 3–11 SHIPPED** in deploy `6afa1986` (his "yalla
> deployyyy", 23:45). Backups `_versions/v40-live-backup-2026-11-15-predeploy/`
> and `v41-…-postdeploy/` — **all 5 stores byte-identical**. Verified on prod:
> new client served (mode cards, Active Projects collapse, 💬 chips, Trench
> checkbox, Permissions); `columnPerms` round-tripped through the new server
> PutSchema (set → stored in blob → reverted); seeded Pre-Design labels
> landed and coexist with the team's own manual "Pending Additional
> Information" status label; **AI reminders fired live** (Polish on a
> throwaway draft matched a real SOW Note about exterior conduit — dialog
> rendered, draft deleted after). The package list stays below as the record.

---

## 1. Board width — wide page cap (2026-11-06) ✅ done, tested

**Ask:** "why dont we have this window wide to the red rectangle?"

**Diagnosis.** Two nested caps, and the inner one was the real culprit:

| Element | Cap | Effect |
|---|---|---|
| `main.page` | 1360px | ~640px of empty margin on a 2000px screen |
| `.list-page` (board borrows it) | **1100px** | clipped **528px** of table off the right |

So the table was scrolling three columns (`Post`, `Last update`, part of
`Updates`) out of sight while the page still had 260px of unused room.

**Measured, not guessed:**
- active table natural width = **1628px**
- Installation Review table = **1798px** (carries the extra Reviewer column)
- → **1900px** clears both with room to spare

**Change (3 files, +49/-1):**
- `src/theme.css` — new `.page.page-wide { max-width: 1900px }`
- `src/theme.css` — new `.list-page.board-page { max-width: none }`
- `src/App.tsx:944` — `className={tab === 'board' ? 'page page-wide' : 'page'}`
- `src/App.board.test.tsx` — test: only the Board tab gets `page-wide`

**Deliberately scoped to the Board.** Compose / Requirements / SOW Notes are
forms and prose and keep the 1360px reading width; Drafts and History keep
1100px. Not `max-width: none` — on an ultrawide a 3000px row puts "Project
name" and "Last update" a desk apart and scanning gets worse.

**Verified at 1978px viewport:**

| | before | after |
|---|---|---|
| active table clipped | 528px | **0** (232px spare) |
| review table clipped | ~232px | **0** (62px spare) |
| wasted page margin | 339px | 78px |
| Compose `main.page` | 1360px | **1360px — unchanged** |
| Drafts `.list-page` | 1100px | **1100px — unchanged** |

Full gate green: `vitest run --no-file-parallelism` → **67 files, 1206 tests**.
`tsc --noEmit` clean.

**On a laptop this is inert** — the narrower viewport wins and the table
scrolls exactly as before.

---

## 2. Wire material check — AL vs CU (2026-11-11) ✅ done, tested

**Ask:** Solrite keeps rejecting projects — *"the wires presented on the
submitted evidence (Al) do not match the ones described on the latest planset
submission (Cu)"*. The material legitimately changes after the elevation
review; what was missing is that nothing in the handoff ever **said so**, so
the planset in Salesforce was never updated.

**Change.** Two dropdowns in Compose (what the design SLD shows, what the BOS
will install) produce one **derived** bullet that leads Design Feedback in
both the Slack post and the SF field. A third optional dropdown (service
rating) makes the ask name the conductor size from NEC Table 310.12.

Full detail, including the decisions taken and what was deliberately left out:
`_CHECKPOINT_wire_material_check.md`.

**Files (+6 new, 6 touched):** `src/lib/wireMaterial.ts`,
`src/components/WireCheckRow.tsx`, their tests, plus `src/types.ts`,
`src/lib/template.ts`, `src/components/ComposeTab.tsx`,
`src/components/OutputColumn.tsx`, `src/theme.css`.

**No required gate** — Aboud 2026-11-11: *"we dont use Required on this
website"*. Visibility replaces it: an amber advisory row in the readiness card
that never flips `ready`. Pinned by `OutputColumn.readiness.test.tsx`.

Full gate green: `vitest run --no-file-parallelism` → **69 files, 1250 tests**.
`tsc --noEmit` and `eslint` clean. Driven in the real app on `localhost:8888`.

---

## 3. Trench checkbox — NEC 300.5 depth note (2026-11-12) ✅ done, tested — PENDING

**Ask (Slack #design-sow-team, 2026-11-12):** Jamal — electricians might not
follow the burial code and inspections fail; Omar — "We will start adding
this in our elevations and submission notes going forward". Aboud: a
`[] Trench?` checkbox; ticked → one sentence in the planning stating the
trench depth.

**Change.** `trench?: boolean` on `InstallNotes` (optional — the
panelFacesFront no-migration contract). A "Trench?" checkbox in Compose under
the Conduit raceway subhead. Ticked → the fixed `TRENCH_LINE` sentence
renders LAST under the **Conduit Raceway** bullet, and alone it still makes
the bullet appear. One source (`conduitRunLines`) feeds the Slack post AND
the SF "Installation Window and Planning" blob, so they can never disagree.
Not a PolishKey — the AI can never reword the code reference. No
`missingRequired` gate (standing rule).

**The sentence** (NEC Table 300.5 col 3; 18" is COVER to the TOP of the
conduit — Aboud's thread; 24" under driveways — Abdallah):

> A trench is required for the underground conduit run — minimum 18" of
> cover from finished grade to the top of the conduit per NEC Table 300.5
> (24" under driveways), so the trench depth must be at least 18" plus the
> conduit diameter.

(Revised twice and **APPROVED by Aboud 2026-11-13**: 2026-11-12 "indicate
that we are referring to the depth of the trench" → the word "depth" made
explicit, pinned by a test; 2026-11-13 the `(e.g. a 20" deep trench for a
2" conduit)` example removed — "remove this and save the rest, park it,
i will deploy later".)

**Files (6 touched):** `src/types.ts`, `src/lib/installNotes.ts`,
`src/components/InstallNotesCard.tsx`, `src/lib/record.ts` (hasContent —
trench-only drafts autosave), + pins in `installNotes.test.ts`,
`template.test.ts`, `sfSubmission.test.ts`, `record.test.ts`.

Full gate green: `vitest run --no-file-parallelism` → **69 files, 1258
tests**. `tsc --noEmit` and `eslint --max-warnings 0` clean.

---

## 4. Pre-Design board section + SVT pre-design compose tab (2026-11-15) ✅ done, tested — PENDING

**Ask (Aboud 2026-11-15, after the #sow-svt-collab taskforce kickoff):** SOW
posts a pre-design analysis within hours of the site survey, before design,
so SVT/CLR can make scheduling decisions. Board: a "Pre-Design" group between
the active table and Installation Review, with its own per-project sub-status
(Working on it / Done / Pending Additional Information / Pending Updates).
Compose: a second tab "SVT — Pre-design" (battery-location HO agreement +
alternatives, likely conduit path, upgrades, shared site facts, two-day flag)
producing a formatted SVT post. Research base: `_STUDY_predesign_svt.md`
(Slack reading + 402 records mined for the path vocabulary).

**Board.** 5th section `preDesign` in `splitSections` (flag `predesign?` on
BoardLabel, by-name default `pre-design`/`predesign` — the isReviewLabel
recipe). New label column `columnKey:'predesign'` + `BoardProject.
preDesignStatusId`; the column renders ONLY in the Pre-Design section (the
Reviewer scoping contract). Seeds (NOT system labels, archivable): status
`Pre-Design` (#66CCFF, rank 175 — just before Installation Review) + the 4
sub-status labels, `Working on it` default. The seed-merge machinery delivers
them to the live board on first load after deploy — no migration. Setting a
row's status to Pre-Design auto-seeds the sub-status to Working on it.
EditLabelsModal: a `pre-design` flag on status labels (mutually exclusive
with done/review/out-of-scope) + full label editing for the new column.

**Compose.** Form mode toggle `SVT — Pre-design | SOW — Full scope`
(per-device, `sowpost.composeMode.v1`); both tabs edit the SAME draft, so
shared fields (battery location, walls, stories, services, roof material,
disconnect duration, special cases) are typed once — pre-design work
pre-fills the full SOW compose, no sync layer. New `svt?: SvtNotes` on
PostRecord (no-migration contract): HO-agrees tri-state + location/reason,
2 fixed alternative slots (location+reason each), 5 path ticks
(Back-to-back / Attic run / External run / Trench (underground) / Existing
solar tie-in), path notes, two-day flag. 7 new PolishKeys (`svt.*`) on client
AND server schema (sync test green); ticks and derived sentences are not
polishable. hasContent extended so an svt-only draft autosaves.

**Output.** `src/lib/svtPost.ts` — the SVT post builder. Header
`*Pre-Design Analysis — <name>*` + `kW | jurisdiction | utility`, bullets:
Battery Location (the SAME "Batteries will be installed…" sentence the SF
field prints, then the HO answer, then alternatives) → Most Likely Conduit
Path → Installation Notes (the SOW post's own `installNoteLines`, battery
location and "anything else" omitted) → Scheduling (`TWO_DAY_LINE`, Issam's
CLR GANTT flag). Rendered by the SOW post's own renderers
(`renderItemsText/Html`, extracted from template.ts — formats can never
drift). OutputColumn `mode` prop: SVT mode = readiness card + one
"Copy SVT post" button (dual-format clipboard, same 4 required fields,
Ctrl+Shift+C) + live preview; no SF panel, no note check, no Mark as posted.

**Files:** new `src/lib/svtPost.ts` (+test), `src/components/SvtCard.tsx`,
`src/components/OutputColumn.svt.test.tsx`; touched `src/types.ts`,
`src/lib/{installNotes,record,template,board,boardViews}.ts` (+tests),
`src/board/{types.ts,BoardTab.tsx,EditLabelsModal.tsx}` (+BoardTab test),
`src/components/{ComposeTab,OutputColumn}.tsx`, `src/theme.css`,
`netlify/functions/lib/rewriteSchema.ts`.

Full gate green: `vitest run --no-file-parallelism` → **71 files, 1290
tests** (+32 new). `tsc --noEmit` and `eslint --max-warnings 0` clean.
Driven end-to-end in the real app on `localhost:8888`: status → Pre-Design
section with auto-seeded sub-status, all 4 sub-status picks, SVT tab fill
(HO disagreement, alternative, path ticks, two-day), live preview, copy
toast, SOW tab unchanged with the shared battery location flowing into the
SF field. Demo data left on the LOCAL blobs (Chad Trader in Pre-Design;
Jasmine Fowler draft carries a filled SVT block) for Aboud's own click-through.

**Open (awaiting Aboud):** SVT post wording/section review; whether the
pre-design "Trench (underground)" tick should also pre-tick the SOW trench
box; mobile board shows no Pre-Design section (same as Installation Review).

---

## 5. Compose UX round + include-fix + polish reminders (2026-11-15) ✅ done, tested — PENDING

**Asks (Aboud 2026-11-15, screenshot review of item 4 on localhost):**

1. **Bigger mode buttons.** The SVT/SOW toggle chips became two large mode
   cards at the very top of the Compose page (`.compose-mode-switch` /
   `.mode-card` in theme.css): bold title + subtitle, active card filled
   orange. Moved OUT of the form column to page level.
2. **Aluminum banner removed.** "remove the warning that is popped in yellow,
   it presents in each compose and it is not relatable" — the 2026-10-20
   aluminum-wiring banner fired for every jurisdiction on Othman's 509-row
   list with the same generic sentence. Banner deleted from ComposeTab; the
   list/matcher stay in `lib/aluminumWiring.ts` (own tests untouched);
   `ComposeTab.aluminum.test.tsx` now pins the REMOVAL.
3. **Include checkboxes now reach the SF panel.** They appended requirement
   sections to the Slack post only — `buildSfSubmission` never read them,
   which read as "the checkbox is not working" once SF per-field became the
   submission path. Fix: `buildSfSubmission(record, settings, ahjs?)` appends
   `requirementSections()` (the Slack post's own source) after the clearance
   line of the "Installation Window and Planning" blob, underlined + dashed
   like the other sections; multi-line requirements indent under their dash.
   Readiness card already said "appended" — now the blob agrees.
4. **Polish-time AI reminders.** Clicking Polish now also runs the pre-post
   note check (same `noteCheck` endpoint + `eligibleNotes` +
   `triggerIsGrounded` evidence verification) against the post AS POLISHED —
   the SVT post when the SVT tab is open, the SOW post otherwise — and pops a
   NON-BLOCKING "Reminders — N requirement notes may apply" dialog ("Got it"
   dismisses). No keyword fallback, silent on AI failure: reminders are
   advisory, never an error, and nothing is gated.

**Files:** `src/components/ComposeTab.tsx` (+`ComposeTab.reminders.test.tsx`
new, `ComposeTab.aluminum.test.tsx` rewritten), `src/lib/sfSubmission.ts`
(+test), `src/components/SfSubmissionCard.tsx`,
`src/components/OutputColumn.tsx`, `src/theme.css`.

Full gate green: `vitest run --no-file-parallelism` → **72 files, 1296
tests**. `tsc --noEmit` and `eslint --max-warnings 0` clean. Verified on
`localhost:8888`: mode cards render, banner gone, ticking Include appends
"AHJ Requirements (Harris County)" to the window blob. **The live reminders
dialog could NOT be exercised locally (no OpenAI key in the local env —
Polish is disabled); the mocked component test pins the wiring. Verify the
real AI pass after deploy, same as every AI feature.**

---

## 6. Pre-deploy audit pass (2026-11-15) ✅ done — commit `6bf15a5`

Aboud: "please make full review and audit before we deploy, and make sure
UI/UX is perfect". Two adversarial reviews (correctness/data-safety, UX/a11y)
over the whole `f6fdd95^..HEAD` range + a hands-on browser pass.

**Verdict: NO BLOCKERS.** Confirmed clean (evidence, not hope): the 5 new
seed labels collide with nothing on the live board (checked against the v39
backup by id, name, and sortOrder — 175 lands in the free 170/180 gap) and
can never resurrect an archive or beat a user edit; old clients merge the new
labels/fields untouched and simply show Pre-Design rows in the active table
until they refresh; every new record/board field honors the no-migration
contract; client/server polish keys match in content AND order; Slack text,
Slack HTML, and the SF blob are byte-identical for any record without the new
fields (renderer refactor verified verbatim); an svt-only draft autosaves.

**Fixed from the audit** (all in `6bf15a5`, each pinned by a test where it
can be): the SVT post leaked the "Anything else" box (missing omit check);
sub-status seeding was cell-pick-only → now central `withPredesignDefault()`
(bulk, gate, automations, mobile); reminders could pop for the WRONG record
after a draft switch mid-AI-round-trip → id guards; reminders modal gained
dialog role/autofocus/Escape; mobile board gained the Pre-Design section;
Edit-labels status rows overflowed (6 flags squeezed the rename input to
zero width) → flags on their own line + `.modal.board-labels`; SVT-mode
readiness card now describes the SVT post (3 advisories) instead of
SOW-stage rows with a dead wire advisory; include-requirements checkboxes
say "…in the full SOW post (not this SVT post)" in SVT mode; mode cards
navy-on-orange (5.04:1 AA — white was 2.33:1), aria-pressed group semantics,
focus ring, narrow-width stack, boot-skeleton bones; chips restored on
shared boxes in the SVT tab; copy nits (Pre-Design casing, Homeowner,
"Gantt chart").

**Accepted, not fixed (known + reasoned):** renaming the "Pre-Design" status
label drops the by-name section match unless the `pre-design` flag is ticked
(identical contract to Installation Review); Installation Review rows remain
unlisted on mobile (pre-existing gap, now one section lonelier); users with
a saved column order get the new column appended last until they drag it;
old-build clients show raw `preDesignStatusId` in activity entries during
the rollout window; whole-record merge can drop concurrent svt edits from a
stale client (the store's long-standing semantics, not new).

Final gate: **72 files / 1302 tests green**, `tsc`, `eslint
--max-warnings 0`, `npm run build`, `check:nosecrets` all clean.

---

## 7. Active Projects collapse + Slack requests + crew-days (2026-11-15) ✅ done, tested — PENDING

Three same-day asks after the audit:

**(a) Active Projects.** The main table is titled "Active Projects" with a
count chip and collapses like the sibling sections (`KEY_ACTIVE_OPEN`,
search forces open without writing the preference).

**(b) Paste from Slack — the 2026-11-06 agreed design, now BUILT.** He asked
"i don't see the Paste from Slack anywhere … make sure this function is
working". New `requests?: ProjectRequest[]` on BoardState (merged by
id/updatedAt, tombstoned, on BOTH client `mergeBoard` and server
`boardMerge` — PutSchema extended, the strict-schema lesson). Procedure as
agreed: batch paste → `parseSlackPaste` chunks on blank lines →
`suggestProject` fuzzy name match (all name words, word-boundary; no guess
without a match) → human confirms every match; unmatched park in the inbox
until their row exists (attach/remove there). Amber `● n` chip in the name
cell → viewer modal with Mark resolved. Soft popup at "Working on it"
(by-name, like isReviewLabel); HARD GATE at "Ready to submit"/isDone: each
request confirmed "Resolved — this is done" before the status lands, then
the held change re-dispatches through guardedPatch so needs-a-note gates
still run (putRequests advances boardRef synchronously — without that the
gate re-pops forever). Bulk Set-status filters blocked rows with a naming
toast; mobile refuses the move with a pointer to desktop (no resolve UI
there). Deferred from the original design: the show-requests /
require-requests-resolved ActionKinds in the Automations panel — the gates
are built-in like the rating/note gates instead.

**(c) SVT Scheduling.** `svt.twoDay` (never deployed) replaced by
`crewDays?: 1 | 2` select + polishable `schedulingNotes` box
(`svt.schedulingNotes` on client AND server polish schema). The SVT post's
Scheduling bullet prints ONE_DAY_LINE/TWO_DAY_LINE + the notes.

Gate: **73 files / 1320 tests** green, tsc + eslint + build + nosecrets
clean; all three driven end-to-end on localhost (match screen, inbox park,
chip, gate hold+release, scheduling bullet). Demo data on LOCAL blobs:
Glenda Hodge carries an open wire request; Maria M Acevedo waits in the
inbox.

**Same-day UX round (commit `ac2e147`), his calls:**
- **Updates column RETIRED** — its exact affordance (💬 n / 💬 +, same
  tooltips) moved beside the project name, next to the amber requests chip;
  both chips open the ONE per-project panel.
- **UpdatesModal is now that panel**: the project's Slack requests render
  above the thread (Mark resolved there releases the gate) plus a paste box
  that captures a designer's message for THIS project with no matching step.
  The toolbar "Paste from Slack" stays for batch + the inbox (he chose
  keeping both over a panel-only design).
- **Type-ahead project picker** in the batch modal ("start searching by the
  first letter"): prefix matches first, then contains, Enter picks the top
  hit, clearing the box parks the message in the inbox. Replaced the
  <select> — 400 rows outgrew it.
Gate after the round: **73 files / 1322 tests** green, full gate clean,
driven on localhost.
- **Chips merged into ONE pill** (follow-up same day — "their feature is the
  same"): quiet `💬 +` with nothing, teal `💬 n` with updates, AMBER with
  `● n` (or `💬 n · ● n`) the moment requests are open — the louder state
  wins. 73 files / 1323 tests green. (One `App.integration` flake during the
  gate reproduced identically with the change stashed — pre-existing
  machine-load timing, green on re-run; the vitest-sequential rule stands.)

---

## 8. Monday-style project side panel + threaded replies (2026-11-15) ✅ done, tested — PENDING

**Ask:** "when i click on the update icon i want the updates to open on the
side panel with the name of the posting it with replies under each post for
us to comment on his update, like monday.com". Design approved in chat
(bounded path).

**Panel.** `UpdatesPanel` (replaces `UpdatesModal`, which is deleted along
with `RequestsViewerModal`): a right-side panel (`.upd-panel`, 560px,
slide-in with reduced-motion respect, z-index 40 so gate modals stay above).
NON-MODAL — the board stays live; clicking another row's pill switches the
panel to that project; Escape/✕ closes; switching projects clears any
half-typed draft/reply. Content top-to-bottom: project name → Slack
requests (resolve + direct paste, as before) → composer → thread.

**Replies.** `ProjectUpdate.parentId?` — optional, no migration; a reply IS
an update, so merge, search corpus, "Ask the board", and the pill count all
work untouched. One level deep (Monday's model). `lib/updates`:
`newReply()`, `threadRoots()` (posts newest-first, replies oldest-first; a
deleted post with live replies rides along flagged so the panel renders an
"(update deleted)" stub). Edit/delete rules identical for replies. The
soft popup at "Working on it" now opens this panel instead of its own modal.

**Known gaps:** mobile still renders the flat list (a reply shows as a plain
update there — readable, unthreaded); the panel overlaps the table's right
columns rather than squeezing them (overlay by design).

Gate: **73 files / 1329 tests** green (the recurring `App.integration`
machine-load flake re-verified green in isolation), tsc + eslint + build +
nosecrets clean; driven live (reply posted under Glenda's update, panel
switch, Escape).

---

## 9. SVT Salesforce view + SOW default/left (2026-11-15) ✅ done, tested — PENDING

(1) **SVT output gains "Slack post | Salesforce"** — the same bullets
(`buildSvtLines`, one source) rendered via `buildSvtSfText()` with the SF
plain-text conventions (`underline`/`runLines` now EXPORTED from
sfSubmission.ts so the conventions live once): dashed title underlines,
`- ` lines, nested indents. The main button follows the view — "Copy for
Salesforce" copies plain text only. (2) **SOW is the LEFT and DEFAULT mode
card**; the localStorage persistence was removed so Compose always opens on
SOW. Panel-button polish rode earlier in `item 8` (Add request under its
box, ↩ Reply pill). Gate: **74 files / 1334 tests** green (flake included
this run), full gate clean, verified live.

---

## 10. Users management — email + inline account editing (2026-11-15) ✅ done, tested — PENDING

Commit `d330117`. Admin → Users becomes the account manager Aboud asked for
("manage the users accounts, emails, password"): **Email column** (optional,
contact-info only — never used for login; `TeamUser.email?`, no-migration),
**inline Edit** per row (display name + email; hint that old posts/board rows
keep the previous name), add-form gains "Email (optional)",
`normalizeEmail`/`looksLikeEmail` guards in `src/lib/auth.ts`. Password reset
and role/archive controls already existed and stay. Skeleton column added.
Post-deploy this screen is how the **5-password rotation** chore gets done.

---

## 11. Per-column board permissions (2026-11-15) ✅ done, tested — PENDING

Commit `7e40e93`. The ask: "a dropdown for each column where i can assign
editing permission … refai to edit the stars column but khaled mattar view
only … hide columns from some users."

- **Admin-only "🔒 Permissions"** button on the board toolbar → modal with a
  row per column (name, coordinator, reviewer, status, pre-design status,
  designed date, phase, rating): **Edit** picker (Everyone default / named
  members) + **Hide from** picker (every column except project name).
- Keyed by **username** (renames can't flip access); **admins are never
  restricted** and always see everything; client-side honest-team
  enforcement (accepted threat model).
- Enforced at every write path — desktop applyPatch / applyWithAutomations /
  bulkApply and mobile applyPatch — blocked edits toast "View only" and
  change nothing. Hidden columns vanish from the table **and** the Columns ▾
  menu.
- Storage: `columnPerms` on the board blob — `mergeById` client+server,
  `Stamped` entry in the strict PutSchema (max 200, the `updates`-incident
  lesson applied), tombstone-revive on re-set. Optional field, old blobs and
  old clients untouched, schemaVersion stays 1.
- New: `src/lib/columnPerms.ts` (+tests), `src/board/PermissionsModal.tsx`.
- Gate: **76 files / 1352 tests** all green (no flake this run), tsc, lint,
  build, nosecrets clean. Verified live on localhost: modal, member picker,
  set→label updates→revert persisted; member-side blocking covered by
  component tests (only one real login exists locally).

---

## 12. Pre-Design is a full table, like Active Projects (2026-11-17) ✅ done, tested — PENDING

**Ask (Aboud 2026-11-17):** "Pre-Design is becoming a really important board
for us to work on … it would be like another type of active projects … the
active projects board has features that other boards dont have … sync the
setting make sure they work together. **i need to move columns**." Clarified
in chat: parity between the Active and Pre-Design tables ("same same"), ONE
column layout editable from either section, per-device as today.

**What it is.** The Active table's JSX became a `FullTable` component and the
Pre-Design section now renders it instead of the stripped `SectionCard`. So
Pre-Design gained: headers that drag to move, resize grips, per-column filter
funnels, the select-all checkbox, draggable rows, grouping. Installation
Review / Out of SOW scope / Completed deliberately keep the light table —
they are looked things up in, not worked in. Say the word if you want them too.

**Why the column move needed this.** `Pre-Design status` is hidden in the
active table and off the Columns ▾ menu (each section-scoped column is), so
until now there was no header ANYWHERE that could start a drag on it. Its own
table can. Verified: it moved to second position and stayed there after reload.

**One layout, two tables.** Column order, widths and visibility were already
one shared state — what was missing was being able to *start* a move or a
resize from the Pre-Design header. Now either header does, and the change
lands in both. Each table owns its own `DndContext`: a row drag only means
something inside one section (status is what moves a row between sections),
while a column drag writes the one shared order.

**⚠ The one thing the team will notice.** Pre-Design rows no longer sort
most-recently-touched first. They rank by **sub-status** — the team's own
Edit-labels order, Working on it → Done → Pending… — with the manual drag
order as the tie-break, exactly like the active table. Rows that reshuffle on
every edit cannot be dragged into an order that means anything (Aboud picked
this over keeping newest-first). **The Pre-Design list reorders once, on
everyone's first load after deploy.** The three archive sections are
unchanged and still sort newest-first (pinned by a test).

A drag across sub-statuses is refused with "A row can only be reordered
within its own Pre-Design status while auto-sort is on" — the band rule the
active table already had, told to band by the column that orders this one.

**Decision changed mid-build:** group-collapse state is NOT namespaced per
section, as first sketched. One `collapsed` map is what `shown` and the
select-all safety rule ("never write a teammate's collapsed group") already
assume; splitting it would have put that invariant at risk for a cosmetic
gain. Collapsing a group collapses it in both tables.

**Deliberately NOT built:** "group by Pre-Design status" as a menu option —
the Group by menu is shared with the active table, where that column does not
exist. Easy to add if wanted.

**Files:** `src/board/BoardTab.tsx` (FullTable extracted + Pre-Design wired),
`src/lib/boardViews.ts` (`sortByPreDesignStatus`, `bandMove` takes a `bandOf`,
`splitSections` stops sorting preDesign), `+ both test files`.

Gate: **76 files / 1365 tests** (+13), `tsc --noEmit` and
`eslint --max-warnings 0` clean. The refactor landed as its own commit
(`28ab5c7`) with the Active table provably unchanged before anything was
added; the feature is `43ab22c`.

Driven end-to-end on `localhost:8888` with REAL PointerEvents (dnd-kit
ignores synthetic drags): column move from the Pre-Design header → moved in
both tables; `Pre-Design status` moved for the first time; resize 148→228px
in both; row drag inside a band; cross-band drag refused with the toast;
sub-status ranking (a row marked Done sank below the Working-on-it row);
select-all ticks/unticks and both headers stay in sync; order + widths
survive a reload; no console errors. Demo rows put back to Working on it.

**Left on the LOCAL dev box only** (localhost preferences, not production):
Rating is moved before Designed date and widened to 228px, and Pre-Design
status sits second. "Reset column widths" is in the Columns ▾ menu.

---

## Item 13 — SVT pre-design fields, mined from #sow-svt-collab (2026-11-17)

Read the channel the taskforce actually works in and diffed the three real
pre-design notes (all Omar Rajab, 13–17 Nov) against the built SVT form. The
team had already converged on a seven-beat template unprompted; the form
captured beats 1 and 3 and none of 2, 4, 5, 6, 7. Aboud's call: **additive
only** — the four battery boxes and their tests stay exactly as they were.

Added to `SvtNotes` (all optional, `schemaVersion` stays 1, no migration):

| Block | Fields | Pinned to |
|---|---|---|
| HO agreement | `hoAgrees` widened `boolean` → `boolean \| 'unknown'` | William Giles — "no stated preference" was the headline, and a blank could not say it |
| Clearance | `clearEquipment`, `clearAvailable`, `clearDepth`, `clearRequired`, `clearanceAllMet` | Louis Fritz / Garage — 40" − 11.9" = 28" vs 36" |
| Site conditions | `atticAccessible`, `detachedStructure`, `hoa`, `batteryStacks` | the conditions each note cites to justify a route |
| Cost impact | `costDirection`, `costDrivers[]`, `costNotes` | all three notes name a direction and a driver |
| Homeowner actions | `hoActions[]`, `hoActionsOther` | "clear the garage", "remove or relocate the plants" |
| The ask | `ask`, `blockedOn` | all three notes close with one of four asks |

Post grows from 4 bullets to 9: Battery Location → Conduit Path → **Site
Conditions** → **Clearance** → Installation Notes → **Cost Impact** →
Scheduling → **Homeowner Actions** → **The Ask**. Empty bullets still drop, so
a thin note stays short. `buildSvtLines` remains the one source feeding Slack,
SF and the rich clipboard.

**Battery stacks → kWh.** Ya'rob asked on 2026-11-16 how to verify 2 vs 3
stacks; Daniel Beier answered the same night — read it off the scope, 20 kWh =
1 stack, 40 = 2, 60 = 3. So `batteryStacks` is `1 | 2 | 3`, `STACK_KWH` holds
the mapping, and one pick writes both numbers: "Sold with 3 battery stacks
(60 kWh)." The dropdown shows the kWh so the pick is unambiguous.

Deliberate calls:
- **Zero new polish keys** — every new text input is a short noun phrase, so
  `rewriteSchema.ts` (closed enum, client *and* server) is untouched.
- **"they/them"** for the homeowner in generated sentences — the form cannot
  know a customer's pronouns and this text is pasted into Salesforce.
- **36" is an input with a default, never a hardcoded constant** — the figure
  is equipment- and AHJ-specific and was cited for an inverter, not a battery.
- **No board automation** (Aboud): the ask writes its sentence only; the
  Pre-Design sub-status stays hand-set. Compose never writes to the Board.
- `CLEARANCE_LINE` is now exported from `sfSubmission.ts` and reused, so the
  pre-design note and the SOW handoff cannot word the same claim two ways.
- Two new advisory rows (never gates): "Battery stacks recorded", and a
  contradiction row when a short measurement sits next to a ticked
  "all clearances met". Both print; the row only makes the conflict visible.
- `missingRequired()` still has its 4 entries — no required fields.

Files: `types.ts`, `lib/svtPost.ts`, `lib/sfSubmission.ts` (export only),
`lib/record.ts` (`hasContent`), `components/SvtCard.tsx`,
`components/OutputColumn.tsx`, `theme.css`, new
`lib/svtPost.predesign.test.ts`.

Gate: **77 files / 1414 tests** (+49), `tsc --noEmit` and `eslint` clean.
Two tests (`App.integration`, `BoardTab`) time out under
`--no-file-parallelism` on this laptop and pass isolated in 8s / 18s — load,
not regressions.

Driven on `localhost:8888` against a **blank New Post** (never a real draft —
Compose autosaves), reproducing the Louis Fritz / Garage note: the preview
printed the clearance arithmetic, "Sold with 3 battery stacks (60 kWh)",
"Saves cost — external conduit length", the nested homeowner actions and the
closing ask. Live verdict chip read "✗ Leaves about 28" — short of 36" by
about 8"". **Left behind: one "Untitled draft" (Nov 17, 7:37 PM) in Drafts**
— delete it before the deploy.

Backup of the pre-change files: `_versions/v42-pre-svt-fields-2026-11-17/`.

**Not reviewed yet: whether the Compose skeleton enumerates card blocks**
(CLAUDE.md requires the skeleton to ship with the screen). Check before deploy.

### Item 13b — tick-chip redesign + UI audit (2026-11-17)

Aboud flagged the cost-driver row: eight chips on a row that could not wrap,
so every two-word label broke in half — "long SER / run", "concrete / pad".
Audited with the `ui-ux-pro-max` skill rather than eyeballed.

Findings applied, each tied to a rule the skill returned:

| Rule | Severity | Fix |
|---|---|---|
| Compact Label Overflow | High | `flex-wrap: wrap` on the ROW, `white-space: nowrap` on the CHIP — the row wraps between chips, a label never breaks |
| Target Size (WCAG 2.2 AA, 24×24 CSS px) | High | whole pill is the hit area: `min-height: 30px` + padding, not the ~13px native box |
| Touch Spacing (≥8px) | Medium | `gap: 8px` both axes (was 14px one axis, no row-gap because nothing wrapped) |

Also fixed, from reading the card rather than from the skill: the chips and a
free-text input shared one `.install-row`, so an eight-chip group was squeezed
by whatever sat beside it. New `.tick-field` (`flex: 1 1 100%`) gives a tick
group the whole row; "Another driver" and "Something else" moved to their own
rows and gained a hint saying they join the list above.

Checked state is an **`on` class set by React, not `:has(input:checked)`** —
`:has()` appears nowhere else in `theme.css` (verified: 0 occurrences), and a
class is assertable. New `ChipTicks.test.tsx` guards it, since a group that
forgets the class just looks permanently unchecked and nothing else would
catch that. Applied to `InstallNotesCard` too, so both Compose cards match.

Also added: `accent-color`, hover, `:focus-within` ring, and a
`prefers-reduced-motion` guard on the transition (the file already uses
reduced-motion in 4 places — consistent, not new).

Contrast checked by hand, not assumed: `--dyn-warn-ink` #8a6d00 on
`--dyn-warn-bg` #fff8dc = **4.62:1**, over the 4.5:1 floor.

**Flaky-test note, carried forward:** `App.integration.test.tsx` passes
isolated (31/31, ~12s) but times out under full-suite load on this laptop.
`ChipTicks.test.tsx` was written with 4 `<App />` mounts and tipped it over;
trimmed to 2 and the full suite went green again. Gate now:
**78 files / 1416 tests, 0 failures**, `tsc` and `eslint` clean. Keep new
App-mounting tests lean or this resurfaces.

---

## Items 14–17 — Requirements bulk import + wall fit (2026-11-17)

Aboud's spec: ~265 collected rules against a board that could only add one at
a time. Three findings reshaped it before any code:

- **Aliases were already built.** `Ahj.aliases` exists and `matchAhj` already
  checks them (`lib/ahj.ts:59`). Only the match report was new.
- **The General board already exists and is deliberately NEVER posted** —
  `requirementSections` loops `['ahj','utility','funding']` only. Item 2 is a
  decision to reverse, not a feature to add. **Still unanswered** — see below.
- **Per-rule fields were the real dependency.** Items 1, 3, 5 and 6 all read
  or write them, so they landed first.

| # | Commit | What |
|---|---|---|
| 14 | `f42bdfa` | Per-rule fields, category grouping, superseded hiding |
| 15 | `d89b8e2` | Bulk import: CSV/XLSX/paste, preview, dedupe, batch undo |
| 16 | `05ef66e` | Export (CSV/XLSX) + match report |
| 17 | `5f02b08` | Battery wall-fit from the elevation template |

**No server change was needed for any of it** — `PostSchema`/`AhjSchema` in
`ahjs.mts` are already `.loose()`, so the new post fields pass through the PUT
untouched. That is the 37-hour `.strict()` lesson paying off.

**The contract held throughout is about absence.** A post written before these
fields has no category and no status and must reach Compose exactly as it
always did: `status` absent means `current`; a board with no categories yields
one unlabelled group; all three renderers print that case byte-identically.
The existing wording-pinned tests in `template.test.ts` and
`sfSubmission.test.ts` prove it — untouched, still passing.

**Two bugs the real-.xlsx test caught that hand-built grids could not:**
1. Aliases were collected *inside* the status gate, so an alias on an entry's
   first row vanished whenever that row was "To confirm" — i.e. **"CNP"
   quietly stops matching CenterPoint**. Aliases describe the board, not the
   rule; now gathered from every valid row before any status filtering.
2. A Current row whose twin was held back by status must still import. Status
   filters *before* dedupe, so a skipped row never consumes its twin's slot —
   same ordering, same reason, as the lender gate in `sfWorkbook`.

**Wall fit is deliberately conservative.** Body 23.57" is exact; the gap is
rounded up from the drawn 3.76"/3.97" to a flat 4", so `wallNeeded()` returns
51.14"/78.71" against the template's 50.90"/78.44". A test pins that it is
always *above* the drawn run and within 0.33" — erring toward "needs more
wall" is the safe direction for a fit check.

Gate: **82 files / 1514 tests**, 0 failures, `tsc` clean, `eslint` clean
across `src`.

### Not built, and why

- **Phase 4** (`POST /api/requirements/import`, per-user API tokens) — would
  collide with Aboud's in-flight `guard.ts` work. Also a NEW auth mechanism:
  the app authenticates with one shared `API_PATH_TOKEN` today.
- **ETag / 304 conditional GET** (~240 GB/month) — same collision; it touches
  the exact GET handlers being edited.
- **General board → all jobs** — needs Aboud's decision. The board holds 4
  posts; post 3 ("make sure the designers point out…") is written to the SOW
  engineer, not an installer. Recommendation: **new board, leave General
  alone**. ~40 lines would otherwise reach every Slack post and SF handoff.
- **Compose skeleton** — Compose has never had one and only `UsersTab` uses
  `Skeleton.tsx`. Judgment call: the house rule targets screens that wait on
  the network, and Compose hydrates synchronously from localStorage, so there
  is no flash to cover. Logged rather than built.
- **Full equipment-row wall fit** — needs the inverter / 125A load-centre /
  200A meter / AC-disconnect widths, plus questions 5–8 in
  `_STUDY_equipment_widths_dxf.md`.

---

## 18. Aluminum wiring banner RESTORED (2026-11-19) ✅ SHIPPED `6afe18f4`

**Ask:** "where did the aluminum requirment gone?" → "give me everything back
as it was." Straight reversal of item 5's sub-ask 2.

**History, so this stops looping:**

| Date | What |
|---|---|
| 2026-10-20 | Built from Othman's 509-row xlsx — commit `118a4e9`, deploy `6ad7b41917cb6c0342c3113d` |
| 2026-11-15 | Removed — "not relatable", commit `bbda487`, live in deploy `6afa1986` |
| 2026-11-19 | **Restored, identical** — this item |

**Change (2 files).** Nothing was rebuilt: only the render call had been
deleted in November, so the dataset, matcher, generator script and
`.alu-banner` CSS were all still in place and untouched.
- `src/components/ComposeTab.tsx` — `matchAluminum` import, `const aluMatch`,
  and the `{aluMatch && <div className="alu-banner">…}` block back under the
  Jurisdiction field. **Code lines are byte-identical to `bbda487^`** (verified
  by diff); only the comment carries the new restore note.
- `src/components/ComposeTab.aluminum.test.tsx` — back to the original two
  tests (banner shows / clears off-list; stance never reaches the preview).
  It had been rewritten in November to pin the REMOVAL, which is why nothing
  flagged the banner as missing for four days.

**Restored as it was, deliberately — not the quieter version.** It fires for
**every** matched jurisdiction including the 157 "Allowed per NEC" and 193
"Unknown — call city" rows, and stays **display-only** (never appended to the
post, no approval checkbox — a test pins that). The filter-to-restricted-only
option was offered and he chose everything back; do not re-litigate.

**Pre-change state** backed up to `_versions/v45-pre-aluminum-restore-2026-11-19/`
(ComposeTab.tsx + the removal-pinning test), alongside the 2026-10-20
`v20-aluminum-warning/`.

**Gate green:** `vitest run --no-file-parallelism` → **83 files, 1538 tests**,
all passing (aluminum pair 9/9 on their own). `tsc --noEmit` clean,
`eslint src netlify --max-warnings 0` clean, `vite build` ok,
`check:nosecrets` ok, and `alu-banner` + "Aluminum wiring" confirmed present
in `dist/assets/index-*.js`.

**Still open (unchanged by this):** if Salesforce ever carries the stance on
its jurisdictions object, the lookup can switch source without touching the
banner.

---

## Blocking the deploy

1. Live-data backup is **mandatory** before and after — pull all Netlify
   Blobs into `_versions/vNN-live-backup-YYYY-MM-DD/` and diff after.
2. Wait for Aboud's deploy trigger ("yalla deploy") — package deploys only.

## Unrelated, still open

- Rebecca Post is live at "New project" with Hamzah's special-order Cu SER
  wire request (Slack, Nov 3) un-actioned.

---

## 2026-11-23 — Updates links + bold fix, and Group B board features (items 1–13, 19)

Built in response to the 20-item bot-integration brief. Sequencing decision
(Aboud, this session): **A + B now on one draft; the bot API (items 14–18, 20)
is the NEXT checkpoint for review before the first server-side auth goes live.**

Draft deployed (deploy-preview context): `6b042534a2632c3d867f3e39`
Draft URL: https://6b042534a2632c3d867f3e39--sow-post-generator.netlify.app
Health gate: `/api/<token>/health` → `"store":"sowpost-test"` ✓ (prod store untouched)
Gates: 1568 vitest pass · tsc clean · eslint 0 warnings · build OK · check:nosecrets OK

### Group A — Updates panel links + bold (items 1–4)
- `src/lib/richText.ts`: link tokenizer lifted BEFORE the `*_~` mark scanner —
  bare `http(s)` URLs, Slack `<url|label>` and `<url>`; trailing sentence
  punctuation + URL-internal `_`/`*` preserved. `renderMarksHtml` emits
  `<a target=_blank rel=noopener>` (Slack-paste parity). Bold-open relaxed to
  "not whitespace" so `*#text*` bolds; close unchanged, so `2*3`/`PV_MOD_01`
  stay literal.
- `src/components/RichText.tsx`: anchor render (rel="noopener noreferrer").
- `src/components/FormatToolbar.tsx`: 🔗 Link button inserts `<url|label>`,
  selects the `url` token. Applies to every composer (Updates panel + edit).

### Group B — board features (items 5–13, 19)
- 5 fuzzy duplicate: `findSimilarProjects`/`nameSimilarity` (board.ts, pure,
  no dep). Warning now names the match ("Looks like …"); "Add anyway" unchanged.
- 6 unrated+install-soon: `isUnratedInstallSoon` + `filters.unratedInstallSoon`
  + toolbar toggle + hollow-amber dot.
- 7 one-click undo: `reversePatch` (board.ts, conflict-safe) + ↩ Undo per
  change in ActivityModal → `revertActivity` (reuses applyPatch, stays logged).
- 8 coordinator load: `coordinatorLoads` (active + Pre-Design-not-Done), "n/3"
  badge in the coordinator cell.
- 9 days-in-status: `statusChangedAt`/`daysInStatus` (from activity), chip in
  the status cell.
- 10 filter-on chip: `anyFilterActive` + "Filter on — clear" chip.
- 11 stability: `boardSignature`; `applyServerBoard` returns the same object
  when a poll brings nothing new → no re-render, scroll/dropdown survive.
- 12 batch id: `BoardActivity.batchId`/`source`; shown in bulk + import toasts.
- 13 fields: `BoardProject.sourceUrl`/`requestedBy` (optional); editable in the
  Updates panel header (Source renders ↗).
- 19 data hooks: `td[data-column-id]` on every cell; `data-testid="updates-panel"`.

Tests: `src/lib/boardExtras.test.ts` (new, 22 pins) + richText/FormatToolbar
pins + 3 BoardTab UI pins. All new fields are optional/loose-schema → no
migration; `schemaVersion` stays 1.

### NEXT (Group C — items 14–18, 20): the bot API
Design is `_PLAN_bot_api_and_team_scale.md` §2A–2B. Awaiting Aboud's go on the
honest-team token model before it lands on a draft. Deliverables for that
checkpoint: endpoint list + token-generation steps (token value never in chat).

---

## 2026-11-23 (cont.) — Group C: the bot API (items 14–18, 20) SHIPPED to draft

"do both" → built the full API including the configurable webhook, on the
honest-team token model. Draft `6b042f9faf9fd03d9b791632`, store `sowpost-test`
(gate confirmed). Live end-to-end tested with a real token (minted + revoked
during the test). Gates: 1590 vitest · tsc · eslint(src+netlify) · build ·
nosecrets — all green.

### Backend (new)
- `netlify/functions/lib/botAuth.ts` — bearer tokens: `sow_live_<32B>`, SHA-256
  stored (value shown once), display prefix, live role re-check (demote/archive
  kills the token). `mergeTokens` id/updatedAt. +8 tests.
- `netlify/functions/lib/botBoard.ts` — label/name resolution, section
  precedence, daysInStatus, Compose records join (address/install), fuzzy
  dedupe (server copy of nameSimilarity), conflict-safe `reverseFromActivity`.
  +7 tests.
- `netlify/functions/lib/store.ts` — `getSowpostStoreStrong()` (strong read
  consistency). The API path uses it so a just-minted token authenticates NOW
  and a revoke bites immediately (default eventual consistency failed this live).
- `tokens.mts` — GET list / POST generate / POST revoke (browser lane).
- `botconfig.mts` — GET/PUT webhook config; secret write-only (GET → hasSecret).
- `bot.mts` — `/api/bot/v1/*` bearer router: board, projects/:id, requirements,
  match-report (inputs-only — full scoring is a documented follow-up), changes
  (read); create (409 fuzzy dup unless force), patch (by name, permission-checked),
  updates, changes/:batchId/revert (write). Idempotency-Key dedupe + HMAC webhook.
- `botdocs.mts` — public `/api/docs` HTML (no token values).
- `netlify.toml` — redirects: `/api/bot/*`, `/api/:token/tokens`,
  `/api/:token/botconfig`, `/api/docs`.

### UI (new)
- `src/lib/api.ts` — list/generate/revoke token + get/put botconfig clients. +7 tests.
- `src/components/UsersTab.tsx` — admin-only "Generate API token" (one-time
  reveal + copy + revoke list). Token value never logged.
- `src/components/SettingsTab.tsx` — admin-only "Bot API webhook" section.

### Known limitations (for Aboud)
- `/match-report` serves inputs only (requirements + project count); porting the
  full client match scoring server-side is the one remaining follow-up.
- Honest-team: the token-generation endpoint can't PROVE the caller is an admin
  (no server login yet). Mitigated: admin-only UI, logged, listable, revocable.
  Long-term fix = §2F real login.
- Smoke-test projects ("API Smoke Test ZZZ", "Idem One", "Revert Debug QQQ")
  were left in the sowpost-test store by the live test — test store only.

### 2026-11-23 (cont.) — match-report full scoring (the last follow-up)
Ported `src/lib/requirementsExport.matchReport` + its ahj helpers to
`netlify/functions/lib/botMatch.ts` (+4 tests). `GET /api/bot/v1/match-report`
now returns `{ report: { gaps, blank, checked } }` — the jurisdictions/utilities
with no board, grouped by value worst-first. Docs page updated. Verified live
on draft `6b043781c6572d2dbe710028`: 475 checked, 86 gaps, top = Fort Bend
County (14 jobs). Gates: 1594 vitest · tsc · eslint · build · nosecrets green.
**Group C is now complete with no remaining follow-ups.**

---

## 2026-11-24 — SHIPPED ✅ deploy `6b05beda4d12a83b675dccfd`

Package below (A–D) went to production on 2026-11-24 on Aboud's "finish
everything and deploy". Deploy id **`6b05beda4d12a83b675dccfd`** (state ready,
`getSite.published_deploy` confirms), via `netlify deploy --build --prod`.
- **Backup-first protocol followed.** Pre: `_versions/v48-live-backup-2026-11-24-predeploy/`
  (records 530, board 582 projects / 4462 activity, ahjs 84, users 7, extrawork 1).
  Post: `_versions/v49-live-backup-2026-11-24-postdeploy/`. **All five stores
  byte-identical pre↔post** — no data change during the window.
- **Live verification:** site 200; functions 403 to unauthorized callers; bundle
  `index-DKZ4IpuE.js` has **no `changeme`**; markers present — "Polish a message" ×2,
  "Does the homeowner have a preferred location", "master template" ×2,
  "Equipment width"; removed markers gone — "Cost impact" subhead 0, "Ruled out —
  considered" 0.
- **Still to eyeball on the live site:** the ✉️ message-polisher AI *quality*
  (persona), which can't be tested off localhost.
- **Team NOT yet told** about this package (biggest Compose change in a while).

## 2026-11-24 — SVT Compose rework + Design-Feedback process checks (SHIPPED above)

From Aboud's SVT Compose notes + a follow-up for the Design Feedback card.
**Not deployed** — banked for the next package. Gates all green (1598 vitest ·
tsc · eslint).

### A. Battery location → homeowner-first flow (SVT "Pre-Design analysis" card)
Replaced "does the HO agree with OUR location?" with a HO-first decision tree:
1. **Does the homeowner have a preferred location?** (tri-state —/Yes/No)
2. **No** → one "Battery location (SOW preferred)" box; post prints the
   no-stated-preference line (cost-efficient, easiest for installers).
3. **Yes** → HO preferred location + our analysis, then **Does the SOW team
   agree?** Agree → "Why we agree" (HO's location is the decided one). Disagree
   → "SOW preferred location" + "Why the HO's does not work".
- The decided location lands in the shared `installNotes.batteryLocation` (feeds
  the full SOW post + SF). On agree the card copies the HO's location across;
  the SVT post also reads `svt.hoLocation` directly so it is right even unsynced.
- New `SvtNotes` fields: `hoHasPreference`, `hoAnalysis`, `sowAgrees`,
  `agreeReason`; `hoLocation`/`hoReason` kept. `hoAnalysis`/`agreeReason` are
  polishable (added to `SVT_TEXT_FIELDS` + server `rewriteSchema.POLISH_KEYS`).
- **Migration:** `migrateRecord` maps the old `hoAgrees` on load — `false`→
  (preference + disagree, keeping hoLocation/hoReason), `'unknown'`→no preference,
  `true`→no preference. **⚠ The `true` case has no stored HO location, so any
  old draft that had "HO agreed with our spot" now reads as "no stated
  preference" — eyeball those if any exist.** No schemaVersion bump.

### B. Removals / fixes (SVT card + `svtPost.ts`)
- **Ruled out — considered and rejected** — removed from card AND post.
- **HOA?** — removed from card AND the "HOA: yes/no" post line.
- **Equipment depth (in)** → **Equipment width (in)** (label + post wording
  "deep"→"wide"). Internal key stays `clearDepth` — no record migration.
- **Cost impact** — whole section removed from card AND post bullet.
- **Not covered here** — whole section removed from card AND post bullet.
- **"The Ask"** — heading removed from the Slack/SF post; the closing sentence
  still prints as a plain trailing line. The card dropdown stays.
- Note: stored values on old drafts for the removed fields now print nothing
  (verified by test). Dead exports `COST_HEAD/COST_DRIVERS/NOT_REVIEWED/
  HO_AGREES_LINE` left in `svtPost.ts` (harmless; could prune later).

### C. Design process checks (SOW Compose "Feedback" card)
- New `DesignQaRow.tsx` beside the wire-material check: two tri-state dropdowns
  — "Project files on the shared folder?" and "Used the master template?".
- New top-level `record.designQa = { sharedFolder?, usedTemplate? }`.
- Only an explicit **No** adds a reminder to Design Feedback (both Slack + SF),
  via `designQaLines()` prepended in `effectiveNoteLines('design')` after the
  wire verdict. A blank/Yes prints nothing (won't flag the ~257 open drafts).

### Files
- `src/types.ts`, `src/lib/installNotes.ts`, `netlify/functions/lib/rewriteSchema.ts`
  (new polish keys), `src/lib/storage.ts` (migration), `src/lib/record.ts`
  (hasContent), `src/lib/svtPost.ts`, `src/lib/template.ts`, `src/lib/designQa.ts`
  (new), `src/components/SvtCard.tsx`, `src/components/DesignQaRow.tsx` (new),
  `src/components/ComposeTab.tsx`. Tests updated/added in the matching files
  plus `src/lib/designQa.test.ts` (new).

### D. "Polish a message" button (SOW-team writing persona)
Third AI button in the Compose actions row (next to Polish / هري ابو روي):
**✉️ Polish a message**. Toggles a scratch panel (`MessagePolisher.tsx`) —
paste a rough Slack/Teams message → professional SOW-team version → Copy.
Independent of the record (never reads/writes a draft, can't touch a live post).
- A NEW `mode: 'message'` on `/api/<token>/rewrite` — a WHOLE-message rewrite
  that SKIPS the per-bullet split (the persona restructures: thanks-first
  feedback, bold-label bullets, keeps mate/habeeb/Salam Team, one-paragraph on
  request, keeps MPU/FSU/BOS/4-0 AL/sonnen etc., HO→homeowner). Prompt
  `MESSAGE_SYSTEM_PROMPT` in `rewrite.mts`; temp 0.4, maxTokens 2000.
- Client: `polishMessage(text)` in `src/lib/api.ts` (carrier id `design`,
  server returns it unchanged). 3000-char ceiling reused.
- **⚠ AI output is LIVE-ONLY** — localhost can't test the model (his rule).
  Deterministic parts are unit-tested (`MessagePolisher.test.tsx`, schema mode
  accepts 'message'); the persona QUALITY must be eyeballed on the deploy URL
  before trusting it.
- Files: `netlify/functions/lib/rewriteSchema.ts`, `netlify/functions/rewrite.mts`,
  `src/lib/api.ts`, `src/components/MessagePolisher.tsx` (new),
  `src/components/ComposeTab.tsx`, `src/theme.css`. Tests:
  `src/components/MessagePolisher.test.tsx` (new), `rewriteSchema.test.ts`.

Gates after D: 1603 vitest · tsc · eslint · vite build · nosecrets green.

---

## 2026-11-26 — Remove coordinator-load + days-in-status badges, fix Status fill

**Ask (screenshot):** remove the "n/3" coordinator-load badges and the "Nd"
days-in-status chips (both shipped live 2026-11-24 as items 8/9), and fix the
Status column's color fill, which looked squeezed/cut-off and overlapping the
next column.

**Root cause of the "weird" fill:** item 9 wrapped the Status cell in a flex
row (`.board-status-cell { display: flex }`) so the `LabelCell` button (which
fills via `width: calc(100% + 16px)`) now shared the row with the `Nd` chip —
flexbox shrank the label pill to make room, so the color fill stopped
reaching the cell edge and the chip overlapped the next column's border.

**Change (3 files).** `src/board/BoardTab.tsx`: coordinator cell back to a
bare `<PersonCell>` (dropped the `board-coord-cell` wrapper + load badge +
`coordinatorLoadMap` memo); Status cell back to a bare `<LabelCell>` (dropped
the `board-status-cell` wrapper + days-in-status chip); removed the now-dead
`coordinatorLoads`/`daysInStatus` imports. `src/theme.css`: removed the
`.board-status-cell` / `.board-days-in-status` / `.board-coord-cell` /
`.board-coord-load(.over)` rules. `src/board/BoardTab.test.tsx`: removed the
"item 8" test that asserted the badge rendered (the lib-level tests for
`coordinatorLoads`/`daysInStatus` in `src/lib/boardExtras.test.ts` are
untouched — the functions themselves aren't deleted, just not rendered).

Gate green: `vitest run` → **BoardTab.tsx / BoardTab.columns.test.tsx /
boardExtras.test.ts / boardViews.test.ts, 220 tests, 0 failures**.
`tsc --noEmit` clean.

**Not yet deployed** — banked here per the package rule, awaiting "yalla
deploy".

---

## 2026-11-26 (cont.) — New-project assignment, search persistence, impossible counter, Cancelled hardening

Four asks, all code-level fixes.

**1. New projects start unassigned.** `newProject()` (`src/lib/board.ts`) set
`coordinator: author` ("Q4 default") — adding a row via "+ New project" /
"+ Add project" silently claimed it for whoever clicked Add. Changed to
`coordinator: ''`. The SF-import path (`BoardTab.tsx` `runImport`) already
overrode `coordinator` with the report's own value regardless, so it is
unaffected — comment updated to stop claiming the old default. 3 tests updated
(`board.test.ts`, `BoardTab.test.tsx` quick-add, `MobileApp.test.tsx`) to
assert unassigned + `createdBy` still records the author.

**2. Search text no longer persists across sessions.** `filters` (including
`search`) round-tripped through `localStorage` (`KEY_FILTERS`) whole, so a
search left on reappeared next session reading as "the board lost rows."
Fixed in `BoardTab.tsx`: initial read strips `search` from the persisted
blob, and the write effect never stores it. Every other filter (coordinators,
statusIds, mine, showArchived, date range, stale/unrated toggles,
hideCancelled) still persists as before. The "Filter on — clear" chip
(item 10, already shipped) already covers search in `anyFilterActive` — no
change needed there.

**3. Impossible counter ("21 of 19 active") fixed.** `activeTotal` always
filtered out archived rows, but the filtered `active`/`visible` list includes
them whenever `filters.showArchived` is on — so toggling it could make the
filtered count exceed the total. `activeTotal` now mirrors the same
`showArchived` condition, so the universe both sides are measured against
always matches. New test: `BoardTab.test.tsx` — archived row hidden/excluded
by default (3 of 3), then Show archived widens BOTH sides (4 of 4), never 4 of 3.

**4. Cancelled hardened like Done, not just Hold.** `isOutOfScopeLabel`
(`src/lib/board.ts`, mirrored in `netlify/functions/lib/botBoard.ts`) matched
Hold/Sonnen/ENPHASE/Cancelled by name, admin-overridable via a stored
`outOfScope` boolean — fine for the parking-lot statuses, but it meant a
stray/explicit `outOfScope: false` on a Cancelled-named status would keep
counting it in `coordinatorLoads`, the active-project header total, and any
assignment indicator, the one place that must never happen. Cancelled now
wins UNCONDITIONALLY, the same guarantee `isDone` already has — removed from
the overridable `OUT_OF_SCOPE_DEFAULT_NAMES` set and checked explicitly before
it. Also widened the name match from an exact 'cancelled'/'canceled' Set to
`startsWith('cancel')`, so a team's own wording ("Cancelled — duplicate",
"Project Canceled by HO") still counts. `coordinatorLoads` already had a
passing test for the default case (`boardExtras.test.ts` item 8); the
hardening closes the override gap underneath it.

Gate green: `tsc --noEmit` clean; full `vitest run` — **90 files, 1604 tests,
0 failures** (1603 + 1 new).

**Not yet deployed** — banked per the package rule, awaiting "yalla deploy".

---

## 2026-11-26 (cont.) — SOW Bot card in the Updates panel

**Ask:** pin a parsed summary of the bot's "*SOW Bot notes*" update at the top
of each project's Updates panel — status-chip strip, red Blockers callout
(green "All clear" when empty), collapsed Latest Slack activity with
clickable links, newest-only + "duplicate bot notes" badge, raw-text fallback
on parse failure. Additive only — the sow_bot post itself still renders in
the ordinary thread below, unchanged, with its normal Edit/Delete.

**SOW Bot has not posted a single real note yet** — no API token exists
anywhere as of this session (see the bot-API status check earlier today: 0
active tokens in production or test). So the bullet shape this parses —
`• *Label:* value` / `• *Label:*` + indented `◦` sub-bullets — is NOT a
real sample; it's the exact convention every other post builder in this app
already emits (`renderItemsText` in `template.ts`). If SOW Bot's actual
wording differs once it starts posting, `parseSowBotNotes` returning `null`
(→ the raw-text fallback, rule 6) is the signal to revisit the regexes in
`src/lib/sowBotNotes.ts`, not a bug.

**Files (new):** `src/lib/sowBotNotes.ts` (parser, classifier, newest/duplicate
selection, Amman-time formatter) + `sowBotNotes.test.ts` (22 tests — field
extraction, all 4 states, Blockers' binary rule, fallback on malformed text,
duplicate selection). `src/board/SowBotCard.tsx` (the component) +
`SowBotCard.test.tsx` (9 tests — header, chips, callout, collapse/links,
duplicate badge, fallback). Touched: `src/board/UpdatesPanel.tsx` (3 lines —
computes the newest note, renders the card first in the scroll area),
`src/theme.css` (new `.sowbot-*` rules only).

**Design, run through the `impeccable` skill (Operate mode) rather than
freehanded:** every chip/callout color is the existing token set mixed toward
white/black until it clears 4.5:1 (computed, not eyeballed) — not a new
palette. Pending reuses `--dyn-warn-bg`/`--dyn-warn-ink` exactly as the app
already defines them. The card's teal accent (`--dyn-teal-soft` head +
`--dyn-teal-line` 1px border, ALL sides) is the same combo already used for
selected/active states elsewhere, not a new one — and specifically not the
`border-left` "side-tab" treatment the skill's detector flags as an AI-slop
tell; ran `impeccable detect` against the 3 touched files afterward, 0 new
findings (3 pre-existing unrelated hits elsewhere in theme.css, left alone).
Avatar background is `--dyn-teal-ink` darkened ~30% toward black — the token
alone is only 3.1:1 against white text, short of the floor at this size.

**Verified live**, not just in jsdom: built a throwaway Vite entry
(`sowbot-preview.html` + `src/sowbot-preview.tsx`) mounting the card directly
with 3 fixtures (blockers+duplicate, all-clear, fallback), screenshotted in
Chrome, confirmed chip colors/strip wrapping/Show-more expand+links/callouts
all render as designed, then deleted both files — nothing of it is in this
commit. Used that detour because `netlify dev`'s local API_PATH_TOKEN is
currently mismatched (every `/api/<token>/*` call 403s against this laptop's
dev server — unrelated to this feature, logged here so it isn't rediscovered
cold; the client's stale `localStorage['sowpost.board']` cache was masking it
by rendering old data as if synced).

**sowpost-test only, as instructed.** Also used the test store directly once:
backed up its `board` blob, pushed a throwaway project + a `sow_bot`-authored
update to confirm the end-to-end selection/dedup path server-side, then
restored the exact backup (527 projects / 88 updates, verified byte-identical
after restore). No production reads or writes. No schema change — the
`ProjectUpdate` type is untouched, per the ask ("don't change how the update
is stored").

Gate green: `tsc --noEmit` clean; full `vitest run` — **92 files, 1635 tests,
0 failures** (1635 = prior 1604 + 31 new).

**Not deployed** — awaiting "yalla deploy".

---

## 2026-11-26 (cont.) — Bot API: PATCH /projects/:id/updates/:updateId

**Ask:** let the bot edit its own posted updates — author-scoped (403 for
anyone else's, no admin override), set editedAt/editedBy, show the same
"edited" marker a human edit shows, log an `update-edit` activity entry.

**Change (`netlify/functions/bot.mts`):** new route, modeled directly on the
existing `addUpdate`/`patchProject` handlers — same `readBoard`/`applyToBoard`
merge path, no storage rewrite. Finds the update by id AND projectId (wrong
project or a soft-deleted update both 404 — a tombstoned update reads as
gone, same as a deleted/archived project already does elsewhere in this
API). `before.by !== who.displayName` → 403, checked BEFORE anything else,
and unconditionally — sow_bot is seeded `role: admin` in production, and
admin does not bypass this; it is author identity, not a permission tier.
Identical resubmitted text is a no-op (no activity entry, no edited stamp),
mirroring `patchProject`'s own diff-before-write behavior. Activity entry
carries no `changes` field, matching `putUpdateOnBoard`'s client-side
convention — the text already lives on the update itself. Docs page
(`botdocs.mts`) updated with the new endpoint.

**New test infrastructure for bot.mts** (`netlify/functions/lib/bot.test.ts`,
11 tests) — this file had never been unit-tested before (precedent was
"live end-to-end tested with a real token" only). A small in-memory
`FakeStore` mocks `./lib/store` (get/getWithMetadata/setJSON only, everything
`bot.mts` actually calls) and runs the REAL handler — not a reimplementation
— through: success + persistence + activity log, 403 on someone else's
update (including the admin-role case explicitly), 404×3 (missing / deleted
/ wrong-project), 400×2 (empty/missing text), no-op, 401 on a bad token, and
a human's own token editing their own update. Lives in `lib/` like the
other function tests, not beside `bot.mts` — a sibling `bot.test.ts` showed
up as a phantom "bot.test" function under local `netlify dev` (it scans
every top-level file in `functions/`; `lib/` is never scanned). `tsconfig.json`
gained `allowImportingTsExtensions` to import the `.mts` handler directly
(safe: `noEmit` is already on).

**Live-checked against `sowpost-test`, then reverted exactly:** backed up
its `tokens` and `board` blobs, injected a synthetic `sow_bot` token record
(hash computed the same way `botAuth.hashToken` does) plus a throwaway
project/update, confirmed the data landed correctly in the store itself —
then found `netlify dev`'s local Blobs access does NOT see the same
`sowpost-test` data the CLI (`netlify blobs:get/set`) writes to (every
bearer-authed request 401'd — including pre-existing `GET /board`, nothing
specific to the new route), so a full local round-trip wasn't possible this
session. Restored both blobs to their exact backups (tokens: 4, board: 527
projects / 88 updates — verified). Logging this gap here rather than losing
it: future live bot-API checks on this laptop need an actual deploy preview
(matching how Group C's original "live end-to-end" tests were done), not
`netlify dev`.

Gate green: `tsc --noEmit` clean, `eslint src netlify --max-warnings 0`
clean, full `vitest run` — **93 files, 1646 tests, 0 failures**.

**Not deployed yet** — bundled into today's "yalla deploy" below.

---

## 2026-11-26 — SHIPPED ✅ deploy `6b0871c59d806e767a0f8c71`

Everything above from today — the badge/fill fix, unassigned-coordinator +
search-persistence + impossible-counter + Cancelled-hardening fixes, the SOW
Bot card, and the bot API edit-update route — went to production on
Aboud's "then deploy lets see what we have."

- **Commits:** `71aa23b` (badge/fill), `cbc1105` (unassigned coordinator +
  Cancelled hardening — the search-persistence/counter fix rode along inside
  `71aa23b`'s `BoardTab.tsx` diff, since both touched the same file before
  either was committed), `eea7c1d` (SOW Bot card), `42fc3da` (bot API PATCH
  route), `659fd05` (this file). Pushed to `main`.
- **Deploy:** `netlify deploy --build --prod` (this repo deploys via the
  CLI, not a git-connected auto-build — confirmed not git-connected per
  `_stacks` notes). Deploy id `6b0871c59d806e767a0f8c71`, context
  `production`, state `ready` — `getSite.published_deploy` confirms.
- **Backup-first protocol followed.** Pre:
  `_versions/v50-live-backup-2026-11-26-predeploy/` (board: 601 projects /
  4643 activity / 127 updates; ahjs 84; records 546; extrawork 1; users 7).
  Post: `_versions/v50-live-backup-2026-11-26-postdeploy/`. **All 5 stores
  byte-identical pre↔post** — no live edits landed during the deploy window.
- **Live verification:** site `200`; bundle `index-Bsh1wTaB.js` confirmed —
  **no `changeme`** (the known "locally-built dist bakes the placeholder
  token" trap — my own first `npm run build` locally DID bake it, caught
  before deploying; `netlify deploy --build` injects the site's real env
  instead and the live bundle is clean), markers present: "duplicate bot
  notes" ×1, "All clear" ×1, "Latest Slack activity" ×2. Unauthorized bot-API
  call → `401` (the bearer lane's own "invalid or revoked token", not the
  browser lane's 403 — correct, different guard).
- **Not live-exercised:** the bot API PATCH route itself has no production
  token to call it with yet (0 tokens exist — see the earlier bot-API status
  check this session). Exercise it for real once Aboud generates the
  `sow_bot` token from Admin → Users.

---

## 2026-11-26 (cont.) — HOTFIX SHIPPED ✅ deploy `6b0875fedf2fcc7e371be456`

Aboud asked "where is the UI for the bot update" minutes after the first
deploy — SOW Bot had already posted 11 real notes to production and the
card never rendered for any of them. Root-caused against the real data (see
commit `586a30f`): `by` is the token's display name, not the username the
selector checked; the bullet grammar's colon position and link placement
also didn't match the bot's real output. Fixed, all 11 real posts verified
parsing, 93 files / 1656 tests green, shipped immediately rather than
waiting for the next package (actively broken, user was looking at it).

Backup: `_versions/v51-live-backup-2026-11-26-{pre,post}deploy/` — all 5
stores byte-identical. `getSite.published_deploy` confirms `6b0875fedf2fcc7e371be456`.

---

## 2026-11-27 — bot API: `coordinatorLoad`/`coordinatorCap` + `stale` on `GET /board` rows (built, NOT deployed)

From the Slack brainstorm with SOW Bot (2026-11-26, DM `D0CLUFNHQG7`): it
asked for its ideas #1 (coordinator load) and #4 (stuck-project flag) as
**fields on the existing `GET /board` rows**, not a separate endpoint —
it already pulls `/board` once per run and didn't want a second call.
Aboud: "build whatever u guys see is better for our system."

Both already existed client-side only (`coordinatorLoads` and `agingState`
in `src/lib/boardViews.ts`) and were never exposed on the bot API. Added
server mirrors in `netlify/functions/lib/botBoard.ts`:
- `agingState(project, installIso, nowIso)` → `'none' | 'stale' | 'overdue'`
  (`overdue` wins — install date already passed; `stale` — untouched 14+
  days). New `stale` field on `BoardRow`.
- `coordinatorLoads(projects, labels)` → `Map<coordinator, {load, cap}>`,
  same rule as the browser's "Anas 2/3" chip (active rows + Pre-Design rows
  not yet Done, cap 3). New `coordinatorLoad`/`coordinatorCap` fields on
  `BoardRow`, `null` when unassigned.

Always computed from the **whole board**, never the filtered/paginated
subset `GET /board?status=`/`?coordinator=` may return — a filtered call
must not skew another coordinator's number. Wired into all four
`serializeRow` call sites in `bot.mts` (`GET /board`, `GET /projects/:id`,
`POST /projects`, `PATCH /projects/:id`), each computing the load map from
the freshest project list available at that point (post-merge where a
write just happened).

Docs updated in `botdocs.mts` (`GET /board` response example + two new
`<p class="muted">` notes explaining both fields). 13 new/changed tests in
`netlify/functions/lib/botBoard.test.ts` (agingState ×3, coordinatorLoads
×2 incl. deleted/archived exclusion, serializeRow ×1 for the new fields).
Full suite: 93 files / 1662 tests green. `tsc --noEmit` clean.

**Code backup before editing** (CLAUDE.md rule 5 — these files represent
already-deployed/delivered state): copied `bot.mts`, `botBoard.ts`,
`botdocs.mts`, `botBoard.test.ts` into
`_versions/v52-pre-bot-api-coordload-stale-2026-11-27/` before making any
change.

**Not done (deliberately held):** idea #2 (AHJ bullet should read the
records-layer value instead of SOW Bot's own registry lookup) — SOW Bot's
exact scope is still unconfirmed in the Slack thread as of this entry, so
nothing built for it yet. Idea #3 (Hold vs Salesforce mismatches) — SOW
Bot has no real examples yet, waiting on its first weekly check (Monday
10 AM Amman) or examples from Aboud.

**Not deployed** — queued in this package per the usual rule, holds for
"yalla deploy."

**2026-11-27 (cont.) — SOW Bot's restrictions, applied:**
1. "Don't let my own note edits/posts count as touched for stale" —
   already true: `POST`/`PATCH .../updates` only ever write the `updates`
   collection, never `project.updatedAt`. Confirmed, no code change needed.
2. "Keep `stale: 'none'` for Done, Cancelled, Hold, Sonnen, ENPHASE" —
   code change: `serializeRow` now forces `stale: 'none'` whenever
   `section` is `'completed'` or `'scope'` (every one of those statuses
   lands in one of those two sections). Deliberately broader than the
   browser's own "gate Cancelled only" rule (2026-10-24) — that's the UI's
   call for its own view, this is the bot's. New test: all three statuses
   stay `'none'` even with a passed install date / years-stale
   `updatedAt`; an active row with the same inputs still reads `'overdue'`
   (control case).
3. "`coordinatorLoad: null` → I'll just leave it out of the math" — no
   change needed, that's already the behavior.
4. "Status always wins, stale is just a hint" — no change needed, nothing
   in this API ever lets `stale` affect `status`.
5. "One `GET /board` per run + per-project `GET`s for the notes job, no
   caching needed" — noted, nothing to build.

14 tests now (was 13), full suite 93 files / 1663 tests green, `tsc`
clean. Still not deployed.

**2026-11-27 (cont.) — #2 (AHJ field) built + API error shape standardized + final Slack sweep**

Ran a last "anything else?" round in the Slack thread before deploying
(Aboud: "make sure we did our best integration with him"). SOW Bot's
answer: build #2 into this same deploy, plus 3 small API asks.

- **#2 — `jurisdiction`/`utility` fields.** `linkFromRecords` in
  `botBoard.ts` now also joins `sf.jurisdiction`/`sf.utility` from the
  records layer (posted beats draft, same precedence as `installDate`/
  `address` already used) — new `RecordLink` interface replaces the old
  inline link type. Both land as `jurisdiction`/`utility` on every
  `BoardRow`, `null` when nothing's stored (the fallback-to-its-own-registry
  signal SOW Bot asked for). No schema change — Compose/records already
  carried this, it just wasn't exposed on the bot API.
- **Error shape.** Every `err()` response (and the one direct 409 duplicate
  response) now carries `{ error, code }` — `code` is a stable, status-keyed
  machine string (`bad_request` / `unauthorized` / `forbidden` / `not_found`
  / `conflict` / `payload_too_large` / `internal_error` / `unavailable`) so
  SOW Bot can branch on it instead of parsing `error`'s wording.
- **Rate limits / versioning** — no code change (no limits exist today);
  documented in `botdocs.mts` what SOW Bot should expect if that ever
  changes (429 + `Retry-After`, advance notice) and the `v1`-stays-stable
  promise.
- Docs (`botdocs.mts`): new "Errors, rate limits & versioning" section
  with the full code table; `GET /board` example and field notes updated
  for `jurisdiction`/`utility`.
- Tests: +3 in `botBoard.test.ts` (jurisdiction/utility join, null
  fallback, posted-beats-draft precedence), +5 in `bot.test.ts` (error
  shape across 401/404/403/400). Full suite: 93 files / 1670 tests green,
  `tsc --noEmit` clean.

SOW Bot's own closing line: "That's everything from my side, so go ahead
and deploy whenever Aboud's ready." Still not deployed — holds for
Aboud's "yalla deploy."

---

## 2026-11-27 (cont.) — #3 design approved + built: SF check / Install date on Hold / Slack vs board

SOW Bot ran the real Hold-vs-SF check (32 Hold projects, read-only, status
only — SF didn't expose Hold reasons or install dates). Findings: 3 clean
drifts off Hold (Steven Duval, Leon Gamble, Briggette Jordan), 5
duplicate/ambiguous-record cases ("grant"/Grant Miller, David Hardage,
James Rowell, Elizabeth Thomas, Briggette Jordan again), 1 odd case
(Austyn Johnson — Hold in both, but the board still carries a Nov 30
install date), 26 still match. I proposed a design in the Slack thread
(`D0CLUFNHQG7`), SOW Bot and Aboud both signed off with small corrections,
then Aboud approved it live ("if it give us an update that this was
checked on this day and this date it would be helpful... yes").

**Approved design, built:**
- 3 new recognized bullets in `src/lib/sowBotNotes.ts` (reusing the
  existing SOW Bot Notes card — no schema change, no new bot-API field):
  `SF check`, `Install date on Hold`, `Slack vs board` (this last one
  bundled in at Aboud's request — it was idea #2's "Slack vs board
  conflict" ask, folded into the same round since both are small text-only
  additions to the note).
- `SF check` classification is its own fixed vocabulary (`Drifted` →
  blocked/red per SOW Bot's correction — Briggette Jordan is red, not
  amber, since neither of her two SF records is Hold; `Ambiguous` →
  pending/amber; `Matches Hold` → ok/green; absent → unknown), kept
  separate from the shared BLOCKED_RE/PENDING_RE keyword lists so
  "drift"/"ambiguous" can't false-positive on other fields.
- `Install date on Hold` and `Slack vs board` are binary, Blockers-shaped:
  present+non-blank = blocked, absent = ok (their presence IS the flag).
- **UI change** (`SowBotCard.tsx`): `Slack vs board` gets a dedicated red
  callout like Blockers, but — per Aboud/SOW Bot's agreement — ONLY
  renders when there's an actual conflict; unlike Blockers there is no
  always-visible green "no conflict" box, since no-conflict is the common
  case and a box for it would be noise. `SF check`/`Install date on Hold`
  get ordinary chip+field-list treatment, nothing special.
- **Caught before it shipped wrong data:** SOW Bot's planned format put the
  check-date INSIDE the bold label (`*SF check (checked Fri, Nov 27)*:`),
  which the parser's label-match regex would never recognize (it matches
  the literal label text, not a dynamic suffix) — every one of the 32
  Hold notes it was about to write would have silently failed to parse.
  Flagged immediately with the corrected format (date inside the VALUE,
  not the label) before it finished writing them.
- Tests: +8 in `sowBotNotes.test.ts` (SF check ×4, Install date on Hold
  ×2, Slack vs board ×2), +4 in `SowBotCard.test.tsx` (conflict-only
  callout, SF check/Install-date-on-Hold rendering), chip-count assertion
  updated 8→11. Full suite: 93 files / 1683 tests green, `tsc --noEmit`
  clean.

Duplicate/ambiguous SF records are never auto-resolved by any of this —
the card only flags "ambiguous," a human still picks the live record and
moves the board by hand. Nothing in this round touches board data,
Salesforce, or auto-moves anything off Hold.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-11-27 (cont.) — round 2 built: copy-note, link buttons, collapsed-empty fields, Production/shade

Aboud approved both of SOW Bot's yes/no questions (Production/shade bullet,
notes-job channel/search changes) after I gave an explicit recommendation
("yes to both") grounded in the dry-run data — the cancellations and 3 of
4 real install dates it found came from channels it doesn't search today,
so without that change the Slack-vs-board conflict feature would miss its
own best cases. SOW Bot applies its own notes-job changes on its side;
nothing there is code in this repo.

**Built, all three "For Claude" asks plus Production/shade, with SOW Bot's
tweaks applied:**
- **Copy-note button** (`SowBotCard.tsx` header) — `navigator.clipboard
  .writeText(update.text)` + local "Copied ✓" flip, same pattern as
  `MessagePolisher`'s Copy button. No toast plumbing threaded through
  `UpdatesPanel`/`BoardTab`.
- **Link buttons by destination** — a trailing bare-URL line renders as a
  small pill ("Slack ↗" / "Salesforce ↗" / "Open ↗" fallback) instead of
  the raw URL string, keyed off the link's hostname. Scoped to
  `SowBotCard` only via a new `FieldValue` helper — `RichText` itself is
  untouched, it stays byte-faithful to Slack for ordinary human updates.
- **Collapse empty fields** — fields in the `unknown` state (real "Not
  found"/"Not posted yet"/absent) collapse out of the `<dl>` into one
  muted "Not yet available: …" line; the chip strip is untouched (every
  field, every color, same as before). A field reading "None found" never
  lands here — no keyword match, classifies `ok` not `unknown` — so it
  keeps its full row, confirmed against the classifier before building
  rather than guessed.
- **Production / shade** — new field, exact label `*Production / shade*`,
  generic chip + detail-row treatment (not a binary flag like Blockers) —
  split out of Blockers per the dry-run evidence (tree-trim %, panel-count
  changes were reading as problem reports).
- `src/lib/sowBotNotes.ts`: exported `BARE_URL_RE` so the card's link-button
  renderer and the parser share one definition of "what counts as a link
  line."

Tests: +6 in `sowBotNotes.test.ts` (field order/count), +8 in
`SowBotCard.test.tsx` (copy button, link labels ×2, collapse ×3,
Production/shade). Full suite: 93 files / 1690 tests green, `tsc --noEmit`
clean.

**Visually verified** against 3 real/realistic cards (Robert Cook and
Kenneth Eller from the actual 20-project dry run, plus a synthetic Hold
note) in a throwaway Vite preview harness (`sowbot-preview.html` +
`src/sowbot-preview.tsx`, both deleted after use, never committed) — link
buttons, chip colors, the collapse line, and the conditional Slack-vs-board
callout all render as designed.

Still not deployed — this completes everything approved so far; holds for
Aboud's "yalla deploy" and a `sowpost-test` preview with the real 20
dry-run drafts before that.

---

## 2026-11-27 (cont.) — 3 fixes from SOW Bot's screenshot review

Shared the round-2 preview directly in Chrome (and as screenshots in
Slack) rather than just describing it. SOW Bot caught 3 real bugs from the
screenshots, all fixed:

1. **Conditional fields now hide completely when the note never wrote the
   bullet** — SF check, Install date on Hold, Slack vs board. Before: all
   three always got a chip (mostly green "ok") and Install date on Hold
   got a full "—" row, even on ordinary active/pre-design notes that never
   produce those bullets at all — reading as "checked, nothing wrong" when
   the truth was "not applicable to this note." New `CONDITIONAL_FIELDS`
   set in `SowBotCard.tsx`; a `visibleFields` filter (before computing the
   chip strip / plain fields / detail-vs-empty split) drops any of these
   three entirely — no chip, no row, no "Not yet available" mention —
   unless `present` is true. Every other field's absence still shows
   (grey chip / "Not yet available"), since for those, absence really is
   a real, useful answer.
2. **Blockers: no callout at all when the bullet is simply absent.**
   Before: absent and "None" both rendered the same green "All clear —
   no blockers reported" box, which is wrong — only an explicit "None" is
   a confirmed-clear result; a note that never checked Blockers should say
   nothing. Fixed by gating the "All clear" branch on `blockers.present`,
   not just `state !== 'blocked'`.
3. **Latest Slack activity is no longer collapsed behind "Show more."**
   SOW Bot's read, from real coordinator usage: "it's the first thing a
   coordinator checks." This REVERSES the original spec's rule 4
   ("collapses behind a toggle by default") — flagged clearly rather than
   silently changed, consistent with Aboud's standing "build whatever you
   two think is better" latitude. Removed from `CALLOUT_FIELDS` entirely;
   it's now an ordinary field in the chip strip + detail list, same
   treatment as Survey/SVT or AHJ/utility. Deleted the now-dead
   `activityOpen` state, the toggle button, and its 4 CSS rules;
   `.sowbot-card` grew its own `padding-bottom` since no single block is
   guaranteed to render last any more.

9 test changes/additions in `SowBotCard.test.tsx` (conditional-fields
hidden ×2, Blockers-absent-means-no-callout ×1, activity-always-visible
rewrite ×1, chip-count fixture update). Full suite: 93 files / 1693 tests
green, `tsc --noEmit` clean.

**Visually re-verified** in the same Chrome tab (Vite HMR picked up the
change live) — all three fixes confirmed correct against the same 3
cards. Screenshots shared with SOW Bot in Slack both before and after.

Still not deployed — SOW Bot said "everything else is good to go" after
these three; this should be the last round before `sowpost-test`.

---

## 2026-11-27 (cont.) — UI polish pass via the `ui-ux-pro-max` skill

Aboud asked specifically to use an installed design skill with Apple
design sensibility (not the Anthropic one) to improve the card's
presentation. Ran `ui-ux-pro-max`'s search tool rather than guessing:

- A full `--design-system` query matched a generic "Real-Time/Operations
  Landing" + dark-mode style — wrong fit (this isn't a new landing page,
  isn't dark mode) and was discarded per the skill's own "verify fit
  before applying" instruction.
- A targeted `--domain style` query for "bento apple dense dashboard"
  surfaced the right match: **Apple Native Experience** — content-first
  hierarchy, restrained borders/shadows (not both), semantic/adaptive
  color tokens, purposeful 150-300ms transitions, platform-appropriate
  10-16px radii. Explicitly recommends against requiring Liquid Glass or
  blur. Bento Grid and Liquid Glass (the two literal "Apple" styles) were
  deliberately NOT applied — both are scoped to marketing/feature-showcase
  surfaces and navigation chrome respectively, not a dense data card
  someone reads dozens of times a day.
- A `--domain ux` query on chips/badges confirmed the card was already
  compliant (chips never wrap, state isn't color-only — a visually-hidden
  SR label already existed).

**Changes made** (`theme.css` only, zero behavior change):
- `.sowbot-chip`, `.sowbot-link-btn`, `.sowbot-dup-badge`: hardcoded
  `border-radius: 999px` → `var(--radius-pill)` (same value, now
  token-sourced, matching "semantic tokens, not hardcoded" from the
  matched style).
- `.sowbot-callout`: hardcoded `8px` → `var(--radius-input)` (same value;
  this token is already the established radius for this category of box
  everywhere else in the app).
- `.sowbot-copy-btn`: adopted the same soft-background-tint-on-hover
  language `.sowbot-link-btn` already used (was underline-only before) —
  one interaction pattern for both small actions in the card, with a
  150ms ease-out transition instead of an instant snap.
- `.sowbot-chip`: padding `3px 9px` → `4px 10px`, a touch more breathing
  room in the pill.

**Deliberately NOT changed:** the card's own 14px/10px spacing rhythm —
checked the surrounding Updates panel (`.upd-panel-scroll`, `.upd-item`)
and found it already uses a loose, non-strict-8pt scale (7px/10px/18px);
snapping just this card to a stricter grid would have made it look
foreign next to its siblings, not more polished. Also left typography
alone — the app uses Figtree everywhere; swapping to an Apple system-font
stack for one card would break consistency for a sensibility cue, not a
real improvement. Elevation was already correct (border only, no
shadow) before this pass.

Visually re-verified in the same throwaway Chrome preview. 93 files / 1693
tests green (CSS-only, no test changes needed), `tsc --noEmit` clean.
Still not deployed.

---

## 2026-11-27 (cont.) — 2 more fixes from Aboud's review of the polish screenshots

1. **Blockers CHIP had the same false-all-clear bug the callout did.**
   The callout got gated on `blockers.present` in the earlier round, but
   `classifyField`'s blockers branch still returned `'ok'` for `!present`
   — so the chip in the strip stayed green on a note that never wrote a
   Blockers bullet at all (the synthetic Hold note). Fixed at the
   classifier: absent now returns `'unknown'` (the same grey chip every
   other field gets when absent), not `'ok'`. Only an explicit
   blank/"None" value, which IS present, reads as a real "ok." This also
   means `blockers.state === 'ok'` now implies `present === true` always
   — the callout's existing `blockers.present` gate is now redundant but
   still correct, left as-is.
2. **"Install date" listed as missing right next to "Install date on
   Hold: Nov 30, 2026"** — the same fact, stated twice, once as "gone"
   right above where it's actually shown. `SowBotCard.tsx`'s
   `emptyFields` computation now excludes the generic `installDate` field
   from the "Not yet available" summary specifically when
   `installDateOnHold` is present — on a normal note with no Install date
   on Hold bullet at all, "Install date" still lists normally when
   missing.

Tests: +1 in `sowBotNotes.test.ts` (Blockers-absent now asserts
`'unknown'`, flipped from the old `'ok'` assertion), +3 in
`SowBotCard.test.tsx` (Blockers chip grey when absent, Install date
suppressed when superseded, Install date still listed when not). Full
suite: 93 files / 1696 tests green, `tsc --noEmit` clean. Re-verified
visually against the same synthetic Hold note — both fixes confirmed.

Still not deployed.

---

## 2026-11-27 (cont.) — NEW FEATURE: Install feedback (Compose + bot API + card)

Aboud asked whether to add a post-install feedback field in Compose; SOW
Bot proposed the exact shape (Outcome pick, "What changed" chips, Notes,
Link). Aboud approved ("Aboud said yes"), SOW Bot sent the full spec plus
two open questions. Answered both in Slack before building, per SOW Bot's
ask:
- **One entry per project, editable in place** (same model as `rating`),
  not one per author — the free-text Updates thread already covers
  multiple perspectives if ever needed.
- **Who can edit it:** corrected myself here after researching — Compose
  has NO per-field permission system (unlike the board's `columnPerms`,
  which only gates the bot API's `PATCH /projects/:id`). Any team member
  who can open the project in Compose can edit this, same as every other
  Compose field today. Flagged that building field-level Compose
  permissions would be a separate, bigger feature.
- SOW Bot additionally asked to (a) hard-block the bot token from ever
  writing this even if `columnPerms` would allow it, and (b) store
  `editedBy`/`editedAt` for a "by X, Nov 27" byline. Both built.

**Data model** (`src/types.ts`): new top-level `installFeedback?:
InstallFeedback` on `PostRecord`, same "optional, no-migration-contract"
shape as `wire`/`designQa` (the fork's research found this precedent
first). `InstallFeedbackOutcome = 'as-designed' | 'minor-changes' |
'rework'`; `INSTALL_FEEDBACK_CHANGED_ITEMS` is a fixed list (Panel layout,
Conduit run, MSP / main panel, Battery / inverter location, Roof /
structural, Other), not free text, so the board/bot API can render them as
discrete chips.

**Compose UI**: new `src/components/InstallFeedbackRow.tsx`, mounted in
the Feedback card right after `DesignQaRow` — mirrors its exact
`update((r) => ...)` patch pattern and `InstallNotesCard`'s existing
`.service-ticks` multi-select markup (reused, not reinvented). "What
changed" only shows once an outcome other than "Went as designed" is
picked. Every save stamps `editedBy` from `settings.lastAuthor` (the same
"who's using Compose right now" proxy `record.author` already uses
app-wide — there's no per-session login on this app's browser lane) and
`editedAt`.

**Board/card wiring**: new `installFeedbackOf(lp)` in `src/lib/
boardViews.ts` (posted-beats-draft, same precedence as `installDateOf`).
`BoardTab.tsx` threads `installFeedbackOf(postsByProject.get(id))` through
`UpdatesPanel` into `SowBotCard` — a new `installFeedback` prop, read-only,
same "board never writes back to Compose" rule as the install-date
column. Renders a NEW `InstallFeedbackBlock` near the top of the card
(right after the chip strip, in both the parsed and the raw-fallback
paths — independent of whether the bot's own note parses, or even exists
for that project at all): green/amber/red by outcome, "what changed"
chips (new `.sowbot-tag-chip` style — the app's existing `.tag-chip` has a
delete button, wrong affordance here), notes, a destination-labeled link
button (reusing the existing `linkLabel`/`.sowbot-link-btn` from the SF
check round), and the "by X, Nov 27" byline. Hidden entirely when nobody
has picked an outcome yet.

**Known gap, flagged but not resolved:** SOW Bot said its notes job only
covers "Working on it"/"New project"/Pre-Design + the weekly Hold check —
it does NOT post notes for Installation Review or Done, which is exactly
when install feedback is most likely to get entered. Today, the
`InstallFeedbackBlock` only renders when a SOW Bot note already exists for
that project (`UpdatesPanel` gates `<SowBotCard>` on `botNote &&`) — so a
project with real feedback but no bot note won't show it anywhere yet.
Need to ask Aboud/SOW Bot whether the card should show for install
feedback alone, with no bot note.

**Bot API** (`netlify/functions/lib/botBoard.ts`, `bot.mts`): `GET /board`
rows get a new light `installFeedbackOutcome` field (outcome string or
`null`); `GET /projects/:id` gets the full object via a new
`installFeedbackOf(records, id)` (atomic — posted's whole object wins over
draft's, never mixed field-by-field, since these describe one feedback
event). **No PATCH route exists for it anywhere** — not added to
`FIELD_COLUMN`/`patchProject`'s patch surface at all, enforced by omission
rather than a bypassable permission check, with an explicit code comment
warning against adding one without revisiting the decision. A regression
test locks this in: PATCHing `/projects/:id` with `installFeedback` in the
body is silently ignored (400 "nothing to change"), confirmed nothing
written to the underlying record. Documented in `botdocs.mts`.

**Tests**: +4 in `botBoard.test.ts` (linkFromRecords outcome, full-object
precedence incl. atomicity + draft-fallback), +3 in `bot.test.ts` (GET
null/populated, PATCH-ignores-it regression), +3 in `boardViews.test.ts`
(installFeedbackOf precedence), 6 new in `InstallFeedbackRow.test.tsx`,
+7 in `SowBotCard.test.tsx` (hidden/green/amber/red/fallback-still-shows).
Full suite: 94 files / 1718 tests green, `tsc --noEmit` clean.

Visually verified all three outcome colors + chips + notes + link +
byline in a throwaway preview. Still not deployed — queued for
`sowpost-test` alongside everything else, holds for Aboud's "yalla
deploy."

---

## 2026-11-27 (cont.) — Install feedback: own card, decoupled from the bot note

SOW Bot's response to the gap I flagged: "yes, show it without needing a
bot note," plus one step further — "pull Install feedback out of the SOW
Bot card into its own small card above it, so nobody thinks the bot wrote
a person's verdict." Also asked me to double check my own preview
fixtures for the false-all-clear bug; confirmed they DID have an explicit
`Blockers: None` bullet, not an absent one — no bug there, correctly
verified rather than assumed.

**Refactor**: extracted the whole install-feedback block out of
`SowBotCard.tsx` into a new standalone `src/board/InstallFeedbackCard.tsx`
— its own pinned card (own border/radius, own "Install feedback" + "by X,
date" header, NO bot avatar or "SOW Bot" label anywhere), rendered in
`UpdatesPanel.tsx` ABOVE `<SowBotCard>` and completely unconditionally —
no longer gated on `botNote` existing at all. Verified visually both ways:
with a bot note (feedback card sits above it, visually separate) and with
NO bot note at all (feedback card shows alone, SOW Bot card absent).

Shared bits renamed off the "sowbot-" prefix since they're now used by two
different cards, not one: `.sowbot-link-btn` → `.link-btn-ro`,
`.sowbot-tag-chip`/`.sowbot-tag-row` → `.tag-chip-ro`/`.tag-chip-row`.
`linkLabel()` exported from `SowBotCard.tsx` and reused rather than
duplicated. Dead `.sowbot-callout.warn` variant removed (nothing uses it
now that Install feedback owns its own severity classes).

Tests: moved the 5 install-feedback cases out of `SowBotCard.test.tsx`
into a new `InstallFeedbackCard.test.tsx` (adjusted for the new standalone
markup/role), +1 new ("no byline when editedBy absent"). Full suite: 95
files / 1718 tests green, `tsc --noEmit` clean.

**Not yet decided — Aboud's call, per SOW Bot**: whether its notes job
should also cover Installation Review (currently only "Working on it" /
"New project" / Pre-Design + the weekly Hold check). SOW Bot's own
position: leave Done out regardless, since that's 416 projects — too
large a backfill for a feature meant to catch things going forward, not
re-litigate the whole archive.

Still not deployed.

---

## 2026-11-27 (cont.) — NEW FEATURE: "Run SOW Bot" manual trigger button

Aboud: "can we have a button on the website where we can trigger u
manually? so whenever we import new projects from salesforce i can ask u
to run the analysis." SOW Bot confirmed it already set up its side (a
"SOW Bot notes on demand (board button)" routine, up to 40 ids per click,
covers "every in-scope project without a note" when no ids are sent) and
sent the exact build spec: a board button that POSTs
`{"projectIds": [...], "requestedBy": "<user>"}` to its webhook, with the
webhook URL and Authorization header kept server-side in Netlify env
vars, never in the browser, and debounced repeat clicks.

**New Netlify function** `netlify/functions/sowbotrun.mts` — browser-lane
(Origin + path-token guard, like `botconfig.mts`/`ahjs.mts`), NOT the
bearer-token bot lane. Reads `SOW_BOT_WEBHOOK_URL`/`SOW_BOT_WEBHOOK_AUTH`
from `process.env` only (missing ⇒ 503, never a crash), proxies the POST
server-side with an 8s timeout, maps a non-2xx or network failure to a
clean 502 rather than surfacing raw details to the browser. Both env var
names added to `.env.example` and `_stacks/env/ENV-CATALOG.md` — real
values are Aboud's to paste in himself from the Grok Bot app; I never see
or type the actual secret.

**Client**: `runSowBot(projectIds, requestedBy)` in `src/lib/api.ts`,
same thin-wrapper pattern as every other function there.

**Board UI** (`BoardTab.tsx`): two entry points, never both visible at
once so the "Run SOW Bot" label is never ambiguous about its scope —
- Toolbar, next to "Import from Salesforce" (hidden while anything is
  selected): sends an empty `projectIds` list, SOW Bot's own "all without
  a note" case.
- Bulk-selection bar (replaces the toolbar one once rows are picked):
  sends just the selected ids.

Both disable while the request is in flight and for a 5s cooldown after
(SOW Bot's own "debounce repeat clicks" ask), show a "Queued — SOW Bot
will post notes… in a few minutes" toast on success, and a plain-language
error toast on failure (never a silent failure or a crash).

**Tests**: 9 new in `netlify/functions/lib/sowbotrun.test.ts` (payload
forwarding incl. the empty-array case, guard 403, method 405, body 400s
incl. the 40-id cap, missing-config 503, webhook-failure/network-error
502 — all via `vi.stubEnv`/`vi.stubGlobal('fetch', ...)`, no live network
call). +4 in `BoardTab.test.tsx` (bulk-bar sends selected ids only,
toolbar sends empty array, busy-disables-the-button, error toast on
failure). Full suite: 96 files / 1731 tests green, `tsc --noEmit` clean.

Still not deployed — this needs the two env vars set in Netlify before it
can do anything live, which is Aboud's step, not mine.

---

## 2026-11-27 (cont.) — "Run SOW Bot" rebuilt to Aboud's full 11-point spec + SOW Bot's two corrections

Aboud sent a much more detailed spec than the first cut above covered —
env var handling, request validation, rate limiting, eligibility checks,
logging, failure handling, and the signed-in gate, numbered 1–11 plus a
test-store guard. SOW Bot followed up with two corrections: cooldown must
be 60s not 5s ("each click starts a full Slack sweep and a quick second
click would run all of it again"), and asked me to confirm the function
actually rejects anyone who isn't signed in.

**Renamed** `sowbotrun.mts`/`sowbotrun.test.ts` → `run-sow-bot.mts`/
`run-sow-bot.test.ts` (`git mv`) and rewrote both in full.

**The honest answer on "signed-in only" (point 11 / SOW Bot's question):**
checked `src/lib/auth.ts` directly rather than assume — this app has **no
server-side session/credential system at all**. Passwords are verified in
the browser against a publicly-fetched roster; no token or cookie is ever
issued. So "only signed-in team members can call it" cannot be
cryptographically enforced here, full stop. What the rebuilt function
actually does: the same Origin+path-token guard every other function
already relies on, **plus** a check that `requestedBy` names a real,
non-deleted entry in the `users` blob (rejects a made-up name). That is
the same security ceiling the rest of this site already has — not a
weaker one for this button, but not a stronger one either. Said this
plainly in the code comment rather than overclaiming it.

**Point-by-point:**
- **1 (env vars)** — unchanged from the first cut: `SOW_BOT_WEBHOOK_URL` /
  `SOW_BOT_WEBHOOK_AUTH`, server-side only, named in `.env.example` and
  `_stacks/env/ENV-CATALOG.md`. I never run `netlify env:set` with real
  values or ask for them in chat — that's Aboud's step, from his terminal.
- **2 (strict body)** — `BodySchema` is `.strict()`: `projectIds` (≤40,
  optional) + `requestedBy`; any other field is a 400.
- **3 (button + "all without a note")** — unchanged shape from the first
  cut (toolbar = empty list, bulk bar = selected ids), now also hidden
  entirely for a signed-out viewer (`meUsername` check) on both entry
  points, and the toast text is the literal "Queued, notes in a few
  minutes." SOW Bot asked for.
- **4 (test-then-tell)** — still pending Aboud's own click on `sowpost-test`
  (see below).
- **5 (store guard)** — reused the already-existing `sowpostStoreName()`
  rather than inventing a second detector; sends `"sowpost"` vs
  `"sowpost-test"` in the webhook body.
- **6 (server-side rate limit)** — new Blobs key `sowbotrun-ratelimit`,
  same optimistic-concurrency pattern as the board blob: 1 call/user/60s +
  20/user/hour, persisted (survives cold starts), 429 with `Retry-After`
  on excess.
- **7 (validate against the board)** — dedupe, must exist, must not be
  Completed/Cancelled (exported `isDone`/`isCancelled` from `botBoard.ts`
  for this — Hold and everything else still goes through, per Aboud's
  literal wording). Returns `{accepted, skipped: [{id, reason}]}`.
- **8 (requestId + timestamp)** — UUID + ISO timestamp in the outbound
  webhook body, for SOW Bot's own dedup/tracing.
- **9 (/changes log)** — one `Activity` entry per accepted id, shared
  `batchId` = the request id, `action: 'sow-bot-run'`, metadata = store
  name + webhook status code only. Pinned by a test that `JSON.stringify`
  of the log entry never contains the secret or the webhook URL.
- **10 (failure handling)** — 10s timeout via `AbortController`, no
  automatic retry, exact UI wording "SOW Bot didn't respond, try again
  later" on any non-2xx or network error.
- **11 (hide + disable)** — covered above; button also disables for the
  60s cooldown window and while a call is in flight.

**Tests**: rewrote `run-sow-bot.test.ts` to 22 cases covering guard/method/
config, strict-schema rejection, the roster-membership check (fake name,
soft-deleted user, real member), project eligibility (Completed/Cancelled/
deleted/unknown skipped, Hold passes, dedup, all-skipped 400), the webhook
payload shape and store-name swap, 502 on failure, the /changes log
(including the secret-never-appears assertion), and rate limiting with
`vi.useFakeTimers()` (60s window, 20/hour cap, per-user independence).
Updated `BoardTab.test.tsx` for the new toast wording, the 60s cooldown,
and hidden-when-signed-out on both entry points.

Full suite: **96 files / 1748 tests green**, `tsc --noEmit` clean.

**Deploy-safety check done before anything else**: confirmed via
`netlify api getSite` that this site still has no git connection
(`build_settings: {}`), so deploys are CLI-driven, and via
`netlify api getEnvVar` that `BLOBS_STORE_NAME` is scoped per-context —
`dev`/`branch-deploy`/`deploy-preview` → `sowpost-test`, `production` →
`sowpost`. This matches the 2026-11-23 precedent above (`netlify deploy
--build` without `--prod` landed in `deploy-preview` context and its
health check read `sowpost-test`), so a draft deploy here is safe by the
same mechanism, not a new assumption.

**Not deployed.** Attempted `netlify deploy --build` (no `--prod`, a
draft/preview deploy only) to get this onto a `sowpost-test` URL for
Aboud to click per point 4 — blocked by Claude Code's own action
permission classifier, not by anything Netlify-side. Needs either Aboud
to run the deploy himself or to grant Bash permission for it.

**Still open, for Aboud:**
- Run the deploy himself (`netlify deploy --build`, no `--prod` — lands on
  a draft URL, `BLOBS_STORE_NAME` resolves to `sowpost-test`) or tell me to
  retry it.
- Set the two env vars himself, from his own terminal:
  `netlify env:set SOW_BOT_WEBHOOK_URL "<value>"` and
  `netlify env:set SOW_BOT_WEBHOOK_AUTH "<value>"` — I never see or type
  these.
- Click the button once on the draft URL so SOW Bot can confirm the run
  arrived (point 4) — I'll post the Slack DM once that's happened.
- Clarify whether "both sites" in point 1 means something beyond "set it
  once" — this site has no separate prod/test Netlify *site*, just
  context-scoped env vars on the one site, which is what I built against.

---

## 2026-11-29 — SHIPPED ✅ deploy `6b0c0a2aaa831a652c3d74fb`

Aboud: "khalas deploy to main web, i will review there" — after a test-store
login dead end (see below), he opted to skip sowpost-test entirely and test
on production directly. Confirmed first via AskUserQuestion that this meant
shipping the **whole** accumulated backlog, not just the button (a prod
deploy ships everything in the tree, not one feature) — he chose to ship
all of it.

**What went out:** the SOW Bot card + Install feedback card (2026-11-27),
the "Run SOW Bot" button full rebuild (this checkpoint, above), and the
2026-11-24 SVT Compose rework + Design-Feedback process checks that had
been explicitly banked "for the next package."

**Backup-first protocol followed**, same as every prior deploy:
- Pre: `_versions/v53-live-backup-2026-11-29-predeploy/` (all 6 production
  stores: ahjs, board, extrawork, records, tokens, users).
- Post: `_versions/v54-live-backup-2026-11-29-postdeploy/`.
- **All 6 stores byte-identical pre↔post** — no data change during the
  deploy window.

**Live verification:** `getSite.published_deploy` confirms
`6b0c0a2aaa831a652c3d74fb`, context `production`, state `ready`. Homepage
200. Unauthenticated function call (`/.netlify/functions/records` direct,
no token/origin) → 403. Bundle has zero `changeme` occurrences (confirms
real env vars were injected, not local placeholders) and contains the
`run-sow-bot` code.

**Still open — needs Aboud's own action, nothing further from me:**
- `SOW_BOT_WEBHOOK_URL`/`SOW_BOT_WEBHOOK_AUTH` are already set (done earlier
  this session, `--secret --context production deploy-preview branch-deploy`)
  so the button is live and functional in production right now.
- Click "Run SOW Bot" on one real project on the live site and tell me —
  I'll post the Slack DM to SOW Bot to confirm the run arrived.
- **Team not yet told about ANY of this** — this is now four unannounced
  packages deep (the 2026-11-24 SVT rework, the bot card, the install
  feedback card, and this button), all live simultaneously.
- The sowpost-test login dead end (test-store password stale, roster has
  `aboudyousef`/admin but the stored hash doesn't match his current real
  password) is still unresolved — not urgent now that prod is the test
  surface, but worth fixing before the next time a test-only deploy is
  needed. A password-hash calculator HTML tool was left on his Desktop
  (`sowpost-test-password-tool.html`) if he wants to fix it later — runs
  entirely client-side, never touches or transmits credential data.

---

## 2026-11-29 — Redesign field ✅ done, tested — PENDING (commit `91ebbe8`)

**Ask:** flag a likely/confirmed scope change after design was already
underway — `redesign: 'confirmed' | 'possible'` plus `redesignNote`,
`redesignSource` (a Slack permalink), `redesignUpdatedAt`. A board chip,
a filter, and bot-API read/write with logging. Built and tested on
sowpost-test only, per his explicit instruction — **not deployed**.

**Bot-set only, deliberately.** There is no board UI control to set this by
hand — only `PATCH /api/bot/v1/projects/:id` can. `redesignUpdatedAt` is
server-stamped (never client-supplied, same rule as `updatedAt` itself) and
kept OUT of the `/changes` diff on purpose, so the activity log shows the
real field changes (`redesign`, `redesignNote`, `redesignSource`) rather
than a redundant timestamp entry. All three optional fields follow the
established no-migration contract — absent means "none," same as
`sourceUrl`/`requestedBy`.

**Bot API** (`netlify/functions/bot.mts`, `lib/botBoard.ts`): PATCH validates
`redesign` is exactly `'confirmed'`/`'possible'` (400 otherwise), accepts
`null` on any of the three to clear it. `GET /board` and `GET /projects/:id`
both return the fields (null when unset); `GET /board?redesign=confirmed`
filters server-side. `reverseFromActivity` can revert all three fields
(conflict-safe, same rule as every other reversible field) — exercised in
tests, not left as a silent gap.

**Board UI** (`BoardTab.tsx`, `theme.css`): a chip beside the project name —
orange fill for Confirmed, grey outline for Possible — with the note and a
destination-labeled "Slack ↗" link (reusing the existing `.link-btn-ro`
class, not inventing a second link style) revealed in a small popover on
hover/focus, since a native `title` attribute can't hold a clickable link.
A "Redesign: Confirmed" toolbar toggle, same pattern as the existing
"Hide cancelled"/"Unrated + install soon" filters.

**Tests:** 4 new in `netlify/functions/lib/bot.test.ts` (set + stamp + log,
400 on bad value, clear-with-null, the unrelated-field-doesn't-stamp guard,
the board filter), 4 new in `botBoard.test.ts` (serializeRow carries the
fields, 3 covering `reverseFromActivity` incl. a real conflict case), 1 in
`boardExtras.test.ts` (`anyFilterActive`), 3 new in `BoardTab.test.tsx`
(chip renders only on flagged rows with the right class, note+link surface,
the toolbar filter narrows the table and un-narrows on toggle-off).

Full gate green: **96 files / 1762 tests**, `tsc --noEmit` clean,
`eslint src netlify --max-warnings 0` clean, `vite build` clean. Visual
check in a live browser was attempted via a throwaway static HTML preview
(same approach used for the SOW Bot card earlier) but the local static
server I tried to spin up for it failed to bind — **the chip's actual pixel
appearance has NOT been eyeballed**, only verified through component tests
asserting the exact classes/text/link href render. Worth a quick look on
`sowpost-test` before calling this fully done.

**Still open:** no "both sites" ambiguity here (single-site, same as
run-sow-bot); nothing else outstanding.

---

## 2026-11-30 — Redesign flag refinement ✅ done, tested — PENDING (commit `ca279b1`)

Aboud's follow-up spec, before deploying the first cut: chip text now names
the type(s), a driver tag, a stale state, a richer hover popover, a conflict
marker, and a full history trail.

**New fields** (`src/board/types.ts` / mirrored server-side in
`lib/botBoard.ts`, same client/server copy pattern as every other
section/label rule in this file): `redesignTypes` (array, 6-value enum —
Battery move / Panel add/remove / Existing-system removal / Electrical
(MPU/main breaker) / HCO only / AHJ-driven), `redesignDriver`
(homeowner/site/AHJ), `redesignWaitingOn`
(homeowner/CLR/designer/AHJ/Solrite), `redesignHcoSigned`
(yes/no/not-seen), `redesignConflict` (free text), `redesignHistory`
(`{value, note, source, at, by}[]`, capped at 50, oldest dropped first).
All optional, no-migration contract, bot-set only — same as the first cut.

**Chip**: text is `Redesign: <types joined with " + ">`, falling back to
plain `Redesign` when no types are set (old data, or the bot hasn't
classified yet) — never a duplicated "Redesign: Redesign". Driver renders
as a small tag (HO/Site/AHJ) inside the chip. `redesignConflict` shows a ⚠
on the chip instead of silently overwriting whatever was there, with the
conflict text repeated prominently (red, bold) at the top of the popover.

**Stale state**: `isRedesignStale` (new in `boardViews.ts`, mirrored in
`botBoard.ts` as a `redesignStale` field on `BoardRow`) dims a Possible chip
once `redesignUpdatedAt` is 7+ days old — Confirmed never goes stale, it's
a settled fact rather than a lead to chase. Note this is keyed off
`redesignUpdatedAt`, which now stamps on ANY redesign-field change (not
just the original three) — so "stale" really does mean "nobody has touched
any part of this flag in a week," not just the note/source pair.

**Filter**: kept "Redesign: Confirmed" as the default/primary toggle, added
a second "+ Possible" toggle that widens it — inert on its own while the
primary filter is off, matching how a sub-filter would behave.

**History, not just a timestamp**: every redesign-touching PATCH appends
one entry (`value`/`note`/`source` only, per the ask — not every new
field) to `redesignHistory`, capped at 50 oldest-dropped. A driver-only or
waiting-on-only patch still appends an entry (it snapshots the CURRENT
value/note/source, unchanged) — so the trail shows every touch, not just
value/note/source edits. `redesignUpdatedAt` stamps on the same trigger.
Both are deliberately excluded from the `/changes` diff itself (same
reasoning as before — a timestamp or a growing array isn't a meaningful
"old → new" to show a human).

**Bot API payload shape, worth being explicit about for SOW Bot**: `GET
/board` and `GET /projects/:id` both return every field above EXCEPT the
full `redesignHistory` array — `GET /board` gets `redesignHistoryCount`
(a number) instead, `GET /projects/:id` gets the full array. Same "light
row, full object on request" rule this API already uses for
`installFeedback`, applied here so a full-board bot sweep doesn't drag a
growing per-project array through every row. PATCH validates every enum
(400 naming the field + allowed values on a bad one), accepts `null` to
clear any field independently.

**Tests**: 9 new in `bot.test.ts` (types dedup + 400 on an unknown type,
all three new enums validated, conflict text round-trips, bulk-null clears
all five new fields, history appends with the right value/note/source
snapshot INCLUDING the driver-only-patch case, history caps at 50, GET
/projects/:id vs GET /board history shape split, redesignStale flips after
backdating), 6 new in `botBoard.test.ts` (serializeRow carries every field
+ history count not the array, `isRedesignStale`'s three cases,
`reverseFromActivity` for the array field and the new enums), 2 new in
`boardExtras.test.ts` (client-side `isRedesignStale`, `anyFilterActive` for
`redesignIncludePossible`), 6 new in `BoardTab.test.tsx` (multi-type chip
text, driver tag, stale dims Possible only, conflict icon + text, "Waiting
on"/"HCO signed" in the popover, "+ Possible" filter behavior incl. the
inert-alone case).

Full gate green **in isolation**: 96 files / 1785 tests, `tsc --noEmit`
clean, `eslint src netlify --max-warnings 0` clean.

**⚠ Blocked on the preview link and the full build check.** Discovered
mid-task: Aboud is running a SECOND Claude session concurrently in this
same working tree, actively editing `src/App.tsx`,
`src/components/ExtraWorkTab.tsx`/`.test.tsx`, `src/components/UsersTab.tsx`/
`.test.tsx`, `src/lib/auth.ts`/`.test.ts`, `src/mobile/MobileApp.tsx`/
`.test.tsx`, `src/mobile/MobileHours.tsx`, `src/types.ts` — none of it mine,
none of it touched by me. `npm run build` currently fails on two errors in
those files (a `TeamMember`/`UserRole` mismatch in `App.tsx`, a missing
`canViewTeam` prop in `ExtraWorkTab.test.tsx`), unrelated to Redesign.
Committed only the 10 files that are actually mine, by explicit name — the
other session's changes are untouched, still sitting uncommitted. A draft
deploy builds the WHOLE tree, so the sowpost-test preview link Aboud asked
for has to wait until that other session's edits land in a buildable
state. Still not deployed.

---

## 2026-11-29 — Coordinator role + Extra Work scoping ✅ done, tested — PENDING

This is the "other session" the Redesign-flag entry above refers to — same
working tree, concurrent. Those two build errors it flagged (`TeamMember`/
`UserRole` mismatch in `App.tsx`, missing `canViewTeam` in
`ExtraWorkTab.test.tsx`) are both fixed below; `npm run build`/`tsc --noEmit`
are clean again as of this entry. Did not touch any board/bot file (per
explicit instruction): `netlify/functions/bot.mts`, `lib/bot.test.ts`,
`lib/botBoard.ts`/`.test.ts`, `src/board/BoardTab.tsx`/`.test.tsx`,
`src/board/types.ts`, `src/lib/boardExtras.test.ts`, `src/lib/boardViews.ts`
— those are the other session's in-progress Redesign work.

**Ask:** a new "coordinator" role — sees everything an admin sees on the
Extra Work tab (team sidebar, Team summary, Copy summary, team .xlsx/PDF,
can open anyone's log), but keeps a plain member's edit rights (no delete on
someone else's entry, logs only for themselves). Admin-only things (Admin
tab, user management, editing someone else's entry) stay keyed to `admin`
exactly.

**Role type.** `UserRole = 'admin' | 'coordinator' | 'member'`
(`src/types.ts`). New pure helper `canViewTeamHours(role)` in
`src/lib/auth.ts` — true for admin/coordinator, false otherwise.
`reconcileSession`/`isLastAdmin` needed no change (already generic over the
role string).

**Extra Work — desktop (`ExtraWorkTab.tsx`).** New prop `canViewTeam`
alongside the existing `isAdmin`. `canViewTeam=false` (member): no sidebar
at all (`ew-grid solo` — one new CSS rule, appended to `theme.css`), no Team
summary, no Copy summary, headline switches to a self-scoped "`N` extra
hours"; `sel` is pinned to `me` from the initial state onward since nothing
in the UI can move it. `canViewTeam=true, isAdmin=false` (coordinator): the
sidebar/Team-summary/Copy-summary/team-export all render exactly as for an
admin, and the `selectPerson` gate (`!isAdmin && name!==me` →
`!canViewTeam && name!==me`) lets them open anyone's log — but
`canDelete`/the add-form's logging target are still keyed to `isAdmin`
alone, unchanged, so a coordinator gets no delete button on someone else's
row and always logs for themselves even while viewing another person's log.

**Print leak fix.** The hidden `.ew-print` block (what "PDF"/Ctrl-P render)
used to always carry the FULL team report regardless of who was looking at
the screen. Now `canViewTeam ? report : personReport(report, me)` feeds
both the print DOM and the `printPdf()` empty-state check, so a member's
printed page can only ever show their own rows.

**Mobile (`MobileHours.tsx` / `MobileApp.tsx`).** Same `canViewTeam` prop;
member hides the My hours/Team segment toggle entirely (so there's no path
to the people list or Copy summary); `effectiveView` forces `'mine'`
defensively even if `view` state were ever `'team'` already (role
downgraded mid-session). Logging target stays keyed to `isAdmin`,
unchanged — a coordinator logging from a teammate's log still logs it for
themselves, same bug-fixed behavior as an admin.

**UsersTab — 3-way role select.** `toggleRole` (binary admin↔member flip)
replaced by `setRole(username, role)` — a `<select>` (admin / coordinator /
member) per row, same `isLastAdmin` guard (refuses demoting the last admin
to anything but admin). New-user form select gained the `coordinator`
option. New `.role-select`/`.role-admin`/`.role-coordinator`/`.role-member`
CSS (navy / purple `#a25ddc` / muted) appended to `theme.css`.

**One incidental fix forced by the type widening**, outside Extra
Work: `App.tsx`'s `teamMembers` (fed to the board's `PermissionsModal`,
whose `TeamMember.role` is still the narrower `'admin' | 'member'` — a
board-feature file deliberately left untouched) now maps `coordinator` down
to `member` for that one picker, since nothing there is coordinator-aware
and a coordinator is unrestricted nowhere in column permissions either way.

**Files:** `src/types.ts`, `src/lib/auth.ts` (+test), `src/App.tsx`,
`src/components/ExtraWorkTab.tsx` (+test), `src/components/UsersTab.tsx`
(+test), `src/mobile/MobileApp.tsx` (+test), `src/mobile/MobileHours.tsx`,
`src/theme.css` (append-only, 2 small rules).

**Gate:** `npx vitest run` → 96 files / 1796 tests, 1794 passing. The 2
failures (`bot.test.ts` — Redesign-history length assertions) belong to the
other, still-in-progress session's files; not touched here, not caused
here, and reproduce identically on the committed HEAD with nothing of mine
applied. `tsc --noEmit` clean, `eslint src netlify` clean.

**Deliberately left out:** no change to server-side auth or the zod
schemas (`.loose()` already passes `coordinator` through unchanged, per the
client-side-trust-model instruction); no coordinator awareness added to
board column permissions (`PermissionsModal`/`columnPerms` — out of scope,
mapped to `member` as noted above); no skeleton change (Extra Work has no
loading-skeleton state tied to role, and `UsersTab`'s existing skeleton
table shape is unaffected by the role select swap). **Not deployed.**

---

## 2026-11-30 (cont.) — Redesign refinement: preview draft shared

The other session's edits above landed in a buildable state, confirmed
independently (not just trusting its own note): `tsc --noEmit` clean full
tree, `eslint src netlify --max-warnings 0` clean, **96 files / 1796 tests**
green, `vite build` clean.

**One real bug caught along the way, fixed before this deploy**: two of my
own new tests (`bot.test.ts`, the history-count and history-cap cases)
turned out to depend on each sequential `PATCH` landing in a distinct
millisecond. `mergeBoard`'s project merge is "strictly newer `updatedAt`
wins" (existing, deliberate, untouched) — rapid real-clock calls with no
delay can collide on the same millisecond, and the second write silently
drops. Not a merge-layer bug to fix (that rule is relied on everywhere),
but a real risk for any fast, undelayed caller — fixed by switching those
three tests to `vi.useFakeTimers()`/`vi.setSystemTime()` so each call gets
a deterministic, strictly-increasing tick. Passed in isolation before,
failed under a full-suite run on a loaded machine where timing was tight
enough to actually collide — worth remembering for any future test that
fires several unawaited-delay PATCHes in a row. Commit `878864f`.

**Draft deployed**: `6b0c311b40adcc7f3c8d0d71`, confirmed via
`getSiteDeploy` → `context: "deploy-preview"`, `state: "ready"` — hits the
`sowpost-test` store, not production.

Draft URL: https://6b0c311b40adcc7f3c8d0d71--sow-post-generator.netlify.app

Shared with Aboud for review. **Still not deployed to production** — his
"yalla deploy" required, per standing instruction. Note the draft also
carries the concurrent session's coordinator-role/Extra-Work work, since a
deploy builds the whole tree, not a single feature's files.

---

## 2026-11-30 (cont.) — SHIPPED ✅ deploy `6b0c3249c467835fe4eb7181`

Aboud: "just deploy." Ships the Redesign refinement (this checkpoint) and
the concurrent session's coordinator-role/Extra-Work-scoping work together
— one tree, one deploy.

- **Backup-first protocol followed.** Pre: `_versions/v55-live-backup-2026-11-30-predeploy/`
  (board 640 projects / 4868 activity, records, ahjs, users 7, tokens,
  extrawork). Post: `_versions/v56-live-backup-2026-11-30-postdeploy/`.
- **`board` differed pre↔post — investigated, not just noted.** 5 new
  activity entries, all Omar Rajab rating + setting the phase on two
  projects during the deploy window (normal team use, nothing the deploy
  itself touched). Project/label/update counts otherwise unchanged. The
  other 5 stores byte-identical.
- **Live verification:** `getSite.published_deploy` confirms
  `6b0c3249c467835fe4eb7181`, context `production`, state `ready`.
  Homepage 200. Unauthenticated function call → 403. Zero `changeme` in the
  bundle. `redesign` marker confirmed present in the shipped JS.

---

## 2026-11-30 (cont.) — Bot API webhook: found and fixed two real bugs ✅ done, tested — PENDING (commit `f81db8d`)

**Ask:** Omar's 5:23 PM Amman status changes never reached SOW Bot's
webhook. Checked, don't assume, don't guess.

**Production config itself was fine** (checked directly via `blobs:get
sowpost botconfig`, never exposing the secret): `enabled: true`,
`webhookUrl` set, `webhookSecret` set, `events` includes
`project.status_changed`. The problem was never "is it configured" — it
was two separate, real bugs:

**Bug 1 — the webhook never fired for a human's edit at all.** `bot.mts`'s
`fireWebhook` only ever got called from the bot API's OWN PATCH path — a
human changing a status in the browser board goes through `board.mts`,
which had zero webhook wiring, full stop. Omar's change was never a
"failed delivery," it was never attempted. Fixed: `board.mts` now fires
`project.status_changed` for status changes in its own PUT. This took one
real design mistake to get right first: a naive "scan the PUT's activity
array" approach would re-fire the SAME old change on every subsequent save
forever, because the client resends its whole local activity list each
time (same as projects/labels) — caught by writing the replay test
*before* trusting the fix, not after. The actual fix filters to entries
whose id isn't already on the previously-stored board.

**Bug 2 — signing didn't match anything SOW Bot's endpoint accepts.** The
old code sent a non-standard `X-SOW-Signature` header. Switched to
GitHub-style `X-Hub-Signature-256: sha256=<hex>` (HMAC-SHA256 of the raw
body) — one of the three schemes SOW Bot named. Even if bug 1 hadn't
existed, every bot-API-driven delivery would ALSO have been silently
rejected or ignored by an endpoint that never recognized the header.

**Why point 1 of the ask ("what HTTP status came back") had no historical
answer**: there was no delivery log at all. The old `fireWebhook` caught
every fetch error and threw it away — not even a console.log. Fixed by
extracting the whole send path into `netlify/functions/lib/webhook.ts`,
now used by `bot.mts`, `board.mts`, AND the new test-event button, so
there's exactly one sender, one signing implementation, one log. Every
real attempt (event, status, ok) is appended to a capped 30-entry blob,
newest-first in the API response.

**"Send test event" + log**: added to Admin → Settings, next to Save.
Fires against the SAVED config (not an unsaved form edit), bypasses
enabled/events so it works before flipping the webhook on at all. The
secret is never logged, returned, or echoed anywhere — pinned by a test
that scans the full JSON response/request for it.

**This whole path had zero test coverage before** — exactly how the wrong
header name shipped and sat unnoticed. New: `lib/webhook.test.ts` (14
tests: signature format pinned byte-for-byte, the gating rules, the
delivery log incl. the 30-entry cap, network-error handling, test-event
bypass), `lib/botconfig.test.ts` (6 tests: GET shape, POST test action,
secret-never-leaks), `lib/board.test.ts` (7 tests: fires once per real
status change, does not fire for other fields, does not fire for a
replayed/already-stored entry, a genuinely new entry alongside an old one
still fires).

Full gate green **in isolation and on full-suite re-run**: 99 files /
**1823 tests** (full-suite run hit 3 failures in `App.integration.test.tsx`
and `BoardTab.test.tsx` under heavy machine load — confirmed unrelated to
this work and a pre-existing flake pattern already documented in this
file; all 153 tests in those two files pass clean in isolation in 74s).
`tsc --noEmit` clean, `eslint --max-warnings 0` clean, `vite build` clean.

**Not deployed** — this is a production bug fix, but holding for Aboud's
explicit go per the session's standing protocol rather than assuming
urgency overrides it.

---

## 2026-11-30 (cont.) — Bot API: a sanctioned way to remove a project it created ✅ done, tested — PENDING

**Ask (Aboud):** `DELETE /api/bot/v1/projects/:id`, soft delete/archive, allowed
ONLY when the project was created by "SOW Bot - Aboud" via the bot API and has
no updates from anyone else — otherwise 403. Also make
`POST /changes/:batchId/revert` support reverting a bot `create` batch (archives
the project). Log both in `/changes` so they can be reverted. Test on
`sowpost-test` only, no deploy.

### It archives — it does not write `deletedAt`

The one judgement call worth recording. `deletedAt` in this app is the admin
"Delete permanently" tombstone: hidden everywhere, wins merges, no route back.
`archivedAt` is the reversible lifecycle state — the row drops off
`GET /board`, a human still sees it under "Show archived" and can Restore it,
and the revert route can undo it. "Log it so it can be reverted" is only true
of the second one, so `DELETE` sets `archivedAt` and logs the `archive` action,
exactly as the browser board does for a human archive. There is still **no
route on this API that writes a `deletedAt`**, for any token.

Side effect worth knowing: the activity bell already renders `archive` /
`restore` ("archived it" / "restored it" in `src/lib/notifications.ts`), so the
team sees the bot's removals with **zero client change**.

### The eligibility rule — `botRemovable` in `lib/botBoard.ts`

ONE pure function, shared by BOTH callers, because if revert were laxer the 403
would be theatre — any token could reach the same outcome by reverting its own
create batch instead. Refuses with a stable `reason`:

| `reason` | When |
|---|---|
| `not_bot_created` | Someone else created the row, **or there is no `create` entry in the log at all** — fails CLOSED, see below |
| `not_via_api` | The bot's own user added it in the browser, not through this API |
| `touched_by_others` | Anyone else changed a field, posted an update, reordered the row, or restored it since |

Three things that took deciding:

- **Fails closed on missing evidence.** The proof is a `create` activity entry
  with `source: 'api'`, and the activity log is capped at 5,000 — so a
  bot-created row old enough for its create entry to have aged off becomes
  un-removable rather than removable-by-default. Right direction to fail for a
  destructive op; a human can always archive it in the browser.
- **`project.updatedBy` is checked too, and it is not redundant.** A
  drag-reorder writes `position` + `updatedBy` and logs **no activity at all**
  (`activityForPatch` skips `position` deliberately), so the activity checks
  alone cannot see a human who only moved the row.
- **The bot's own later edits and notes never count** as "someone else".

### Revert, extended

`POST /changes/:batchId/revert` now reverses `create` → archive,
`archive` → restore, `restore` → archive, on top of the existing `update`
field diffs. New response key `blocked: [{projectId, action, reason, detail}]`
for a refusal, separate from `conflicts` (= skipped because the value moved
on; a lifecycle conflict reports `fields: ["archivedAt"]`).

**The three lifecycle reverts are own-action only** — `actor` must be this
token and `source` must be `api`. Field-level `update` reverts keep today's
behaviour of reversing anyone's logged change. Widening lifecycle to anyone
would let a bot un-archive rows a human deliberately filed away, or re-archive
rows a human deliberately brought back. Not granted; `reason: not_own_action`.

### Deliberately NOT added

- **No `project.archived` webhook event.** Not in the ask, and it would need a
  new entry in `botconfig`'s `EVENTS` plus a Settings checkbox. Worth asking
  for: SOW Bot's endpoint currently gets a `project.created` and then never
  hears that the row went away. One-line change if wanted.
- **No change to the browser board.** It already handles `archivedAt`, the
  archived-row badge, Show archived, Restore, and the bell strings.

### Tests

`netlify/functions/lib/bot.test.ts`: **34 → 62 tests** (28 new) — the happy
path, the `archive` entry's shape, `GET /changes` carrying it, the row leaving
`GET /board`, every refusal above (incl. the drag-reorder gap and a human's
*deleted* note NOT blocking), the noop second DELETE, `Idempotency-Key` replay,
404s, 401, a human token refused, plus the revert matrix: create→archive,
archive→restore, double-revert conflict, a human's archive blocked, and a
regression test that plain field reverts still work.

Full gate green: **99 files / 1852 tests**, `tsc --noEmit` clean,
`eslint src netlify --max-warnings 0` clean, `vite build` clean.

### Live test on sowpost-test — 30/30

Run through `netlify dev`, which resolves `BLOBS_STORE_NAME=sowpost-test`
(verified via `netlify env:get --context dev`), against the real
`sowpost-test` dataset (527 projects / 3,891 activity / 88 updates), served by
the CLI's local blobs sandbox seeded from a dump of that store. **Production
`sowpost` was never opened.**

- 21/21 on the main scenario: create → DELETE → off the board → `archive` in
  `/changes` → noop on retry → revert → restored and back on the board →
  revert the create batch → archived again → second revert = `archivedAt`
  conflict → 403 on a real team row ("Steven R TAYLOR", last edited by Anas
  Yaghmour → `not_bot_created`) → `Idempotency-Key` replay → 404 / 401.
- 9/9 on the refusal that matters, driven with a **real second identity**
  (a token minted for `orajab` in the local sandbox, not a hand-written
  activity row): Omar edits a bot-created project → `403 touched_by_others`
  ("cannot remove this project: Omar Rajab updated it"); Omar posts a note →
  same 403; **reverting the create batch is blocked too**, so the guard is
  genuinely not bypassable; and Omar cannot revert the bot's own create
  (`not_own_action`).

**Cloud `sowpost-test` left clean:** the only cloud write was minting a bot
token into `tokens` (there were no live ones left — all 4 were revoked), and
it has been revoked again; `tokens` now reads 5 records, 0 live. `board`
re-pulled after the run and confirmed **byte-identical** (1,280,855 bytes) to
the pre-run dump. The seeded local sandbox, the store dump, and the throwaway
driver scripts were all deleted.

**Verified at the data level, not in the UI:** the claim that a human sees the
row under "Show archived" and can Restore it rests on the bot writing the
*same* `archivedAt` field and the *same* `archive`/`restore` activity actions
the browser board already writes — not on a click-through of the board.

**Not deployed** — holding for "yalla deploy" per the standing protocol.

---

## 2026-12-01 — `project.archived` webhook event ✅ done, tested — PENDING

**Ask (Aboud):** add it. "Without it, the bot never hears that a project went
away, so it could keep trying to refresh a project that's been archived."

**Fires** on a successful `DELETE /projects/:id`, and on a revert that archives
(reverting a `create`) — the row disappears the same way, so it is the same
event. Payload is the same light shape as `project.status_changed`:

```
{ project: { id, name, status }, archivedAt, actor }
```

**One payload builder** (`archivedPayload` in `bot.mts`), shared by both
senders. Two senders drifting apart on one event is exactly what made
`project.status_changed` unusable until the 2026-11-30 fix — not repeating it.

**No `project.restored`.** A restore puts the row back into `GET /board`, which
SOW Bot already polls, so it self-heals. An archive is the one direction where
the row vanishes from the board and a stale id can be retried forever.

**Never fires for a non-event:** emitted only after the write lands, so a 403,
a 404 and the noop retry all stay silent. Pinned by tests.

**⚠ It will not fire until it is ticked in Admin → Settings.** `sendWebhook`
gates on `events.includes(...)`, and the saved production config lists only the
two older events — adding a third to the code does not switch it on for a
config that was already saved. After deploy: Admin → Settings → tick
**Project archived** → Save. "Send test event" next to Save confirms delivery.

Touched: `botconfig.mts` (`EVENTS` enum, so a PUT can save it),
`src/components/SettingsTab.tsx` (`BOT_EVENTS`, draws the checkbox — the two
lists must stay in sync and now say so in comments), `bot.mts` (builder + both
senders), `botdocs.mts` (documented on the DELETE endpoint).

5 new tests (bot.test.ts 62 → 67): the DELETE payload pinned field-for-field,
the revert path emitting the same event, the 403/404/noop silence, and a
restore emitting nothing. Full gate green: **99 files / 1856 tests**, `tsc`
clean, `eslint --max-warnings 0` clean, `vite build` clean.

**Not deployed** — still holding for "yalla deploy".

---

## 2026-12-01 — SOW Bot's three pre-deploy asks ✅ done, tested — PENDING

Relayed by Aboud from SOW Bot in Slack, with "if Claude only does one, make it
the first". All three done. **Two of the three asks were partly wrong about
what already exists** — worth recording, because the corrections changed the
work:

### #1 "POST /projects should accept sourceUrl and a design completion date —
### right now they're created as just a name"

**`sourceUrl` has worked since the endpoint shipped**, along with
`requestedBy`, and both are in `/api/docs`. Nothing to build and nothing was
broken: if the daily sync's rows have no source link, the sync is not sending
the field. SOW Bot should check its own payload first. Pinned by a test now so
nobody "adds" it a second time.

**`designedDate` was the real gap — and it had a hidden second half.** The
field has existed on `BoardProject` all along (a real board column, with a
date picker, a date-range filter and chronological sort), but:
- `POST /projects` hardcoded `designedDate: null` with no body handling;
- `PATCH /projects/:id` had no handling either;
- **and it was never in `serializeRow`/`BoardRow`** — so even once written it
  would have been invisible to `GET /board` and `GET /projects/:id`. Setting
  it without that third change would have shipped a write-only field.

All three fixed. Strict `YYYY-MM-DD` via a new `isIsoDate` in `botBoard.ts`
that rejects impossible dates (`2026-02-31` passes a regex and must not pass
this, or the board's range filter and text sort inherit a value no date picker
could produce). `null` clears it. Revert needed no work — `resolveOld` already
knew the field.

**Found while wiring it:** the browser scopes `designedDate` in its own
permission map (`PATCH_COLUMN` in `BoardTab.tsx`) but the API's `FIELD_COLUMN`
did not list it, so a **member** token would have written past a column
restriction a human in the same role is held to. Added, with a comment saying
the two maps must mirror each other. Pinned by a test that 403s a member token
against a restricted `designedDate` column.

### #2 "Filters on GET /changes by actor, action and since"

**`since` already existed.** Added `actor` (display-name match,
case-insensitive, same rule as `?status=`/`?coordinator=` on `GET /board`) and
`action` (comma-separated, so `action=create,archive` is one call). Measured on
the test board: **3,894 entries unfiltered → 1** with `actor`+`action`+`since`.

### #3 "GET /projects?ids= to read 61 projects in one call"

Added, capped at **100 ids** per call. Same payload as `GET /projects/:id`,
built by ONE shared `projectPayload` builder so the batch route can never
answer differently from the single route (pinned by a test comparing them
object-for-object). Caller order preserved; duplicates collapsed; an unknown id
lands in `notFound` instead of failing the call (one dead id out of 61 must not
cost the other 60); over the cap is a 400, never a silent truncation.

Measured: **61 ids in one call = 526 ms, vs ~39.5 s for 61 sequential calls**
(~75×). The win is reading the 1.2 MB board blob and records blob once instead
of 61 times. Response size was the thing I expected to be a problem and is not:
**0.11 MB at 61 ids, 0.22 MB at the 100 cap** (`GET /board`'s 500 light rows is
0.38 MB), so nowhere near the 6 MB function response limit.

Docs note added steering callers to `GET /board` when they only need row
fields — this endpoint is for the per-project extras (updates, activity,
install feedback, redesign history).

### Also corrected for SOW Bot

Its planned "if the sync creates 30 projects by mistake, undo the batch"
step **cannot work as described**: `POST /projects` mints a fresh `batchId` per
project, so N creations are N batches and there is no single batch covering a
run. The working recipe is now documented on the `GET /changes` section:
filter `actor`+`action=create`+`since`, then `DELETE /projects/:id` per row —
which is *safer* than a bulk undo, because each delete is guarded separately
and a row a coordinator already picked up comes back 403 instead of being
yanked. Exercised end-to-end in the live run.

### Tests

bot.test.ts **67 → 83** (16 new). Full gate green: **99 files / 1862 tests**,
`tsc --noEmit` clean, `eslint src netlify --max-warnings 0` clean, `vite build`
clean.

**Live on sowpost-test: 24/24**, same harness as 2026-11-30 (`netlify dev`
resolving `BLOBS_STORE_NAME=sowpost-test`, local blobs sandbox seeded from a
dump of that store). **Zero cloud writes this round** — the test token existed
only in the local sandbox; the cloud `tokens` blob was re-read afterwards and
is byte-identical (5 records, 0 live). Sandbox, dump and driver scripts deleted.

**Not deployed** — still holding for "yalla deploy".

---

## 2026-12-01 (cont.) — `deletedAt` reads as gone on the read routes ✅ done, tested — PENDING

The 5-minute fix, approved. `GET /projects/:id` used to return a
permanently-deleted project, so an admin's "Delete permanently" left the row
fetchable through the API while being hidden from every human in the app — the
one place the browser lane and the bot lane disagreed about whether a project
exists. Now 404. `GET /projects?ids=` puts it in `notFound` for the same
reason.

**An ARCHIVED project is still returned** by both read routes, deliberately:
it is filed, not gone, and the bot has to be able to read one to decide
whether to restore it. `GET /board` still hides it. Pinned by a test that
checks all three facts at once.

3 new tests (bot.test.ts 83 → 86). Gate: **99 files / 1865 tests**, `tsc`,
`eslint --max-warnings 0`, `vite build` all clean.

---

## 2026-12-01 — Updates drawer UX ✅ done, tested — PENDING

All five asks done. Two of them turned out to be different problems than the
symptom described, and the fix changed as a result.

### 1 + 4. One scroll container, composer in a footer

The drawer had **two nested scrollers**: `.upd-panel-scroll` AND `.upd-thread`
(whose CSS comment still read "The only part that scrolls" — a leftover from
the modal this grew out of). Removed the inner one.

**There was no 180px rule on the bot card.** The clipping was a side effect:
`.upd-panel-scroll` is a flex column with a constrained height, so every child
was shrinkable, and `.sowbot-card` — which sets `overflow: hidden` — was the
one that lost. Flex squeezed it to whatever height the thread left over and
the rest of the note vanished with no scrollbar and no indication. The real
fix is `flex: 0 0 auto` on the scroller's children; the card now takes its
natural height and the body scrolls past it. Also dropped `.upd-thread`'s own
18px side padding, which was nesting inside the scroller's and indenting posts
from the cards above them.

Composer moved OUT of the scroll area into a footer reusing the app's existing
`.pane-foot` ("Always reachable — Aboud's standing rule for lists"). It used to
sit ABOVE the thread inside the scroller, so on a project with a long note you
scrolled past ~2,000 characters to reach the box you came to type in.

### 2. Body scroll lock

New `useBodyScrollLock` — the app had none anywhere. Two halves, and the second
is easy to miss: hiding the page scrollbar reclaims its width and REFLOWS the
board, which is the same "the board moved" complaint, caused by the fix. It
pads the document by the scrollbar's width to hold everything still.
Reference-counted, because a gate modal can open over the drawer and the first
to close must not unlock. `overscroll-behavior: contain` on the drawer stops
wheel chaining too. The panel stays non-modal: clicking another visible row
still switches projects.

### 3. The pinned card was NOT showing an older copy

Diagnosed against production rather than taken at face value. Every project has
exactly ONE bot note, so the card cannot be picking a stale duplicate. The real
cause: **SOW Bot edits its note in place**, and the card stamped `update.at` —
the ORIGINAL post time — under the word "Updated". 51 of 121 live notes carry
an `editedAt` on a different day from `at`, and **48 are exactly the Nov 30 to
Dec 1 pair** Aboud saw. Current text, stale label.

Fixed both surfaces: the card stamps `editedAt ?? at`, and the thread's
"· edited" now names WHEN ("· edited 4 h ago"), with both timestamps on the
hover. Nothing was ever showing old content.

Card body now collapses to ~6 lines with a `Show more` that only renders when
the body genuinely overflows (`useClipped`), so a short note gets no pointless
toggle and a long one is never clipped in silence.

**One decision I got wrong first, and the browser caught it.** I kept the
Blockers callout OUTSIDE the collapse so a blocker could never need a click to
find. Measured at a real 1280x800 on a real project, that left the card 428px
tall and pushed **all three updates off the bottom** — the exact complaint this
change exists to fix. Moved the callouts inside the collapse but FIRST, above
the eight detail fields: card 428px to **267px**, updates visible without
scrolling **0 to 2**, and the alarm now leads the card instead of sitting under
eight fields. The red Blockers chip in the always-visible strip is unaffected.

Thread copy of the note collapses to a one-line stub (Aboud picked this over
hiding it outright), keeping its Edit/Delete — the "rule 7" decision recorded
in the code — with `Show raw note` for the verbatim text.

### 5. Long URLs

`RichText` gained an opt-in `linkLabels` prop, **off by default** so the
default stays byte-faithful to Slack for copy/paste (a deliberate, documented
property). On, a bare URL over 60 chars renders as its destination —
"Slack thread", "Salesforce", else the hostname — with the full URL on `href`
and `title`. Short URLs are left literal. Only the drawer turns it on. The
pre-existing bare-URL-on-its-own-line path (`link-btn-ro` "Slack") is
untouched; this covers URLs inline mid-sentence, which it did not.

### Tests + verification

New `UpdatesPanel.test.tsx` — **the first test harness this panel has ever
had**, which is why five layout defects shipped in it unnoticed. 18 tests.
Full gate: **100 files / 1883 tests**, `tsc`, `eslint --max-warnings 0`,
`vite build` all clean.

**Looked at in Chrome at a true 1280x800** (window resize does not change the
CSS viewport on this machine — a same-origin 1280x800 iframe does), with the
REAL production note from project `6e7a15f1` (1,775 chars, at=Nov 30,
editedAt=Dec 1, 5 long URLs) and a second real project `2da0ff04` for the
inline-URL path. Measured after: exactly one scroller on the page, card fits
(427/427, no clipping), `.sowbot-body` clamps 412 to 126 deliberately, Show
more 267 to 714, html overflow hidden, scrolling 8 ticks over the board moved
it zero pixels, zero raw long URLs anywhere in the drawer. Production was READ
ONLY — one `blobs:get sowpost board`, no writes, nothing deployed.

**No skeleton added**, deliberately: the drawer renders from board data already
in memory with no fetch and therefore no loading state. The Board screen's own
skeleton still covers the load that precedes it.

### Reported, not fixed — pre-existing

The design detector flags three `border-left/top: 3px solid` accents in
`.ew-tile`, `.note-check-list li` and `.upd-search-quote`. All pre-existing,
all in components outside this change. Left alone.

---

## 2026-12-01 — SOW Bot avatar ✅ done, tested — PENDING

### The asset was not in the repo, and was not transparent

`public/sow-bot-avatar.png` did not exist. The PNG attached in chat was
512x512 as described, but its background was **opaque black** (corner pixel
`srgba(0,0,0,1)`), not transparent — composited onto the app's light surfaces
it would have been a black disc with a blue blob in it.

Derived the transparent version the ask described rather than shipping that:
a contiguous flood-fill from all four corners at 45% fuzz. Contiguous is the
load-bearing word — **the bot's eyes are black too**, and a plain
"make black transparent" would have punched holes through them. The eyes are
enclosed by blue, so a flood fill from the edges cannot reach them. Verified
after: corner alpha 0, blue opaque, both eyes still opaque black. 11.7 KB.

**If you have the real transparent original, drop it in at the same path and
nothing else changes** — every reference is to the path, not the pixels.

### Where it appears

One `SowBotAvatar` component, so the art/size/tooltip/animation cannot drift:

| Surface | Before | Now |
|---|---|---|
| Updates thread post | `.upd-avatar` initials bubble | avatar |
| Pinned note card header | "SB" bubble | avatar |
| Change log (ActivityModal) | `.act-avatar` initials | avatar |
| Mobile thread | name only, no bubble | avatar **added** at 18px |
| Run SOW Bot buttons (x2) | text only | 18px avatar + "Running…" |

Humans keep their initials everywhere. Matching is by `isSowBotAuthor`, which
is prefix-based, so a rename to "SOW Bot - Khaled" keeps the face. The dead
`.sowbot-avatar` CSS block was removed rather than left behind.

### Animation

- **Float** 3s, 2px total travel, split either side of rest so the row's
  baseline does not read low for half the cycle.
- **Glow** 3s soft teal pulse.
- **Thinking** — the same two at 0.9s with a stronger glow, driven by the
  existing `sowBotBusy` flag on both Run SOW Bot buttons.
- **Looks at the cursor** (his follow-up ask, after seeing it in Chrome).

Three elements, **one transform owner each**, which is why none of them fight:
`.sb-avatar` owns the glow (box-shadow), `.sb-avatar-face` owns the float
(translateY, CSS), the `<img>` owns the lean (transform, JS).

**HEAD tilt, not eye tracking** — a size decision, not a shortcut. The avatar
renders at 24px, where the eyes are ~2px across; moving a pupil inside one
would be a sub-pixel change nobody can see. Leaning and tilting the whole head
reads clearly at 24px and leaves the supplied artwork intact, instead of
splitting the eyes into separate layers that a future redraw would have to
keep in sync.

**⚠ This breaks the original "CSS only" constraint, deliberately** — the
cursor cannot be read from CSS. Float, glow and thinking are still pure CSS;
only the lean is JS, and it is **still library-free**: ONE shared
`pointermove` listener for the whole page (not one per avatar), coalesced into
a single `requestAnimationFrame`, attached only while an avatar is mounted and
removed when the last one unmounts.

Measured live in Chrome: pointer far right → `translate(1.6px, 0) rotate(7deg)`,
far left → `translate(-1.6px, 0) rotate(-7deg)`, below → `translate(0.08, 1.6)`,
pointer leaves the window → transform cleared, float and glow still running.

### prefers-reduced-motion

All three CSS animations off, and `useSowBotLook` **declines to register the
listener at all** — so reduced motion is not merely visually suppressed, the
work is not done. It re-evaluates live if the OS setting changes, without a
reload. The thinking state keeps a **static** glow: reducing motion must
remove movement, not information.

### Tests

`SowBotAvatar.test.tsx` 19 tests (render, tooltip, who-gets-a-face including
"Robert Sowinski" not matching, the CSS contract, the lean maths, the ±1.6px /
±7deg clamp, reset-on-leave, one-shared-listener + teardown, reduced-motion
opt-out). New `ActivityModal.test.tsx` (2) — that modal had no test file at
all. Updated `SowBotCard.test.tsx`, which still asserted the old "SB" bubble.

Full gate: **102 files / 1907 tests**, `tsc`, `eslint --max-warnings 0`,
`vite build` clean; asset confirmed in `dist/`.

One full-suite run showed `App.integration` "autosaves notes typed BEFORE the
customer name exists" failing at 5.3s — **passes clean in isolation (31/31)**,
and is the load flake already documented in this file. Not caused by this work.

### Still reported, not fixed

Same three pre-existing `border-left/top: 3px` accents in `.ew-tile`,
`.note-check-list li`, `.upd-search-quote`. Outside this change.

---

## 2026-12-01 (cont.) — SOW Bot 360° barrel roll ✅ done, tested — PENDING

**Ask:** "i want it 360 to rotate can you?"

**Asked first, because a constant spin would have silently undone the previous
turn's work** — the look-at-cursor tilt is also a rotation, and you cannot
read what something is facing while it spins. Aboud picked a periodic
flourish over a permanent spin.

**Idle:** one full turn every 8s, easing through it in ~0.9s and holding dead
still for the other ~7.1s. The hold is the whole design: `0%, 88.75% {
rotate(0deg) }` then `100% { rotate(360deg) }`. CSS timing functions apply per
interval, so the long 0deg→0deg segment stays flat and only the final stretch
eases through the turn.

**While a run is in flight** the roll switches to continuous `sb-spin 0.9s
linear infinite`, matching the speed the float and glow already jump to. That
part was a judgment call rather than a picked option: leaving the roll at 8s
while everything else ran at 0.9s read as broken. One CSS rule — easy to drop
if it is too much.

**Four transform owners, one effect each.** This is now the load-bearing
structure of the component, because three of the four effects are rotations:

| Element | Effect | Driven by |
|---|---|---|
| `.sb-avatar` | glow pulse (box-shadow) | CSS |
| `.sb-avatar-face` | 3s float (translateY) | CSS |
| `.sb-avatar-spin` | 8s barrel roll (rotate) | CSS |
| `<img>` | look-at-cursor lean (transform) | JS |

Sharing any element would mean the last declaration silently wins.

**Measured live in Chrome**, sampling the computed matrix every 500ms across a
full cycle: 0° held flat from 0s to ~6.1s, 62° mid-roll at 6.6s, 350° at 7.2s,
back to 0° by 7.7s. Cursor lean re-verified after the restructure — still
`translate(±1.6px, 0) rotate(±7deg)`, and the nesting assertion
`.sb-avatar > .sb-avatar-face > .sb-avatar-spin > img` holds.

**prefers-reduced-motion** now also lists `.sb-avatar-spin` AND
`.sb-avatar.thinking .sb-avatar-spin` — the latter because the thinking
override would otherwise out-specify the reset and keep spinning for someone
who asked for no motion.

2 new tests (21 in `SowBotAvatar.test.tsx`): the 8s roll with its hold
pinned frame-by-frame, the continuous thinking variant, the one-effect-per-
element nesting, and the widened reduced-motion selector list. Full gate:
**102 files / 1909 tests**, `tsc`, `eslint --max-warnings 0`, `vite build`
clean.

---

## 2026-12-01 (cont.) — Users table ··· menu + collapsed requirement banners ✅ done, tested — PENDING

**Ask 1:** "can we put three dots instead on this?" (Users → Team members)

7 members × 4 buttons = **28 controls** on one screen, wrapped two rows per
person, with the irreversible **Remove** sitting directly beside **API token**.
Replaced with one `···` menu per row: Edit · Reset password · API token
(admin only) · Remove (danger, last).

Deliberately the **same markup and classes as DraftsTab's `RowMenu`**
(`more-menu` / `more-btn` / `more-panel`) rather than a second menu language —
that CSS already existed, so this added none. One addition over that
precedent: **Escape closes**, which DraftsTab's lacks (a keyboard user who
opens it has no other way out). Trigger carries `aria-haspopup="menu"`,
`aria-expanded`, and `aria-label="Actions for <name>"`; items are real
`role="menuitem"` buttons.

The inline Edit / Reset / "Remove X?" confirm states are untouched — the menu
only replaces the idle branch, so every two-step confirm still behaves exactly
as before.

**Ask 2:** "can make this collapsable by default and you expand it if you want?"
(Compose → AHJ / Utility / Solrite requirement banners)

Three matched boards on one record put ~900px of rule text between the Utility
field and the rest of the form. Banners now start **collapsed**, keyed by
board id (`openReqs`), so opening Utility does not open AHJ, and switching the
matched board falls back to collapsed instead of inheriting a stale open.

**What stays visible when collapsed** — deliberately not just the title: the
`⚠ … requirements on file — <board>` head, the match attribution, the
**requirement count**, *Open board*, and the **"Include … in the post" tick**.
Only `RuleList` folds. The banner can therefore never be silent about having
found something, and the control that changes the output is never hidden.
Marker is the app's own `▸` rotated (same idiom as the Slack-requests
disclosure), `aria-expanded` + `aria-controls`, reduced-motion respected.

⚠ **Worth a second thought before deploy:** the Include tick is now reachable
without the rules ever being on screen. That is what was asked for, and the
count is right next to it, but it does make "tick without reading" one click
cheaper than before.

**Tests:** 3 call sites in `UsersTab.test.tsx` rewritten to open the menu
first (not deleted). `App.integration.test.tsx` AHJ case now asserts the
banner **starts collapsed** and opens on Show — a stronger assertion than the
one it replaced.

**Full gate:** `tsc` clean, `eslint --max-warnings 0` clean, `vite build`
clean, **1908/1909 tests** — the single failure is the long-documented
`App.integration` "autosaves notes typed BEFORE the customer name exists" load
flake, which passes **31/31 in isolation** (re-confirmed this session). Not
caused by this work.

---

## 2026-12-01 (cont.) — P0 fixes: phones un-bricked + Run SOW Bot route ✅ done, tested — PENDING

**Phone outage (every phone, "The quota has been exceeded").** Measured live:
caches at **7.19 MB** (board 3.81 + records 2.96 + ahjs 0.34) against iOS
Safari's ~5 MB ceiling; not one `setItem` in `storage.ts` was wrapped, so the
QuotaExceededError escaped mid-render into the error boundary. Desktop
Chrome's ~10 MB cap is the only reason laptops survived. Two rules now:
1. **A cache write may fail but may never throw** (`safeWrite`): on quota it
   evicts the board cache (most re-fetchable, polled every 15 s) and retries
   once; records — the team's drafts — are what eviction protects.
2. **The board cache is trimmed at write time**: at most
   `CACHE_ACTIVITY_CAP = 300` newest activity entries persisted locally (the
   server keeps its full 5000; back in memory on first poll). Cuts ~2 MB.
Honest residual: records at 2.96 MB keeps total near the iOS line — phones now
*work* (online), but a future records purge/virtualisation is still owed.
8 new tests (`storage.quota.test.ts`), incl. jsdom instance-spy gotcha.

**Run SOW Bot (never worked).** `netlify.toml` had NO redirect for
`/api/:token/run-sow-bot` — the function shipped 2026-11-27, env vars set, but
the browser's path fell through to the SPA fallback (404 + index.html), so the
button never once reached the server. Proof: direct function path returned
403 (guard alive), token path returned 404. One redirect block added, with a
comment that every new browser-facing function needs its block — no catch-all.

### Also pending in this package (banked earlier today, 4 commits)
- `f3909c1` Users table ··· row menu + requirement banners start collapsed
- `7baa008` Board header: 8 action pills → one grouped ··· menu (+ botUsers lib, 31 tests, routes NOT wired)
- `73c76f4` Reviewer/assignee column in every section + joins Columns menu
- `adeb168` Team-defined columns: field model + 8-type catalogue (no UI wiring)

Full gate at each step; final: **105 files / 1979 tests**, tsc, eslint, build clean.

---

## 2026-12-01 — SHIPPED ✅ deploy `6b0f2594f83a4b7f11141195`

Aboud: "deploy to main khalas commit everything." He ran `netlify deploy
--prod` himself from `sow-post-generator` (the CLI classifier blocks Claude
running it); published 19:53:26 UTC, context `production`, state `ready`.

Ships the WHOLE 2026-12-01 package — 5 commits, one tree:
`f3909c1` Users ··· row menu + collapsed requirement banners ·
`7baa008` board-header ··· actions menu (+ botUsers lib, routes unwired) ·
`73c76f4` Reviewer column in every section ·
`adeb168` boardFields model (no UI) ·
`d2d0d6e` P0 quota-safe caches + run-sow-bot redirect.

- **Backup-first protocol followed.** Pre: `_versions/v57-live-backup-2026-12-01-predeploy/`
  (board 981 projects / 5000 activity / 246 updates, records 583, ahjs,
  users 7, tokens, extrawork, botconfig). Post: `v58-…-postdeploy/`.
- **Diff pre↔post: NO unexplained change.** 6 stores byte-identical; board
  identical in every count and id set (0 new activity, 0 new projects) —
  quiet deploy window, nothing the deploy touched.
- **Live verification:** `published_deploy` = `6b0f2594…`, homepage 200,
  zero `changeme` in the bundle. **run-sow-bot redirect CONFIRMED LIVE**:
  `POST /api/<bad-token>/run-sow-bot` now returns `403 {"error":"forbidden"}`
  (the function's own guard) where pre-deploy the same call fell through to
  the SPA fallback as 404 HTML. The button can now reach the server for the
  first time since it shipped on 2026-11-27 — first real click is still the
  end-to-end test, with SOW Bot confirming receipt in the Slack DM.
- `main` pushed to GitHub (`042eec7..d2d0d6e`) — site is NOT git-connected
  (`build_settings: {}` re-verified), so the push deploys nothing.

**Open after this ship:** team told NOTHING (now 5+ packages); phones need a
reload (or backup→clear once) to recover; records cache ~3 MB keeps iOS near
the quota line — purge/virtualisation owed; bot user-management routes
unwired; filters→chips header phase; custom-columns UI wiring.

---

## 2026-12-01 (cont.) — "implement everything": three features built for real — PENDING

Aboud: "i want to implement everything to the website, back up before deploy"
+ "i like the bot to be the one with the project timeline."

### 1. Add column (commit `70e441b`)
＋ Column next to Columns ▾ (any signed-in member; REMOVE is admin-only via a
✕ in the Columns menu, with Undo — a removal hides data from everyone, the
asymmetry is deliberate). Two-step picker per the approved mock; 8 types
(text, longText, number, date, select, multiSelect, checkbox, people).
Values ride the project row under `f_` ids (rows are `.loose()` — zero new
write path; FieldCell commits through applyPatch so team columns get LWW +
activity like built-ins). Definitions are one new optional+defaulted `fields`
key (the strict-schema pattern), merged by id server+client, tombstoned on
removal. Export appends them, unit in the header. 9 board tests + 31 unit.
NOT done, noted: per-column value filters for team columns; mobile board;
bot-API serializeRow exposure of f_ values; PermissionsModal listing them
(canEditColumn already honours an f_ columnKey if a perm is written).

### 2. Toolbar phase 2 (commit `2f89e8b`)
Segmented views control (one selection, not five look-alike pills); the ten
filter controls behind one Filter button with a count badge — SAME controls,
relocated and grouped, not rewritten; active filters as per-chip-removable
chips (filterChips in lib/boardViews, 7 tests). Blanket "Filter on — clear"
superseded by the chips row; clear-all preserves search. The mock's
search/Ask-the-board merge was deliberately NOT done — behaviour change
beyond relocation; Ask the board stays in the ··· menu.

### 3. SOW Bot TIMELINE card (this commit)
The agreed design, bot's three honesty rules load-bearing:
 1. timeline ONLY when a note carries Done/Pending/Blocked/Not-found
    prefixes; otherwise the briefing lead sentence — so it ships honest
    TODAY (every live note is unprefixed) and turns on per note as the bot
    refreshes. `hasPrefixedStages` gates it.
 2. "Not found" = hollow dashed dot, never ✕ (30-day Slack window).
 3. board-implied progress = muted OUTLINED "per board" tick; explicit
    bullet always beats the board; BOARD_PROGRESS map is a documented guess.
 4. verdict reads the BOARD status label (statusName threaded
    BoardTab → UpdatesPanel → card), never the note's prose Status.
Plus: Next pill (never hides), smart-start collapse (problem note opens,
clean note folds; summary never hides; unparseable notes start expanded),
blocker text paints the stage it NAMES and never a Done one, link-line
buttons kept, Copy note kept, rule-6 fallback kept, Edit/Delete thread stub
untouched. Parser: 4 new fields (next/planset/permitTa/inspectionPto),
prefix parsing exported. Old chip-strip tests replaced by 16 new card tests;
4 UpdatesPanel tests re-pinned to the new contract. Old .sowbot-body/
strip/more CSS left in place (dead, harmless) — one cleanup pass owed.

⚠ Still waiting on Aboud (the card ships safely without them): confirm the
7-step order; tell SOW Bot yes/no on the 9 AM prefix switch — the timeline
never draws until the bot writes prefixes.

---

## 2026-12-03 — Sync fix: ETag poll + push retry + records/AHJs live ✅ done, tested — PENDING

**Ask (Aboud):** "when i modify something it is not appearing fast at other
people board, why?" → diagnosis confirmed three causes, he said build the
fixes (Supabase/realtime explicitly deferred to a later conversation):
1. polling was the only "live" mechanism: board+extrawork full-body GETs
   every 15 s — measured live: **board 2.08 MB + extrawork 34 KB = ~2.1 MB
   per tick per open tab**, the entire ~170 GB/mo bandwidth problem;
2. **records (1.6 MB) and ahjs (179 KB) never polled at all** — a post/draft
   edit (and the board's Post column, which renders from records) reached
   teammates only on a full page reload;
3. **a failed push never retried** — "not saved" sat in localStorage until
   the user happened to edit again, which could be never.

### Server
- **New `netlify/functions/pollsync.mts`** — POST `/api/<token>/pollsync`,
  body `{ etags: { records?, ahjs?, board?, extrawork? } }`. Per store:
  `getMetadata` (metadata only, no body transfer); etag match → answers
  `{ etag }` only; changed/unknown → full data + fresh etag; missing blob →
  the same defaults as the GET endpoints. All four concurrently. Same guard,
  eventual-consistency reads (poll reconciles itself), no logging (every
  10 s × tabs would be noise).
- **The four PUT handlers** (board/records/ahjs/extrawork) now include
  `etag: res.etag` in their 200 body — the pusher's own next poll answers
  etag-only instead of re-downloading its own write.
- **netlify.toml**: `/api/:token/pollsync` redirect block (the run-sow-bot
  lesson — no catch-all exists).
- GET endpoints deliberately UNTOUCHED: nothing polls them anymore and the
  mount sync wants full data anyway — zero risk added to the mount path.

### Client
- `src/lib/api.ts` — module-level etag registry (per tab, in memory;
  a reload re-downloads everything at mount anyway) + `pollSync()` returning
  only the stores that changed; the four PUT helpers teach the registry.
- `src/App.tsx` — the 15 s board+extrawork pull is now ONE `/pollsync` every
  **10 s** (+ window focus, visible-tab gate unchanged) covering ALL FOUR
  stores. Idle tick ~300 bytes. 10 s chosen over 5 s deliberately: one
  combined call at 10 s is FEWER function invocations than today's two GETs
  at 15 s (360 vs 480/hr/tab) — faster sync AND lower Netlify credit burn.
- **Push retry**: new `pendingPush` set + one shared `pushStore(store)` path
  (used by all four debounced pushes AND the retry; reads current local
  state from storage, so a retry can never send a stale snapshot). Push
  fails → store booked; every poll tick re-pushes pending stores until they
  land; a failed MOUNT sync books a retry too. The pill self-heals without
  waiting for the user's next edit.

### Worst-case latency, before → after
| store | before | after |
|---|---|---|
| board / extrawork | ~16.5 s | ~11 s |
| records (Post column) / ahjs | **never until reload** | ~11.5 s |
| failed push | until the NEXT manual edit (possibly never) | next 10 s tick |

### Gates
New tests: `netlify/functions/lib/pollsync.test.ts` (6, request-level),
`src/lib/apiPollSync.test.ts` (4, etag registry contract),
`src/App.pushretry.test.tsx` (2: mount-failed board push heals on the focus
pull; a pollsync records payload lands in localStorage — the no-reload pin).
Full suite **110 files / 1991 passed** — the only failures are the 2
pre-existing `App.roster.test.tsx` ones (verified failing with this change
stashed; not from this work — needs its own look). `tsc --noEmit`, `eslint`
(all touched files), `vite build` clean.

### Verify after deploy (can't be proven locally — the blobs emulator has no etags)
1. Network tab on the live site: two consecutive `/pollsync` responses while
   idle must be ~300 bytes (stores answer etag-only).
2. After saving a board edit, the NEXT `/pollsync` should also be small —
   if it re-downloads 2 MB once, the `setJSON` etag format differs from
   `getMetadata`'s (harmless but worth normalizing).
3. Two browsers: a draft edit in one appears in the other's Post column
   within ~15 s without a reload.

### Known behaviour changes to tell the team
- Records now sync live: a teammate editing the SAME draft can collide with
  you mid-edit — last write (per record, by updatedAt) wins. Same LWW model
  the board always had, just visible now.
- Board changes land in ~5–11 s instead of ~16 s.

**Deliberately NOT built** (deferred with Aboud, in order): Supabase /
realtime push — the proper fix, a real project because the LWW merge layer
is also the offline engine (see `supabase-selfhost-and-sow-db` memory).

---

## 2026-12-03 — Scanifly checkbox on the SVT pre-design form (built, NOT deployed)

**Ask (Aboud):** "DOES THIS PROJECT HAS SCANIFLY? ← add this to pre-design
SVT form, as a checkbox; if checked it writes to the post: this project does
not have a modules layout on their scanifly model, and tags @Sara Al Najjar
or maybe design Solrite?"

**Built** — the `trench` precedent throughout: optional field (no-migration
contract), fixed derived sentence, never a PolishKey so no AI path can
reword the tag.

- `src/types.ts` — `SvtNotes.scanifly?: boolean`, after the path ticks.
- `src/lib/svtPost.ts` — `SCANIFLY_TAG = '@Sara Al Najjar'`,
  `SCANIFLY_LINE`, and a `Scanifly` bullet in `buildSvtLines` between Site
  Conditions and Wall Fit — flows into all three outputs (Slack, SF, HTML).
- `src/components/SvtCard.tsx` — tick "Does this project have Scanifly?"
  under Site conditions, with a hint saying exactly what it prints.
  Store-undefined-when-false, like the path ticks.

**Printed line (checked):**
`*Scanifly:* This project does not have a module layout on their Scanifly model — @Sara Al Najjar.`
Unchecked/absent prints nothing (house tri-state/empty-bullet contract).

**⚠ OPEN — who gets tagged.** Aboud himself wrote "@sara al najjar or maybe
design solrite?" — went with Sara (named first). It is ONE constant,
`SCANIFLY_TAG` in `svtPost.ts`; flipping it to the Solrite design team is a
one-line change. Confirm with Aboud before/at deploy.

**Gates:** 3 new tests in `svtPost.predesign.test.ts` (checked line, SF
section, unchecked prints nothing). Full suite 110 files / 1994 passed —
same 2 pre-existing `App.roster.test.tsx` failures as the sync-fix entry
above, verified unrelated (fail with this change stashed). `tsc --noEmit`
clean.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-03 (cont.) — SVT form round: polish button, POV line, location dropdowns, clearance row (built, NOT deployed)

Four asks from his screenshot review of the SVT tab:

1. **"✉️ Polish a message" hidden on the SVT tab** (SOW tab keeps it; the
   🦜 polish/rewrite buttons untouched on both). `ComposeTab.tsx`,
   `composeMode === 'sow'` gate on the button AND the panel render.
2. **HO_UNKNOWN_LINE reworded** (his "From our point of view…" ask):
   `From our point of view, since the homeowner has no stated preference for
   the battery location, this proposal is the most cost-efficient option and
   the easiest for the installers.` Constant-only change — every output and
   test follows.
3. **Battery-location dropdowns** ("for a better UI… a drop down that
   changes the text"). New `src/lib/locationPhrase.ts`:
   `composeLocation`/`parseLocation` — Location (N/S/E/W wall, Garage,
   Custom text…) × Interior/Exterior → canonical phrase ("on the exterior of
   the north wall", "in the garage") written INTO the same text fields the
   posts already read (`install.batteryLocation`, `svt.alt1/2Location`).
   **Zero new record keys, zero migration, zero server change, post builders
   untouched**; old free-text drafts render as Custom text. Applied to SOW
   preferred (both branches) + both alternatives; **HO preferred location
   stays free text on purpose** (the homeowner's own words). "Posts as: …"
   hint previews the printed line. Custom box keeps full polish wiring.
4. **Clearance check on one row** — `install-row install-row-even` on that
   row; `.install-row-even .field input` now width:100% like the select.

**Gates:** 26 new tests (`locationPhrase.test.ts` 21,
`SvtCard.location.test.tsx` 5). Full suite 2020 passed — same 2 pre-existing
`App.roster.test.tsx` failures, nothing else. `tsc --noEmit` + eslint clean.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-03 (cont.) — Admin › Insights tab: live analytics deck (built, NOT deployed)

**Commit `8a56881`** on `main` ("Admin-only Insights tab: live analytics board
(Today + Analytics views)"), pushed. Not deployed — this repo is not
git-connected, so the push shipped nothing.

The standalone boardroom prototype (`SOW-Insights-Boardroom.html`) is now a
real tab: **Admin › Insights**, fourth sub-tab after Daily Progress.

**The one structural difference from the prototype.** The prototype read a
frozen aggregate of the v60 backup (`_insights-proto/aggregate.mjs` →
`insights-data.json`). The tab reads the **live `BoardState` already in the
browser** — projects, labels, activity, updates. Zero new network calls, zero
new polling, no server change, no store change: every number recomputes on the
same poll tick that refreshes the board, and "today" is the device's own
calendar day.

| File | What it is |
|---|---|
| `src/lib/insights.ts` | Pure aggregation: `computeInsights(board, {now, roster})` + window helpers. No DOM, no storage, no clock except the `now` argument. |
| `src/components/InsightsTab.tsx` | The two views (Today default, Analytics) and the filter bar. |
| `src/components/InsightsCharts.tsx` | Donut / h-bars / columns / paired columns / sparkline / table, hand-built SVG + CSS. **No chart library.** |
| `src/components/InsightsTab.css` | The dark petrol deck, every rule scoped under `.insightsRoot`. |

**Reused rather than re-derived:** stage bucketing reads the label section
flags through `lib/board` (`isCancelledLabel`, `isOutOfScopeLabel`,
`isReviewLabel`, `isPredesignLabel`), so a label ticked "out of scope" in Edit
labels lands in Hold / Scope here too. Day bucketing is
`lib/dates.localDateOf` (a 20:00 Texas edit is the next day in UTC). Blockers
are parsed with `lib/sowBotNotes.parseSowBotNotes`, not a second regex. Actor
spellings go through `lib/renames` — apostrophe-insensitively, so Ya'rob /
Ya’rob / Yarob are one person in every rollup and `SOW Bot - Aboud` is always
listed apart from the humans.

**Bulk-import rule is DERIVED, not hardcoded.** The prototype pinned
`IMPORT_DAY = '2026-11-30'` and `min(newPerDay, archivedByStatus['New
project'])`. Here a row is an import artifact when it is **bot-created AND
archived AND still in "New project"** — i.e. nobody ever worked it. On the live
board that selects exactly the same ~321 rows, and it keeps working for the
next import without an edit. Those rows are excluded from **Received only**;
they are still in the archived-backlog KPI, which is where they belong.

**Omitted / adapted, deliberately:**
- **"Stage trend" is NOT ported.** It needs one stage-count snapshot written
  per day, which nothing does server-side; the prototype rebuilt it from 18
  dated `_versions/` backups, which only a laptop can do. Its slot carries the
  note bar *"Stage trend needs daily snapshot logging — Phase 2."*
- Floating `#tip` tooltip → native SVG `<title>` + `title`/`aria-label` per
  mark. Works on touch and in a screen reader, no state, no pointer handlers.
- "Report view" / "Print / PDF" dropped — toggling a class on `<body>` is not
  something an in-app tab should do. "● PROTOTYPE" pill dropped; "ADMIN ONLY"
  kept.
- `7d` now means seven days **including today**; the prototype's window was
  `today − 7`, i.e. eight days.
- Honest-labelling kept verbatim where it matters: *"Not assessed (no Blockers
  bullet — Hold SF-check notes)"* is still its own count, never folded into
  "All clear" (the 2026-11-27 false-all-clear rule).

**Gating.** `MAIN_OF.insights = 'admin'`, so it rides the existing
`!session || session.role === 'admin'` gate on the Admin strip — a member sees
no button. The view is guarded again on the same test at the render site, so it
cannot render for a member even if something else ever set the tab. Insights
also borrows `.page-wide` (it is a 6-across KPI grid, not a reading column).

**Skeleton** (house rule): `InsightsSkeleton` mirrors the loaded geometry and
shows only while the FIRST board pull is in flight and the board is still
empty — an `ins-*`-scoped reuse of `Skeleton.tsx` with the deck's own bone
colour.

**Fonts.** Afacad Flux appended to the EXISTING Google Fonts link in
`index.html` (same request, already preconnected; Google serves the woff2 only
for a family that is actually used, so nobody who never opens this tab
downloads it). Figtree is the fallback.

**Gates:** 26 new tests — `src/lib/insights.test.ts` (20: status/stage
resolution incl. explicit-tick override, active-board-only counting, import
exclusion, Ya'rob/Yarob merge + →Done counting, stuck days/approx + Hold
excluded from the attention view, avg-days n≥5 floor, blocker categories +
not-assessed, coordinator load, empty board) and
`src/components/InsightsTab.test.tsx` (5: Today KPIs from a fixture board,
Analytics switch + the Phase-2 note bar, chart↔table toggle, skeleton, empty
board). Two App-level gating assertions added to `App.phase9.test.tsx` (member
sees no Insights button and no `.insightsRoot`; admin renders the deck) — new
assertions on an existing mount plus one new test, deliberately not a new
full-App test file.

Full suite **114 files / 2048 tests — 2046 passed**, with the **same 2
pre-existing `App.roster.test.tsx` failures** as every entry above (they fail
in isolation too, and failed identically on the pre-change baseline: 112 files
/ 2022, 2020 passed). `tsc --noEmit` clean, `eslint src netlify` clean,
`vite build` clean (`index` chunk 953.25 kB / 278.18 kB gzip, CSS 137.93 kB /
24.25 kB gzip — no new dependency, the whole tab is hand-built SVG).

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-04 — Bot API: Salesforce notes + `dryRun` (built, NOT deployed)

**What and why.** SOW Bot creates the weekday rows from the Salesforce report
*before* anyone opens the "Export → Details Only" `.xlsx`, so the Compose
**⚠ Salesforce notes** banner reached the team empty — the five note fields
had exactly one writer, the board tab's **Import from Salesforce** button.
The bot can now **supply** those five values on `POST /projects` and
`PATCH /projects/:id`, so the banner is populated the moment the row exists.

**Option chosen: the bot supplies the values.** There is no server-side
Salesforce access anywhere in this app and none was added — the bot already
reads the report, so it sends what it read. No new credential, no new
integration, no new polling.

### Decisions

- **FILL-ONLY-EMPTY, per section.** A section the row already has text in is
  **skipped** and left byte-identical. Whoever got there first wins → a
  human's `.xlsx` import always beats the bot; the bot's morning fill beats an
  empty banner. Per-section, not all-or-nothing: the common real case is a row
  that has AHJ requirements from an import but no scheduling alerts.
- **No overwrite, no clear, no `null`.** `sfNotes: null` and
  `sfNotes: {alerts: null}` are both `400`. The `.xlsx` import stays the only
  writer allowed to overwrite or clear. An API that can clear notes can lose a
  human's imported text to a bot bug, and there is no undo for text the API
  never saw.
- **Unknown keys are rejected, not ignored** (`400`, naming the key). A
  silently-dropped `ahjNotes` typo reads to the bot's author as "the API
  accepted my AHJ requirements" while nothing was stored.
- **8,000 characters per section**, after trim. The whole board is ONE blob
  that the app polls every 10s; five unbounded strings across 300+ rows is how
  1.2 MB becomes 20 MB. Longest real section observed: a few hundred chars.
- **Light row carries `sfNotesAt` only** — a scalar. The five bodies are
  `GET /projects/:id` / `GET /projects?ids=`-only, same "light row, full object
  on request" rule as `installFeedback`. That one timestamp is what lets the
  morning run see which of 61 rows still need notes from ONE `GET /board`,
  instead of 61 full fetches.
- **`sfNotes` is NOT in `FIELD_COLUMN`** — same documented reason as the
  redesign fields: it is a Compose banner, not a board column, so there is no
  `columnPerms` rule that could name it. What protects it is fill-only-empty.
- **Activity shape is the client's, exactly**: one `update` entry whose
  `changes.sfNotes` is `{old: <summary>, new: <summary>}` where a summary is
  the section LABELS joined with ` · ` (`'—'` when empty) — byte-identical to
  `src/lib/board.activityForPatch`, because both lanes feed the same bell.
  `sfNotesAt` rides along and is never its own event. Attribution is the
  token's user, as for every other write.
- **Offering notes counts as "something to change"** — all-skipped answers
  `200 {noop: true, sfNotesFilled: [], sfNotesSkipped: [...]}`, never the
  `400 nothing to change` guard. `sfNotes: {}` offers nothing, so with no
  other field it is still a `400`. Re-sending the same notes every morning is
  therefore safe without an `Idempotency-Key`.
- **`dryRun: true` on PATCH** (SOW Bot's own rule: "I never test against
  production data"). The SAME code path — same validation, same permission
  check, same computed row and change map — with all three side effects
  skipped: no `applyToBoard`, no activity, no idempotency record, no webhook,
  and the `Idempotency-Key` is **not consumed**. Returns
  `{dryRun, project (as it WOULD be), wouldChange, sfNotesFilled,
  sfNotesSkipped}`. Validation/permission errors return the REAL 4xx — that is
  the point of it. A non-boolean `dryRun` is itself a `400`: `"yes"` must never
  read as `false` and write for real.
- **Revert of an `sfNotes` change is explicitly SKIPPED, never guessed.** The
  log holds section NAMES, not the five bodies — there is no function back. So
  `resolveOld` returns undefined → the key lands in `reverseFromActivity`'s
  `skipped`, and `POST /changes/:batchId/revert` now **surfaces** that list
  (`skipped: [{projectId, fields}]`, new response field; it was always
  computed and always thrown away). Every other field in the same batch still
  reverts normally and the notes are left untouched. `displayOf` also learned
  `sfNotes` → summary, so a moved-on row reads as an honest `conflict` instead
  of comparing `"[object Object]"`.
- **`sfNotes` never touches `redesignUpdatedAt`/`redesignHistory`.**

### Files

| File | What changed |
|---|---|
| `netlify/functions/lib/botSfNotes.ts` | **NEW.** Server mirror of `src/lib/sfNotes.ts` (MUST-MIRROR header): the 5 keys with their exact SF export column names in comments, labels, `sfNotesSummary`, `hasSfNotes`, `SF_NOTE_MAX_CHARS`, `parseSfNotes` (validation), `fillEmptySfNotes` (the fill-only-empty merge). |
| `netlify/functions/lib/botBoard.ts` | `Project.sfNotes`/`sfNotesAt`; `BoardRow.sfNotesAt` + `serializeRow`; `displayOf`/`resolveOld` sfNotes branches. |
| `netlify/functions/bot.mts` | `sfNotes` on create + PATCH, `dryRun`, `sfNotes`/`sfNotesAt` in `projectPayload`, `displayValue` branch, `skipped` surfaced on revert, `FIELD_COLUMN` comment extended. |
| `netlify/functions/botdocs.mts` | New **Salesforce notes** section (5 keys ↔ SF columns, fill-only-empty, validation table, attribution), `sfNotes` rows on both body tables, `dryRun` block with response shapes, `sfNotesAt` on the `GET /board` example, `sfNotes` on both read-route examples, `skipped` on the revert table. |

**Gates:** 47 new tests — `netlify/functions/lib/botSfNotes.test.ts` (15:
mirror order, summary, validation incl. unknown key / non-string / null /
8,000-char cap / whitespace drop, fill-only-empty incl. canonical ordering and
no input mutation), `bot.test.ts` (+27: create stores/trims/omits + 400s + the
create entry still logging the name only; PATCH fill + activity summary pair,
second identical PATCH = noop with no new entry and an unmoved `sfNotesAt`,
per-section fill/skip against an imported section, one batch with
`designedDate`, no redesign stamping, the `{}`-is-still-400 edge; dryRun writes
nothing / no webhook / no key burnt / real 4xx / 403 / empty `wouldChange` /
non-boolean 400; read routes incl. batch≡single; revert skipped both with and
without a co-reverting field), `botBoard.test.ts` (+5: `serializeRow.sfNotesAt`
and the three revert cases).

Full suite **115 files / 2095 tests — 2093 passed**, with the **same 2
pre-existing `App.roster.test.tsx` failures** as every entry above (baseline
was 114 files / 2048, 2046 passed). `tsc --noEmit` clean, `eslint src netlify`
clean, `vite build` clean (`index` chunk 953.25 kB / 278.18 kB gzip —
unchanged, this is server-only code), `check:nosecrets` OK.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-04 (cont.) — Bot API: `phase` on read, create and PATCH (built, NOT deployed)

**The gap.** `Project.phaseId` has been on every board row since the beginning
— it is what splits the board into Design and Schedule work — and it was
reachable from **nowhere** on the bot API: `POST /projects` hardcoded
`phaseId: null`, `PATCH /projects/:id` ignored a `phase` key entirely, and
`serializeRow` never put it on a row, so the bot could not even *read* whether
a job was a design job or a scheduled one. SOW Bot asked for it because it
already reads Salesforce's own per-row **Project Status** every morning.

### Decisions

- **By NAME, both ways.** Read as `phase: "Design" | "Schedule" | null` (the
  label name, never the `phase-design`/`phase-schedule` id, so a renamed label
  needs no bot change); written as `"phase": "Design"`, resolved through the
  same `resolveLabelName(labels, 'phase', …)` that `status` and `predesign`
  use. Unknown name → `400 unknown phase "<value>"`, the exact convention
  `status` already follows.
- **BOTH directions allowed — and this is NOT a change to the import rule.**
  `src/lib/sfImport.ts` keeps "Schedule beats Design, per row — a Design paste
  only fills a row with no phase at all, so it can never pull a scheduled job
  backwards" (Aboud, 2026-10-19), untouched. That rule is about a blunt
  **report paste**, which argues from silence: one `.xlsx` of design rows says
  nothing about the scheduled jobs it happens not to list. This API is the
  opposite shape — one named row, from a Project Status value the bot actually
  read — and real jobs do go backwards (redesign, failed HCO). Aboud approved
  both directions, 2026-12-04. The distinction is written into the comment at
  the PATCH site, citing both dates, so nobody "fixes" one lane to match the
  other.
- **No clearing.** `"phase": null` is a `400`, not a clear (unlike
  `designedDate`, where `null` legitimately means "not designed yet"). A row is
  on Design or on Schedule; "no phase" is only ever the state of a row nobody
  has placed. Un-placing one drops it out of the board's phase views with
  nothing to show the team why. A loud 400, never a silently ignored key.
- **`FIELD_COLUMN.phaseId = 'phase'`** — the load-bearing one. `PATCH_COLUMN`
  in `src/board/BoardTab.tsx` maps `phaseId → 'phase'`, and that map's own
  comment in `bot.mts` says this one MUST mirror it: a field the browser scopes
  but the API omits is a field a **member** token can write past a restriction
  a human in the same role is held to. Tested both ways (member refused, admin
  passes).
- **Sets `phaseId` and nothing else.** No Pre-Design sub-status seeding (that
  block is keyed on `statusId`, left alone), no redesign stamping, no webhook —
  `project.status_changed` stays statusId-only. Pinned by tests, because each
  of those would be an invisible side effect on a 300-row board.
- **`dryRun` needed no work** — it was built generic earlier today, so a
  `phase` patch flows straight through it. A test proves `wouldChange.phaseId`
  appears with the label names on both sides, the board blob is byte-identical,
  and no activity/idempotency/webhook happened.
- Re-asserting the phase a row is already on is the existing `200 {noop:true}`,
  so a morning sync can re-state every row's phase without flooding the bell.
  Revert works (`reverseFromActivity`/`displayOf`/`resolveOld` already had
  `phaseId` branches — nothing to add there, now covered by a test).

### Files

| File | What changed |
|---|---|
| `netlify/functions/lib/botBoard.ts` | `BoardRow.phase: string \| null` + `serializeRow` (`labelName(labels, p.phaseId)`) — covers `GET /board`, `GET /projects/:id` and `GET /projects?ids=` at once. |
| `netlify/functions/bot.mts` | `FIELD_COLUMN.phaseId = 'phase'`; `phase` on `POST /projects` (replaces the hardcoded `null`); `phase` on `PATCH` with the direction-policy comment (both dates cited) and the null-is-400 guard. |
| `netlify/functions/botdocs.mts` | `phase` on the `GET /board` example + a muted note; `phase` rows on both body tables; a new **"Moving a project between phases"** block (both directions + why the import rule differs, noop, no status webhook, no Pre-Design seeding, activity shape, `null`/unknown 400s, `dryRun`). |

**Gates:** 20 new tests — `botBoard.test.ts` (+3: name both ways, null for
unset/explicit-null/dangling id, raw `phaseId` never exposed; phase labels
added to the shared fixture), `bot.test.ts` (+17: create stores/case-insensitive
/omitted-stays-null/unknown-400-creates-nothing; PATCH Design→Schedule **and**
Schedule→Design with the label names in the activity entry, unknown 400,
`null` 400, no `status_changed` webhook, no Pre-Design seed and no redesign
stamp, one batch alongside `stars`, noop on re-assert, dryRun `wouldChange`
+ byte-identical blob, dryRun still 400s, `phase` columnPerms member-403 /
admin-200, `GET /board`, `GET /projects/:id` ≡ `GET /projects?ids=`, revert).

Full suite **115 files / 2115 tests — 2113 passed**, the **same 2 pre-existing
`App.roster.test.tsx` failures** as every entry above (baseline was 2095/2093).
`tsc --noEmit` clean, `eslint src netlify` clean, `vite build` clean (`index`
chunk 953.29 kB / 278.21 kB gzip — unchanged, this is server-only code),
`check:nosecrets` OK.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-04 (cont.) — Ctrl+Z on the board: undo your own last edit (built, NOT deployed)

**The gap.** A mis-click on a status, a coordinator or a star was already
undoable — but only from the activity log's per-entry **↩ Undo** (item 7,
2026-11-23), which costs four clicks (row ··· → Activity → find the line →
Undo) and assumes you remember which row you touched. The reflex after a
mis-click is **Ctrl+Z**, and on the board it did nothing. Now it undoes the
current user's last board edit of this session.

**No new UI.** No button, no setting, no indicator — a keystroke and a toast,
nothing else on screen (house rule: dense, and never restate what the board
already says).

### Decisions

- **Session-local, in-memory, cap 50.** Nothing is written to the board, to
  localStorage or to the server. An undo stack belongs to one person's hands,
  not to a shared board: persisting it would let a reload undo an edit whose
  context is long gone, and syncing it would make one person's Ctrl+Z another
  person's surprise. The durable record is still the activity log, which is
  where an older change stays undoable from. Oldest entry falls off at 50.
- **The conflict rule is the EXISTING one, not a new one.** `reversePatch`
  (`src/lib/board.ts`, the activity-log undo) already promises that a field
  someone has changed since is **skipped, never clobbered** — `popUndo` keeps
  exactly that promise, field by field, and reports the skipped ones. The only
  difference is the instrument: `reversePatch` compares the logged DISPLAY
  strings (all it has, so a label renamed since makes a field unresolvable),
  while the stack holds the raw values it set, so the probe is an exact value
  compare and a rename cannot confuse it. Matters because of the 15 s poll: the
  board genuinely can move under you between your edit and your Ctrl+Z.
- **Hard guard on text fields.** Inside an `input`/`textarea`/`select`, any
  `contentEditable`, or anywhere inside a modal or the project panel (where
  focus drifts off the input between keystrokes), the handler returns
  **without `preventDefault`** — the browser's own text undo has to keep
  working everywhere, or the shortcut has made the board worse than it was.
  `Shift+Ctrl+Z` (redo in every other app) is also left alone: there is no
  redo here, and quietly doing an undo instead would be a lie.
- **Fed from `applyPatch`, the single source of mutation**, so every hand edit
  is undoable by one mechanism: cell picks, the rename, label picks, a gated
  change once its note is written, the archive, team-defined `f_…` columns —
  including the Pre-Design sub-status that `withPredesignDefault` seeds
  alongside a status change (the PATCHED patch is recorded, so one keystroke
  reverses one write, whole).
- **What never reaches the stack**, and why: poll merges (App writes board
  state directly); bulk operations and import runs (own write paths, each with
  its own toast Undo already); automation follow-ups (that write is not purely
  yours — putting back half of it would leave the row in a state nobody chose);
  drag reorders of `position` (noisy, low-value, not even in the activity log,
  and a stack full of them would bury the field edit you wanted back);
  permanent deletes (`deletedAt` — the confirm modal is the safety, and a
  stray keystroke must neither delete nor resurrect rows); `sfNotes`/
  `sfNotesAt` (import/SOW-Bot owned); `sourceUrl`/`requestedBy` (panel text
  inputs, where the browser's text undo is the right Ctrl+Z); a **restore**
  (undoable only in the archive direction — "Ctrl+Z re-archives the row" is a
  surprise nobody asked for); and the undo application itself, the toasts' own
  Undo and the activity-log ↩ Undo (`withoutUndo` — no undo-of-undo loops,
  which would be a redo the board deliberately does not have).
- **The undo writes through `applyPatch`, the same path a click takes** — so it
  gets the column-permission refusal for free (a column that became restricted
  since refuses the undo exactly like any other edit, with the same "View
  only…" toast) and writes an **ordinary activity entry**: an undo is a second
  edit by this user, not a retraction of the first. The log must never lie. An
  archive undo carries its own `restore` entry, because `activityForPatch`
  deliberately skips `archivedAt`.
- **Desktop only, Board tab only.** BoardTab is mounted only while
  `tab === 'board'`, so the listener cannot exist on Compose or Admin — no tab
  check to write, and none to forget later. Nothing for mobile, no redo.
- **Nothing is silent.** Four outcomes, all announced:
  `Ctrl+Z: Status back to “New project” — Martha Thompson` ·
  `… · 1 skipped (changed since)` (partial) ·
  `Ctrl+Z: changed by someone since — nothing undone.` ·
  `Nothing to undo.` A multi-field undo reads `2 fields back — <project>`
  rather than listing them; an archive reads `Archive undone — <project>`.

### Files

| File | What changed |
|---|---|
| `src/lib/boardUndo.ts` | NEW, pure. `undoEntryFor` (inverse patch + the forward "changed since" probe + per-field display text + the toast label; the undoable-field whitelist lives here, not in the component), `pushUndo` (cap 50, never mutates), `popUndo` (LIFO, per-field conflict → `apply`/`partial`/`conflict`/`empty`; pops on a conflict too, so a dead entry cannot swallow the next Ctrl+Z), `describeUndo`. Empty is empty across `''`/`null`/`undefined`, and multiSelect arrays compare by contents. |
| `src/lib/boardUndo.test.ts` | NEW — 22 tests. |
| `src/board/BoardTab.tsx` | `isTextEntry` guard (module scope); `undoStack`/`suppressUndo` refs + `withoutUndo`; the recording tail of `applyPatch`; `runUndo`; the one `keydown` listener (registered once, latest handler read through a ref); `withoutUndo` at the activity-log revert and the section-move toast Undo. |
| `src/board/BoardTab.test.tsx` | +8 tests, incl. a `PollHarness` whose "teammate edit" button writes straight to board state the way the 15 s poll merge does — the only honest way to set up the conflict case. |

**Gates:** 30 new tests. Full suite **116 files / 2145 tests — 2143 passed**,
the **same 2 pre-existing `App.roster.test.tsx` failures** as every entry above.
`tsc --noEmit` clean, `eslint src netlify` clean, `vite build` clean (`index`
chunk 956.73 kB / 279.37 kB gzip), `check:nosecrets` OK.

**Can't be proven in jsdom:** that the real browser's native text undo still
works inside the Compose/panel textareas (the guard is tested, the browser's
own behaviour is not ours to assert) — worth one pass on the deploy URL.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-04 (cont.) — Roof rating on the SVT pre-design card (built, NOT deployed)

**The ask.** Aboud, with a screenshot of the SVT card's Stories / Roof
material / Power disconnect duration row: *"we need to sync the 'Roof rating'
between the SVT and SOW compose boards … lets have it somewhere here."*

**The diagnosis, which shrank the job.** There was nothing to sync. The roof
rating has lived on the **shared** `InstallNotes` since the Roof Rating System
went in (Mohammed Azizi, design-sow-team 2026-09-24): one key,
`installNotes.roofRating`, read by `installNoteLines` — and the SVT post calls
that exact builder, omitting only `batteryLocation` and `other`
(`src/lib/svtPost.ts:393`), so **a rating set anywhere has always printed in
the SVT post too**. The only thing missing was the control: the SVT card
rendered Roof *material* but never the rating, so a surveyor at pre-design had
no way to enter the one fact the pre-design post was already prepared to print.
So this is a **form gap, not a sync gap** — no new key, no migration, no server
change, and post output is untouched (verified: `svtPost` tests unchanged).

### Decisions

- **Bind to the same field, don't copy it.** The SVT control writes
  `installNotes.roofRating` through the card's existing `setNotes`. No second
  key, no mirroring effect, no reconciliation — the two boards cannot drift
  because there is only one value. Same approach the card already takes for
  walls, stories, services, roof material and the disconnect duration (see its
  header comment, extended to name the rating).
- **One source for the options AND the warnings.** The 10 → 1 list, the
  `"8 — Good"` label format and both warning sentences moved out of
  `InstallNotesCard` into `src/lib/installNotes.ts` (`ROOF_OPTIONS`,
  `roofOptionLabel`, `roofRatingWarnings`), beside `roofBand` which already
  lived there. Duplicating ten options and two sentences into a second card is
  exactly how two forms start wording the same fact differently. The SOW card's
  rendering is byte-equivalent (same textContent) — **its tests were not
  touched and all 27 still pass**.
- **Both warnings show at pre-design, not just on the SOW card.** ≤2
  (Unviable) → *"do not install."*; 3–4 (Poor) **and** an
  `sf.installScheduledDate` already on the record → *"alert the team."*
  Pre-design is the earliest point either can be acted on, before a crew day
  is booked against a roof that needs work first. A Poor roof with nothing
  booked still says nothing — the warning is about the booking.
- **Advisory only.** Nothing added to `missingRequired()` (house rule: *"we
  dont use Required on this website"*), nothing gated, nothing blocked.
- **Placement = where he pointed.** It joined the existing Stories / Roof
  material / Power disconnect duration row, immediately before Roof material,
  which puts rating→material→duration in the same left-to-right order the SOW
  card uses. That row gained `install-row-even` so the four picks read as equal
  columns — the class whose comment in `theme.css` literally says "roof rating
  + duration", and 4×230 + 3×10 gap = 950px, the same fit Aboud accepted for
  the Clearance row on 2026-12-03. No new CSS.

### Files

| File | What changed |
|---|---|
| `src/lib/installNotes.ts` | NEW exports `ROOF_OPTIONS` (10→1), `roofOptionLabel` (`"8 — Good"`), `roofRatingWarnings(n, installScheduledDate)` → the warning sentences, worst first. Pure; takes the date, not the record. Now imports `isoToUs` from `./dates`. |
| `src/lib/installNotes.test.ts` | +6 tests on the three new exports (order, band labels, each warning's threshold, and that 5+ never warns). |
| `src/components/InstallNotesCard.tsx` | Renders from the shared exports instead of its own local `ROOF_OPTIONS` + two inline JSX warnings. Behaviour and markup unchanged; the `isoToUs` import moved down into the lib with the sentence. |
| `src/components/SvtCard.tsx` | The Roof rating select, in the Stories row before Roof material; that row is now `install-row install-row-even`; the two warnings below it. Header comment lists roof rating among the SHARED fields. |
| `src/components/SvtCard.roof.test.tsx` | NEW — 10 tests. Six on the SVT control (option set and order, band labels, write-through to `installNotes.roofRating`, clear back to `undefined`, each warning, and Poor-without-a-date staying quiet) and four that render **SvtCard and InstallNotesCard over one record** and check each reflects the other's edit and clear — that pair is the regression guard against anyone ever introducing a second key. |

**Gates:** 16 new tests. Full suite **117 files / 2161 tests — 2159 passed**,
the **same 2 pre-existing `App.roster.test.tsx` failures** as every entry
above. `tsc --noEmit` clean, `eslint src netlify` clean, `vite build` clean
(`index` chunk 957.09 kB / 279.44 kB gzip), `check:nosecrets` OK.

**Nothing for the post to verify on deploy:** output is unchanged by design —
the SVT post already printed `Roof rating: N/10 (Band) — <outcome>.` whenever
the field was set. What IS new on prod is that pre-design can set it, so the
one-pass check is the SVT tab's new row at desktop width (four equal columns,
no wrap) and that picking 2 raises the banner.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-04 (cont.) — The SOW Bot note as an event TIMELINE (built, NOT deployed)

**The ask.** Aboud sketched the bot's note as a vertical timeline — date inside
the circle, newest on top, circles coloured by event type, the red status
headline kept on top — and approved the mockup
(`_PROPOSAL_sowbot_timeline.html`) verbatim: *"this looks really nice wallah,
lets have it done."*

**What made it a round and not a restyle.** The card has until now read ONE
text body and parsed it into 16 named fields — a snapshot of *where each stage
stands*. The timeline answers the other axis: *what happened, and when*. No
amount of parsing turns 16 fields into a dated list, so the events arrive as
**data**: two new optional fields on the update object, `headline` and
`events[]`, written through the bot API. Old notes carry neither and render
exactly the card they rendered yesterday — the timeline turns on project by
project as SOW Bot's notes start carrying events. No migration, no flag day.

### Decisions

- **One source for the conventions, mirrored.** `src/lib/sowBotEvents.ts`
  (shape, the six types + their legend order and labels, the sort rule, the
  date-in-the-circle split) and `netlify/functions/lib/botEvents.ts` (same
  shape + the whole validation surface) carry MUST-MIRROR headers pointing at
  each other — the sfNotes / botSfNotes arrangement, for the same reason
  (server functions do not import from `src/`).
- **The timeline REPLACES the field grid and the stage strip**, Aboud's call —
  not because they were wrong but because they answer a different question. It
  keeps the head, the `Next` line and the footer context line, which the mockup
  keeps verbatim. No verdict callout and no lead sentence: the headline is
  already that sentence.
- **The headline has a fallback chain, and can be absent.**
  `update.headline` → the parsed `Status` bullet (prefix stripped) → the first
  real text line (skipping the `*SOW Bot notes*` header and any `•` bullet, so
  the card never headlines "• *AHJ / utility*: CenterPoint"). Nothing left ⇒ no
  element, rather than an empty red line. It is red either way; the **⚠** only
  rides along when an event actually is a `blocker` — the same false-alarm trap
  the lead sentence was fixed for on 2026-11-27.
- **Read the events BEFORE the unparseable-text fallback.** Once the bot
  shortens its body to a stub there may be no recognizable bullet left, so
  `parseSowBotNotes` returns null — and the events are the note at that point.
  Checking `!parsed` first would have hidden the whole timeline behind the raw
  text, which is the bug this ordering exists to prevent.
- **`text` became OPTIONAL on `PATCH …/updates/:updateId`.** The body must
  carry at least one of `text` / `headline` / `events` / `appendEvents`. Without
  this the daily write ("one more event happened") meant re-sending a
  2,000-character text body, which is exactly how the text and the events drift
  apart. `text: ""` stays a 400 — "leave it alone" is an omission, not a blank.
- **Two write modes, mutually exclusive.** `events` replaces wholesale (the
  correction path, and the only way to prune at the cap); `appendEvents` appends
  server-side, deduped by `id` against the existing list and within the batch.
  **First write wins** on a duplicate id — a retry is a repeat, not a
  correction — which is what makes the daily append idempotent with no
  Idempotency-Key. The dedupe is reported back as `appendedIds`/`skippedIds`.
- **The cap is checked AFTER the dedupe.** 50 per note, 20 per append call. A
  retry against a full 50-event note has to stay a 200 noop, not become a 400;
  and a real overflow is a 400 that *names the prune path* (`send a full
  "events" list with the old ones pruned`), because the bot cannot discover it
  from a bare refusal.
- **Strict validation, every rule its own 400, nothing written.** Unknown
  fields are rejected rather than dropped (a mistyped `ur1` otherwise reads as
  "my link was stored"); `date` is strict `YYYY-MM-DD` because the card sorts
  it as text and slices the string for the circle; `summary` is one line
  because it IS one line in the card; `url` is https-only checked on the
  STORED value, since that string becomes an `href`; `channel` must bring its
  `#` because the card prints it verbatim. Messages name the field and the
  INDEX (`events[2].type …`).
- **`dryRun` on the updates PATCH**, following the exact precedent from
  `PATCH /projects/:id` — same code path, only the side effects skipped, and it
  returns before the noop check so a caller testing a body sees one shape.
- **No board schema change was needed, and that was verified, not assumed.**
  `updates` is unioned by `id` with whole-element last-writer-wins
  (`mergeStamped`, `netlify/functions/lib/boardMerge.ts:83`), and the strict
  top-level `PutSchema` validates each element with the LOOSE `Stamped` schema
  (`{id, updatedAt}` + `.loose()`, `boardMerge.ts:12`, used at
  `boardMerge.ts:39`) — so new optional element fields ride the browser PUT
  lane untouched. Asserted from the read side too: `GET /projects/:id` and
  `GET /projects?ids=` return `updates` whole, so events come out for free.
- **The timeline is desktop-only today, and still made narrow-tolerant.**
  `SowBotCard` renders only from `UpdatesPanel`, which renders only from
  `BoardTab` — `MobileBoard` has no updates panel at all (checked). The panel
  is a percentage of a resizable window, so the circle size and its gutter are
  two custom properties with a `max-width: 480px` override; everything else is
  derived from them.
- **XSS: summary and detail go through `<RichText>`** — React nodes, never raw
  HTML — and the `.rich` type scale/ink is overridden to `inherit` inside the
  rows. That override is load-bearing, not cosmetic: `.rich`'s colour on the
  inner element beat the blocker's red on the outer one, so a blocker's summary
  silently stopped being red. jsdom loads no CSS, so no test can catch that
  class of bug — it was caught by dumping the real markup and reading the
  cascade.

### Files

| File | What changed |
|---|---|
| `src/lib/sowBotEvents.ts` | **NEW** (client mirror). `SowBotEvent`, the six types with labels in legend order, `sortSowBotEvents` (date DESC, same-date tie by reverse array order), `eventDateParts` (reads the STRING, never `new Date` — a UTC parse would print Dec 31 for a Jan 1 event west of Greenwich), `eventTypeLabel`/`eventTypeClass` (an unknown type degrades to Other). |
| `src/lib/sowBotEvents.test.ts` | **NEW** — 8 tests: sort order, the tie-break, no mutation, the date split incl. the timezone trap, the six types, unknown-type degradation. |
| `netlify/functions/lib/botEvents.ts` | **NEW** (server mirror). `parseSowBotEvents` (every rule above, id generated when absent), `parseSowBotHeadline` (null clears on PATCH only), `appendSowBotEvents` (dedupe + the post-dedupe cap), `sameSowBotEvents` (drives the noop). |
| `netlify/functions/bot.mts` | `addUpdate`: optional `headline` + `events`, `appendEvents` refused; stored only when non-empty so a plain note's shape is byte-identical to before. `editUpdate`: rewritten — optional `text`, `headline` (null clears), `events` (replace, `[]` clears), `appendEvents` (append), mutual exclusion, `dryRun`, noop across all three fields, `appendedIds`/`skippedIds` on the response. `ApiUpdate` gained the two fields. |
| `netlify/functions/lib/bot.test.ts` | **+47 tests** across five new describes: create with events, text-optional PATCH (headline-only / events-only / clears), append + dedupe + partial retry + both caps + the overflow message, every validation rule's 400 with a byte-compare of the board blob, mutual exclusion, dryRun (incl. invalid payloads still 4xx and zero activity), own-note 403 unchanged, and events riding out of both read routes. |
| `netlify/functions/botdocs.mts` | New TOC entry + a full **"Timeline events"** section: the shape table, caps, both write modes with a worked example, dedupe/idempotency, dryRun, an error-code table, how to read them back, and the ⚠ ask to shorten the text body to a stub. Both update endpoints' bodies documented. |
| `src/board/types.ts` | `ProjectUpdate` gained optional `headline?` / `events?`, with the merge + PutSchema finding recorded in the comment (file:line). |
| `src/board/SowBotCard.tsx` | The timeline body: headline (red, ⚠ on a blocker), one-line legend, `<ol>` of events with the date in the circle, detail, channel, Slack chip. The footer context line was lifted into a shared `footer` const so both bodies end on the same line (JSX unchanged). `headlineOf` exported for the fallback chain. A timeline note starts expanded. |
| `src/board/SowBotCard.timeline.test.tsx` | **NEW** — 18 tests, fixture = the mockup's own Doris Spencer data: order and the tie-break, dates in circles, per-type classes, unknown type, detail/channel/chip (href + target + rel), the sr-only type label, text-not-markup, the six-item legend, all four headline fallbacks, what the timeline replaces, what it keeps, a stub body that does not parse, `events: []`, and a 390px render. |
| `src/theme.css` | `--sowbot-evt-*` custom properties (one per type; blocker reuses `--dyn-danger`), the headline, legend + swatches, the rail and circles, the blocker's tint, the `.rich` inherit override, and a `max-width: 480px` narrow override. Logical properties throughout. |
| `_REPLY_sowbot_timeline_api.md` | **NEW** — the reply to SOW Bot: shape, caps, both modes with the real example, dedupe semantics, the text-now-optional change, the headline chain, dryRun, the full error table, and the stub ask. |

**Gates:** 73 new tests. Full suite **119 files / 2,234 tests — 2,232 passed**,
the **same 2 pre-existing `App.roster.test.tsx` failures** as every entry
above. `tsc --noEmit` clean, `eslint src netlify` clean, `vite build` clean
(`index` chunk 959.88 kB / 280.31 kB gzip), `check:nosecrets` OK.

**What to verify on deploy** (needs a real token — the card cannot be seen
until a note carries events): `PATCH …/updates/:updateId` with `dryRun: true`
and the example payload from `_REPLY_sowbot_timeline_api.md`, then the real
call on ONE project, then open that project's panel and compare against
`_PROPOSAL_sowbot_timeline.html` at desktop width and in a narrow window. Then
send SOW Bot the reply doc.

Still not deployed — holds for Aboud's "yalla deploy."

---

## 2026-12-06 — 🔴 P0 fix: Admin area crash + Extra Work member privacy (built, NOT deployed)

**Aboud's report (with screenshot): Admin › Settings/Users shows "Something
broke while drawing the page — Cannot read properties of undefined (reading
'length')" on the LIVE site, and Khaled Mattar (member) can see everyone's
Extra Work.**

### 1. The crash — LIVE P0, broken for every admin since the 12-04 deploy

Root cause (traced in the deployed bundle `index-Dc9Bs6k4.js`, offset matched
to source): the server's GET `/api/botconfig` answers `{ config, deliveries }`
— deliveries a SIBLING of config, `publicView()` never includes it — but
`getBotConfig()` returned `json.config` raw while `BotConfigView` promises
`deliveries: WebhookDelivery[]`. So `botConfig.deliveries` was always
`undefined` and `SettingsTab` line ~417 (`botConfig.deliveries.length > 0`)
threw the moment the fetch resolved, error-boundarying the whole app. Born in
`f81db8d` (11-29, the delivery-log feature), went live in deploy `6b12071c`
(12-04). The existing test mocked the TYPE, not the real wire shape, so it
never caught it.

- `src/lib/api.ts` — new `toBotConfigView()`: merges the sibling `deliveries`
  (default `[]`) into the view; both `getBotConfig` and `putBotConfig` go
  through it.
- `src/components/SettingsTab.tsx` — save keeps the on-screen delivery tail
  (PUT responses carry none); `?.` belt-and-braces on the render line; test
  event prepends onto `cfg.deliveries ?? []`.
- `src/lib/apiBot.test.ts` — 3 new tests pin the REAL server shape (sibling
  array merged; absent → `[]`; PUT → `[]`). Written first, watched fail.

### 2. Extra Work — members now see ONLY themselves

The shipped design ("sidebar + summary stay visible to all",
`_CHECKPOINT_extra_work.md`) let any member read every teammate's totals, and
MOBILE even let them drill into anyone's detail log via the Team segment.
Aboud: "normal members should not see the extra work for everyone." New rule —
**member = own log only; admin = everything, unchanged**:

- `src/components/ExtraWorkTab.tsx` — `people` collapses to `[me]` for
  members; Σ Team-summary row, Copy summary, and the team headline are
  admin-only (member headline shows their own hours); `isSummary` is
  admin-gated; the print-only company report filters to the member's own
  section (it sat in the DOM with EVERYONE's hours — reachable via Ctrl+P /
  view-source).
- `src/mobile/MobileHours.tsx` — the My hours / Team segment renders only for
  admins; a member's screen IS their own log (Copy summary lives inside the
  team view, so it goes with it).
- Tests updated to the new rule (the old ones ENCODED the leak):
  `ExtraWorkTab.test.tsx` member test now asserts no Σ row / no other people /
  no Copy summary / no leak in the print block, + a new admin-keeps-everything
  test; `MobileApp.test.tsx` Anas test asserts the Team segment is GONE for a
  member.

**Gates:** apiBot 10/10, ExtraWorkTab 12/12, MobileApp 9/9. Full suite 119
files / 2,238 tests — 2,234 passed, same pre-existing `App.roster.test.tsx`
failures (verified identical on a clean stash of this change) plus the known
flaky autosave integration test. `tsc --noEmit` clean, eslint clean on all
changed files.

**Note for Aboud:** the crash is LIVE — every admin who opens Admin ›
Settings (or lands on it via the remembered sub-tab) gets the crash screen
until this deploys. Members are unaffected. The Khaled fix rides the same
deploy.

---

## ⚠ DEPLOY-TIME GATHER STEP (Aboud 2026-12-03)

Aboud is running a SECOND Claude Code session in parallel ("i will tell u
when to deploy but gather every new update"). Before the next deploy:

1. `git fetch` and check for remote branches beyond `main`. As of
   2026-12-03 there is `origin/claude/eager-carson-wh4tz3` — one commit,
   `company-launch/` planning docs ONLY (11 .md files, no app code, no
   deploy impact as it stands). The other session may push more.
2. Ask Aboud / confirm the other session is DONE, then merge its branch
   into `main` (or confirm it stays unmerged if he says it's separate).
   Do NOT merge while that session is still building.
3. Re-run the full gate on the merged result if ANY app file changed
   (`npx vitest run --no-file-parallelism`, tsc, eslint).
4. Then the standard deploy rule: live-data backup of all 5 stores →
   `npx netlify deploy --build --prod` → re-pull stores → diff.
5. At deploy, confirm the open Scanifly question: tag `@Sara Al Najjar`
   (current) vs `@design-solrite` — one constant, `SCANIFLY_TAG` in
   `svtPost.ts`.

---

## 2026-12-09 — Rotation tab: SVT_SOW_Collab channel duty (PENDING, NOT DEPLOYED)

**Branch `feat/rotation`, 4 commits. Full detail in `_CHECKPOINT_rotation.md`
and the spec in `_PLAN_rotation.md`.**

What Aboud asked for (meeting follow-up): one person on the SVT_SOW_Collab
channel for an hour each weekday, moving one day ahead each week, "similar to
what we had with mardi but better and on the website".

Rotation: **Anas, Aboud, Yarob, Rajab, Refai** — his words, mid-session. Five
people is the never-off size: everyone walks Mon→Tue→Wed→Thu→Fri→Mon with no
week out.

- New top-level **Rotation** tab, 7th in the main strip. Readable by everyone
  signed in (SVT included — the channel connects the two teams), editable by
  admins only.
- The rule is **one weekday LATER per person per week**. Note this is NOT what
  the Mardi `days_assignment.py` did: rotating the worker list forward each
  week moves everyone one day EARLIER, which is what those monthly .txt files
  actually show. Aboud chose later; confirmed with him before building.
- Stored on the **existing board blob** as two new keys — no fifth store, no
  new function, **no new polling traffic**.
- ⚠ **`PutSchema` is `.strict()`** — both keys are declared server-side in the
  same commit. An undeclared key 400s every board save (the 2026-10-17
  37-hour outage). A test asserts a full board survives parse → merge with
  both keys intact.
- `boardSignature` extended, or a teammate's rotation change would not
  re-render until some unrelated edit moved the fingerprint.
- Copy-for-Slack emits the exact `YYYY-MM-DD: Name` format of the Mardi files.
- Mobile: a one-line duty strip above the board, tapping opens a fortnight in
  a sheet. Deliberately **not** a 7th tabbar button — at 390px that leaves
  ~49px per label and bold 14px "Drafts" needs ~48px.
- Duty reminder is derived client-side (toast + desktop pop if already
  granted). It fires when the tool is opened, **not at the hour**.

**Nothing here touches existing data.** Both keys are absent on every board
written before today and every reader tolerates `undefined`, so deploying this
changes no existing row. First admin to open the tab presses "Start the
rotation", which writes the config.

**Gate:** 2925 passed / 2927. The 2 failures are the pre-existing
`App.roster.test.tsx` ones — verified identical with this work stashed.
`tsc --noEmit` clean, eslint clean on all changed files, `npm run build` clean.

**Open at deploy:**
1. Confirm **Refai**'s account exists and which Refai — `seedOrderFrom`
   refuses to guess and will list him as unresolved if no single account
   matches. Same for Anas: the roster has an `Anas Yaghmour` AND an
   `Anas Jaber` in fixtures, so confirm which one is on the rotation.
2. The hour defaults to **10:00–11:00**. Aboud has not said which hour.
3. Team has to be TOLD the tab exists, or it goes the way of the 51 board
   updates nobody wrote.
