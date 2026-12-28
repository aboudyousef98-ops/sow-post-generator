# Checkpoint — Implementation Plan (WOLIS timeline) · DEPLOYED 2026-12-29

> **Live** — production deploy `6b32e33d99b6eaea7c3caaef`, 2026-12-29 00:32 local
> (22:32Z 12-28). Shipped together with the 4 SOW BOT bundle features
> (mine-includes-reviewer, bot reviewer/address, flood-ae 🌊, MCP server) —
> prod was on detail-cad `0113074` before this.
> Backups: `_versions/v71-…predeploy` / `v72-…postdeploy` — **all 31 stores
> byte-identical** pre vs post. Site 200, new bundle `index-BaIaviJe.js`
> serving, `/api/docs` 200. main = `711592e`, pushed.

> Branch `feat/implementation-plan` (8 commits on top of `aa0c462`).
> Spec: `docs/superpowers/specs/2026-12-28-implementation-plan-design.md`
> Plan: `docs/superpowers/plans/2026-12-29-implementation-plan.md`
> Prototype + approved PDF target: `Project submission notes/` (SOW-Implementation-Plan.html,
> SOW-Package-Venable-mock.pdf v4, live demo on sow-post-install-demo-preview).

## What was built

- **`src/lib/implementationPlan.ts`** — pure logic: `STARTER_WOLIS` (17-item seed),
  `layoutDays` (sequential, splits across workdays), `planTotals` (hours, 2-person
  crew-days, finish), formatters. 31 unit tests.
- **Record field** `PostRecord.implementationPlan` (optional, no migration, schemaVersion 1).
  Plan rows SNAPSHOT label/cat/hours; `wolisId` is provenance only. `hasContent()` protects
  plan-only drafts. NOT a PolishKey, NOT exposed to bot/MCP.
- **WOLIS catalog in TEAM SETTINGS** (`settings.wolis`) — not hardcoded. Seeded once from
  `STARTER_WOLIS` via `defaultSettings()`; merged by item id (`mergeWolis`: an item is
  replaced only when THIS edit changed it vs its base; removals win; absent server copy
  takes the first edit verbatim). Client `src/lib/teamSettings.ts` and server
  `netlify/functions/lib/teamSettings.ts` MIRROR, pinned by `teamSettingsWolis.test.ts`.
- **Settings → WOLIS catalog** section (admin area): add / rename / re-hour / regrade /
  move category / ↑↓ reorder / remove with Undo. Categories fixed at the four (map 1:1 to
  the validated timeline colors).
- **Compose → Implementation Plan card** (SOW mode, after Tags, collapsed by default with a
  live summary): checklist from the team catalog → snapshot task rows (hours editable,
  ↑↓/×) → day-clock timeline (hand-built HTML/CSS, series colors `#1172A1/#52B0DE/#0E9E74/#E88A00`,
  2-hourly ticks under 900px and on the phone shell) → totals strip → day-start/workday
  settings → **Export PDF**.
- **SOW package PDF** — house print technique (`plan-printing` body class, visibility CSS).
  Content = the record's OWN generated sections via `installNoteLines` /
  `batteryAnalysisLines` / `conduitRunLines` (the exact builders the Slack post uses — the
  PDF can never drift from the post), then plan table + timeline, per the approved
  Venable mock v4.
- **Phone** — read-only plan block in the draft view (totals, ordered list, per-day strips);
  editing stays on desktop Compose (the documented phone role). CSS scoped `.m-app`.
- **Removed from Compose** (Aboud 2026-12-29): Design Process Check + Install Feedback
  editors and the designQa reminder lines in new post text. Deleted: DesignQaRow,
  InstallFeedbackRow (+tests), lib/designQa (+tests). KEPT: the record types, board/bot
  read paths, and the `hasContent` clauses (old drafts holding only that data survive).

## Decisions / notes

- No skeleton for the card: Compose renders synchronously from the local copy (settings
  always have an instant local value); no Compose card has a loading state. Matches house
  skeleton rule's intent (skeletons where a screen can wait on data).
- PDF typeface is the app's Figtree (the deck faces aren't bundled in the app); layout,
  colors and structure follow the approved mock.
- Card toggle carries a distinct accessible name ("Expand the implementation plan") after
  colliding with the AHJ banner's "Show" in `App.integration.test.tsx` — the one real
  failure the gate caught.

## Gate (2026-12-29)

| Check | Result |
|---|---|
| typecheck | clean |
| check:nosecrets | clean (fresh dist) |
| production build | clean (10s; pre-existing chunk-size warnings) |
| full vitest | run1 4728/4733, run2 4729/4733 — shifting App.* timing set = documented contention flake; all flagged files pass in isolation (42/42, 38/38 after the toggle fix) |
| new tests | 31 lib + 13 merge/mirror + 6 settings + 7 card + 2 phone + removal/template cases |

## Pending

- Visual pass on the unique deploy URL (print the PDF from a real draft; check the card at
  390px) — per the house "test on the deploy URL, never prod drafts in Compose" rule.
- Issam's graded WOLIS list → admin updates hours/difficulty in Settings (no deploy needed).
- v2 candidates (deferred by spec): parallel tasks, crew-size variability, breaks, bot/MCP
  exposure, timesheet comparison, custom categories, drag reorder.
