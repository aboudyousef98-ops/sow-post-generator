# Implementation Plan (WOLIS timeline) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** WOLIS-based job planning in Compose: editable team catalog → per-project ordered plan → day-clock timeline → printed SOW package PDF, read-only on phone, plus removal of Design Process Check and Install Feedback.

**Architecture:** Pure logic in `src/lib/implementationPlan.ts`; plan data as a new optional `PostRecord.implementationPlan`; catalog in team settings (patched/merged like rosters, mirrored client/server); one new Compose card; print via the house `window.print()` body-class technique; phone read-only block in MobileDrafts.

**Tech Stack:** React 18 + Vite + TS, vitest + @testing-library, zod (server), hand-built HTML/CSS charts (house rule), no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-28-implementation-plan-design.md`

## Global Constraints

- Phone CSS scoped by `.m-app …` / `html[data-layout='phone']`, never `@media (max-width: 480px)` (repo CLAUDE.md).
- Print CSS toggles `visibility`, never `display:none` on ancestors (2026-10-07 bug note in theme.css).
- No `missingRequired()` additions — advisory only (house rule).
- `implementationPlan.items[].label` is NOT a PolishKey; no bot/MCP exposure.
- Timeline series colors exactly `#1172A1 #52B0DE #0E9E74 #E88A00` (dataviz-validated); UI chrome on app tokens.
- Client/server teamSettings merge code MUST MIRROR; pin with tests on both sides.
- Immutable record patches via `update(r => ({...r, implementationPlan: {...}}))`.
- Every new screen/section state pairs with a skeleton where it can wait on data.
- Commit per task; feature branch `feat/implementation-plan`; never deploy.

---

### Task 1: Types + pure plan logic

**Files:**
- Modify: `src/types.ts` (~line 577, after `installFeedback?`) — add `WolisCategory`, `WolisItem`, `ImplPlanItem`, `ImplementationPlan`, `implementationPlan?` key; add `wolis?: WolisItem[]` to `interface Settings` (~line 852).
- Modify: `src/lib/record.ts` `hasContent()` (~line 119) — add `|| !!r.implementationPlan?.items?.length`.
- Create: `src/lib/implementationPlan.ts`
- Test: `src/lib/implementationPlan.test.ts`, extend `src/lib/record.test.ts` hasContent cases.

**Interfaces (produced):**
```ts
export type WolisCategory = 'site' | 'mount' | 'elec' | 'close';
export interface WolisItem { id: string; name: string; cat: WolisCategory; hours: number; diff: 'E' | 'M' | 'H'; }
export interface ImplPlanItem { id: string; wolisId?: string; label: string; cat: WolisCategory; hours: number; }
export interface ImplementationPlan { items?: ImplPlanItem[]; dayStartMin?: number; workdayHours?: number; }
// implementationPlan.ts:
export const WOLIS_CATEGORIES: Record<WolisCategory, string>; // display names
export const STARTER_WOLIS: WolisItem[]; // 17 items, stable ids
export const DEFAULT_DAY_START_MIN = 510;
export const DEFAULT_WORKDAY_HOURS = 8;
export interface DaySegment { item: ImplPlanItem; startMin: number; lenMin: number; contd: boolean; tobecontd: boolean; }
export function layoutDays(items: ImplPlanItem[], workdayMin: number): DaySegment[][];
export function planTotals(items: ImplPlanItem[], workdayMin: number): { totalMin: number; crewDays: number; days: number; finishMin: number } | null; // null when empty; finishMin is minutes into the LAST day (add dayStart for clock)
export function fmtDur(hours: number): string;      // '45 min' | '2 h' | '2 h 30 m'
export function fmtClockAmPm(min: number): string;  // 510 -> '8:30 AM'
```

