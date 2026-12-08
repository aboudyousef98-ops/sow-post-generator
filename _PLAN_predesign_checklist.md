# PLAN — Pre-Design Checklist inside the tool (PHASE 2 — PLAN ONLY, nothing built)
> Author: Claude | Date: 2026-12-07 | Status: AWAITING Daniel Beier's review of the checklist content, then Aboud's go
> Builds on: `_STUDY_predesign_svt.md` (2026-11-15 — 402 live records mined) and the SVT onboarding build (`feat/svt-predesign`, Phase 1)

## Goal
SVT fills a structured pre-design checklist on a paired Pre-Design project → the tool
generates the pre-design note (the Omar-model shape: equipment/battery placement →
conduit routing options → HO-approval concerns → cost/schedule impact incl. two-day
flag → clearances → verdict) → the designer (project owner) verifies and finalizes.

## Shape (follows the existing 6-step checkbox recipe, trench precedent)
1. **Input**: checklist card on the SVT form (`SvtCard.tsx` area) — work checkboxes
   from the study's mined shortlist (attic run, external run, interior/garage run,
   trench, drill through wall, gutter box/wireway, long wire run, equipment
   relocation, tree trimming, existing-system tie-in) + **Two-day job?** +
   "Points to confirm with HO" free text. All optional (house rule: no Required).
2. **Derived sentences**: each checkbox maps to one approved sentence constant
   (like TRENCH_LINE) so wording is identical across future posts; one source feeds
   the SVT output and, where overlapping, Slack/SF line builders.
3. **Output**: the generated pre-design note lands in the existing SVT output tab;
   SVT copies it / the designer reviews it in Compose.
4. **Designer verification**: a "Verified by designer" advisory row (not a gate) on
   the pre-design card — records displayName + date; visible on the board row.
5. **Audit**: all of it rides the existing activity machinery (who + when).

## Decisions needed before building
- Daniel Beier reviews/edits the checklist items and the note template wording.
- Which checkbox lines also feed the main Slack/SF outputs vs SVT-only.
- Whether sub-status flips automatically when the checklist completes (recommend: manual).

## Explicitly out of scope
- No notifications/Slack/emails. No required fields. No bot write-path for
  `installFeedback`-style human-only fields. No schema version bump.
