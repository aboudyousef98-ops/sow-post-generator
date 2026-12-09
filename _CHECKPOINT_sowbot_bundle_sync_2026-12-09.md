# Checkpoint — SOW BOT bundle sync, 2026-12-09

Untracked file. Commit it or delete it; nothing depends on it.

## What was done

Brought SOW BOT's 2026-12-08/09 overnight work into this clone from
`sow-post-generator-2026-12-09.bundle` (inside `~/Downloads/sow_sync_2026-12-09.zip`),
verified it against `main`, and published it as 13 stacked PRs.

**Nothing was merged. Nothing was deployed. `main` was never written to.**

## Verification results

| Check | Result |
|---|---|
| `git bundle verify` | okay, complete history, 14 refs, sha1 |
| Bundle heads vs. Aboud's table | all 14 match exactly |
| `sowbot/main` | `a798405` ✓ |
| `origin/main` | `a798405` — **main had not moved, no rebase needed** |
| Local commits not on `origin/main` | none |
| Linear chain `bot/1 … bot/8 → ui/9 → 5f4414b → eb4a4ca → ae8fb7e` | strict ancestor chain, verified pairwise |
| Side copies `cd23c12` / `0e3686c` are NOT ancestors of 11b | confirmed |
| Files lost vs. either side copy | none (`git diff --diff-filter=D` empty both directions) |
| Commits unique to side copies | exactly the 3 cherry-picks, re-applied in 11b as `af5f210`, `4a1ac9b`, `fea4feb` |
| `sec/0` contains `origin/feat/server-login` (`8fd7dcf`) | yes — supersedes it |
| `TODO(sec/0-session-auth)` markers | both present: `notifications.mts:34`, `bots.mts:55` |
| `npm run build` on the tip | PASS |

## Gate results per branch

`npm run typecheck` and `npm run lint`: **PASS on all 13 branches.**

| Branch | `npm test` |
|---|---|
| `main` (baseline) | 4 failed / 2452 passed (2456) |
| `sec/0-session-auth` | 4 failed / 2583 passed (2587) |
| `bot/1-row-lock` | 4 failed / 2481 passed (2485) |
| `bot/2-sourceurl` | 4 failed / 2502 passed (2506) |
| `bot/3-idempotency-notes` | 4 failed / 2523 passed (2527) |
| `bot/4-note-upsert` | 4 failed / 2540 passed (2544) |
| `bot/5-status-activity` | 4 failed / 2550 passed (2554) |
| `bot/6-small-fills` | 23 failed / 2541 passed (2564) — see below |
| `bot/7-run-id` | 2 failed / 2574 passed (2576) |
| `bot/8-sfaddress` | 2 failed / 2578 passed (2580) |
| `ui/9-pending-reason` | 4 failed / 2601 passed (2605) |
| `feat/11a-notifications` | 4 failed / 2632 passed (2636) |
| `feat/10-mentions` | 4 failed / 2653 passed (2657) |
| **`feat/11b-web-push` (tip)** | **2 failed / 2711 passed (2713)** |

**No new failures on any branch.** Every failure outside Aboud's documented baseline was
re-run file-by-file in isolation at `--maxWorkers=2` and passed, including all 11 files on
`bot/6-small-fills` (294/294).

## Root cause of the flake (pre-existing, worth fixing separately)

`reportSync` in `src/App.tsx` (~line 285) calls `setSyncStatus` from an async store-sync
callback **after the test environment is torn down**:

```
ReferenceError: window is not defined
 ❯ resolveUpdatePriority react-dom-client.development.js:1498
 ❯ dispatchSetState react-dom-client.development.js:9512
 ❯ src/App.tsx:285
```

Vitest reports it as an unhandled rejection, which poisons whichever React Testing Library
files are mid-run when it fires — so the failing set shuffles between runs and grows under
resource pressure. That is why `bot/6` spiked to 23 and why `main`'s own flakes
(`storage.quota`) differ from `sec/0`'s.

Verified pre-existing: the code is byte-identical on `origin/main` and **no bundle branch
touches it**. `src/App.roster.test.tsx` (2 tests) is the only *hard*, reproducible failure,
and it fails on `main` too.

## PRs opened (merge order = PR number)

| # | Branch | Base |
|---|---|---|
| 1 | `sec/0-session-auth` | `main` |
| 2 | `bot/1-row-lock` | `main` |
| 3 | `bot/2-sourceurl` | `bot/1-row-lock` |
| 4 | `bot/3-idempotency-notes` | `bot/2-sourceurl` |
| 5 | `bot/4-note-upsert` | `bot/3-idempotency-notes` |
| 6 | `bot/5-status-activity` | `bot/4-note-upsert` |
| 7 | `bot/6-small-fills` | `bot/5-status-activity` |
| 8 | `bot/7-run-id` | `bot/6-small-fills` |
| 9 | `bot/8-sfaddress` | `bot/7-run-id` |
| 10 | `ui/9-pending-reason` | `bot/8-sfaddress` |
| 11 | `feat/11a-notifications` | `ui/9-pending-reason` |
| 12 | `feat/10-mentions` | `feat/11a-notifications` |
| 13 | `feat/11b-web-push` | `feat/10-mentions` |

PRs 11–13 are marked **"needs `sec/0` merged first"**.

## Correction to the handoff plan

The plan warned Netlify may build a deploy preview per branch/PR. It will not.
`getSite` on `33229d76-e599-4aab-88b9-f63c9897cb4e` returns **no `repo_url`, no
`repo_branch`, no `allowed_branches`** — the `sow-post-generator` site is **not
git-connected**. Pushing branches here builds nothing. Published deploy is still
`6b18396b`. (Matches CLAUDE.md §0: darona and bayt-budget are connected, sow is not.)

## Still open / not done

- **Nothing merged, nothing deployed** — Aboud's call.
- The `TODO(sec/0-session-auth)` follow-up (session-derived user in
  `notifications.mts` `inboxUserFrom` and the `bots.mts` admin check) is **not written yet**.
  It is owed *after* `sec/0` merges into `main`, as its own commit, diff shown first.
- The post-`sec/0` rebase of the stack onto the new `main` is **not done** — that is where
  SOW BOT's 6 expected conflict files land: `netlify.toml`, `netlify/functions/board.mts`,
  `netlify/functions/lib/bot.test.ts`, `netlify/functions/users.mts`,
  `src/components/UsersTab.tsx`, `src/main.tsx`.
- `SESSION_SECRET` must be set on Netlify before the new login goes live.
- After `sec/0` ships: everyone re-logs in, and the `push-subs:*` blobs must be cleared.
- The old seed admin password is still in git history and must be reset on the live site.
- Real-device push testing (Chrome desktop, iPhone-after-Add-to-Home-Screen) not done.

## Artifacts

Logs, per-branch test output, and the generated PR bodies are in
`C:\Users\Admin\sowbot-test-run\` (`results.txt`, `collected.json`,
`isolate-results.txt`, `pr-bodies/`). Bundle branches are also retained locally under
`refs/remotes/sowbot/*`.