- [ ] **Step 1: failing tests** — `implementationPlan.test.ts` covering: STARTER_WOLIS has 17 items, unique ids, all 4 categories present, every hours > 0; layoutDays: empty → `[]`; single 2 h task on 480 min day → one day, one segment start 0 len 120; exact fill (two 4 h tasks) → one day ends at 480, no split; split (3 h task starting at 420/480) → day1 seg len 60 `tobecontd`, day2 seg len 120 `contd`; task longer than a workday (10 h on 8 h day) → three segments across two days? (480 + 120; two segments) assert exact; planTotals on the 11-task Venable-style plan (sum 23.25 h ⇒ totalMin 1395, crewDays 2.9, days 3, finishMin 435); fmtDur(0.75)='45 min', fmtDur(2)='2 h', fmtDur(2.5)='2 h 30 m'; fmtClockAmPm(510)='8:30 AM', (765)='12:45 PM'.
- [ ] **Step 2: run, expect FAIL** — `npx vitest run src/lib/implementationPlan.test.ts`
- [ ] **Step 3: implement** — port the proven splitter from the prototype (`Project submission notes/SOW-Implementation-Plan.html` layoutDays): cursor loop, `span = min(remain, wd - cursor)`, day++ on full. crewDays = round1(totalMin/workdayMin); finishMin = last segment start+len.
- [ ] **Step 4: run, expect PASS** (plus record.test hasContent: plan-only draft kept).
- [ ] **Step 5: commit** `feat(plan): types + implementationPlan lib (layout, totals, starter catalog)`

### Task 2: Catalog in team settings, mirrored merge

**Files:**
- Modify: `src/lib/teamSettings.ts` — `TeamSettings` gains `wolis`; `normaliseTeam` (validate items, fallback `defaultSettings().wolis`); `SettingsPatch` gains `wolis?: WolisItem[]` + `base.wolis`; `diffSettings`, `applyPatch` (use `mergeWolis`), `mergePatch`, `fullPatch`.
- Modify: `src/lib/storage.ts` `defaultSettings()` — `wolis: STARTER_WOLIS` (import from implementationPlan.ts).
- Modify: `netlify/functions/lib/teamSettings.ts` — zod `WolisItemSchema`, extend `TeamSettingsSchema` + `SettingsPatchSchema`, mirror `mergeWolis` in `applyPatch`.
- Test: `src/lib/teamSettings.test.ts` (+ mirror pin), `netlify/functions/lib/teamSettings.test.ts` if present else colocated test.

**Interfaces (produced):**
```ts
export function mergeWolis(current: WolisItem[], base: WolisItem[] | undefined, next: WolisItem[]): WolisItem[];
// no base or current===base → next verbatim (order included).
// else: removals = base ids missing from next → drop from current;
//       for each next item: id in base? → replace in place if changed; new id → append;
//       order of untouched current items preserved.
```

- [ ] **Step 1: failing tests** — mergeWolis: replace-when-clean; concurrent add+add keeps both; A removes item X while B edits item Y → X gone, Y's edit kept; modify-in-place keeps position; diffSettings emits `wolis` + `base.wolis` only when changed; applyPatch routes through mergeWolis; normaliseTeam falls back to starter on garbage; MIRROR PIN: import both mergeWolis implementations, run the same 6 scenarios through each, assert identical output.
- [ ] **Step 2: run, expect FAIL**
- [ ] **Step 3: implement** both sides (identical bodies, comment `MUST MIRROR` both ends). Zod: `z.object({ id: z.string().min(1).max(60), name: z.string().min(1).max(120), cat: z.enum(['site','mount','elec','close']), hours: z.number().positive().max(100), diff: z.enum(['E','M','H']) }).strict()`, list `.max(200)`.
- [ ] **Step 4: run, expect PASS** (plus existing teamSettings tests untouched-green).
- [ ] **Step 5: commit** `feat(plan): WOLIS catalog in team settings — id-based merge, mirrored client/server`

### Task 3: Settings tab — WOLIS catalog manager (admin-only editing)

**Files:**
- Modify: `src/components/SettingsTab.tsx` — new `<section id="sv2-wolis" className="sv2-card">` between Default phrases (~line 394) and Bot API (~line 396); add to the sticky section nav.
- Modify: `src/theme.css` — `.sv2-wolis-*` styles on app tokens.
- Test: `src/components/SettingsTab.test.tsx` (extend).

