# _CHECKPOINT_rotation.md — SVT_SOW_Collab channel rotation

> Built 2026-12-09 on `feat/rotation`. **NOT DEPLOYED.** Spec: `_PLAN_rotation.md`.
> Package entry: `_CHECKPOINT_pending_package.md`, 2026-12-09 section.

## What was built

| # | Commit | Checkpoint |
|---|---|---|
| 1 | `c15c662` | The duty engine — pure, TDD'd, mutation-checked |
| 2 | `6770640` | Two board keys, both merges, the strict-schema guard |
| 3 | `5c3f8c3` | The tab, the admin editor, copy-for-Slack |
| 4 | (this) | Mobile strip, duty reminder, docs |

## The rule

```
slot      = weekday index of the date            (Mon=0 … Fri=4; weekend = nobody)
weekIndex = whole weeks from the cycle start Monday to this date's Monday
onDuty    = order[ ((slot - weekIndex) % N + N) % N ]
```

Person `p` sits on slot `(p + weekIndex) % N`, so each week adds one to their
slot — **one weekday later** — wrapping Friday to Monday.

**This is not what the Mardi scripts did.** `days_assignment.py` rotated the
worker list forward each week (`workers[1:] + workers[:1]`), which moves
everyone one day *earlier* — visible in the real files, where Aboud & Hisham go
Thu 11-27 → Wed 12-03 → Tue 12-09 → Mon 12-15. Aboud chose later, confirmed
before any code was written.

Roster is **Anas, Aboud, Yarob, Rajab, Refai** (his words). At N=5 nobody is
ever off. At N=7 it would be 5 weeks on, 2 off. The editor states the live
consequence on screen, because it follows from the rule rather than a setting.

## What was tested, and what the tests actually prove

41 engine tests, 13 tab tests, 5 mobile tests, 13 merge tests across both
sides. The parts that matter:

- **The engine was mutation-checked**, because the "roster size" and "start
  date" blocks passed on first write and would otherwise have proved nothing.
  Flipping `(slot - week)` to `(slot + week)` fails 5 tests; dropping the
  `mondayOf(startDate)` normalisation fails exactly the start-date test.
- **The server `updatedAt` guard was mutation-checked.** Its test passed
  *before* the change too — because `.strict()` rejected the whole key — so
  relaxing `Rotation` to `z.object({})` was used to prove it now bites for the
  right reason.
- **The tab's two real risks were mutation-checked**: forcing `isAdmin = true`
  fails both permission tests; dropping the today marker fails the table test.
- A board round-trip test fails if **either** new key is dropped by the schema
  or by either merge implementation.

## Decisions taken without asking

1. **Roster size is data, not a setting.** The editor names the consequence
   rather than hiding it.
2. **An override can never create a weekend duty.** The banner and the table
   model weekdays only, so a Saturday duty would be invisible — worse than
   none. Weekend is checked before overrides.
3. **Two board keys, not one.** Merge contracts differ; folded together, two
   people's one-off swaps resolve by whole-object LWW and one disappears.
4. **No mobile tabbar button.** At 390px a 7th `flex: 1` slot leaves ~49px per
   label; bold 14px "Drafts" needs ~48px. A one-line strip above the board
   plus a sheet instead.
5. **The reminder is client-derived, not an inbox type.** A new `NotifyType`
   would thread through notify prefs, `itemText`, the settings screen and the
   server mirror for one daily reminder.

## Known limits

- **The reminder fires when the tool is OPENED, not at the hour.** A true
  morning push needs a daily scheduled function. Deferred deliberately:
  `push-flush` is already on `*/5` (~8.6k invocations/month once deployed).
  A daily cron is ~30/month if Aboud wants it — a small, separate add.
- No holiday calendar. A holiday is a one-off override with "nobody on duty",
  set by hand.
- The editor reorders with ↑/↓ buttons, not drag. dnd-kit needs real
  PointerEvents and Aboud prefers manual controls.

## Gate

```
npx vitest run     2925 passed | 2 failed (2927)
npm run typecheck  clean
npx eslint         clean on all changed files
npm run build      clean
```

The 2 failures are the pre-existing `App.roster.test.tsx` pair — **verified
identical with this work stashed**, and that file cannot be reached by a
new-file-only commit. Consistent with the known `App.tsx:285` post-teardown
`setSyncStatus` leak.

## Deploy notes

**No data migration.** Both keys are absent on every existing board and every
reader tolerates `undefined`, so this deploy changes no existing row. The
first admin to open the tab presses "Start the rotation" to write the config.

Still open:
1. **Which Refai, and does he have an account?** `seedOrderFrom` refuses to
   guess and will list him as unresolved if no single account matches.
2. **Which Anas?** Fixtures carry both `Anas Yaghmour` and `Anas Jaber`.
3. **Which hour?** Defaults to 10:00–11:00; Aboud has not said.
4. **Tell the team the tab exists** — 0 of 51 board updates were ever written
   voluntarily.
