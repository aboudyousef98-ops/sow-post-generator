# Checkpoint — mention webhook (SOW Bot) · DEPLOYED 2026-12-14

> Handoff: SOW BOT bundle `C:\Users\Admin\Downloads\mention-webhook.bundle` (Dec 14 15:09).
> Commit `5588853` "mentions: webhook SOW Bot on a new human @sowbot mention".
> **Live** — production deploy `6b1fe36b307b908bcc13996a`, 2026-12-14.

## What was built (by SOW BOT, not in this session)

`board.mts`, after a **successful** board write, POSTs to `SOW_BOT_WEBHOOK_URL`
with `Authorization: SOW_BOT_WEBHOOK_AUTH` — the same endpoint and header the
*Run SOW Bot* button already uses. So SOW Bot no longer has to poll
`GET /mentions` to notice it was asked.

```json
{ "source": "mention",
  "mentions": [ { "updateId": "u_9", "projectId": "p_123", "projectName": "123 Main St",
                  "by": "Omar Rajab", "at": "2026-12-09T10:00:00.000Z" } ],
  "requestedBy": "Omar Rajab" }
```

Files: `netlify/functions/lib/mentionWebhook.ts` (new, 133 lines),
`mentionWebhook.test.ts` (new, 15 tests), `board.mts`, `botdocs.mts`,
`mentions.ts`. 395 insertions.

### The contract (why this is safe on the save path)
- **Only newly asked `@sowbot` / `@bot` requests, by humans.** Bot-written
  comments, other bots' handles, edits that keep the mention, and withdrawals
  never fire (`isBotAuthor` + `requestChanges().asked`).
- **At most one call per `updateId`, ever.** Ids are recorded in the capped
  (200) CAS blob `mention-webhook-sent` **before** sending. If that record
  cannot be written, **nothing is sent** (fail-safe, not fail-open).
- **Never throws, never fails the save.** 4 s `AbortController` timeout, no
  retries, everything wrapped.
- **No comment text in the body** — ids only; the text is read from
  `GET /mentions`, which stays the source of truth.
- **Logs status and counts only** — never the URL or the auth value.
- Not `lib/webhook.ts` — that is the separate botconfig-driven event webhook.

## Gate (run on `feat/mention-webhook`, base `71141cb` = `main`, no rebase needed)

| Check | Result |
|---|---|
| `git bundle verify` | okay — ref `5588853`, requires `71141cb` |
| `npm run typecheck` | clean |
| `npm run lint` | clean |
| `npm test` (runs 2 and 3) | 2941 / 2943 — only the 2 known `src/App.roster.test.tsx` failures |
| `netlify/` only | **806 / 806 pass**, 29 files, deterministic |
| `mentionWebhook.test.ts` | **15 / 15** |

Run 1 showed 5 failures in 3 files; runs 2 and 3 showed the same 2. The extra
ones were the pre-existing `App.tsx:285` post-teardown `setSyncStatus` leak
(the jsdom flake, `src/lib/storage.quota.test.ts` passes on rerun) — not this
commit. Verified by running `netlify/` in isolation, which is unaffected.

## Deploy

- `main` fast-forwarded `71141cb..5588853`, pushed to `origin/main`.
- **This deploy shipped exactly one commit** — everything older than
  2026-12-12 09:09 UTC was already live in deploy `6b1d0f15` (the rotation work
  included). Confirmed with `git log --since`.
- `npx netlify deploy --build --prod` from the repo root (sow is **not**
  git-connected; the push deploys nothing). `--build` injects the site's real
  production env, which is what keeps the `changeme` path token out of the dist.
- Env vars **untouched**, as instructed. Verified present for `production`
  before deploying: `SOW_BOT_WEBHOOK_URL`, `SOW_BOT_WEBHOOK_AUTH` (plus
  `SESSION_SECRET`, `BLOBS_STORE_NAME`) — without the first two the webhook
  silently no-ops.

## Live data backup + diff (CLAUDE.md deploy rule)

Seven stores, pre and post: `ahjs board extrawork records users botconfig bot-requests`
- `_versions/v67-live-backup-2026-12-14-predeploy/`
- `_versions/v68-live-backup-2026-12-14-postdeploy/`

Six identical. **`records` changed, and the change is named:** one record of 684
(`fc075feb-b03a-4a7c-971c-00374db801c0`), `updatedAt` 12:21:13Z → 12:32:50Z — a
teammate editing install notes at 15:32 local, i.e. **after** the pre-deploy pull
(15:29) and **before** the deploy went live. They deleted the second line of
`installNotes.batteryLocation` ("Equipment will be installed on the meter
wall…"), which invalidated the cached `polished["install.batteryLocation"]` for
that same field (7 → 6 polished keys). Record count unchanged, no other record
or field touched, no removals anywhere else. Normal concurrent user write, not
deploy damage.

> Minor: that record was left mid-edit (trailing newline, equipment line gone).
> If it reads as unfinished to the team, it is their edit, not the deploy's.

## Verified after the deploy

- `GET /api/docs` → 200. **"There is no webhook" is gone — 0 occurrences.**
  The new **"Mention webhook (SOW Bot)"** section is live, with the payload
  example, the one-call-per-update rule, and "**Polling the feed stays the
  fallback**".
- `botdocs` is itself a function, so its updated output also proves the function
  bundle really shipped (the CLI's "Deploying functions from cache" line was not
  a stale deploy).

## Open / next

- **Nothing was sent yet** — the webhook fires on the next *new* human `@sowbot`
  mention. The dedupe blob `mention-webhook-sent` does not exist in `sowpost`
  yet; it appears on first fire. Worth watching the function logs for
  `endpoint: "mention-webhook"` (`event: sent|failed|skipped`) the first time.
- **Tell SOW BOT it can stop relying on polling alone** — but polling must stay,
  by design: a failed POST is never retried.
- Latency note: `notifyMentionWebhook` is awaited before `board` returns, so a
  hanging webhook can add up to 4 s to a save that newly mentions `@sowbot`
  (bounded, and only on those saves). Pre-existing pattern — `pushAfterWrite`
  and the status webhooks are on the same path.
- The 2 `App.roster.test.tsx` failures remain known-and-accepted, as does the
  `App.tsx:285` teardown leak behind the flake.
