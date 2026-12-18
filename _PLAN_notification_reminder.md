# Plan — "turn on notifications" reminder

Request (Aboud, 2026-12-18): team members never get pop-ups because nothing on
the site asks them to turn notifications on. Remind them — Yes / No — about
every 15 days while notifications are off.

## 1. Current state

- **Inbox** (`NotificationBell`, `useInbox`): always works, no permission needed.
- **Desktop pop-ups (11a)** (`lib/desktopNotify.ts`, `useDesktopPopups`): shown
  from an open tab, only when `Notification.permission === 'granted'`.
- **Web Push (11b)** (`lib/webPush.ts`, `public/sw.js`): closed-tab delivery.
  On per device; `localStorage['sowpost.push.v1']` marks it. `enablePush()`
  asks permission, registers the worker, subscribes, and saves the subscription.
- **The only way to turn either on** is bell → ⚙ → "Enable desktop
  notifications" / "Enable push on this device" (`NotificationSettings`,
  `PushControl`), or Admin → Settings. Nothing prompts. That is the gap.

## 2. Design

A small, non-modal card (`NotificationReminder`) shown to a signed-in user
whose notifications are off in this browser. One of three variants:

| State on this device | Variant | Buttons |
|---|---|---|
| permission `default` | **ask** — "Turn on notifications? Get a pop-up when you are assigned, mentioned, or a card of yours changes." | **Yes, turn on** / **No thanks** |
| permission `granted`, push available, push not on for this device | **push** — "Get notifications when the tool is closed too?" | **Yes, turn on** / **No thanks** |
| permission `denied` | **blocked** — explains the Chrome steps | **Got it** |
| `granted` and (push on, or push not available) | nothing | |
| `Notification` API missing (e.g. iPhone Safari tab) | nothing — a prompt there could do nothing | |

"Push available" = `pushSupported()` and `push-config` answers `configured`
with a public key. If the config call fails, push counts as unavailable.

**Yes** — the click handler calls the browser prompt synchronously, with no
await in front of it (user-gesture rule). To make that possible the push config
is fetched *before* the card is shown, as `PushControl` already does.
- push available → `enablePush(user, publicKey)` (existing function: prompts,
  then subscribes). One click turns on both desktop pop-ups and push.
- push not available → `askPermission()` (existing function).

Outcomes of Yes:
- granted (+ push on) → card becomes a short "Notifications are on." that
  closes itself after a few seconds; never shown again.
- granted but the push subscription failed → "Pop-ups are on while the tool is
  open. Push for a closed tab could not be set up — try again from the bell ⚙."
  Snoozed 15 days (so it does not nag on every load).
- user picked Block in the browser prompt → switches to the **blocked** variant.
- user closed the browser prompt (still `default`) → card stays as it was.

**No / Got it / ✕** — snooze: store the time; the card returns after 15 days if
notifications are still off.

**Blocked text**: "Notifications are blocked for this site in your browser.
To allow them: click the icon to the left of the address bar (lock or sliders)
→ Site settings → Notifications → Allow, then reload this page."

The state is re-read when the window regains focus, so the card disappears on
its own once someone fixes the setting (or answers in another tab).

No change to triggers, recipients, prefs, the service worker, or the server.

## 3. Storage

`localStorage['sowpost.notifReminder.v1.<username>'] = {"at": <ms epoch>}` —
per user **and** per device/browser, because the browser permission and the
push subscription are both per browser. Server storage would wrongly silence
the reminder on a second laptop. Rules:
- no entry / unreadable entry → due now (first sign-in shows it straight away);
- `now - at >= 15 days` → due; a timestamp in the future (clock changed) → due;
- private mode (storage throws) → snooze held in memory for the page's life.

## 4. Placement

Rendered by `App.tsx` beside `<Toasts>` in both the desktop and phone trees,
only when there is a session. Fixed card, bottom inline-start corner (toasts
own bottom-right), above the tab bar on the phone. `role="region"` with an
aria-label, not a dialog: no focus steal, nothing blocked. Design tokens only
(`--dyn-surface`, `--dyn-border`, `--shadow-card`, `--radius-card`), logical
properties (RTL-safe), existing `btn small` / `btn small secondary` buttons.