**Behavior:** groups by the four categories (header = color dot + name); each row: name (inline text input), hours (number, 0.25 step), difficulty select E/M/H, category select (moves the item), ↑/↓ within category, Delete (confirm via the tab's existing confirm pattern); "Add item" row per category. All edits go through the same `setSettings` path the rosters use (team-sync picks them up). Non-admin: render rows read-only (no inputs), note "Admins manage the catalog". Determine admin the same way the surrounding sections gate (follow the Bot API section's gating).
- [ ] Steps: failing test (admin sees inputs + add; edit hours updates settings; move category regroups; non-admin read-only) → FAIL → implement → PASS → commit `feat(plan): Settings WOLIS catalog manager`.

### Task 4: Compose card — ImplementationPlanCard (web)

**Files:**
- Create: `src/components/ImplementationPlanCard.tsx`
- Modify: `src/components/ComposeTab.tsx` — mount inside `composeMode === 'sow'` after Tags (~line 1119): `<ImplementationPlanCard record={record} settings={settings} update={update} />`; clear per-record collapse scratch in the `[record.id]` reset effect (~line 132).
- Modify: `src/theme.css` — `.implplan-*` styles; timeline colors as card-scoped custom props.
- Test: `src/components/ComposeTab.implplan.test.tsx`

**Interfaces:** Props `{ record: PostRecord; settings: Settings; update: (u: (r: PostRecord) => PostRecord) => void }`. Internal patch helper `setPlan(patch: Partial<ImplementationPlan>)` via spread. Catalog = `settings.wolis ?? []`; empty → dashed empty-state "Add WOLIS items in Settings → WOLIS catalog." Checklist tick → push `{ id: crypto.randomUUID(), wolisId, label: item.name, cat: item.cat, hours: item.hours }` (snapshot). Collapsible header (ahj-banner-toggle pattern, collapsed default) with live summary `10 tasks · 19.3 h · 3 days` from `planTotals`. Ordered rows: rank `n.`, cat dot, label, hours input (min 0.25 step 0.25), `fmtDur`, ↑/↓/× buttons with aria-labels. Timeline per `layoutDays`: day header (`Day n · 8:30 AM to … · x h on site`), hourly gridlines, odd ticks hidden under 900px canvas width (class `t-odd`), bar + duration label (flip left >82%, drop ', continues' suffix when flipped). Totals strip (divided, tabular-nums, total leads). Settings row: day-start `<input type="time">` + workday 7–10 select → `setPlan`. Export PDF button → Task 5's `printPlanPdf()`.
- [ ] Steps: failing tests (tick adds snapshot row; untick-by-× removes; reorder bounds; hours edit updates record + re-lays timeline day count; collapse toggles aria-expanded; empty catalog state; summary math) → FAIL → implement → PASS → commit `feat(plan): Implementation Plan card in Compose`.

### Task 5: PDF export (print)

**Files:**
- Modify: `src/components/ImplementationPlanCard.tsx` — `printPlanPdf()`: `flushSync(() => setPrinting(true))`; `document.body.classList.add('plan-printing')`; `window.print()`; cleanup on `afterprint` (copy ExtraWorkTab.tsx:259 shape). Hidden `<div className="plan-print">` rendered only while printing.
- Modify: `src/theme.css` — `.plan-print` hidden on screen; `@media print` + `body.plan-printing` visibility technique (copy the `.ew-print` block shape at theme.css:4462), `break-inside: avoid` per day, `.plan-print-tlpage { break-before: page }`.
- Test: extend `ComposeTab.implplan.test.tsx` — print block contains notes lines, plan table rows and totals.

