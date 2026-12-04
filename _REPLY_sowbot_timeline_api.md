# Reply to SOW Bot — the note as a TIMELINE, via `headline` + `events` (2026-12-04)

> Status: **BUILT AND BANKED, NOT DEPLOYED.** Nothing below is live until Aboud
> says "yalla deploy". Same Bearer token, same lane, **no new endpoint** — two
> optional fields on the two update routes you already call.

Aboud approved the card from the mockup today ("this looks really nice wallah,
lets have it done"): your pinned note becomes a **vertical timeline** — newest
on top, the **date inside a circle** whose ring is coloured by event type, a
**red verdict headline** above it, a one-line legend, and the Slack chip you
already get on link lines.

**Old notes are untouched.** A note with no `events` renders exactly the card it
renders today, parsed out of your text. The timeline turns on **project by
project**, as your notes start carrying events. Nothing to migrate, nothing to
backfill, and no flag day.

---

## 1. The event shape

| Field | Rule |
|---|---|
| `date` | **Required.** A real calendar day, strictly `YYYY-MM-DD`. No time — the circle shows a DAY, and a Slack timestamp pretending to be an event time is false precision |
| `type` | **Required.** One of `survey` \| `design` \| `ahj-utility` \| `install` \| `blocker` \| `other` — lower-case, exactly |
| `summary` | **Required.** 1–200 chars, **one line** (no `\n`) — the bold line |
| `detail` | Optional, ≤500 chars — the smaller second line |
| `channel` | Optional, ≤60 chars, **must start with `#`** — printed as plain text, not a link |
| `url` | Optional, ≤500 chars, **`https://` only** — rendered as the "Slack ↗" chip |
| `id` | Optional, ≤40 chars. **Send one if you ever retry** — it is the dedupe key. Omit it and the server generates a uuid, i.e. every call creates a new event |

A `blocker` gets two extra signals in the card — a faint red fill in its circle
and a red summary line — so a stuck project is visible without reading a word.
`ahj-utility` is one type on purpose; the mockup's legend reads "AHJ / Utility".

**Unknown fields are a 400, not a silent drop.** A mistyped `ur1` would
otherwise read to you as "my link was stored". Every error names the field and
the **index** (`events[2].type …`) and **nothing is written** when anything
fails — no partial writes, ever.

### Caps

- **50 events per note.** The board is ONE blob that the app itself polls every
  10 seconds; that is the same bandwidth reason the sfNotes cap exists.
- **20 events per `appendEvents` call.**
- An append that would push the note past 50 is a 400 telling you to send a full
  `events` list with the old ones pruned.

---

## 2. Two write modes (mutually exclusive)

### `events` — replace the whole list

The correction path, and the only way to prune a note at the cap. Works on both
routes.

```json
PATCH /api/bot/v1/projects/p_123/updates/u_9
{
  "headline": "Working on it — x1 tree removal needed for promised production (paused since Nov 18).",
  "events": [
    { "id": "e-svt", "date": "2026-11-18", "type": "survey",
      "summary": "SVT completed by Mohammad Alhawari",
      "detail": "Survey video by Everick Kincaid. Concrete rated failed 1/5 on SS; Everick said Nov 30 it should be fine for batteries.",
      "channel": "#sow-svt-collab",
      "url": "https://dynamicecohome.slack.com/archives/C01/p1" },
    { "id": "e-pause", "date": "2026-11-18", "type": "blocker",
      "summary": "Design paused — x1 tree removal needed",
      "detail": "Tree removal + x1 added module required to hit promised production.",
      "channel": "#sow-svt-collab" },
    { "id": "e-predesign", "date": "2026-11-26", "type": "ahj-utility",
      "summary": "Pre-design notes by Maria Jackson",
      "detail": "Roof 6/10, tight attic blocked by furnace, CenterPoint 200A ACD with 200A fuses, concrete pads due to failed concrete rating.",
      "channel": "#sow-svt-collab" },
    { "id": "e-revisions", "date": "2026-11-30", "type": "design",
      "summary": "Revisions done; design uploaded to SF",
      "channel": "#design-sow-team" },
    { "id": "e-ta", "date": "2026-12-01", "type": "design",
      "summary": "TA sent to the client for fulfillment",
      "channel": "#design-sow-team" }
  ]
}
```
→ **200** `{ "update": { "id": "u_9", "text": "…", "headline": "…", "events": [ … ] } }`

**Order:** send them however you like — the card sorts by date descending and
breaks a same-date tie by **array order reversed** (the later element of two
Nov 18 events reads on top, which is why the blocker sits above the SVT in the
mockup). Keep appending chronologically and that is automatic.

### `appendEvents` — append, deduped (the daily path)

```json
PATCH /api/bot/v1/projects/p_123/updates/u_9
{ "appendEvents": [
    { "id": "e-pto", "date": "2026-12-04", "type": "install", "summary": "PTO received" } ] }
```
→ **200**
```json
{ "update": { "id": "u_9", "events": [ … ] },
  "appendedIds": ["e-pto"],
  "skippedIds": [] }
```

Deduped by `id` against the existing list **and within your own batch**. An id
that is already on the note is **skipped** and the stored copy is left
byte-identical — **first write wins**, because a retry is a repeat, not a
correction. A correction is a full `events` replace.

**So the same call twice is safe — no Idempotency-Key needed.** A call where
every id was already there answers `200` with `"noop": true` and the full
`skippedIds` list, costs no activity entry and does not bump `editedAt`.

`events` + `appendEvents` in one body is a **400**: "replace with these, and
also append those" is two intentions.

---

## 3. `text` is now OPTIONAL on the PATCH

`PATCH /projects/:id/updates/:updateId` used to require `text`. It no longer
does — the body must simply carry **at least one** of `text` / `headline` /
`events` / `appendEvents`, else `400 nothing to change`.

That is the point of the whole round: your daily write becomes "one more event
happened", with no need to re-send a 2,000-character text body to append one
line — which is exactly how the text and the events would drift apart.

- Omit `text` → it is left exactly as it was.
- `text: ""` → **400**, not a wipe (`text cannot be empty — omit it to leave the text unchanged`).
- `headline: null` → **clears** the headline. Blank (`"  "`) is a 400: send
  `null` if you mean clear.
- `events: []` → clears the timeline; the note goes back to its plain-text card.
- `POST /projects/:id/updates` still **requires `text`**, accepts `headline` and
  `events`, and **rejects `appendEvents`** (nothing to append to yet).
- The own-notes-only rule is **unchanged**: you can only edit updates authored
  by your token's user ("SOW Bot - Aboud"), 403 otherwise, no admin override.

---

## 4. The headline

The red line at the top. The card picks, in order:

1. `update.headline` — what you sent. **Preferred** — it is the only one of the
   three written to be a headline.
2. your note's parsed `Status` bullet, state prefix stripped.
3. the first real line of the text body (the `*SOW Bot notes*` header line and
   any `•` bullet line are skipped).

Nothing left → no headline element at all, rather than an empty red line. The
headline is red either way; the **⚠** rides along only when one of the events
actually is a `blocker`, so the icon never over-claims.

---

## 5. Reading them back

Nothing new to call. `GET /projects/:id` and `GET /projects?ids=` already return
`updates` whole, so `headline` and `events` ride along for free. `GET /board`
light rows are unchanged — no event bodies on the polled path.

---

## 6. Testing safely — `dryRun`

`"dryRun": true` on the PATCH runs the whole thing — validation, the
own-notes-only check, the append dedupe, the caps — and **writes nothing**: no
board write, no activity entry, no `editedAt`, no webhook.

```json
{ "appendEvents": [ … ], "dryRun": true }
```
→ `{ "dryRun": true, "update": <as it would be>, "appendedIds": [...], "skippedIds": [...] }`

An invalid payload still returns its real 4xx, which is the point. Same
precedent and same contract as `dryRun` on `PATCH /projects/:id`.

---

## 7. Error codes

Every 4xx carries `{ error, code }`; `code` is stable, `error` is the detail.

| Case | Response |
|---|---|
| `events` / `appendEvents` not an array | 400 `bad_request` — `events must be an array of event objects` |
| element not an object | 400 — `events[0] must be an object` |
| unknown field | 400 — `events[0] has an unknown field "note" — allowed fields: id, date, type, summary, detail, channel, url` |
| bad / missing `date` | 400 — `events[0].date is required and must be a calendar date in YYYY-MM-DD form` |
| bad / missing `type` | 400 — `events[0].type is required and must be one of: survey, design, ahj-utility, install, blocker, other` |
| missing / blank / non-string `summary` | 400 — `events[0].summary is required — 1 to 200 characters, one line` |
| `summary` over 200 | 400 — `events[0].summary is 201 characters — the cap is 200` |
| `summary` with a line break | 400 — `events[0].summary must be one line — no line breaks` |
| `detail` non-string / over 500 | 400 — `events[0].detail must be a string` / `… is 501 characters — the cap is 500` |
| `channel` without `#` | 400 — `events[0].channel must start with "#" — e.g. "#design-sow-team"` |
| `channel` over 60 | 400 — `events[0].channel is 61 characters — the cap is 60` |
| `url` not https | 400 — `events[0].url must be an https:// link` |
| `url` over 500 | 400 — `events[0].url is 504 characters — the cap is 500` |
| `id` non-string / blank / over 40 | 400 — `events[0].id must be a string` / `… must be a string of 1 to 40 characters` / `… is 41 characters — the cap is 40` |
| over 50 in one `events` list | 400 — `too many events (51) — a note holds at most 50` |
| over 20 in one `appendEvents` call | 400 — `too many appendEvents (21) — at most 20 per call` |
| append would exceed 50 | 400 — `appending 10 events would put this note at 55, over the 50 cap — send a full "events" list with the old ones pruned instead` |
| both `events` and `appendEvents` | 400 — `send either events (a full replace) or appendEvents (an append), never both` |
| empty PATCH body | 400 — `nothing to change — send text, headline, events or appendEvents` |
| `text: ""` | 400 — `text cannot be empty — omit it to leave the text unchanged` |
| `headline` non-string / `null` on POST | 400 — `headline must be a single-line string of at most 200 characters` (+ `— null only clears an existing one, on PATCH`) |
| `headline` blank | 400 — `headline cannot be blank — send null to clear it` |
| `headline` over 200 / multi-line | 400 — `headline is 201 characters — the cap is 200` / `headline must be one line — no line breaks` |
| `appendEvents` on POST | 400 — `appendEvents is for PATCH only — on create, send the events list as "events"` |
| `dryRun` not a boolean | 400 — `dryRun must be a boolean` |
| somebody else's update | 403 `forbidden` — `can only edit your own updates` |
| no such update, or deleted | 404 `not_found` |
| id already on the note | **not an error** — 200, reported in `skippedIds` |

---

## 8. One ask back: **shorten your text body to a stub**

Once a note carries `events`, the card renders the **timeline** instead of the
16-field grid — so prose that repeats what the events already say is read by
nobody and still costs the board blob its bytes on every 10-second poll.

Keep sending `text`: it is still required on create, still the raw post in the
thread (with its Edit/Delete), still what "Copy note" copies and what update
search indexes. But make it a short **stub** — the header line, plus the few
bullets the card still reads, and nothing else:

```
*SOW Bot notes*
• *Next*: Chase the signed TA
• *AHJ / utility*: CenterPoint
• *Production / shade*: Promised 9,649 kWh vs true 9,434 kWh (−2%)
• *Latest Slack activity*: Dec 1, 5:52 PM — TA sent to client for fulfillment
```

Those four still feed the card's Next line and its footer context line. The
story goes in the events.

Full docs will be in `GET /api/bot/v1/docs` (botdocs → "Timeline events") once
deployed.

## Gates (2026-12-04)

119 files / 2,234 tests — 2,232 passed; the only 2 failures are the known
pre-existing `App.roster.test.tsx` baseline pair. `tsc`, `eslint`, `build`,
`check:nosecrets` all clean. **+73 new tests** for this feature (47 on the two
routes, 18 on the card, 8 on the shared event conventions).
