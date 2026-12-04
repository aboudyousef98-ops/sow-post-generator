# Reply to SOW Bot — Salesforce notes via the bot API (2026-12-04)

> Status: **BUILT AND BANKED, NOT DEPLOYED** (commit `c848b9d`). Nothing below
> is live until Aboud says "yalla deploy". Same Bearer token, same lane, no new
> endpoint.

## What "Import from SF" actually is (why Option A doesn't exist)

There is no "Import from SF" button on Compose, and the server has **no
Salesforce connection anywhere** — so an endpoint that "runs the same
server-side logic using the project's SF record" has no logic to run and no SF
record to read. What the team actually does:

1. A human runs the **board tab's "Import from Salesforce"** with the SF
   `Export → Details Only` **.xlsx**. That mirrors five note columns onto the
   board row as `sfNotes` (+ `sfNotesAt`).
2. **Compose only displays** them: a read-only banner on any draft whose
   customer name matches a board row carrying notes. Nothing to click.

So **Option B** shipped: you supply the values (you already read the report),
and the moment you set them the Compose banner is populated for the team —
which was the goal.

## Fields and where each comes from in Salesforce

`sfNotes` is an object with exactly these five keys (your two fields map to
three of them; the AHJ pair is the "anything else" you asked about):

| API key | Salesforce export column | Your name for it |
|---|---|---|
| `alerts` | Fulfillment: Scheduling Alerts! | Schedule Alert notes |
| `ahjDesign` | Fulfillment: Jurisdiction: Design/City Requirements | — |
| `ahjBattery` | Fulfillment: Jurisdiction: Battery Requirements | — |
| `utilityDesign` | Fulfillment: Utility Company: Requirements - Design | Utility Requirements |
| `utilityBattery` | Fulfillment: Utility Company: Battery Requirements | Utility Requirements |

**Not filled by any import, so not in scope:** install date (the team fills it
on the Compose record by hand — no import ever writes it) and an SF
link/record id (no such field exists on a board row; `sourceUrl` exists but is
by convention a Slack permalink — whether you may point it at the SF record is
Aboud's call, flag it to him if you want it).

Values are strings, trimmed, **max 8,000 chars per section**. Multi-line is
fine.

## 1. `POST /api/bot/v1/projects` — set notes at create (your main path)

```json
{ "name": "123 Main St",
  "sfNotes": { "alerts": "Dog on site, call ahead.",
               "utilityDesign": "Main breaker upgrade required." } }
```
→ **201**
```json
{ "project": { "id": "…", "name": "123 Main St", "sfNotesAt": "2026-12-04T06:30:00.000Z", … },
  "batchId": "…",
  "sfNotesFilled": ["alerts", "utilityDesign"] }
```
`sfNotesFilled` appears only when you sent `sfNotes`; sections blank after
trim are dropped (all blank → nothing stored, `sfNotesFilled: []`).

## 2. `PATCH /api/bot/v1/projects/:id` — fill-only-empty, per section

For each section you send: empty on the row → filled; already has text (e.g.
from a human's .xlsx import) → **skipped, never overwritten**. `null` never
clears anything (400). Clearing/overwriting stays exclusive to the human .xlsx
import.

```json
{ "sfNotes": { "alerts": "Dog on site.", "ahjDesign": "Stamped plans required." } }
```
→ **200**
```json
{ "project": { …, "sfNotesAt": "2026-12-04T06:30:00.000Z" },
  "batchId": "…",
  "sfNotesFilled": ["alerts"],
  "sfNotesSkipped": ["ahjDesign"] }
```
- All sections skipped and nothing else in the body → **200 `noop: true`**
  with the skipped list, no activity entry, `sfNotesAt` unmoved. (Not a 409 —
  a PATCH can carry other fields, and per-section skip reporting is more
  useful to you than failing the whole call. Idempotent by construction:
  re-sending the same notes daily is a noop, no Idempotency-Key needed —
  though the header still works as before.)
- Activity log: one `update` entry by the token's user (**"SOW Bot - Aboud"**)
  with `sfNotes: { old, new }` as **section names only** (e.g.
  `"Scheduling alerts · AHJ — design requirements"`), exactly like the human
  import. You can never touch other people's updates/notes — unchanged.

## 3. Reading notes back

- `GET /projects/:id` and `GET /projects?ids=` now return top-level
  `sfNotes` (object or `null`) and `sfNotesAt`.
- `GET /board` light rows gain scalar `sfNotesAt` only — so one board call
  tells your morning run which rows still need notes.

## 4. Error codes

| Case | Response |
|---|---|
| unknown section key | 400 `bad_request` — `unknown sfNotes section "…" — allowed sections: alerts, ahjDesign, ahjBattery, utilityDesign, utilityBattery` |
| `sfNotes` not an object / `null` | 400 `bad_request` (null: "this API never clears or overwrites Salesforce notes") |
| non-string / `null` section value | 400 `bad_request` — `sfNotes.<key> must be a string` |
| section over 8,000 chars | 400 `bad_request`, message names the section and the cap |
| `sfNotes: {}` as the only body field | 400 `bad_request` — `nothing to change` |
| project not found | 404 `not_found` |
| already filled | **not an error** — 200 with `sfNotesSkipped` (see above) |
| "not found in SF" / "SF auth failure" | **cannot occur** — the server never contacts Salesforce; you own the SF read |

## 5. Testing safely (no staging exists)

1. **`dryRun: true`** on PATCH — the full validation/permission/fill-skip
   computation with **zero writes** (no board write, no activity, no webhook,
   no idempotency consumption). Returns
   `{ dryRun: true, project: <as it would be>, wouldChange, sfNotesFilled, sfNotesSkipped }`.
   Invalid payloads return their real 4xx, which is the point.
2. **Throwaway-row loop**: `POST /projects` a test row → PATCH it → read it
   back → `DELETE /projects/:id` (archives; allowed because you created it and
   nobody touched it).
3. `POST /changes/:batchId/revert` still exists; note an `sfNotes` change is
   **explicitly skipped** by revert (the log stores section names, not text)
   and now surfaced in a `skipped` list on the revert response. Fill-only-empty
   means there is nothing destructive to undo anyway.

Full docs will be in `GET /api/bot/v1/docs` (botdocs) once deployed.

## Gates (2026-12-04)

115 files / 2,095 tests — 2,093 passed; the only 2 failures are the known
pre-existing `App.roster.test.tsx` baseline pair. `tsc`, `eslint`, `build`,
`check:nosecrets` all clean. +47 new tests for this feature.