Skeleton rule (CLAUDE.md): this is not a screen and has no loading state to
show — it renders nothing until it knows whether it is needed — so no skeleton
is added. Nothing appears, moves or flashes while the config loads.

## 5. Files

- `src/lib/notifyReminder.ts` (new) — pure logic: `reminderKind()`,
  `reminderDue()`, `loadSnooze()`, `saveSnooze()`, `REMIND_EVERY_MS`.
- `src/components/NotificationReminder.tsx` (new) — the card.
- `src/App.tsx` — mount in both trees.
- `src/theme.css` — `.notif-remind*`.
- `src/lib/notifyReminder.test.ts`, `src/components/NotificationReminder.test.tsx` (new).

## 6. Test plan

Logic: every row of the table in §2; due at never / 14 days / exactly 15 days /
future timestamp / corrupt JSON; snooze is per user.
Component (fake `Notification`, `fetch`, service worker, as in `webPush.test.tsx`):
- `default` → card with Yes / No; No hides it and stores the snooze; remount
  inside 15 days shows nothing; with time advanced 15 days it shows again.
- Yes calls `requestPermission` synchronously in the click; with push
  configured it subscribes and POSTs `push-subscription`; card goes away.
- Yes with push not configured → `requestPermission` only, no worker registered.
- Yes answered "denied" → blocked text appears.
- `denied` at load → blocked text with "Site settings"; Got it snoozes.
- `granted` + push on → nothing. `granted` + push unconfigured → nothing.
  `granted` + push available but off → push variant.
- No `Notification` global → nothing rendered and **no** `push-config` request
  (keeps every existing App test's fetch traffic unchanged).
- Push subscribe failing after grant → the fallback message, snoozed.
Then the whole suite (`npx vitest run`, baseline 4 known failures) and `npm run build`.

## 7. Risks

- **Existing App tests**: the reminder mounts inside `<App>`. Guard: no fetch
  and no render when `Notification` is undefined (jsdom default) or when
  snoozed.
- **User gesture**: any `await` before `requestPermission` breaks the prompt in
  Safari/Firefox. Covered by a test asserting the call happens synchronously.
- **Chrome quiet prompts**: Chrome may auto-suppress the prompt for people who
  often dismiss prompts; permission then stays `default` and the card simply
  stays/returns. Acceptable.
- **iPhone**: no `Notification` in a Safari tab → no reminder. The Home Screen
  hint stays in settings. Not in scope.
- **Open settings panel goes stale**: if the bell's settings panel is open when
  Yes is clicked, its "Enable push" button does not update until reopened.
  Cosmetic; left alone.
- **Shared computers**: snooze is keyed by username, so one person's "No" does
  not silence another's reminder; browser permission itself is shared.

## 8. Execution and model choice

- **Implementation: one Sonnet subagent.** The design, file list, function
  contracts and test cases are fixed above, the change is small (two new
  files, two small edits, CSS), and it follows patterns already in the repo.
  That is execution against a tight spec — Sonnet's speed is the better fit;
  Opus would add cost without adding decisions to make.
- **Review: one Opus subagent**, given the diff and the requirements but not my
  reasoning. Review is where independent judgement pays: gesture handling,
  state edge cases, accessibility, and whether the tests really pin behaviour.
- **Verification and commit: Fable (me)** — full test run, build, read the diff.

## 9. Outcome (added after execution)

- Sonnet implemented the spec in one pass (27 new tests, suite at baseline).
- Opus review: no defect in the user-gesture path or the 15-day logic. Fixed
  from its findings (by Fable, small edits):
  - card z-index 45 → 35 so it sits under phone bottom sheets, the project side
    panel and their scrims instead of over them;
  - no `push-config` request when notifications are already fully on, and the
    blocked card no longer waits on that request;
  - "No thanks" stays clickable while the browser prompt is open;
  - Yes that ends with no answer from the browser now says so instead of
    silently doing nothing;
  - `.toasts` moved to logical properties so the two corners stay opposite in RTL;
  - the card is keyed by username, so a user switch starts clean.
- Left as is, on purpose: clicking Block in the browser prompt shows the
  "blocked" help but does not snooze until "Got it"; on a browser shared by two
  accounts, the second account's Yes takes over the browser's single push
  subscription (existing `enablePush` behaviour; logout already turns push off).
