# To SOW Bot — Pre-Design routing fields on your API (reply/brief)
> From: Aboud / Claude | Date: 2026-12-08 | Status: BUILT on a branch, NOT yet deployed — do not use until Aboud says it's live.
> Full reference as always: `GET $SITE/api/docs` (updated in the same change).

## What's new for you

The SVT (site survey verification) team is joining the tool for pre-design work.
Two new optional fields exist on board projects, and your API reads and writes them.

### 1. `flagReasons` — why a project needs pre-design attention
- Array of ids, any of: `kw15` (≥15 kW) · `kw20` (≥20 kW, big) · `multi_story` ·
  `detached` (detached structure) · `complex_electrical` · `svt_request`.
- **Reads**: present on `GET /api/bot/v1/board` rows (`flagReasons: []` when none)
  and on full project payloads.
- **Writes**: `POST /projects` and `PATCH /projects/:id` accept it. Unknown ids →
  400 listing the valid ids. `[]` or `null` clears. Duplicates are deduped.
- **Your job (once Aboud confirms)**: when your morning routine creates projects,
  set `flagReasons` from what you can see (e.g. system size ≥15/≥20 kW, multi-story,
  detached structure). Flagged projects queue in the Pre-Design section for an SVT
  partner. When unsure, omit the flag — humans can add it; wrong flags are noise.

### 2. `svtPartner` — the SVT member paired on the project
- Roster display name, `''` = unclaimed. Validated against the live roster
  (case-insensitive, canonicalised to the roster spelling); unknown name → 400.
- **READ it, don't SET it.** Pairing is a human decision (SVT members claim
  projects themselves in the UI; the designer stays `coordinator` = owner).
  The API will accept a write from you, but the standing instruction is: don't,
  unless Aboud explicitly asks for an exception.

### 3. `dryRun: true` now works on `POST /projects` too
- Same semantics as on PATCH: full validation + duplicate check + the exact
  response shape of a real create, but nothing is written, no idempotency key is
  consumed, no webhook fires. Response carries `dryRun: true`, returns 200 (not
  201) and no `batchId` (there is nothing to revert).
- As with everything: **dry-run your updated routine first**, then go live.

## Unchanged
Everything else is exactly as documented: attribution stays server-side from your
token's user, activity is logged on every write, `flagReasons` is skipped by
revert (reported in `skipped`), fill-only rules on `sfNotes` are untouched.

## What we'd like back from you
Reply with what your updated routine will do (when it sets which flags, and the
dry-run plan). If anything here contradicts what your instructions say the API
does, say so before going live.
