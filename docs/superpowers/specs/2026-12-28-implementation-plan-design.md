# Implementation Plan (WOLIS timeline) — design

> Approved by Aboud 2026-12-28 (chat). Prototype: `Project submission notes/SOW-Implementation-Plan.html`,
> live demo at sow-post-install-demo-preview.netlify.app. Origin: SOW daily meeting 2026-12-28
> (WOLIS hour estimates, 2-person crew standard, estimate-vs-timesheet comparison).

## What it is

After writing SOW notes in Compose, the author ticks WOLIS items, orders them, sets assumed
hours, and gets a day-by-day clock timeline (08:30 start, configurable 7–10 h workday, tasks
split across days). Export: a printed PDF of project header + SOW notes summary + plan table +
timeline. The estimated total on-site hours is the number later compared against Salesforce
timesheet actuals.

Also in this change (Aboud, same session): **remove Design Process Check and Install Feedback
from Compose** — editors and their lines in newly built post text. Types and board/bot readers
stay, so historical data still displays.

## Decisions (all Aboud's, this session)

- Collapsible card in Compose below the SOW notes (not a tab). Visible to **everyone** at launch.
- **WOLIS catalog is EDITABLE, not hardcoded** (Aboud 2026-12-29): managed from Settings,
  admin-only editing, stored in TEAM SETTINGS so every device shares one catalog.