**Print content (the approved Venable-mock-v4 structure):** header block (customer, record title bits, region, install date, jurisdiction/utility/lender when present) + the generated note sections — reuse `buildPostText(record, settings, ahjs?)`'s sections by rendering the record's existing note lines (Installation Notes + Battery Installation Analysis + run fields as labeled blocks with the special-cases callout) — implement as a small pure helper `planPrintModel(record)` in `src/lib/implementationPlan.ts` returning `{ facts: string[]; runs: {label: string; text: string}[]; special?: string }` built from `installNotes` (mirror template.ts wording where it exists). Then plan table (#, label, category name, hours, total) and the timeline days. Fonts/colors: app tokens + the 4 series colors; Figtree is the app face (the deck face is not bundled — note in checkpoint).
- [ ] Steps: failing test for `planPrintModel` (Venable-shaped record fixture → expected facts/runs/special) + print-block render → FAIL → implement → PASS → commit `feat(plan): SOW package PDF export (print route)`.

### Task 6: Phone read-only plan block

**Files:**
- Modify: `src/mobile/MobileDrafts.tsx` — in the draft detail view (below the `pre.m-preview` at ~line 281): when `implementationPlan?.items?.length`, an `m-card m-pad` block: totals line (`19.3 h · 2.4 crew-days · 3 days`), ordered list (rank, label, fmtDur), compact day timeline (same `layoutDays`; name column 96px; 2-hourly ticks).
- Modify: `src/theme.css` — `.m-implplan-*` scoped under `.m-app`.
- Test: `src/mobile/MobileDrafts.test.tsx` (extend or create) — block present with plan, absent without.
- [ ] Steps: failing test → FAIL → implement → PASS → commit `feat(plan): read-only plan + timeline on the phone draft view`.

### Task 7: Remove Design Process Check + Install Feedback from Compose

**Files:**
- Modify: `src/components/ComposeTab.tsx` — remove `DesignQaRow` import + mount (line 30, 1020) and `InstallFeedbackRow` import + mount (~1023).
- Modify: `src/lib/template.ts:36` — drop `...designQaLines(record)` from the prefix (keep `wireFeedbackLine`); remove the import (line 11).
- Delete: `src/components/DesignQaRow.tsx`, `src/components/InstallFeedbackRow.tsx`, `src/components/InstallFeedbackRow.test.tsx`, `src/lib/designQa.ts`, `src/lib/designQa.test.ts` — AFTER grepping each for remaining importers; `boardViews.installFeedbackOf`, `UpdatesPanel`, `botBoard.ts` keep reading `record.installFeedback` (types stay).
- Keep: `types.ts` `DesignQa`/`InstallFeedback` interfaces + `record.ts` hasContent clauses (old drafts must survive).
- Test: update `ComposeTab.*.test.tsx` and `template.test.ts` — assert the sections are gone and new post text has no reminder lines; remove tests of deleted components.
- [ ] Steps: failing template test (designQa record → no reminder line in buildPostText) → FAIL → implement removals → PASS (full `ComposeTab` + `template` + `boardViews` + `UpdatesPanel` test files green) → commit `feat(compose): remove Design Process Check and Install Feedback editors (Aboud 2026-12-29)`.

### Task 8: Skeleton + gate + checkpoint

- [ ] Compose card: while team settings are still loading on a cold start (follow how SettingsTab/App exposes that status via `TeamSettingsSyncContext`), render `SkeletonStatus` bones in the checklist area instead of an empty catalog message.
- [ ] `npm run typecheck` clean.
- [ ] `npx vitest run` — full suite; on failures apply the flaky protocol (rerun failed files in isolation before judging).
- [ ] `npm run check:nosecrets` + `npm run build` clean.
- [ ] Write `_CHECKPOINT_implementation_plan.md` (built/tested/pending/decisions), commit, report. NO deploy, NO push until Aboud's word.

## Self-review
- Spec coverage: data model (T1), catalog+merge+Settings (T2/T3), card (T4), PDF (T5), phone (T6), removals (T7), skeleton+gate (T8). Suggestions-row: intentionally absent (spec). Admin-only catalog: T3. Snapshot rule: T4 step. ✓
- Types consistent across tasks (WolisItem/ImplPlanItem used as declared in T1). ✓
- No placeholders: concrete anchors and behaviors throughout; code-level detail lives in T1/T2 where correctness risk is highest. ✓