- Phone: **read-only** plan summary + timeline in the phone draft view; editing is desktop-only
  (Compose's documented phone role). Skeletons on both layouts.
- No suggestions chip row (removed from the prototype; the checklist is the input).
- Reorder with ↑/↓ buttons (house pattern); no drag in v1.
- Hours/difficulty defaults are placeholders pending Issam's WOLIS grading + SDI baselines.
- v1 explicitly out: parallel tasks, crew-size variability, breaks, bot/MCP exposure,
  timesheet comparison.

## Data

`src/types.ts` — new optional top-level key on `PostRecord` (after `installFeedback`, no
migration, `schemaVersion` stays 1):

```ts
export type WolisCategory = 'site' | 'mount' | 'elec' | 'close';
// Plan rows SNAPSHOT the catalog item at add-time: label, category and hours
// are copied in, so editing/deleting a catalog item never changes or breaks
// an existing plan. wolisId is kept only as provenance.
export interface ImplPlanItem {
  id: string; wolisId?: string; label: string; cat: WolisCategory; hours: number;
}
export interface ImplementationPlan {
  items?: ImplPlanItem[];      // ordered; delta lane replaces arrays whole (LWW) — accepted, same as noteCheck.items
  dayStartMin?: number;        // default 510 (08:30)
  workdayHours?: number;       // default 8
}
implementationPlan?: ImplementationPlan;
```

- `hasContent()` (`src/lib/record.ts`): true when `implementationPlan?.items?.length`.
- NOT a PolishKey. NOT in bot/MCP serializers. No server change (`records.mts` is `.loose()`).
- Immutable patches via the standard `update(r => ({...r, implementationPlan: {...}}))`.

## WOLIS catalog — team settings (added 2026-12-29)

- `TeamSettings.wolis?: WolisItem[]` where
  `WolisItem = { id, name, cat: WolisCategory, hours, diff: 'E'|'M'|'H' }`.
- Lives in the ONE team settings copy (`netlify/functions/settings.mts` +
  `lib/teamSettings.ts`), carried by the existing pollsync `settings` key — no new store.
- **Seeded once** with the 17-item starter via the existing `seed` path; after that it is
  data, not code. `defaultSettings()` carries the starter list.
- **Patch merge by id** (upserts + removals computed against `base`, applied to the server's
  CURRENT copy) — the mergeRoster lesson applied to object lists. Client
  `lib/teamSettings.ts` and server `netlify/functions/lib/teamSettings.ts` MUST MIRROR,
  pinned equal by a test (same convention as applyPatch/mergeRoster).
- **Settings tab: "WOLIS catalog" section, admin-only editing** (visible read-only to
  non-admins): grouped by category with the category color dot; add (name, category,
  default hours, difficulty); inline edit incl. moving an item to another category;
  ↑/↓ reorder within a category; delete with confirm. Pattern: Edit labels / rosters.
- Categories stay the FIXED FOUR (map 1:1 to the validated timeline colors); custom
  categories are explicitly deferred (color system + PDF legend would need a redesign).
- Empty catalog → Compose card shows "Add WOLIS items in Settings" empty state.

## Logic — `src/lib/implementationPlan.ts` (pure, unit-tested)

- `STARTER_WOLIS`: the 17-item seed (site/mount/elec/close, default hours, `E|M|H`
  placeholders). Used only to seed team settings; the Compose card always reads the
  catalog from settings.
- `layoutDays(items, dayStartMin, workdayMin)`: the prototype's splitter — sequential tasks,
  a task crossing end-of-day splits and continues next morning; returns per-day segments
  with `contd`/`tobecontd`.
- `planTotals(items, workdayMin)`: total hours, crew-days (2-person), day count, finish minute.
- Formatters `fmtDur`, `fmtClock` (reuse app conventions if present).

## Web UI — `src/components/ImplementationPlanCard.tsx`

- Props `{ record, update }` (DesignQaRow pattern). Mounted in `ComposeTab.tsx` inside the
  `composeMode === 'sow'` block after Tags, before Internal notes.
- Collapsed by default via the `.ahj-banner-toggle` `aria-expanded`/`.chev` pattern; header
  shows a one-line summary when a plan exists ("10 tasks · 19.3 h · 3 days").
- Body: WOLIS checklist (grouped, checkbox + difficulty letter + default hours) → ordered rows
  (grey rank, category dot, name, hours input step 0.25, formatted duration, ↑/↓/×) →
  day-clock timeline (hand-built HTML/CSS bars, hourly gridlines, duration labels,
  per-day header "Day 1 · 8:30 AM to 4:30 PM · 8 h on site") → legend → totals strip
  (total hrs / crew-days / tasks / finish) → settings (day start, workday) → Export PDF button.
- Timeline colors: card-scoped CSS tokens, the dataviz-validated set
  `#1172A1 / #52B0DE / #0E9E74 / #E88A00` (brand teals fail CVD checks; direct labels on
  every bar). App chrome stays on app tokens.
- Tick labels thin to every 2 h on narrow widths (prototype fix).

## PDF export

House print technique (ExtraWorkTab/AhjTab precedent): `flushSync(setPrinting(true))` →
`body.classList.add('plan-printing')` → `window.print()` → cleanup on `afterprint`. Hidden
`.plan-print` block renders: project header (customer, PF, region, install date) + SOW notes
summary (the existing built post text, plain) + plan table (#, item, category, difficulty,
hours, total) + the timeline. `@media print` uses visibility (never display:none on ancestors
— documented 2026-10-07 bug), `break-inside: avoid` per day.

## Phone (read-only)

`src/mobile/MobileDrafts.tsx` detail view: when `implementationPlan?.items?.length`, render a
plan block under the existing post preview — totals line, ordered task list (rank, name,
duration), compact per-day timeline (same lib + shared presentational pieces where practical,
`m-card m-pad` classes). CSS scoped `.m-app …` (never `max-width` media queries — repo rule).
No editing, no print on phone. Skeleton bones added where the drafts screen loads.

## Removal — Design Process Check + Install Feedback

- `ComposeTab.tsx`: unmount `DesignQaRow` and `InstallFeedbackRow` (WireCheckRow and NoteBoxes
  stay; the Feedback card keeps its remaining content).
- `template.ts:36`: stop emitting `designQaLines` (the shared-folder/template reminder lines)
  in new post text. Install Feedback emits nothing into post text (verified 2026-12-28) —
  nothing to remove there.
- `record.ts` `hasContent()`: drop the `designQa`/`installFeedback` clauses only if the
  editors are gone AND old drafts holding only those fields should still be kept — they
  should, so the clauses STAY (a draft with only historical feedback must not be discarded).
- Keep: `types.ts` interfaces, board/bot readers (`boardViews.installFeedbackOf`,
  `UpdatesPanel`, `botBoard.ts` serializers) — historical data still displays.
- Delete/retire the two components + their tests; update ComposeTab tests.

## Testing

- `implementationPlan.test.ts`: catalog integrity; layoutDays (fits-one-day, exact-fit,
  split, multi-split >1 day task, empty, zero-hour guard); totals (crew-days rounding,
  finish time); day-start/workday variations.
- `ComposeTab.implplan.test.tsx` (or card-level test): add from checklist, uncheck removes,
  reorder ↑/↓ bounds, hours edit re-lays timeline, collapse state, print block renders rows.
- Catalog: settings merge by id (add/remove/modify, concurrent edits), client/server
  mirror pinned, admin-only gate, snapshot isolation (catalog edit does not touch an
  existing plan row), empty-catalog state, seed-once behavior.
- Phone: drafts view shows plan block when present, absent otherwise.
- Removal: ComposeTab no longer renders the two sections; template test for no designQa lines.
- Full gate before banking: typecheck, vitest (flaky-suite protocol: failed files rerun in
  isolation), nosecrets, build.

## Env Required

None — no new env vars, no server changes.

## Ship path

Banked on `feat/implementation-plan` → merged to `main` → joins the pending deploy package
(currently the 4-feature SOW BOT bundle at `aa0c462`). Deploys only on Aboud's word with the
backup-first cycle.
