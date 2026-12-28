// GET /api/docs → self-contained HTML page documenting the SOW Bot API.
//
// PUBLIC by design: no guard, no auth. This page MUST contain no token values
// and no secrets — only placeholders ($SOW_BOT_TOKEN, $SITE). It is safe to
// serve to anyone, so it deliberately does NOT import ./lib/guard.
//
// A redirect from /api/docs already exists in netlify.toml.

import { MAX_ANSWER_CHARS, WRITE_LIMIT_PER_DAY, WRITE_LIMIT_PER_MINUTE } from './lib/mcpSafety';

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>SOW Bot API</title>
<style>
  :root {
    --bg: #0f1115;
    --panel: #171a21;
    --border: #272c36;
    --text: #e6e8ec;
    --muted: #9aa3b2;
    --accent: #6ea8fe;
    --code-bg: #0b0d11;
    --get: #4ec9a0;
    --post: #e0a05a;
    --patch: #c08bff;
    --delete: #f08a8a;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  .wrap { max-width: 920px; margin: 0 auto; padding: 32px 20px 96px; }
  h1 { font-size: 28px; margin: 0 0 4px; }
  h2 { font-size: 20px; margin: 40px 0 8px; padding-top: 12px; border-top: 1px solid var(--border); }
  h3 { font-size: 15px; margin: 16px 0 6px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  p { color: var(--text); }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .lead { color: var(--muted); max-width: 70ch; }
  code { font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; font-size: 13px; }
  p code, li code, td code { background: var(--code-bg); border: 1px solid var(--border); border-radius: 4px; padding: 1px 5px; }
  pre {
    background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px;
    padding: 14px 16px; overflow-x: auto; margin: 10px 0;
  }
  pre code { background: none; border: none; padding: 0; }
  .toc { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 16px 20px; }
  .toc ul { margin: 6px 0 0; padding-left: 18px; columns: 2; column-gap: 32px; }
  .toc li { margin: 2px 0; }
  .ep {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
    padding: 4px 20px 18px; margin: 14px 0;
  }
  .method {
    display: inline-block; font-family: ui-monospace, monospace; font-size: 12px; font-weight: 700;
    padding: 2px 8px; border-radius: 5px; margin-right: 8px; color: #0b0d11;
  }
  .m-get { background: var(--get); }
  .m-post { background: var(--post); }
  .m-patch { background: var(--patch); }
  .m-delete { background: var(--delete); }
  .path { font-family: ui-monospace, monospace; font-size: 14px; color: var(--text); word-break: break-all; }
  .tablewrap { overflow-x: auto; max-width: 100%; }
  td code { overflow-wrap: anywhere; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: 13px; }
  th, td { text-align: left; border-bottom: 1px solid var(--border); padding: 6px 8px; vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .note { background: var(--panel); border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: 8px; padding: 12px 18px; margin: 12px 0; }
  .muted { color: var(--muted); }
  @media (max-width: 640px) { .toc ul { columns: 1; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>SOW Bot API</h1>
  <p class="lead">
    A read/write HTTP API over the SOW board. All bot endpoints live under
    <code>/api/bot/v1</code> and are authenticated with a bearer token.
    Base URL in the examples below is <code>$SITE</code>
    (e.g. <code>https://sow-post-generator.netlify.app</code>); set
    <code>$SOW_BOT_TOKEN</code> to your API token.
  </p>

  <div class="note">
    <strong>This page is public.</strong> It contains no token values and no secrets —
    only the placeholders <code>$SOW_BOT_TOKEN</code>, <code>$SOW_MCP_TOKEN</code> and <code>$SITE</code>.
    Never paste a real token into a shared document.
  </div>

  <h2 id="auth">Authentication</h2>
  <p>Every bot request carries the token in the <code>Authorization</code> header:</p>
  <pre><code>Authorization: Bearer $SOW_BOT_TOKEN</code></pre>
  <p>
    A token <strong>acts as a specific user</strong>. The user's role is re-checked
    <strong>live on every request</strong>, so demoting or archiving that user immediately
    disables the token — no separate revocation step is needed for that case.
  </p>
  <p>
    Tokens are generated and revoked by an admin inside the app at
    <strong>Admin &rarr; Users &rarr; Generate API token</strong>. A token's secret value is
    shown <strong>only once</strong> at creation; store it safely, because it cannot be
    retrieved again.
  </p>
  <p>
    On write requests (<code>POST</code> / <code>PATCH</code> / <code>DELETE</code>) you may send an optional
    <code>Idempotency-Key</code> header. Retrying a write with the same key will not create
    a duplicate — handlers are idempotent, which matters because clients and webhooks retry.
    See <a href="#idempotency">Idempotency keys</a> for the exact rules.
  </p>

  <h3 id="idempotency">Idempotency keys</h3>
  <p>
    Honoured on <strong>five</strong> routes: <a href="#post-projects">POST /projects</a>,
    <a href="#patch-project">PATCH /projects/:id</a>, <a href="#delete-project">DELETE /projects/:id</a>,
    and &mdash; new 2026-12-09 &mdash; <a href="#post-update">POST /projects/:id/updates</a> and
    <a href="#patch-update">PATCH /projects/:id/updates/:updateId</a>. (Revert takes no key: a second
    revert of the same batch already reports <code>conflicts</code> instead of writing twice.)
  </p>
  <ul>
    <li><strong>A key is remembered for 24 hours, together with what it was used for:</strong> the method, the path and a hash of the JSON body (key order and whitespace do not matter).</li>
    <li><strong>Same key, same request</strong> &rarr; <code>200</code> with <code>"idempotent": true</code> and the original result, and nothing is written again. Project routes return the original <code>batchId</code>; note routes return the <code>update</code> (on <code>POST</code>, the note the first call created; on <code>PATCH</code>, the note as it is now).</li>
    <li><strong>Same key, different request</strong> (another route, another project or update, or a different body) &rarr; <code>422</code> with <code>code: "idempotency_key_reused"</code>, and nothing is written. <strong>Changed 2026-12-09:</strong> this used to answer <code>200 {"idempotent": true}</code> and silently skip the new write. Use a new key for every new request &mdash; e.g. include the project id, the date and what you are doing.</li>
    <li>A replay is answered <strong>before</strong> any other check, so a retry of a write that did land says so even if the project has been archived since.</li>
    <li>A request that failed (<code>4xx</code>/<code>503</code>), a <code>noop</code>, and a <code>dryRun</code> do <strong>not</strong> consume the key.</li>
    <li>Two copies of the same keyed <code>POST</code> arriving at the same moment still create <strong>one</strong> project or note, not two.</li>
    <li>Keys recorded before 2026-12-09 have no request attached; for the 24 hours they have left they behave as before (project routes replay by key alone).</li>
  </ul>
  <pre><code>{ "error": "this Idempotency-Key was already used for a different request ...", "code": "idempotency_key_reused" }</code></pre>

  <h2 id="errors">Errors, rate limits &amp; versioning</h2>
  <p>Every 4xx/5xx response has the same shape:</p>
  <pre><code>{ "error": "human-readable detail", "code": "stable_machine_code" }</code></pre>
  <p><code>code</code> is the one to branch on &mdash; <code>error</code>'s wording can change. Current codes:</p>
  <table>
    <tr><th>Status</th><th><code>code</code></th><th>Meaning</th></tr>
    <tr><td>400</td><td><code>bad_request</code></td><td>Missing/invalid field in the request body</td></tr>
    <tr><td>401</td><td><code>unauthorized</code></td><td>Token missing, unknown, or revoked &mdash; stop the run and report it, don't retry</td></tr>
    <tr><td>403</td><td><code>forbidden</code></td><td>Not your update, a column you don't have edit rights on, or a project that isn't yours to remove &mdash; that last case also carries a <code>reason</code> (see <a href="#delete-project">DELETE /projects/:id</a>)</td></tr>
    <tr><td>404</td><td><code>not_found</code></td><td>No such project/update/endpoint, or it's soft-deleted &mdash; skip that item and report it</td></tr>
    <tr><td>409</td><td><code>conflict</code></td><td>Possible duplicate project name on <a href="#post-projects">create</a> &mdash; the body also carries <code>duplicates[]</code></td></tr>
    <tr><td>409</td><td><code>row_locked</code></td><td>The project is archived or Done and closed to this write &mdash; the body also carries <code>rowState</code>. See <a href="#row-lock">Closed rows</a></td></tr>
    <tr><td>413</td><td><code>payload_too_large</code></td><td>Request body over the size cap</td></tr>
    <tr><td>422</td><td><code>idempotency_key_reused</code></td><td>The <code>Idempotency-Key</code> was already used for a different request in the last 24 hours &mdash; nothing was written; send a new key. See <a href="#idempotency">Idempotency keys</a></td></tr>
    <tr><td>422</td><td><code>run_too_large</code></td><td><a href="#post-revert-run">POST /changes/runs/:runId/revert</a> only: the run has more than 200 reversible entries &mdash; nothing was reverted; revert it batch by batch</td></tr>
    <tr><td>500</td><td><code>internal_error</code></td><td>Unexpected server error</td></tr>
    <tr><td>503</td><td><code>unavailable</code></td><td>Write conflict on the underlying store &mdash; safe to retry</td></tr>
  </table>
  <p>
    <strong><code>409</code> now has two codes &mdash; branch on <code>code</code>, never on the status alone.</strong>
    <code>conflict</code> means "this name looks like an existing project" and can be answered with
    <code>force: true</code>. <code>row_locked</code> means "this row is closed" and has
    <strong>no override</strong>: do not retry it, skip the row and report it.
  </p>

  <h3 id="row-lock">Closed rows &mdash; <code>409 row_locked</code></h3>
  <p>
    Every write route checks the state of the project <strong>as it is before your write</strong>:
  </p>
  <table>
    <tr><th>Row state</th><th><a href="#patch-project">PATCH</a> fields</th><th><a href="#delete-project">DELETE</a></th><th><a href="#post-revert">Revert</a></th><th>Notes (<a href="#post-update">post</a> / <a href="#patch-update">edit</a>)</th></tr>
    <tr><td>Open</td><td>allowed</td><td>allowed</td><td>allowed</td><td>allowed</td></tr>
    <tr><td><strong>Done</strong> (its status is a Done status, e.g. Completed)</td><td><code>409 row_locked</code></td><td><code>409 row_locked</code></td><td>listed in <code>blocked</code></td><td><strong>allowed</strong></td></tr>
    <tr><td><strong>Archived</strong></td><td><code>409 row_locked</code></td><td><code>409 row_locked</code></td><td>listed in <code>blocked</code></td><td><code>409 row_locked</code></td></tr>
    <tr><td>Permanently deleted</td><td><code>404</code></td><td><code>404</code></td><td>skipped</td><td><code>404</code></td></tr>
  </table>
  <pre><code>{
  "error": "this project is Done — its fields are read-only through the API (notes can still be posted); ask a coordinator to reopen it on the board",
  "code": "row_locked",
  "rowState": "done"
}</code></pre>
  <ul>
    <li><code>rowState</code> is <code>"done"</code> or <code>"archived"</code>. An archived row that is also Done reports <code>"archived"</code>.</li>
    <li><strong>There is no override.</strong> No <code>force</code>, no flag, no admin token gets past it. If a closed row really needs a change, a person reopens or restores it on the board first.</li>
    <li><strong>Moving a project INTO Done is an ordinary write</strong> &mdash; the check is on the state before the write. The <em>next</em> field write to that row is refused, and so is reverting the move: a bot cannot reopen a Done row, in either direction.</li>
    <li><strong><code>dryRun: true</code> reports the lock</strong> with the same <code>409</code>, so a rehearsal never passes on a row the real call would refuse.</li>
    <li>The lock is checked <strong>before body validation</strong>: on a closed row you get <code>409 row_locked</code> even if the body is also invalid.</li>
    <li>One exception on revert: reverting <strong>your own archive</strong> (a <code>DELETE</code> you made) still restores the row &mdash; that is the way back out of the archive, not a write to an archived row.</li>
  </ul>

  <p>
    <strong>Rate limits:</strong> none today. If limits are ever added, a throttled request gets
    <code>429</code> with a <code>Retry-After</code> header &mdash; back off and retry after that many
    seconds. This doc (and a heads-up to known bot operators) will say so before it ships.
  </p>
  <p>
    <strong>Versioning:</strong> <code>v1</code>'s existing field names and meanings stay stable. A
    breaking change to a field already documented here gets a new version
    (<code>/api/bot/v2/...</code>) or a heads-up before it ships &mdash; never a silent change
    underneath an existing integration.
  </p>

  <h2 id="toc">Endpoints</h2>
  <div class="toc">
    <strong>Bot lane</strong> &mdash; <code>/api/bot/v1</code>, bearer token
    <ul>
      <li><a href="#get-board">GET /board</a></li>
      <li><a href="#get-project">GET /projects/:id</a></li>
      <li><a href="#get-projects">GET /projects?ids=</a></li>
      <li><a href="#get-requirements">GET /requirements</a></li>
      <li><a href="#get-matchreport">GET /match-report</a></li>
      <li><a href="#post-projects">POST /projects</a></li>
      <li><a href="#sfnotes">Salesforce notes</a></li>
      <li><a href="#svt">SVT &amp; flag reasons</a></li>
      <li><a href="#ahj">Structured AHJ</a></li>
      <li><a href="#card-address">Reviewer &amp; card address</a></li>
      <li><a href="#patch-project">PATCH /projects/:id</a></li>
      <li><a href="#delete-project">DELETE /projects/:id</a></li>
      <li><a href="#post-update">POST /projects/:id/updates</a></li>
      <li><a href="#patch-update">PATCH /projects/:id/updates/:updateId</a></li>
      <li><a href="#timeline-events">Timeline events</a></li>
      <li><a href="#mentions">@bot mentions</a></li>
      <li><a href="#get-changes">GET /changes</a></li>
      <li><a href="#post-revert">POST /changes/:batchId/revert</a></li>
      <li><a href="#run-id">X-Bot-Run-Id</a> &amp; <a href="#post-revert-run">POST /changes/runs/:runId/revert</a></li>
    </ul>
    <strong>MCP server</strong> &mdash; <code>/api/mcp</code>, bearer token
    <ul>
      <li><a href="#mcp">What it is</a></li>
      <li><a href="#mcp-urls">The two URLs</a></li>
      <li><a href="#mcp-auth">Authentication</a></li>
      <li><a href="#mcp-tools">The 16 tools</a></li>
      <li><a href="#mcp-safety">Safety rules</a></li>
      <li><a href="#mcp-not">What it does not do</a></li>
      <li><a href="#mcp-connect">How to connect</a></li>
    </ul>
  </div>

  <h2 id="get-board">List board rows</h2>
  <div class="ep">
    <p><span class="method m-get">GET</span><span class="path">/api/bot/v1/board?section=&amp;status=&amp;coordinator=</span></p>
    <p>Lists board rows. All query params are optional filters.</p>
    <h3>Query params</h3>
    <table>
      <tr><th>Param</th><th>Notes</th></tr>
      <tr><td><code>section</code></td><td>One of <code>active</code> | <code>predesign</code> | <code>review</code> | <code>scope</code> | <code>completed</code></td></tr>
      <tr><td><code>status</code></td><td>Filter by status name</td></tr>
      <tr><td><code>coordinator</code></td><td>Filter by coordinator</td></tr>
      <tr><td><code>reviewer</code></td><td>Filter by reviewer display name (case-insensitive). New 2026-12-20</td></tr>
      <tr><td><code>preDesignStatus</code></td><td>Filter by Pre-Design sub-status name (case-insensitive). Matches the stored sub-status on any row, so add <code>section=predesign</code> to get only rows that are in Pre-Design now</td></tr>
      <tr><td><code>humanIdleDays</code></td><td>Whole number, 0 or more. Only rows no person has touched for that many days &mdash; plus rows with no human touch on record at all (<code>lastHumanActivityAt: null</code>). Anything else is a 400. See <a href="#human-activity">who set the status / last human activity</a>.</td></tr>
    </table>
    <h3>Example</h3>
    <pre><code>curl "$SITE/api/bot/v1/board?section=active" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "projects": [
    {
      "id": "p_123",
      "name": "123 Main St",
      "address": "123 Main St, Tampa, FL",
      "addressSource": "compose",
      "sfAddress": "123 Main Street, Tampa, FL 33601",
      "addressMismatch": false,
      "section": "active",
      "status": "Working on it",
      "preDesignStatus": null,
      "effectiveStatus": "Working on it",
      "phase": "Design",
      "stars": 3,
      "coordinator": "jsmith",
      "reviewer": "Omar Rajab",
      "svtPartner": "Hamza Qadri",
      "flagReasons": ["kw20", "multi_story"],
      "designedDate": "2026-11-28",
      "installDate": "2026-12-01",
      "jurisdiction": "Harris County",
      "utility": "CenterPoint",
      "installFeedbackOutcome": "minor-changes",
      "daysInStatus": 4,
      "daysInStatusSource": "activity",
      "statusSetBy": "jsmith",
      "statusSetAt": "2026-11-20T14:02:00.000Z",
      "statusSetSource": "activity",
      "waitingOn": null,
      "waitingSince": null,
      "lastHumanActivityAt": "2026-11-22T09:15:00.000Z",
      "lastHumanActivityBy": "jsmith",
      "lastHumanActivitySource": "note",
      "stale": "none",
      "coordinatorLoad": 2,
      "coordinatorCap": 3,
      "sourceUrl": "https://...",
      "requestedBy": "field-bot",
      "lastUpdatedBy": "jsmith",
      "lastUpdatedAt": "2026-11-20T14:02:00.000Z",
      "sfNotesAt": "2026-12-04T06:30:00.000Z",
      "ahj": { "name": "Harris County", "type": "COUNTY", "floodZone": "pending", "source": "Census" }
    }
  ]
}</code></pre>
    <p class="muted" id="effective-status">
      <code>effectiveStatus</code> is the one status to act on: the <code>preDesignStatus</code> name
      when <code>section</code> is <code>predesign</code> (or <code>status</code> if that row has no
      sub-status yet), and <code>status</code> on every other row. <strong>A Pre-Design
      <code>"Done"</code> is not project completion</strong> &mdash; it means the pre-design work is
      finished and the row is still open. Only <code>section: "completed"</code> means the project is
      done (and <a href="#row-lock">locked</a>). A row that has left Pre-Design keeps its old
      <code>preDesignStatus</code>; <code>effectiveStatus</code> ignores it there.
    </p>
    <p class="muted">
      <code>phase</code> is which half of the pipeline the row sits in &mdash; <code>"Design"</code>,
      <code>"Schedule"</code>, or <code>null</code> for a row nobody has placed on a phase yet. It is
      the label <strong>name</strong>, never the underlying id, so a renamed label needs no change on
      your side. Set it with <a href="#patch-project">PATCH /projects/:id</a> or
      <a href="#post-projects">POST /projects</a>.
    </p>
    <p class="muted">
      <code>svtPartner</code> is the SVT member paired with the SOW coordinator on a pre-design row,
      as a <strong>roster display name</strong>, and <code>""</code> &mdash; never <code>null</code>
      &mdash; when nobody has picked the row up. <code>flagReasons</code> is why the project needs
      pre-design analysis, as a list of <strong>ids</strong>, and <code>[]</code> when there are none.
      Both are writable on <a href="#post-projects">POST /projects</a> and
      <a href="#patch-project">PATCH /projects/:id</a> &mdash; see
      <a href="#svt">SVT &amp; flag reasons</a> for the six ids and what they mean. Treat an id you
      don't recognise as <strong>valid</strong>: a newer build may have added one, and it is echoed
      here rather than dropped.
    </p>
    <p class="muted">
      <code>sfNotesAt</code> is when the <a href="#sfnotes">Salesforce notes</a> were last mirrored
      onto this row, or <code>null</code> if never. The note bodies are deliberately <strong>not</strong>
      here &mdash; five free-text fields on every row would bloat a response the app itself polls every
      few seconds. This one timestamp lets a morning run see which rows still need notes from a single
      call, and the text is on <a href="#get-project">GET /projects/:id</a> when you need it.
    </p>
    <p class="muted">
      <code>ahj</code> is the row's <a href="#ahj">structured AHJ</a> object, or <code>null</code> if
      none was ever set. It is on every row (it is small) and on <a href="#get-project">GET /projects/:id</a>'s
      <code>project</code>.
    </p>
    <p class="muted">
      <code>address</code>, <code>installDate</code>, <code>jurisdiction</code> and
      <code>utility</code> are all joined read-only from the Compose records layer (posted record
      beats draft) and may be <code>null</code> when nothing is stored there yet — the signal to
      fall back to your own lookup rather than trusting an empty value.
    </p>
    <p class="muted">
      <code>stale</code> is one of <code>none</code> | <code>stale</code> | <code>overdue</code> —
      <code>overdue</code> when <code>installDate</code> has already passed, else <code>stale</code>
      when the row hasn't been touched in 14+ days. Always <code>none</code> for Done and
      out-of-scope rows (Hold / Sonnen / ENPHASE / Cancelled / any other
      <code>section: "scope"</code> row) — an old install date on a finished or parked job isn't a
      signal. "Touched" means the project row itself changing (status, coordinator, rating) — your
      own update posts/edits never count, so a note refresh can't artificially keep a row fresh.
    </p>
    <p class="muted" id="sf-address">
      <code>sfAddress</code> is the site address <strong>as Salesforce has it</strong> &mdash; a field
      you own, set with <a href="#post-projects">POST /projects</a> or
      <a href="#patch-project">PATCH /projects/:id</a>, <code>null</code> until you do. It is separate
      from <code>address</code>, the card's main address (the Compose Site address), which you can
      write too since 2026-12-20 under a fill-when-empty rule &mdash; see
      <a href="#card-address">Reviewer &amp; card address</a>. <code>addressMismatch</code> is <code>true</code> when <strong>both</strong> exist and
      disagree, <code>false</code> otherwise (including when either is missing). The comparison is on
      the <strong>street line</strong> (everything before the first comma), ignoring case,
      punctuation, extra spaces and common spellings &mdash; <code>Street</code>/<code>St</code>,
      <code>Avenue</code>/<code>Ave</code>, <code>Drive</code>/<code>Dr</code>,
      <code>Road</code>/<code>Rd</code>, <code>Lane</code>/<code>Ln</code>,
      <code>Boulevard</code>/<code>Blvd</code>, <code>Court</code>/<code>Ct</code>,
      <code>Parkway</code>/<code>Pkwy</code>, <code>North</code>/<code>N</code>,
      <code>Apartment</code>/<code>Unit</code>/<code>#</code> and the like. If both also carry a
      5-digit ZIP, a different ZIP is a mismatch. City and state spelling are not compared. An
      address written without commas matches one whose street line it starts with. A mismatch is a
      flag for a person to look at; nothing is changed or blocked because of it.
    </p>
    <p class="muted" id="waiting-on">
      <code>waitingOn</code> / <code>waitingSince</code> come from the app's <strong>reason
      prompt</strong>. When a person sets a status that needs a reason, the app asks for a required
      one-line reason (posted as a normal update note under their name, so it is in
      <a href="#get-project">GET /projects/:id</a> with the other updates) and an optional
      &ldquo;waiting on&rdquo; &mdash; free text or a roster name. <code>waitingSince</code> is when
      that prompt was confirmed; <code>waitingOn</code> is what they typed, or <code>null</code> if
      they left it blank. Both are <code>null</code> on a row that has never been through the prompt.
      <strong>They are read-only here</strong>: sending them on a create or PATCH is ignored.
    </p>
    <p class="muted">
      A status needs a reason when its label is ticked &ldquo;needs a note&rdquo; in the app's label
      editor. Unless someone has ticked or un-ticked it, the default is <strong>on</strong> for every
      main status whose name starts with <code>Pending</code> and for
      <code>Check with design team</code>, and off for everything else; Done statuses and Pre-Design
      sub-statuses never ask. Both fields are <strong>cleared</strong> when the status moves to one
      that does not need a reason &mdash; by a person, by an automation, or by your own
      <a href="#patch-project">PATCH</a> (the clear is logged in the same change as the status and
      comes back if you revert it; a revert restores <code>waitingOn</code> but not the original
      <code>waitingSince</code>). Moving between two statuses that both need a reason keeps them.
      The prompt is for people only: <strong>your PATCHes, the app's automations and the Salesforce
      import change status without a reason</strong> and never set these fields, so a row can sit in
      a <code>Pending&hellip;</code> status with both <code>null</code>.
    </p>
    <p class="muted" id="human-activity">
      <code>statusSetBy</code> / <code>statusSetAt</code> are who put the row in its current status
      and when: the newest logged status change, whoever made it (a person or you).
      <code>statusSetSource</code> says where that came from, exactly like
      <code>daysInStatusSource</code> &mdash; <code>activity</code> for a logged change,
      <code>created</code> when the log has none and the row's creator/creation time is used instead
      (the log is capped at 5,000 entries), <code>null</code> when neither is known.
    </p>
    <p class="muted">
      <code>lastHumanActivityAt</code> / <code>lastHumanActivityBy</code> are the newest thing a
      <strong>person</strong> did to the row, and <code>lastHumanActivitySource</code> is where it was
      read from: <code>activity</code> (a logged hand edit), <code>note</code> (a live note they
      posted or edited on the Updates thread), <code>row</code> (the row's own
      <code>lastUpdatedAt</code>, when <code>lastUpdatedBy</code> is a person), or
      <code>created</code> (the row was created by a person and nothing newer is on record). All
      three are <code>null</code> when no human touch is on record. <strong>Never counted as
      human:</strong> anything by a user who owns a live API token (that is what "bot" means here
      &mdash; you), any write made through this API, and a click on the app's
      &ldquo;Run SOW Bot&rdquo; button &mdash; that click asks you to work, it is not work on the
      row. So your own PATCHes and notes never move these fields, and you can use them (or
      <code>?humanIdleDays=</code>) to tell "nobody has looked at this" from "I touched it this
      morning". The same six fields are on <a href="#get-project">GET /projects/:id</a>,
      <code>GET /projects?ids=</code>, and the row every write returns.
    </p>
    <p class="muted">
      <code>coordinatorLoad</code> / <code>coordinatorCap</code> are that coordinator's CURRENT
      workload across the whole board (active rows + Pre-Design rows not yet Done) and the daily
      assignment cap (3), always computed from the full board regardless of any
      <code>section</code>/<code>status</code>/<code>coordinator</code> filter on this call. Both are
      <code>null</code> when the row is unassigned.
    </p>
    <p class="muted">
      <code>installFeedbackOutcome</code> is one of <code>as-designed</code> |
      <code>minor-changes</code> | <code>rework</code>, or <code>null</code> when nobody has entered
      install feedback yet. This is the light field only — the full object (what changed, notes, a
      link, who/when) is on <code>GET /projects/:id</code>, never bulk-listed here.
      <strong>Read-only everywhere</strong>: install feedback is written exclusively through Compose
      by a human; there is no PATCH route for it on this API, for any token, including yours.
    </p>
  </div>

  <h2 id="get-project">Get one project</h2>
  <div class="ep">
    <p><span class="method m-get">GET</span><span class="path">/api/bot/v1/projects/:id</span></p>
    <p>Returns the project plus its updates, activity log, and install feedback.</p>
    <h3>Example</h3>
    <pre><code>curl "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "project": {
    "id": "p_123", "name": "123 Main St", "status": "Working on it",
    "svtPartner": "Hamza Qadri", "flagReasons": ["kw20", "multi_story"]
  },
  "installFeedback": {
    "outcome": "minor-changes",
    "whatChanged": ["Panel layout"],
    "notes": "Crew moved 2 panels to the west face because of a vent",
    "link": "https://workspace.slack.com/archives/C1/p1",
    "editedBy": "Omar Rajab",
    "editedAt": "2026-11-27T18:00:00.000Z"
  },
  "sfNotes": {
    "alerts": "Dog on site, call ahead.",
    "ahjDesign": "Stamped plans required."
  },
  "sfNotesAt": "2026-12-04T06:30:00.000Z",
  "updates": [
    { "id": "u_1", "text": "Called AHJ", "author": "jsmith", "at": "2026-11-20T14:02:00.000Z" }
  ],
  "activity": [
    { "batchId": "b_1", "field": "status", "from": "New", "to": "Working on it", "by": "jsmith" }
  ]
}</code></pre>
    <p class="muted">
      <code>installFeedback</code> is <code>null</code> when nobody has entered any yet — read-only
      here too, same rule as <code>installFeedbackOutcome</code> on <code>GET /board</code>.
    </p>
    <p class="muted">
      <code>project</code> is the <strong>same row</strong>
      <a href="#get-board">GET /board</a> returns &mdash; one serializer, three routes &mdash; so
      <code>svtPartner</code> and <code>flagReasons</code> are on it here too, with the same
      <code>""</code> / <code>[]</code> empties. See <a href="#svt">SVT &amp; flag reasons</a>.
    </p>
    <p class="muted">
      <code>sfNotes</code> carries only the sections that have text, and is <code>null</code> when the
      project has none. This is the only place the note bodies are returned (here and
      <a href="#get-projects">GET /projects?ids=</a>) &mdash; read it before sending your own, to see
      which sections a <code>PATCH</code> would actually fill. See
      <a href="#sfnotes">Salesforce notes</a>.
    </p>
  </div>

  <h2 id="get-projects">Get many projects at once</h2>
  <div class="ep">
    <p><span class="method m-get">GET</span><span class="path">/api/bot/v1/projects?ids=p_1,p_2,p_3</span></p>
    <p>
      The <strong>same payload</strong> as <a href="#get-project">GET /projects/:id</a>, for a list
      of projects, in one request. Results come back in the order you asked for them, so you can zip
      them against your own list without matching on id.
    </p>
    <div class="note">
      <strong>Only reach for this when you need the per-project extras</strong> &mdash; updates,
      activity, install feedback, Salesforce notes, redesign history. If the board row is enough,
      <a href="#get-board">GET /board</a> already returns every live row in a single call and is far
      smaller.
    </div>
    <h3>Query params</h3>
    <table>
      <tr><th>Param</th><th>Notes</th></tr>
      <tr><td><code>ids</code></td><td><strong>Required.</strong> Comma-separated project ids. Duplicates are collapsed. <strong>Max 100 per call</strong></td></tr>
    </table>
    <h3>Example</h3>
    <pre><code>curl "$SITE/api/bot/v1/projects?ids=p_123,p_124,p_125" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "projects": [
    {
      "project": { "id": "p_123", "name": "123 Main St", "status": "Working on it" },
      "installFeedback": null,
      "sfNotes": { "alerts": "Dog on site, call ahead." },
      "sfNotesAt": "2026-12-04T06:30:00.000Z",
      "redesignHistory": [],
      "updates": [ { "id": "u_1", "text": "Called AHJ", "by": "jsmith" } ],
      "activity": [ { "action": "update", "actor": "jsmith" } ]
    }
  ],
  "notFound": ["p_125"]
}</code></pre>
    <p class="muted">
      An id that doesn't exist lands in <code>notFound</code> rather than failing the call &mdash;
      one dead id out of 61 must not cost you the other 60. Asking for more than 100 is a
      <code>400</code>, never a silent truncation (which would read as "those projects don't
      exist"). Split the request and call twice.
    </p>
  </div>

  <h2 id="get-requirements">List AHJ requirements</h2>
  <div class="ep">
    <p><span class="method m-get">GET</span><span class="path">/api/bot/v1/requirements</span></p>
    <p>Returns the AHJ requirement boards.</p>
    <h3>Example</h3>
    <pre><code>curl "$SITE/api/bot/v1/requirements" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "requirements": [
    { "id": "r_1", "ahj": "Tampa", "items": ["Signed SOW", "Site plan"] }
  ]
}</code></pre>
  </div>

  <h2 id="get-matchreport">Match report</h2>
  <div class="ep">
    <p><span class="method m-get">GET</span><span class="path">/api/bot/v1/match-report</span></p>
    <p>Which jurisdictions and utilities in the Compose drafts match <em>no</em> requirements board &mdash; the gaps where a job is silently getting no requirements. Grouped by value (worst first), with the customers using each.</p>
    <h3>Example</h3>
    <pre><code>curl "$SITE/api/bot/v1/match-report" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "report": {
    "gaps": [
      { "value": "Montgomery County", "kind": "ahj", "customers": ["Jane Doe", "John Roe"], "count": 2 }
    ],
    "blank": [ { "kind": "utility", "count": 3 } ],
    "checked": 42
  }
}</code></pre>
    <p class="muted"><code>kind</code> is <code>ahj</code> (jurisdiction) or <code>utility</code>; <code>blank</code> counts drafts carrying no value at all; <code>checked</code> is the number of drafts scanned.</p>
  </div>

  <h2 id="post-projects">Create a project</h2>
  <div class="ep">
    <p><span class="method m-post">POST</span><span class="path">/api/bot/v1/projects</span></p>
    <p>Creates a project. <code>status</code>, <code>phase</code> and <code>preDesignStatus</code> are given <strong>by name</strong>; the server resolves them to label ids.</p>
    <h3>Body</h3>
    <table>
      <tr><th>Field</th><th>Notes</th></tr>
      <tr><td><code>name</code></td><td><strong>Required.</strong></td></tr>
      <tr><td><code>status</code></td><td>Optional, by name</td></tr>
      <tr><td><code>phase</code></td><td>Optional, by name &mdash; <code>"Design"</code> or <code>"Schedule"</code> (case-insensitive). Omit it and the row is created with no phase, exactly as before. An unknown name is a <code>400</code></td></tr>
      <tr><td><code>preDesignStatus</code></td><td>Optional, by name</td></tr>
      <tr><td><code>coordinator</code></td><td>Optional. Must be a <strong>live team member's display name</strong> &mdash; see <a href="#coordinator-roster">coordinator names</a>. <code>null</code>, <code>""</code> or absent = leave unassigned</td></tr>
      <tr><td><code>svtPartner</code></td><td>Optional. The SVT member paired on the row, by <strong>roster display name</strong>. <code>null</code>, <code>""</code> and omitting it all leave it unpaired. A name no live team member answers to is a <code>400</code> &mdash; see <a href="#svt">SVT &amp; flag reasons</a></td></tr>
      <tr><td><code>flagReasons</code></td><td>Optional. Array of flag-reason <strong>ids</strong>. <code>null</code> / <code>[]</code> / omitting it all mean "no reasons". An unknown id is a <code>400</code> &mdash; see <a href="#svt">SVT &amp; flag reasons</a></td></tr>
      <tr><td><code>designedDate</code></td><td>Optional. Design completion date, <strong><code>YYYY-MM-DD</code> only</strong>. Must be a real calendar date &mdash; <code>2026-02-31</code> is a <code>400</code></td></tr>
      <tr><td><code>sourceUrl</code></td><td>Optional. Link back to where the project came from (the Slack message, the Salesforce opportunity). <strong><code>https://</code> only</strong>, at most 500 characters &mdash; anything else is a <code>400</code> (validated from 2026-12-09; it used to be stored as sent). <code>""</code> / <code>null</code> = no link. <strong>Send it whenever you have one:</strong> it is what makes the duplicate check certain instead of a guess &mdash; see the <code>409</code> below</td></tr>
      <tr><td><code>sfAddress</code></td><td>Optional. The site address as Salesforce has it &mdash; one line, at most 300 characters (line breaks and repeated spaces are collapsed). <code>""</code> / <code>null</code> = none. See <a href="#sf-address">sfAddress &amp; addressMismatch</a></td></tr>
      <tr><td><code>reviewer</code></td><td>Optional (new 2026-12-20). Who reviews the installation, by <strong>live team member's display name</strong> &mdash; the same roster the board's Reviewer picker offers, validated exactly like <code>coordinator</code>. <code>null</code>, <code>""</code> or absent = unassigned. See <a href="#card-address">Reviewer &amp; card address</a></td></tr>
      <tr><td><code>address</code></td><td>Optional (new 2026-12-20). The card's main address &mdash; what Compose shows as the <strong>Site address</strong> when the draft is started from this card. Same format rules as <code>sfAddress</code>. The response carries <code>addressResult</code>. See <a href="#card-address">Reviewer &amp; card address</a></td></tr>
      <tr><td><code>overwriteAddress</code></td><td>Optional boolean. Accepted for symmetry with PATCH; a new card has no typed address to overwrite</td></tr>
      <tr><td><code>requestedBy</code></td><td>Optional. Who/what asked for the project</td></tr>
      <tr><td><code>sfNotes</code></td><td>Optional. The five Salesforce note fields the team reads on Compose &mdash; see <a href="#sfnotes">Salesforce notes</a> below</td></tr>
      <tr><td><code>ahj</code></td><td>Optional. Structured AHJ object; <code>null</code> or omitting it = none. Strictly validated &mdash; see <a href="#ahj">Structured AHJ</a>. Echoed on the <code>dryRun</code> row</td></tr>
      <tr><td><code>force</code></td><td>Optional. <code>true</code> to create despite the duplicate check &mdash; a fuzzy name match <em>or</em> a <code>sourceUrl</code> match</td></tr>
      <tr><td><code>dryRun</code></td><td>Optional boolean. <code>true</code> validates the whole body, runs the duplicate check and returns the row it <strong>would</strong> create, writing nothing &mdash; see below</td></tr>
    </table>
    <h3>Example</h3>
    <pre><code>curl -X POST "$SITE/api/bot/v1/projects" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: create-123-main" \\
  -d '{"name":"123 Main St","status":"New","coordinator":null,
       "sfNotes":{"alerts":"Dog on site, call ahead.",
                  "utilityDesign":"Main breaker upgrade required."}}'</code></pre>
    <h3>Response — 201</h3>
    <pre><code>{
  "project": { "id": "p_123", "name": "123 Main St", "status": "New", "sfNotesAt": "2026-12-04T06:30:00.000Z" },
  "batchId": "b_42",
  "sfNotesFilled": ["alerts", "utilityDesign"]
}</code></pre>
    <p class="muted">
      <code>sfNotesFilled</code> appears <strong>only when you sent <code>sfNotes</code></strong>, and
      lists the sections that were actually stored, in canonical order. An empty array means every
      section you sent was blank after trimming, so nothing was written and no
      <code>sfNotesAt</code> stamp was set &mdash; check it rather than assuming what you sent landed.
      The <code>create</code> activity entry still logs the project NAME only; notes are not part of a
      creation diff.
    </p>
    <h3>Response — 409 (duplicate)</h3>
    <p>
      Returned unless <code>force: true</code> is sent, when a live (not archived, not deleted)
      project either has <strong>the same <code>sourceUrl</code></strong> or a
      <strong>name that resembles</strong> the new one.
    </p>
    <pre><code>{
  "error": "duplicate — a project with this sourceUrl already exists",
  "code": "conflict",
  "certain": true,
  "duplicates": [
    { "id": "p_120", "name": "Maria Gonzales", "score": 0.41, "matchedOn": "sourceUrl",
      "sourceUrl": "https://example.slack.com/archives/C01/p1765000000000100", "address": "12 Oak St, Austin TX", "sfAddress": "12 Oak Street, Austin, TX 78701" },
    { "id": "p_077", "name": "Maria Gonzalez", "score": 0.93, "matchedOn": "name",
      "sourceUrl": null, "address": null, "sfAddress": null }
  ]
}</code></pre>
    <table>
      <tr><th>Field</th><th>Meaning</th></tr>
      <tr><td><code>matchedOn</code></td><td><code>"sourceUrl"</code> = the same source link: a <strong>certain</strong> duplicate, whatever the names say &mdash; use that project's <code>id</code> instead of creating. <code>"name"</code> = a fuzzy name match: a <strong>possible</strong> duplicate, compare <code>sourceUrl</code> and <code>address</code> before deciding. A row matching both reports <code>"sourceUrl"</code></td></tr>
      <tr><td><code>certain</code></td><td><code>true</code> when at least one entry matched on <code>sourceUrl</code>. Those entries are listed first</td></tr>
      <tr><td><code>score</code></td><td>Name similarity, 0&ndash;1. On a <code>sourceUrl</code> match it can be low &mdash; that is the mis-parsed-name case this check exists for</td></tr>
      <tr><td><code>sourceUrl</code>, <code>address</code>, <code>sfAddress</code></td><td>The existing project's own link, its Compose site address and its Salesforce address (each <code>null</code> when it has none), so you can tell two households with similar names apart without a second call</td></tr>
    </table>
    <p class="muted">
      Links are compared ignoring host case, a trailing slash and a <code>#fragment</code>; the query
      string counts (on a Slack permalink it separates a thread reply from its parent). An
      <strong>archived</strong> project with the same link does not block &mdash; re-creating after
      you archived a mis-parse is expected. <code>PATCH</code> does not run this check: setting a
      link another project already has is accepted.
    </p>
    <p class="muted">
      This is the <strong>only</strong> <code>409</code> with <code>code: "conflict"</code>. A
      <code>409</code> with <code>code: "row_locked"</code> is a different thing entirely &mdash; see
      <a href="#row-lock">Closed rows</a>.
    </p>
    <h3><code>dryRun: true</code> &mdash; rehearse a create without writing</h3>
    <p>
      The same rehearsal <a href="#patch-project">PATCH /projects/:id</a> has, on the route where a
      mistake is hardest to take back: a bad <code>PATCH</code> can be reverted, a bad create leaves
      a row on the team's board. It runs the <strong>same</strong> code path &mdash; every
      validation, the <strong>fuzzy-duplicate check</strong> (so a <code>409</code> under
      <code>dryRun</code> is a real warning you should act on), and the same serialized row &mdash;
      then skips every side effect: no project is written, <strong>no activity entry</strong>, no
      <code>project.created</code> webhook, and your <code>Idempotency-Key</code> is
      <strong>not consumed</strong> (the same key still creates for real afterwards).
    </p>
    <pre><code>curl -X POST "$SITE/api/bot/v1/projects" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"123 Main St","status":"New","flagReasons":["kw20"],"dryRun":true}'</code></pre>
    <pre><code>{
  "dryRun": true,
  "project": { "id": "p_tmp", "name": "123 Main St", "status": "New", "flagReasons": ["kw20"] },
  "sfNotesFilled": []
}</code></pre>
    <table>
      <tr><th>Field</th><th>Meaning</th></tr>
      <tr><td><code>project</code></td><td>The row <strong>as it would be created</strong> &mdash; not what is stored. Nothing was stored. The <code>id</code> is a throwaway; the real create mints its own</td></tr>
      <tr><td><code>sfNotesFilled</code></td><td>Only when you sent <code>sfNotes</code>, same meaning as on a real create</td></tr>
      <tr><td><code>batchId</code></td><td><strong>Absent.</strong> Nothing was written, so there is no batch to <a href="#post-revert">revert</a> &mdash; the same choice <code>dryRun</code> on <code>PATCH</code> makes</td></tr>
    </table>
    <p class="muted">
      Status is <code>200</code>, not <code>201</code>: nothing was created. Validation answers with
      the <strong>real</strong> code &mdash; a missing <code>name</code>, an unknown
      <code>status</code>, a bad <code>designedDate</code>, a malformed <code>sfNotes</code>, an
      unknown <code>flagReasons</code> id and an unknown <code>svtPartner</code> are all still
      <code>400</code> under <code>dryRun</code>. A non-boolean <code>dryRun</code> is itself a
      <code>400</code>, rather than being guessed at &mdash; <code>"dryRun": "yes"</code> must never
      read as <code>false</code> and create for real.
    </p>
  </div>

  <h2 id="sfnotes">Salesforce notes</h2>
  <div class="ep">
    <p>
      The five Salesforce note fields the team reads as a banner at the top of Compose before a
      design goes out. They are accepted on <a href="#post-projects">POST /projects</a> and
      <a href="#patch-project">PATCH /projects/:id</a>, returned on
      <a href="#get-project">GET /projects/:id</a> and
      <a href="#get-projects">GET /projects?ids=</a>, and summarised as <code>sfNotesAt</code> on
      every <a href="#get-board">GET /board</a> row.
    </p>
    <p>
      <strong>You supply the values.</strong> This app has no Salesforce connection of any kind
      &mdash; until now the only writer was a human dropping the
      "Export &rarr; Details Only" <code>.xlsx</code> into the board's <strong>Import from
      Salesforce</strong> button, which usually happened well after the rows for the day existed.
      Send what you already read out of the report and the banner is populated before anyone opens
      the project.
    </p>
    <h3>The five sections</h3>
    <table>
      <tr><th>Key</th><th>Salesforce export column</th></tr>
      <tr><td><code>alerts</code></td><td><code>Fulfillment: Scheduling Alerts!</code></td></tr>
      <tr><td><code>ahjDesign</code></td><td><code>Fulfillment: Jurisdiction: Design/City Requirements</code></td></tr>
      <tr><td><code>ahjBattery</code></td><td><code>Fulfillment: Jurisdiction: Battery Requirements</code></td></tr>
      <tr><td><code>utilityDesign</code></td><td><code>Fulfillment: Utility Company: Requirements - Design</code></td></tr>
      <tr><td><code>utilityBattery</code></td><td><code>Fulfillment: Utility Company: Battery Requirements</code></td></tr>
    </table>
    <div class="note">
      <strong>Fill-only-empty, per section.</strong> On <code>PATCH</code>, a section the project
      already has text in is <strong>skipped</strong> and left byte-identical &mdash; it is reported
      back in <code>sfNotesSkipped</code>, never overwritten. Whoever got there first wins, which in
      practice means a human's <code>.xlsx</code> import always beats you, and your morning fill
      beats an empty banner. The import stays the <strong>only</strong> thing that may overwrite or
      clear these fields: there is <strong>no null-to-clear</strong> on this API, for the whole
      object or for one section &mdash; <code>null</code> is a <code>400</code>.
    </div>
    <h3>Validation</h3>
    <table>
      <tr><th>Rule</th><th>Violation</th></tr>
      <tr><td>Must be a plain object</td><td><code>400</code> &mdash; a string, number, array or <code>null</code> is rejected</td></tr>
      <tr><td>Only the five keys above</td><td><code>400</code>, naming the offending key (a typo like <code>ahjNotes</code> is never silently dropped)</td></tr>
      <tr><td>Every value a string</td><td><code>400</code>, naming the section. <code>null</code> included &mdash; it does not clear</td></tr>
      <tr><td>Max <strong>8,000 characters</strong> per section, after trimming</td><td><code>400</code>, naming the section and the cap</td></tr>
      <tr><td>Values are trimmed; blank-after-trim sections are dropped</td><td>Not an error &mdash; they simply do not count as filled</td></tr>
    </table>
    <p class="muted">
      Every <code>400</code> here carries the usual <code>{ error, code: "bad_request" }</code>
      shape. Validation is all-or-nothing: one bad section rejects the whole call and <strong>nothing
      is written</strong>, so you never end up with a half-filled banner.
    </p>
    <p class="muted">
      <strong>Attribution is automatic.</strong> A notes fill is attributed to your token's user
      exactly like any other write &mdash; <code>lastUpdatedBy</code> on the row, and one
      <code>update</code> entry in <a href="#get-changes">GET /changes</a> whose
      <code>changes.sfNotes</code> carries the SECTION NAMES on both sides
      (<code>{ "old": "—", "new": "Scheduling alerts · AHJ — design requirements" }</code>), never
      the note text. That is the same entry the browser's own import writes, so the activity bell
      cannot tell the two apart. <code>sfNotesAt</code> rides along and is not logged as its own
      change.
    </p>
  </div>

  <h2 id="svt">SVT &amp; flag reasons</h2>
  <div class="ep">
    <p>
      Two fields that drive <strong>SVT</strong> (site-survey verification) pre-design routing. A
      project the team flags goes to <strong>Pre-Design</strong> for an SVT partner to analyse
      before design starts; <code>flagReasons</code> says <em>why</em> it is there, and
      <code>svtPartner</code> says <em>whose</em> it is. They are accepted on
      <a href="#post-projects">POST /projects</a> and
      <a href="#patch-project">PATCH /projects/:id</a>, and returned on every
      <a href="#get-board">GET /board</a> row,
      <a href="#get-project">GET /projects/:id</a> and
      <a href="#get-projects">GET /projects?ids=</a>.
    </p>
    <p>
      <strong>You are a first-class writer here.</strong> You see the system size, the stories and
      the electrical before anyone opens the project, so creating the row already flagged &mdash;
      <code>{"flagReasons":["kw20","complex_electrical"]}</code> &mdash; is the intended use. It
      queues in Pre-Design with its reasons visible instead of waiting for someone to notice.
    </p>
    <h3>The six flag reasons</h3>
    <table>
      <tr><th>Id</th><th>Means</th></tr>
      <tr><td><code>kw15</code></td><td>&ge;15 kW</td></tr>
      <tr><td><code>kw20</code></td><td>&ge;20 kW (big)</td></tr>
      <tr><td><code>multi_story</code></td><td>Multi-story</td></tr>
      <tr><td><code>detached</code></td><td>Detached structure</td></tr>
      <tr><td><code>complex_electrical</code></td><td>Complex electrical</td></tr>
      <tr><td><code>svt_request</code></td><td>SVT request (SVT asked for the project themselves)</td></tr>
    </table>
    <div class="note">
      <strong>Send the id, never the label.</strong> The ids above are <strong>frozen</strong> &mdash;
      a label may be reworded on the board at any time, an id never changes once shipped. So
      <code>"multi_story"</code> is right and <code>"Multi-story"</code> is a <code>400</code>.
      Matching is exact and case-sensitive. Ids may be <em>added</em> later; nothing will be removed
      or renamed under you.
    </div>
    <h3>Writing them</h3>
    <table>
      <tr><th>Rule</th><th>Behaviour</th></tr>
      <tr><td><code>flagReasons</code> must be an array of known ids</td><td>Anything else is <code>400</code>, and the message lists all six valid ids</td></tr>
      <tr><td>Duplicates</td><td><strong>Dropped silently</strong> &mdash; <code>["kw15","kw15"]</code> is not an error</td></tr>
      <tr><td>Order</td><td>Ignored on the way in; stored and returned in the canonical order above, so two rows with the same reasons always read the same way</td></tr>
      <tr><td><code>flagReasons: []</code> or <code>null</code></td><td><strong>Clears</strong> them. (Unlike <a href="#sfnotes">Salesforce notes</a>, which this API may never clear &mdash; there is no human prose to lose here, and a reason that stopped being true has to be removable)</td></tr>
      <tr><td>Maximum</td><td>Six &mdash; every reason there is. Reachable only by sending all six</td></tr>
      <tr><td><code>svtPartner</code> must be a live team member's display name</td><td>Checked against the <strong>live roster</strong> on every write: an unknown or deactivated name is a <code>400</code> that names who <em>is</em> available. Matched case-insensitively and stored in the roster's own spelling</td></tr>
      <tr><td><code>svtPartner: null</code> or <code>""</code></td><td><strong>Unpairs</strong> the row &mdash; stored as the empty string, which is this app's value for "nobody" (exactly like <code>coordinator</code>)</td></tr>
    </table>
    <p class="muted">
      <strong>Why <code>svtPartner</code> is validated:</strong>
      the pairing is what grants an SVT member their edit on the row. A typo does not merely mislabel
      a project &mdash; it pairs it to nobody, and the SVT side then cannot touch a row the board says
      is theirs. Spend the <code>400</code> here rather than a confused Slack message later.
    </p>
    <p class="muted" id="coordinator-roster">
      <strong><code>coordinator</code> is validated the same way (since 2026-12-09).</strong> On
      <a href="#post-projects">POST /projects</a> and <a href="#patch-project">PATCH /projects/:id</a>
      it must be the <strong>display name</strong> of a live team member (not a username, not a
      removed user). It is matched case-insensitively, ignoring surrounding spaces, and stored in the
      roster's own spelling, so <code>"omar rajab"</code> is stored as <code>"Omar Rajab"</code>.
      Anything else is a <code>400</code> that names the closest live names first and then the whole
      roster, and nothing is written (a <code>dryRun</code> gets the same answer):
    </p>
    <pre><code>{ "error": "unknown coordinator \\"Omar Rajib\\" — it must be a live team member's display name. Closest: Omar Rajab. Roster: Aboud Yousef, Omar Rajab, …",
  "code": "bad_request" }</code></pre>
    <p class="muted">
      A revert that restores an older coordinator is <strong>not</strong> re-checked &mdash; it puts
      back what was there. Rows that already carry a free-text coordinator from before this rule are
      left as they are until someone writes the field again.
    </p>
    <p class="muted">
      <strong>Attribution and the activity bell.</strong> Both fields are attributed to your token's
      user like any other write, and land in <a href="#get-changes">GET /changes</a> in the same
      <code>update</code> entry as anything else in the same call. <code>flagReasons</code> is logged
      in <strong>words</strong>, never ids
      (<code>{"flagReasons": {"old": "—", "new": "≥15 kW, Multi-story"}}</code>) &mdash; the same
      entry a human's own edit of the field writes, so the bell shows one vocabulary. Re-asserting
      the reasons a row already has, <em>in any order</em>, is the usual
      <code>200 {"noop": true}</code>: no entry, no write, so a morning sync can re-state every
      row's flags without filling the bell.
    </p>
    <p class="muted">
      <strong>Reverting.</strong> <code>svtPartner</code> reverts normally through
      <a href="#post-revert">POST /changes/:batchId/revert</a>, like <code>coordinator</code>.
      <code>flagReasons</code> does <strong>not</strong>: the log holds the labels, and a label is
      not a reliable way back to an id once one is reworded, so it is reported in
      <code>skipped</code> and left exactly as it is while every other field in the same batch
      reverts. Set it back explicitly instead &mdash; it is a short closed list, so that is cheap.
    </p>
  </div>

  <h2 id="ahj">Structured AHJ</h2>
  <div class="ep">
    <p>
      <code>ahj</code> is the project's Authority Having Jurisdiction as structured data, accepted on
      <a href="#post-projects">POST /projects</a> and <a href="#patch-project">PATCH /projects/:id</a>
      and returned on every <a href="#get-board">row</a> (<code>null</code> when unset). The Compose
      AHJ banner shows it in preference to the <code>• *AHJ*:</code> bullet of your SOW Bot note; it
      is display-only and never fills the Jurisdiction field.
    </p>
    <table>
      <tr><th>Key</th><th>Rule</th></tr>
      <tr><td><code>name</code></td><td><strong>Required.</strong> String, 1&ndash;120 characters after trimming</td></tr>
      <tr><td><code>type</code></td><td><strong>Required.</strong> Exactly <code>"CITY"</code> or <code>"COUNTY"</code></td></tr>
      <tr><td><code>floodZone</code></td><td>Optional. 1&ndash;40 characters &mdash; <code>"AE"</code>, <code>"X"</code>, <code>"pending"</code>, <code>"not checked"</code></td></tr>
      <tr><td><code>source</code></td><td>Optional. 1&ndash;60 characters &mdash; <code>"Census"</code>, <code>"AHJ Registry"</code>, <code>"AHJ helper"</code></td></tr>
      <tr><td><code>sourceUrl</code></td><td>Optional. <code>http://</code> or <code>https://</code> link, at most 500 characters</td></tr>
      <tr><td><code>checkedAt</code></td><td>Optional. ISO date (<code>2026-12-09</code>) or date-time (<code>2026-12-09T06:30:00Z</code>); must be a real calendar date</td></tr>
    </table>
    <p>
      Any other key inside <code>ahj</code>, a wrong type, a blank string or an over-long one is a
      <code>400</code> naming the problem &mdash; nothing is silently dropped. Omit an optional key when
      unknown (do not send <code>null</code> or <code>""</code> for it). Strings are stored trimmed.
      A PATCH <strong>replaces</strong> the whole object, so omitting <code>floodZone</code> on a later
      write removes it. <code>"ahj": null</code> clears the field.
    </p>
    <p>
      Logged as one change, e.g. <code>"ahj": {"old": "—", "new": "Harris County (COUNTY) · flood pending"}</code>
      (the same text appears in a <code>dryRun</code>'s <code>wouldChange</code>). Comparison is deep, so
      re-sending identical data answers <code>noop: true</code>. Not reversible by
      <a href="#post-revert">revert</a> (the log keeps the summary only) &mdash; it lands in
      <code>skipped</code>; re-PATCH instead. No column permission applies (like <code>sfNotes</code>,
      it is not a board column).
    </p>
    <h3>Example</h3>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"ahj":{"name":"Harris County","type":"COUNTY","floodZone":"pending","source":"Census","checkedAt":"2026-12-09"}}'</code></pre>
  </div>

  <h2 id="card-address">Reviewer &amp; card address</h2>
  <div class="ep">
    <p>
      New 2026-12-20. Two fields the board and Compose show that the API could not reach before.
    </p>
    <h3><code>reviewer</code></h3>
    <p>
      The board's <strong>Reviewer</strong> column. Read on every row (<code>GET /board</code>,
      <code>GET /projects/:id</code>, <code>GET /projects?ids=</code>) as a string, <code>""</code>
      when unassigned. Written with <a href="#post-projects">POST /projects</a> or
      <a href="#patch-project">PATCH /projects/:id</a>: a live team member's display name
      (case-insensitive, stored in the roster's spelling &mdash; the same roster the board picker
      offers), or <code>null</code>/<code>""</code> to unassign. An unknown or deactivated name is a
      <code>400</code> naming the closest matches, exactly like
      <a href="#coordinator-roster"><code>coordinator</code></a>. A PATCH is logged as a
      <code>reviewer</code> change, reverts with <a href="#post-revert">POST /changes/:batchId/revert</a>,
      honours the <code>reviewer</code> column permission and the <a href="#row-lock">row lock</a>, and
      supports <code>dryRun</code>. The phone app shows the same field on the project screen.
    </p>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" -H "Content-Type: application/json" \\
  -d '{"reviewer":"Omar Rajab"}'
→ 200 { "project": { "id": "p_123", "reviewer": "Omar Rajab", … }, "batchId": "b_51" }

-d '{"reviewer":null}'   → unassigns; "reviewer": ""</code></pre>
    <h3><code>address</code> &mdash; the card's main address</h3>
    <p>
      <code>address</code> on a row is the address the card shows: the Compose
      <strong>Site address</strong>. People type it in Compose; since 2026-12-20 you can write it too.
      Your value is kept on the board row and a Compose draft linked to the card takes it as its
      Site address &mdash; a new draft started from the card opens with it, an open draft picks it up
      on the next poll. <code>addressSource</code> on the row says where the address came from:
      <code>"compose"</code> (a person typed it), <code>"bot"</code> (written through this API), or
      <code>null</code> (none). <code>sfAddress</code> is unchanged and still separate.
    </p>
    <table>
      <tr><th>The card shows&hellip;</th><th>You send <code>address</code></th><th><code>addressResult</code></th></tr>
      <tr><td>no address</td><td>any</td><td><code>filled</code> &mdash; written</td></tr>
      <tr><td>an address you wrote earlier (still untouched in Compose)</td><td>a different one</td><td><code>updated</code> &mdash; written; the draft follows</td></tr>
      <tr><td>an address a person typed</td><td>the same one (spacing/case ignored)</td><td><code>unchanged</code></td></tr>
      <tr><td>an address a person typed</td><td>a different one</td><td><code>skipped</code> &mdash; <strong>nothing written</strong>, <code>200</code> with <code>"noop": true</code></td></tr>
      <tr><td>an address a person typed</td><td>a different one + <code>"overwriteAddress": true</code></td><td><code>overwritten</code> &mdash; written; the linked draft replaces the typed address once</td></tr>
      <tr><td>a posted project's address</td><td>a different one + <code>overwriteAddress</code></td><td><code>409</code> <code>"code": "address_posted"</code> &mdash; a post's address is frozen in History</td></tr>
      <tr><td>your address</td><td><code>null</code> or <code>""</code></td><td><code>cleared</code> &mdash; removes <em>your</em> value only; never a typed one</td></tr>
    </table>
    <p class="muted">
      <strong>Why fill-only by default:</strong> the Compose address is a person's work, often
      corrected by hand from the site survey; a nightly run re-sending a Salesforce spelling must not
      undo that silently. <code>overwriteAddress</code> exists for the case where you <em>know</em>
      the typed one is wrong. An overwrite is taken by the draft <strong>once</strong>: if a person
      then edits the address again, theirs stays. A person who types over your value makes it theirs
      &mdash; your next write is <code>skipped</code>.
    </p>
    <p class="muted">
      <strong>Logged and revertable.</strong> A written address is one <code>address</code> entry in
      the activity log, <code>old</code> = what the card showed before (on an overwrite, the typed
      address), <code>new</code> = your value. <a href="#post-revert">Revert</a> puts the
      <code>old</code> value back as the card address, so a reverted overwrite brings the typed
      address back in the draft. A revert of a <code>filled</code> write clears your value, but a
      draft that already took it keeps it as its Site address (Compose is the person's copy).
      <code>dryRun: true</code> returns <code>addressResult</code> and <code>wouldChange</code> without
      writing. On <code>POST /projects</code> the result is <code>filled</code> (or
      <code>unchanged</code> for a blank) and, like every create field, it is not a separate
      activity entry. Closed rows answer <code>409 row_locked</code> like any field write.
    </p>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" -H "Content-Type: application/json" \\
  -d '{"address":"12 Oak St, Austin, TX 78701"}'
→ 200 { "project": { "address": "12 Oak St, Austin, TX 78701", "addressSource": "bot", … },
        "batchId": "b_52", "addressResult": "filled" }

# a person already typed "12 Oak Street, Austin TX"
-d '{"address":"14 Oak St, Austin, TX 78701"}'
→ 200 { "project": { "address": "12 Oak Street, Austin TX", "addressSource": "compose", … },
        "batchId": "b_53", "noop": true, "addressResult": "skipped" }

-d '{"address":"14 Oak St, Austin, TX 78701","overwriteAddress":true}'
→ 200 { "project": { "address": "14 Oak St, Austin, TX 78701", "addressSource": "bot", … },
        "batchId": "b_54", "addressResult": "overwritten" }</code></pre>
  </div>

  <h2 id="patch-project">Update a project</h2>
  <div class="ep">
    <p><span class="method m-patch">PATCH</span><span class="path">/api/bot/v1/projects/:id</span></p>
    <p>Updates fields on a project. <code>status</code>, <code>phase</code> and <code>preDesignStatus</code> are given <strong>by name</strong>. Permission-checked for members (admins always pass).</p>
    <p>
      <strong>An archived or Done project answers <code>409 row_locked</code></strong>, for a
      <code>dryRun</code> too, and a permanently-deleted one answers <code>404</code> &mdash; see
      <a href="#row-lock">Closed rows</a>. Setting <code>status</code> to a Done status on an open
      row is allowed; after that the row is closed to further field writes.
    </p>
    <h3>Body</h3>
    <table>
      <tr><th>Field</th><th>Notes</th></tr>
      <tr><td><code>status</code></td><td>Optional, by name</td></tr>
      <tr><td><code>phase</code></td><td>Optional, by name &mdash; <code>"Design"</code> or <code>"Schedule"</code>. <strong>Both directions</strong> are allowed, and <code>null</code> clears the phase. Permission-checked against the <code>phase</code> column, same as the board checks a human &mdash; see below</td></tr>
      <tr><td><code>preDesignStatus</code></td><td>Optional, by name</td></tr>
      <tr><td><code>coordinator</code></td><td>Optional. Must be a <strong>live team member's display name</strong> &mdash; see <a href="#coordinator-roster">coordinator names</a>. <code>null</code> or <code>""</code> unassigns</td></tr>
      <tr><td><code>svtPartner</code></td><td>Optional. Pair the row with an SVT member, by <strong>roster display name</strong>; <code>null</code> or <code>""</code> unpairs it. An unknown or deactivated name is a <code>400</code> &mdash; see <a href="#svt">SVT &amp; flag reasons</a></td></tr>
      <tr><td><code>flagReasons</code></td><td>Optional. Array of flag-reason <strong>ids</strong>, replacing whatever the row has; <code>[]</code> or <code>null</code> clears them. An unknown id is a <code>400</code> &mdash; see <a href="#svt">SVT &amp; flag reasons</a></td></tr>
      <tr><td><code>sourceUrl</code></td><td>Optional (new 2026-12-09). Set or replace the project's source link &mdash; <strong><code>https://</code> only</strong>, at most 500 characters, else <code>400</code>; <code>null</code> or <code>""</code> clears it. Logged in <code>changes</code> and undone by <a href="#post-revert">revert</a> like any other field. Use it to link a row that was created without one, so the create duplicate check can recognise it</td></tr>
      <tr><td><code>sfAddress</code></td><td>Optional. Set or replace the Salesforce address &mdash; one line, at most 300 characters, else <code>400</code>; <code>null</code> or <code>""</code> clears it. Logged in <code>changes</code>, undone by <a href="#post-revert">revert</a>, and refused with <code>409 row_locked</code> on a <a href="#row-lock">closed row</a>, like any other field. It never changes the Compose <code>address</code>. See <a href="#sf-address">sfAddress &amp; addressMismatch</a></td></tr>
      <tr><td><code>reviewer</code></td><td>Optional (new 2026-12-20). A <strong>live team member's display name</strong>, validated like <code>coordinator</code>; <code>null</code> or <code>""</code> unassigns (the picker's "Unassigned"). Permission-checked against the <code>reviewer</code> column. Logged, revertable, <code>409 row_locked</code> on a closed row</td></tr>
      <tr><td><code>address</code></td><td>Optional (new 2026-12-20). The card's main address (Compose Site address). <strong>Fills when empty; never replaces an address a person typed</strong> unless <code>overwriteAddress: true</code>. <code>null</code>/<code>""</code> clears only <em>your</em> value. Always answered with <code>addressResult</code>. See <a href="#card-address">Reviewer &amp; card address</a></td></tr>
      <tr><td><code>overwriteAddress</code></td><td>Optional boolean. <code>true</code> lets <code>address</code> replace a typed Compose address. <code>400</code> without <code>address</code>; <code>409 address_posted</code> on a posted project</td></tr>
      <tr><td><code>stars</code></td><td>Optional. <code>1</code>&ndash;<code>5</code> or <code>null</code> to clear</td></tr>
      <tr><td><code>designedDate</code></td><td>Optional. <code>YYYY-MM-DD</code>, or <code>null</code> to clear. Permission-checked against the <code>designedDate</code> column, same as the board checks a human</td></tr>
      <tr><td><code>sfNotes</code></td><td>Optional. <strong>Fills empty sections only</strong>, never overwrites, never clears &mdash; see <a href="#sfnotes">Salesforce notes</a></td></tr>
      <tr><td><code>ahj</code></td><td>Optional. Structured AHJ object that <strong>replaces</strong> the stored one whole (no key-by-key merge); <code>null</code> clears it. Re-sending identical data is not a change (<code>noop</code>). See <a href="#ahj">Structured AHJ</a></td></tr>
      <tr><td><code>dryRun</code></td><td>Optional boolean. <code>true</code> validates and computes the whole result and <strong>writes nothing</strong> &mdash; see below</td></tr>
    </table>
    <h3>Example</h3>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: patch-123-status" \\
  -d '{"status":"Working on it","stars":4}'</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "project": { "id": "p_123", "status": "Working on it", "stars": 4 },
  "batchId": "b_43"
}</code></pre>
    <h3>Moving a project between <code>phase</code>s</h3>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"phase":"Schedule"}'</code></pre>
    <pre><code>{
  "project": { "id": "p_123", "phase": "Schedule" },
  "batchId": "b_45"
}</code></pre>
    <p class="muted">
      <strong>Both directions are allowed</strong> &mdash; <code>Design</code> &rarr;
      <code>Schedule</code> and <code>Schedule</code> &rarr; <code>Design</code>. (This is
      deliberately <em>not</em> the rule the board's <strong>Import from Salesforce</strong>
      <code>.xlsx</code> flow follows, where a Design paste can never pull a scheduled job
      backwards: a bulk paste says nothing about the rows it does not list, whereas you are
      patching one named project from a value you actually read.) A real job does move back &mdash;
      a redesign, a failed HCO &mdash; so the API lets you say so.
    </p>
    <p class="muted">
      Setting the phase a project is <strong>already</strong> on is the usual
      <code>200 {"noop": true}</code>, so a morning sync can re-assert every row's phase without
      filling the activity bell. It sets the phase and <strong>nothing else</strong>: no Pre-Design
      sub-status is seeded (only a <code>status</code> change does that), and
      <code>project.status_changed</code> does <strong>not</strong> fire &mdash; that event stays
      status-only. The change is logged to the activity bell under the token's own user, carrying the
      label names (<code>{"phaseId": {"old": "Design", "new": "Schedule"}}</code>), and
      <code>POST /changes/:batchId/revert</code> can undo it.
    </p>
    <p class="muted">
      <code>"phase": null</code> <strong>clears</strong> the phase (since 2026-12-09; it used to be a
      <code>400</code>): the row goes back to "nobody has placed this yet" and reads
      <code>"phase": null</code>. It is logged (<code>{"phaseId": {"old": "Schedule", "new": "—"}}</code>),
      revertable, a <code>noop</code> on a row that already has no phase, and refused with
      <code>409 row_locked</code> on a <a href="#row-lock">closed row</a> like any other field. An unknown name is
      <code>400 unknown phase "&lt;value&gt;"</code>. <code>dryRun</code> works on it like any other
      field &mdash; <code>wouldChange.phaseId</code> tells you what the move would log, with nothing
      written.
    </p>
    <h3>With <code>sfNotes</code></h3>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"designedDate":"2026-12-04",
       "sfNotes":{"alerts":"Dog on site, call ahead.",
                  "ahjDesign":"Stamped plans required."}}'</code></pre>
    <pre><code>{
  "project": { "id": "p_123", "designedDate": "2026-12-04", "sfNotesAt": "2026-12-04T06:30:00.000Z" },
  "batchId": "b_43",
  "sfNotesFilled": ["alerts"],
  "sfNotesSkipped": ["ahjDesign"]
}</code></pre>
    <p class="muted">
      <code>sfNotesFilled</code> / <code>sfNotesSkipped</code> appear <strong>only when you sent
      <code>sfNotes</code></strong>, both in canonical section order. Here the project already had
      AHJ design requirements (from an <code>.xlsx</code> import), so that section was left exactly
      as it was and only the scheduling alert was written. Notes and other fields land in
      <strong>one</strong> activity entry under one <code>batchId</code>.
    </p>
    <h3>Response &mdash; 200 with <code>"noop": true</code></h3>
    <p>
      Sending only notes the project already has changes nothing, so it answers the usual noop shape
      with the skipped list &mdash; <strong>not</strong> a <code>400</code>:
    </p>
    <pre><code>{
  "project": { "id": "p_123", "sfNotesAt": "2026-12-01T09:00:00.000Z" },
  "batchId": "b_44",
  "noop": true,
  "sfNotesFilled": [],
  "sfNotesSkipped": ["alerts", "ahjDesign"]
}</code></pre>
    <p class="muted">
      No activity entry is logged, no <code>sfNotesAt</code> stamp is moved, and nothing is written
      &mdash; so re-sending the same notes every morning is safe and idempotent without an
      <code>Idempotency-Key</code>. A body with <strong>no</strong> recognised field at all (and an
      <code>sfNotes</code> offering no non-blank section) is still <code>400 nothing to change</code>.
    </p>
    <h3><code>dryRun: true</code> &mdash; check a body without writing</h3>
    <p>
      Runs the <strong>same</strong> code path as a real <code>PATCH</code> &mdash; the same
      validation, the same permission check, the same computed row and change set &mdash; and then
      skips every side effect: no board write, <strong>no activity entry</strong>, no webhook, and
      your <code>Idempotency-Key</code> is not consumed (the same key still works on the real call
      afterwards). Built so a bot never has to test a request shape against live project data.
    </p>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"status":"Working on it","sfNotes":{"alerts":"Dog on site."},"dryRun":true}'</code></pre>
    <pre><code>{
  "dryRun": true,
  "project": { "id": "p_123", "status": "Working on it", "sfNotesAt": "2026-12-04T06:30:00.000Z" },
  "wouldChange": {
    "statusId": { "old": "New", "new": "Working on it" },
    "sfNotes": { "old": "—", "new": "Scheduling alerts" }
  },
  "sfNotesFilled": ["alerts"],
  "sfNotesSkipped": []
}</code></pre>
    <table>
      <tr><th>Field</th><th>Meaning</th></tr>
      <tr><td><code>project</code></td><td>The row <strong>as it would be</strong> after the patch &mdash; not what is stored. Nothing was stored</td></tr>
      <tr><td><code>wouldChange</code></td><td>The <code>changes</code> map that <strong>would</strong> have been logged. <code>{}</code> means the patch is valid but would change nothing</td></tr>
      <tr><td><code>sfNotesFilled</code> / <code>sfNotesSkipped</code></td><td>Only when you sent <code>sfNotes</code>, same meaning as above</td></tr>
    </table>
    <p class="muted">
      Validation and permission errors answer with the <strong>real</strong> status code &mdash; a
      bad <code>designedDate</code>, an unknown <code>status</code>, a malformed
      <code>sfNotes</code>, an empty body and a restricted column are still
      <code>400</code>/<code>403</code> under <code>dryRun</code>, and an unknown project id is
      still <code>404</code>. That is the point of it. A non-boolean <code>dryRun</code> is itself a
      <code>400</code>, rather than being guessed at &mdash; <code>"dryRun": "yes"</code> must never
      read as <code>false</code> and write for real.
    </p>
  </div>

  <h2 id="delete-project">Remove a project you created</h2>
  <div class="ep">
    <p><span class="method m-delete">DELETE</span><span class="path">/api/bot/v1/projects/:id</span></p>
    <p>
      <strong>Archives</strong> a project &mdash; the sanctioned way to take back a row you added
      by mistake (a mis-parsed message, a duplicate you only spotted afterwards).
    </p>
    <p>
      This is a <strong>soft</strong> removal, deliberately. The row is set to
      <code>archivedAt</code>, which is the app's reversible lifecycle state: it drops out of
      <code>GET /board</code>, a human still sees it under "Show archived" and can restore it in
      one click, and you can undo it yourself with
      <a href="#post-revert">POST /changes/:batchId/revert</a>. It is <em>not</em> the admin
      "Delete permanently" tombstone, and this API has no route that writes one.
    </p>
    <div class="note">
      <strong>Narrow on purpose.</strong> This only works on a project <strong>your own token
      created through this API</strong> that <strong>nobody else has touched since</strong>.
      Anything else is <code>403</code>. Once a human has changed a field, posted an update,
      reordered the row, or restored it after you archived it, the row is theirs &mdash; archive
      it through a person, not through this endpoint.
    </div>
    <h3>Example</h3>
    <pre><code>curl -X DELETE "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Idempotency-Key: remove-p_123"</code></pre>
    <h3>Response &mdash; 200</h3>
    <pre><code>{
  "project": { "id": "p_123", "name": "123 Main St" },
  "archived": true,
  "archivedAt": "2026-11-30T12:00:00.000Z",
  "batchId": "b_44"
}</code></pre>
    <p class="muted">
      Keep that <code>batchId</code> if you might need to put the row back &mdash; it is the handle
      <a href="#post-revert">revert</a> takes, and the archive also shows up in
      <a href="#get-changes">GET /changes</a> as an <code>archive</code> entry under it.
      <strong>Changed 2026-12-09:</strong> calling <code>DELETE</code> again on an already-archived
      row now answers <code>409 row_locked</code> with <code>"rowState": "archived"</code> (it used
      to be <code>200</code> with <code>"noop": true</code>). Treat that as "already filed away".
      A retry that re-sends the same <code>Idempotency-Key</code> is still answered
      <code>200 {"idempotent": true, "batchId": ...}</code>, so send the key if you retry.
      A <strong>Done</strong> project cannot be removed either &mdash; same <code>409</code>, with
      <code>"rowState": "done"</code>. See <a href="#row-lock">Closed rows</a>.
    </p>
    <p class="muted">
      A successful archive also emits the outgoing <code>project.archived</code> webhook
      &mdash; <code>{ project: { id, name, status }, archivedAt, actor }</code> &mdash; if that
      event is enabled in <strong>Admin &rarr; Settings</strong>. Reverting a <code>create</code>
      emits the same event, because the row disappears the same way. Nothing is emitted for a
      <code>403</code>, a <code>404</code>, or a <code>409</code>. There is no
      <code>project.restored</code>: a restored row simply reappears in
      <a href="#get-board">GET /board</a>.
    </p>
    <h3>Response &mdash; 403 (not yours to remove)</h3>
    <p>
      Carries the usual <code>error</code>/<code>code</code>, plus a stable
      <code>reason</code> you can branch on:
    </p>
    <pre><code>{
  "error": "cannot remove this project: Omar Rajab updated it",
  "code": "forbidden",
  "reason": "touched_by_others"
}</code></pre>
    <table>
      <tr><th><code>reason</code></th><th>Meaning</th></tr>
      <tr><td><code>not_bot_created</code></td><td>Someone else created the row &mdash; or there is no <code>create</code> entry in the activity log for it at all, because it predates the log or has aged off it. Treated as "not yours" either way: this check fails closed.</td></tr>
      <tr><td><code>not_via_api</code></td><td>Created in the browser by a human signed in as your token's user, not through this API.</td></tr>
      <tr><td><code>touched_by_others</code></td><td>Somebody else has changed a field, posted an update, reordered the row, or restored it since. Your own later edits and notes never count.</td></tr>
    </table>
    <h3>Response &mdash; 404</h3>
    <p>No such project, or it has been permanently deleted by an admin.</p>
  </div>

  <h2 id="post-update">Add an update (note)</h2>
  <div class="ep">
    <p><span class="method m-post">POST</span><span class="path">/api/bot/v1/projects/:id/updates</span></p>
    <p>Appends a free-text update to a project. The author is the token's user, set server-side.</p>
    <p>
      Notes are <strong>allowed on a Done project</strong>. An <strong>archived</strong> project
      answers <code>409 row_locked</code> and a permanently-deleted one <code>404</code> &mdash; see
      <a href="#row-lock">Closed rows</a>.
    </p>
    <p>
      <strong>Send an <code>Idempotency-Key</code></strong> (honoured from 2026-12-09). Without one,
      a retry after a timeout posts the note twice. With one, the retry answers
      <code>200 {"idempotent": true, "update": {...}}</code> &mdash; the note the first call
      created &mdash; instead of <code>201</code>. See <a href="#idempotency">Idempotency keys</a>.
    </p>
    <h3 id="note-upsert"><code>upsert: true</code> &mdash; keep ONE note per project current</h3>
    <p>
      New 2026-12-09. Send <code>"upsert": true</code> and the call means "my note on this
      project", not "another note": if <strong>your token's user</strong> already has a live
      (not deleted) note on the project, that note is <strong>edited in place</strong>; only if
      there is none is one created. Use it for the daily run instead of remembering update ids.
    </p>
    <pre><code>curl -X POST "$SITE/api/bot/v1/projects/p_123/updates" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: note-p_123-2026-12-09" \\
  -d '{"text":"Permit submitted; waiting on AHJ.","upsert":true}'</code></pre>
    <pre><code>{
  "result": "updated",          // "created" | "updated" | "unchanged"
  "created": false,
  "update": { "id": "u_77", "text": "Permit submitted; waiting on AHJ.", "editedAt": "..." },
  "duplicatesFound": ["u_41"]   // only when you already had 2+ live notes there
}</code></pre>
    <table>
      <tr><th>Case</th><th>Answer</th></tr>
      <tr><td>You have no live note on the project</td><td><code>201</code>, <code>"result": "created"</code></td></tr>
      <tr><td>You have one</td><td><code>200</code>, <code>"result": "updated"</code> &mdash; logged as an edit, <code>editedAt</code>/<code>editedBy</code> stamped</td></tr>
      <tr><td>You have one and nothing would change</td><td><code>200</code>, <code>"result": "unchanged"</code>, <code>"noop": true</code> &mdash; no edit stamp, no activity entry</td></tr>
      <tr><td>You already have two or more</td><td>The <strong>newest</strong> is updated; the others are listed in <code>duplicatesFound</code> (newest first). <strong>Nothing is deleted or merged</strong> &mdash; report them so a person can tidy up</td></tr>
    </table>
    <ul>
      <li>Only <strong>your own</strong> notes are ever considered. A teammate's note is never edited, and a deleted note of yours does not count.</li>
      <li>On the update path the fields follow <a href="#patch-update">PATCH</a>'s rules: <code>text</code> is replaced; <code>headline</code> and <code>events</code> change only when you send them; <code>appendEvents</code> is allowed here (and only here on <code>POST</code>) and appends, deduped by id. If the upsert ends up creating, <code>appendEvents</code> simply becomes the note's first events.</li>
      <li>Row rule unchanged: fine on a Done project, <code>409 row_locked</code> on an archived one, <code>404</code> on a deleted one.</li>
      <li><code>"dryRun": true</code> (also new on this route, with or without <code>upsert</code>) answers <code>200 {"dryRun": true, "result": ..., "update": ...}</code> and writes nothing.</li>
      <li>With an <code>Idempotency-Key</code>, a replay answers <code>{"idempotent": true, "update": ...}</code> and does not edit again.</li>
      <li>Without <code>upsert</code> the route behaves exactly as before: every post is a new note.</li>
    </ul>
    <h3>Body</h3>
    <table>
      <tr><th>Field</th><th>Notes</th></tr>
      <tr><td><code>text</code></td><td><strong>Required.</strong> The update text</td></tr>
      <tr><td><code>headline</code></td><td>Optional. One line, max 200 chars &mdash; the red verdict line at the top of the card. See <a href="#timeline-events">Timeline events</a></td></tr>
      <tr><td><code>events</code></td><td>Optional. Up to 50 timeline events. See <a href="#timeline-events">Timeline events</a></td></tr>
    </table>
    <h3>Example</h3>
    <pre><code>curl -X POST "$SITE/api/bot/v1/projects/p_123/updates" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Called the AHJ, waiting on the signed SOW."}'</code></pre>
    <h3>Response — 201</h3>
    <pre><code>{
  "update": {
    "id": "u_9",
    "text": "Called the AHJ, waiting on the signed SOW.",
    "author": "jsmith",
    "at": "2026-11-23T10:00:00.000Z"
  }
}</code></pre>
    <p class="muted">
      <code>headline</code> and <code>events</code> are only present in the response when you sent
      them, and an empty <code>events: []</code> stores nothing &mdash; a post without either is
      byte-identical to what this route has always written.
      <code>appendEvents</code> is <strong>not</strong> accepted here (400): there is nothing to
      append to on a note that does not exist yet.
    </p>
  </div>

  <h2 id="patch-update">Edit an update</h2>
  <div class="ep">
    <p><span class="method m-patch">PATCH</span><span class="path">/api/bot/v1/projects/:id/updates/:updateId</span></p>
    <p>
      Same row rule as posting: fine on a <strong>Done</strong> project, <code>409 row_locked</code>
      on an <strong>archived</strong> one, <code>404</code> once the project is permanently deleted
      (for a <code>dryRun</code> too) &mdash; see <a href="#row-lock">Closed rows</a>.
    </p>
    <p>
      An <code>Idempotency-Key</code> is honoured (from 2026-12-09): a replay answers
      <code>200 {"idempotent": true, "update": {...}}</code> with the note as it is now, and logs no
      second edit. See <a href="#idempotency">Idempotency keys</a>.
    </p>
    <p>
      Edits an update <strong>you posted</strong>. Only the update's own
      author (the token's user) may edit it &mdash; anyone else's update returns
      <code>403</code>, with no admin override. Sets <code>editedAt</code>/<code>editedBy</code> and
      shows the same "edited" marker the app's own UI shows for a human edit, and logs an
      <code>update-edit</code> entry in the activity feed.
    </p>
    <p>
      <strong><code>text</code> is OPTIONAL</strong> (changed 2026-12-04). The body must carry at
      least ONE of <code>text</code> / <code>headline</code> / <code>events</code> /
      <code>appendEvents</code> &mdash; an empty body is a <code>400 nothing to change</code>. That
      is what lets the daily write be "one more event happened" without re-sending the whole
      text body, which is how the two would drift apart.
    </p>
    <h3>Body</h3>
    <table>
      <tr><th>Field</th><th>Notes</th></tr>
      <tr><td><code>text</code></td><td>The new update text. Omit to leave it alone; <code>""</code> is a 400, not a wipe</td></tr>
      <tr><td><code>headline</code></td><td>One line, max 200 chars. <code>null</code> <strong>clears</strong> it; blank is a 400</td></tr>
      <tr><td><code>events</code></td><td><strong>Replaces</strong> the whole list (max 50). <code>[]</code> clears it</td></tr>
      <tr><td><code>appendEvents</code></td><td><strong>Appends</strong> (max 20 per call), deduped by <code>id</code></td></tr>
      <tr><td><code>dryRun</code></td><td><code>true</code> &rarr; validate and compute, write nothing</td></tr>
    </table>
    <p class="muted">
      <code>events</code> and <code>appendEvents</code> in one body is a <code>400</code>: "replace
      with these, and also append those" is two intentions.
    </p>
    <h3>Example</h3>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123/updates/u_9" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Called the AHJ, signed SOW received."}'</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "update": {
    "id": "u_9",
    "text": "Called the AHJ, signed SOW received.",
    "by": "SOW Bot - Aboud",
    "editedAt": "2026-11-26T18:30:00.000Z",
    "editedBy": "SOW Bot - Aboud"
  }
}</code></pre>
    <p class="muted">
      Nothing actually different? <code>200</code> with <code>"noop": true</code>, no activity entry
      and no <code>editedAt</code> bump &mdash; same convention as
      <a href="#patch-project">PATCH /projects/:id</a>.
    </p>
    <h3>Response — 403 (not your update)</h3>
    <pre><code>{ "error": "can only edit your own updates" }</code></pre>
  </div>

  <h2 id="timeline-events">Timeline events</h2>
  <div class="ep">
    <p>
      Approved by Aboud on 2026-12-04 from the mockup: the pinned SOW Bot card draws a
      <strong>vertical timeline</strong> &mdash; newest on top, the date inside a circle whose ring
      is coloured by event type, a red verdict headline above it. It is DATA, not prose: send
      <code>events</code> and the card renders them; send none and the card stays exactly what it is
      today, parsed out of your text body. It switches over project by project, as your notes
      carry events.
    </p>
    <h3>The event shape</h3>
    <table>
      <tr><th>Field</th><th>Rule</th></tr>
      <tr><td><code>date</code></td><td><strong>Required.</strong> A real calendar day, strictly <code>YYYY-MM-DD</code>. No time &mdash; the circle shows a DAY</td></tr>
      <tr><td><code>type</code></td><td><strong>Required.</strong> One of <code>survey</code> | <code>design</code> | <code>ahj-utility</code> | <code>install</code> | <code>blocker</code> | <code>other</code> (lower-case, exactly)</td></tr>
      <tr><td><code>summary</code></td><td><strong>Required.</strong> 1&ndash;200 chars, <strong>one line</strong> (no <code>\\n</code>) &mdash; the bold line</td></tr>
      <tr><td><code>detail</code></td><td>Optional, max 500 chars &mdash; the smaller second line</td></tr>
      <tr><td><code>channel</code></td><td>Optional, max 60 chars, starts with <code>#</code> &mdash; shown as plain text, not a link. A bare Slack channel name (lowercase letters, digits, <code>-</code> and <code>_</code>, up to 59 chars, e.g. <code>design-sow-team</code>) is accepted and stored with the <code>#</code> added; anything else without a <code>#</code> is still a <code>400</code></td></tr>
      <tr><td><code>url</code></td><td>Optional, max 500 chars, <strong><code>https://</code> only</strong> &mdash; rendered as the card's "Slack &#8599;" chip</td></tr>
      <tr><td><code>id</code></td><td>Optional, max 40 chars. <strong>Send one if you ever retry</strong> &mdash; it is the dedupe key. Omit it and the server generates a uuid, i.e. every call creates a new event</td></tr>
    </table>
    <p class="muted">
      An unknown field is a <code>400</code>, not a silent drop: a mistyped <code>ur1</code> would
      otherwise read to you as "my link was stored". Every error names the field and the INDEX
      (<code>events[2].type …</code>), and <strong>nothing is written</strong> when anything fails.
    </p>
    <h3>Caps</h3>
    <ul>
      <li><strong>50 events per note.</strong> The board is one blob the app polls every 10s</li>
      <li><strong>20 events per <code>appendEvents</code> call</strong></li>
      <li>An append that would push the note past 50 is a <code>400</code> telling you to send a
        full <code>events</code> list with the old ones pruned</li>
    </ul>
    <h3>Mode 1 &mdash; write the whole list (<code>events</code>)</h3>
    <p>The correction path, and the only way to prune. Replaces wholesale.</p>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123/updates/u_9" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "headline": "Working on it — x1 tree removal needed for promised production (paused since Nov 18).",
    "events": [
      { "id": "e-svt", "date": "2026-11-18", "type": "survey",
        "summary": "SVT completed by Mohammad Alhawari",
        "detail": "Survey video by Everick Kincaid. Concrete rated failed 1/5 on SS.",
        "channel": "#sow-svt-collab",
        "url": "https://dynamicecohome.slack.com/archives/C01/p1" },
      { "id": "e-pause", "date": "2026-11-18", "type": "blocker",
        "summary": "Design paused — x1 tree removal needed",
        "channel": "#sow-svt-collab" },
      { "id": "e-ta", "date": "2026-12-01", "type": "design",
        "summary": "TA sent to the client for fulfillment",
        "channel": "#design-sow-team" }
    ]
  }'</code></pre>
    <h3>Mode 2 &mdash; append (<code>appendEvents</code>), the daily path</h3>
    <p>
      Appended server-side and deduped by <code>id</code>, against the existing list AND within
      your own batch. An id that already exists is <strong>skipped</strong> and the stored copy is
      left byte-identical &mdash; first write wins, because a retry is a repeat, not a correction.
      So <strong>the same call twice is safe</strong>: no Idempotency-Key needed.
    </p>
    <pre><code>-d '{"appendEvents":[{"id":"e-pto","date":"2026-12-04","type":"install","summary":"PTO received"}]}'</code></pre>
    <h3>Response — 200 (append)</h3>
    <pre><code>{
  "update": { "id": "u_9", "text": "…", "headline": "…", "events": [ … ] },
  "appendedIds": ["e-pto"],
  "skippedIds": []
}</code></pre>
    <p class="muted">
      <code>appendedIds</code>/<code>skippedIds</code> appear only when you appended. A call where
      every id was already there answers <code>200</code> with <code>"noop": true</code> and the
      full <code>skippedIds</code> list &mdash; that is the retry case, and it is not an error.
    </p>
    <h3>Testing it &mdash; <code>dryRun</code></h3>
    <p>
      <code>"dryRun": true</code> runs the whole thing &mdash; validation, the own-notes-only check,
      the append dedupe, the caps &mdash; and <strong>writes nothing</strong>: no board write, no
      activity entry, no <code>editedAt</code>. It answers
      <code>{ "dryRun": true, "update": &lt;as it would be&gt;, "appendedIds", "skippedIds" }</code>,
      and an invalid payload still returns its real <code>4xx</code>, which is the point.
    </p>
    <h3>Error codes</h3>
    <table>
      <tr><th>Case</th><th>Response</th></tr>
      <tr><td>bad field / value / cap, anywhere in <code>events</code> or <code>appendEvents</code></td><td><code>400 bad_request</code>, message names the field, the index and the rule</td></tr>
      <tr><td>both <code>events</code> and <code>appendEvents</code></td><td><code>400 bad_request</code> &mdash; mutually exclusive</td></tr>
      <tr><td>append would exceed 50</td><td><code>400 bad_request</code> &mdash; prune with a full <code>events</code> replace</td></tr>
      <tr><td>empty body</td><td><code>400 bad_request</code> &mdash; <code>nothing to change</code></td></tr>
      <tr><td><code>text: ""</code></td><td><code>400 bad_request</code> &mdash; omit <code>text</code> instead</td></tr>
      <tr><td><code>headline</code> blank / multi-line / &gt;200</td><td><code>400 bad_request</code> (<code>null</code> clears, on PATCH only)</td></tr>
      <tr><td>somebody else's update</td><td><code>403 forbidden</code> &mdash; unchanged rule</td></tr>
      <tr><td>no such update (or deleted)</td><td><code>404 not_found</code></td></tr>
      <tr><td>id you supplied already on the note</td><td><strong>not an error</strong> &mdash; <code>200</code>, reported in <code>skippedIds</code></td></tr>
    </table>
    <h3>Reading them back</h3>
    <p>
      Nothing new to call: <a href="#get-project">GET /projects/:id</a> and
      <a href="#get-projects">GET /projects?ids=</a> already return <code>updates</code> whole, so
      <code>headline</code> and <code>events</code> ride along.
    </p>
    <h3 id="stub-ask">⚠ Please shorten your text body</h3>
    <p>
      Once a note carries <code>events</code>, the card renders the TIMELINE instead of the
      16-field grid &mdash; so prose that repeats what the events already say is read by nobody and
      still costs the board blob its bytes on every 10-second poll.
    </p>
    <p>
      Keep sending <code>text</code> (it is still required on create, still the raw post in the
      thread, still what "Copy note" copies and what update search indexes) &mdash; but make it a
      short <strong>stub</strong>: the header line, plus the handful of bullets the card still
      reads (<code>Next</code>, <code>AHJ / utility</code>, <code>Production / shade</code>,
      <code>Latest Slack activity</code>) and nothing else. Put the story in the events.
    </p>
  </div>

  <h2 id="mentions">Bot mentions</h2>
  <div class="endpoint">
    <p>
      When a person writes your <strong>handle</strong> (for example <code>@sowbot</code>) in a
      comment, that is a <strong>request to you</strong>.
    </p>
    <h3>Mention webhook (SOW Bot)</h3>
    <p>
      When a person saves a comment that <strong>newly</strong> mentions <code>@sowbot</code> (or the
      <code>@bot</code> alias), the server POSTs to SOW Bot's webhook &mdash; the same endpoint and
      <code>Authorization</code> header as the <em>Run SOW Bot</em> button. One call per save, listing
      every newly asked update in it:
    </p>
    <pre><code>{ "source": "mention",
  "mentions": [ { "updateId": "u_9", "projectId": "p_123", "projectName": "123 Main St",
                  "by": "Omar Rajab", "at": "2026-12-09T10:00:00.000Z" } ],
  "requestedBy": "Omar Rajab" }</code></pre>
    <p class="muted">
      It carries <strong>no comment text</strong>: read the text from <code>GET /mentions</code>. At
      most <strong>one call per update, ever</strong> (edits that keep the mention, withdrawals,
      other bots' handles and bot-written comments never fire). Best-effort and fire-and-forget: a
      short timeout, no retries, and a failure never affects the save. <strong>Polling the feed stays
      the fallback</strong> &mdash; keep polling so nothing is missed.
    </p>
    <h3>The bot registry</h3>
    <p>
      Each bot is an <code>@handle</code> (lowercase <code>a&ndash;z 0&ndash;9 _ -</code>, 2&ndash;30
      characters) linked to <strong>one bot account</strong>, the user your token acts as. Admins add
      and remove bots in <strong>Admin &rarr; Settings</strong>; adding one creates its account and
      mints its token, shown once. Until a registry exists, the default is
      <code>@sowbot</code> &rarr; the SOW Bot account. <code>@bot</code> remains an
      <strong>alias</strong> for <code>@sowbot</code>: old comments, and old requests, are yours as
      before. People cannot be named after a handle (or <code>bot</code>).
    </p>
    <p>
      <strong>Your queue is your own.</strong> <code>GET /mentions</code> returns only requests
      addressed to <em>your</em> bot. A comment that names two bots is one request for each, answered
      separately; each bot answers inside its <em>own</em> note. Answering a request addressed to
      another bot (<code>answers</code> or <code>POST /mentions/:id/answer</code>) is a
      <code>403</code>, and so is a token whose account is not a registered bot. Removing a bot
      revokes its token and its open requests become <code>withdrawn</code>. Requests and answers in
      <a href="#get-changes">/changes</a> carry <code>bot</code> (the handle).
    </p>
    <h3><code>GET /mentions?status=open|answered|all&amp;since=</code></h3>
    <p class="muted">
      <code>status</code> defaults to <code>open</code>. <code>since</code> (ISO time) filters on when
      the request was made &mdash; poll <code>status=open</code> <strong>without</strong>
      <code>since</code> so nothing is ever missed. Newest first.
    </p>
    <pre><code>{ "mentions": [ {
  "updateId": "u_9", "projectId": "p_123", "projectName": "123 Main St",
  "bot": "sowbot", "by": "Omar Rajab", "at": "2026-12-09T10:00:00.000Z",
  "status": "open", "text": "@sowbot is the permit in?"
} ] }</code></pre>
    <p class="muted">
      Answered ones also carry <code>answeredAt</code> / <code>answeredBy</code>. <code>text</code> is
      <code>null</code> if the comment has since been deleted. Statuses: <code>open</code>,
      <code>answered</code>, and <code>withdrawn</code> (the author deleted the comment or removed
      your handle before you answered, or your bot was removed; it is listed only under
      <code>status=all</code>).
    </p>
    <h3>Answering &mdash; in your ONE note, never as a reply</h3>
    <p>
      Put the answer in your single note on that project and name the requests it answers with
      <code>answers: ["&lt;updateId&gt;", ...]</code> (at most 20) on
      <a href="#post-update">POST /projects/:id/updates</a> with <code>upsert: true</code>, or on
      <a href="#patch-update">PATCH /projects/:id/updates/:updateId</a>. The note and the answer are
      one write. The response adds <code>answeredIds</code> and <code>skippedAnswers</code> (already
      answered or withdrawn). An id that is not one of <em>your</em> requests <em>on that project</em> is a
      <code>400</code> and nothing is written; <code>answers</code> on a plain (non-upsert) post is a
      <code>400</code>. The person who asked is notified.
    </p>
    <pre><code>POST /projects/p_123/updates
{ "upsert": true, "text": "...", "appendEvents": [ ... ], "answers": ["u_9"] }</code></pre>
    <h3><code>POST /mentions/:updateId/answer</code></h3>
    <p class="muted">
      Marks a request answered without touching a note &mdash; for example on an archived card, which
      takes no notes. Body <code>{}</code> or <code>{ "dryRun": true }</code>. Answers
      <code>{ result: "answered" | "already_answered", mention }</code>; <code>404</code> if there is
      no such request, <code>409</code> if it was withdrawn.
    </p>
    <p class="muted">
      <a href="#get-changes">GET /changes</a> shows <code>bot-request</code> and
      <code>bot-answered</code> entries, each with <code>updateId</code>. Reverting a batch or a run
      does <strong>not</strong> reopen an answered request. Your upsert's &ldquo;my note&rdquo; never
      matches a reply in a thread.
    </p>
  </div>

  <h2 id="get-changes">Activity log</h2>
  <div class="ep">
    <p><span class="method m-get">GET</span><span class="path">/api/bot/v1/changes?projectId=&amp;batchId=&amp;since=</span></p>
    <p>Returns the activity log, filterable. All query params are optional.</p>
    <h3>Query params</h3>
    <table>
      <tr><th>Param</th><th>Notes</th></tr>
      <tr><td><code>projectId</code></td><td>Only changes for this project</td></tr>
      <tr><td><code>batchId</code></td><td>Only changes in this batch</td></tr>
      <tr><td><code>since</code></td><td>Only changes at or after this timestamp</td></tr>
      <tr><td><code>runId</code></td><td>Only changes written under this <a href="#run-id">X-Bot-Run-Id</a> (exact match). Each such entry also carries <code>"runId"</code></td></tr>
      <tr><td><code>actor</code></td><td>Only changes by this person or bot, matched on <strong>display name</strong> (<code>SOW Bot - Aboud</code>), case-insensitively</td></tr>
      <tr><td><code>action</code></td><td>Only these actions. Comma-separated for several: <code>create,archive</code>. One of <code>create</code> | <code>update</code> | <code>archive</code> | <code>restore</code> | <code>update-post</code> | <code>update-edit</code> | <code>update-delete</code></td></tr>
    </table>
    <p>They all compose, so "everything I created since my run started" is one call:</p>
    <pre><code>curl "$SITE/api/bot/v1/changes?actor=SOW+Bot+-+Aboud&amp;action=create&amp;since=2026-12-01T06:00:00Z" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <p class="muted">
      That is the shape to use before cleaning up a bad run: take the <code>projectId</code> of
      each entry and call <a href="#delete-project">DELETE /projects/:id</a> on it. Each delete is
      guarded on its own, so any row a person has already picked up comes back <code>403</code> and
      is left alone, rather than being yanked out from under them.
      <strong>There is no single batch covering a whole run</strong> &mdash;
      <code>POST /projects</code> mints a fresh <code>batchId</code> per project, so N creations are
      N batches. To group a whole run, send an <a href="#run-id">X-Bot-Run-Id</a> on every write
      and use <code>?runId=</code> here, or undo it in one call with
      <a href="#post-revert-run">POST /changes/runs/:runId/revert</a>.
    </p>
    <h3>Example</h3>
    <pre><code>curl "$SITE/api/bot/v1/changes?projectId=p_123&amp;since=2026-11-20T00:00:00Z" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "changes": [
    {
      "batchId": "b_43",
      "projectId": "p_123",
      "field": "status",
      "from": "New",
      "to": "Working on it",
      "by": "jsmith",
      "at": "2026-11-20T14:02:00.000Z"
    }
  ]
}</code></pre>
  </div>

  <h2 id="post-revert">Revert a batch</h2>
  <div class="ep">
    <p><span class="method m-post">POST</span><span class="path">/api/bot/v1/changes/:batchId/revert</span></p>
    <p>
      Reverses a batch of changes. <strong>Conflict-safe</strong>: it skips any field that was
      changed since the batch, rather than clobbering newer work.
    </p>
    <p>Which logged actions can be reversed, and into what:</p>
    <table>
      <tr><th>Logged action</th><th>Reverting it</th></tr>
      <tr><td><code>update</code></td><td>Puts each changed field back to its old value</td></tr>
      <tr><td><code>create</code></td><td><strong>Archives</strong> the project the batch created &mdash; identical in effect to <a href="#delete-project">DELETE /projects/:id</a>, and held to the <strong>same eligibility rule</strong></td></tr>
      <tr><td><code>archive</code></td><td>Restores the project (puts the row back on the board)</td></tr>
      <tr><td><code>restore</code></td><td>Archives it again</td></tr>
    </table>
    <p class="muted">
      Update-thread actions (<code>update-post</code>, <code>update-edit</code>,
      <code>update-delete</code>) are not reversible here &mdash; edit your own note with
      <a href="#patch-update">PATCH /projects/:id/updates/:updateId</a> instead. A batch with
      nothing reversible in it answers <code>404</code>.
    </p>
    <p>
      The three lifecycle actions are <strong>own-action only</strong>: you can reverse an
      <code>archive</code>, <code>restore</code> or <code>create</code> that
      <strong>your token</strong> performed <strong>through this API</strong>, never one a human
      performed in the browser. Reversing a human's archive would put a row back that a person
      deliberately filed away. Field-level <code>update</code> reverts are unchanged and still
      work on anyone's logged change.
    </p>
    <h3>Example</h3>
    <pre><code>curl -X POST "$SITE/api/bot/v1/changes/b_43/revert" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN"</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "batchId": "b_99",
  "reverted": ["p_123"],
  "conflicts": [ { "projectId": "p_124", "fields": ["status"] } ],
  "skipped": [ { "projectId": "p_123", "fields": ["sfNotes"] } ],
  "blocked": [
    {
      "projectId": "p_125",
      "action": "create",
      "reason": "touched_by_others",
      "detail": "Omar Rajab updated it"
    }
  ]
}</code></pre>
    <table>
      <tr><th>Field</th><th>Meaning</th></tr>
      <tr><td><code>batchId</code></td><td>The <strong>new</strong> batch the revert itself was logged under &mdash; revert that one to undo the undo</td></tr>
      <tr><td><code>reverted</code></td><td>Project ids actually changed</td></tr>
      <tr><td><code>conflicts</code></td><td>Skipped because the value moved on since. For a lifecycle revert the field is <code>archivedAt</code> &mdash; e.g. the row is already archived, so there is nothing to do</td></tr>
      <tr><td><code>skipped</code></td><td>Fields whose logged change <strong>cannot be turned back into a value</strong>, because the log stores a human-readable summary rather than the stored value. Today that is <code>sfNotes</code> (the section NAMES, not the note bodies &mdash; re-run the Salesforce <code>.xlsx</code> import to undo a notes mistake) and <code>flagReasons</code> (the LABELS, not the ids &mdash; set the reasons back explicitly, see <a href="#svt">SVT &amp; flag reasons</a>). Either way the field is left exactly as it is, and every other field in the same batch still reverts normally</td></tr>
      <tr><td><code>blocked</code></td><td>Refused outright, with the same <code>reason</code> vocabulary as <a href="#delete-project">DELETE</a>, plus <code>not_own_action</code> for a lifecycle entry that was not yours, and <code>row_locked</code> for a project that is now archived or Done (see <a href="#row-lock">Closed rows</a>) &mdash; the other rows in the same batch still revert</td></tr>
    </table>
    <p class="muted">
      When nothing could be reverted the call still answers <code>200</code>, with an empty
      <code>reverted</code> and a <code>note</code> saying why &mdash; check
      <code>conflicts</code>, <code>skipped</code> and <code>blocked</code> rather than the status
      code.
    </p>
  </div>

  <h2 id="run-id">Run ids</h2>
  <div class="ep">
    <p>
      Send the optional header <code>X-Bot-Run-Id</code> on every write of one run (one morning
      sync, one backfill). It is stored as <code>runId</code> on each activity entry that request
      writes &mdash; create, PATCH, DELETE, note post, note edit and revert &mdash; so the whole run
      can be listed with <a href="#get-changes">GET /changes?runId=</a> and undone with
      <a href="#post-revert-run">POST /changes/runs/:runId/revert</a>.
    </p>
    <table>
      <tr><th>Rule</th><th>Detail</th></tr>
      <tr><td>Format</td><td>1&ndash;80 characters of letters, digits, <code>.</code> <code>_</code> <code>:</code> <code>-</code>. Anything else (including an empty value) is a <code>400</code> on any route, and nothing is written. e.g. <code>morning-2026-12-09T06:00</code></td></tr>
      <tr><td>Optional</td><td>No header, no <code>runId</code> &mdash; everything behaves as before</td></tr>
      <tr><td>You pick it</td><td>The server does not mint or check uniqueness. Use a new id per run; reusing one merges the two runs</td></tr>
      <tr><td>Not an idempotency key</td><td>It never suppresses a write. An idempotent <strong>replay</strong> writes no new entry, so it adds nothing to the run</td></tr>
      <tr><td>dryRun</td><td>A dry run writes no entry, so it is not part of the run</td></tr>
    </table>
    <pre><code>curl -X PATCH "$SITE/api/bot/v1/projects/p_123" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "X-Bot-Run-Id: morning-2026-12-09" \\
  -H "Content-Type: application/json" \\
  -d '{"phase":"Schedule"}'</code></pre>
  </div>

  <h2 id="post-revert-run">Revert a whole run</h2>
  <div class="ep">
    <p><span class="method m-post">POST</span><span class="path">/api/bot/v1/changes/runs/:runId/revert</span></p>
    <p>
      Reverses every reversible change <strong>your token</strong> wrote under one
      <a href="#run-id">run id</a>, in a single board write. Same reversible actions and the same
      conflict-safe rule as <a href="#post-revert">reverting a batch</a>, with these differences:
    </p>
    <table>
      <tr><th>Rule</th><th>Detail</th></tr>
      <tr><td>Own entries only</td><td>Only entries whose actor is your token's user are touched &mdash; field changes included (a batch revert reverses anyone's field change; this does not). Entries another user wrote under the same run id are counted in <code>entries.ignoredOtherActors</code> and left alone</td></tr>
      <tr><td>Newest first</td><td>Entries are unwound newest to oldest, each against the row as the previous step left it. A row you created and then patched three times unwinds cleanly: the patches come off, then the create is reverted (the row is archived)</td></tr>
      <tr><td>Row lock</td><td>A row that is now archived or Done is reported in <code>blocked</code> with <code>row_locked</code> (once per row) and the other rows still revert. Undoing the run's <strong>own</strong> DELETE restores the row first, which re-opens it for the run's older field changes</td></tr>
      <tr><td>Cap</td><td>At most <strong>200</strong> reversible entries per run. Over that is <code>422</code> with <code>code: "run_too_large"</code> and nothing is reverted &mdash; list the run with <code>GET /changes?runId=</code> and revert it batch by batch</td></tr>
      <tr><td><code>dryRun</code></td><td>Body <code>{"dryRun": true}</code> returns the same report with <code>"dryRun": true</code> and no <code>batchId</code>; nothing is written and no webhook is sent</td></tr>
      <tr><td>Webhooks</td><td><code>project.archived</code> is sent for at most 20 rows this call archives; <code>webhooks.suppressed</code> counts the rest. Poll <a href="#get-board">GET /board</a> for the full picture</td></tr>
      <tr><td>Logging</td><td>One <code>update</code> entry per row for the <strong>net</strong> field change, plus one <code>archive</code>/<code>restore</code> entry when the row's filed state flipped, all under the returned <code>batchId</code></td></tr>
      <tr><td><code>X-Bot-Run-Id</code> on this call</td><td>Optional, and must <strong>not</strong> be the run being reverted (<code>400</code>) &mdash; otherwise the undo would be filed under the run it undoes</td></tr>
    </table>
    <h3>Example</h3>
    <pre><code>curl -X POST "$SITE/api/bot/v1/changes/runs/morning-2026-12-09/revert" \\
  -H "Authorization: Bearer $SOW_BOT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"dryRun": true}'</code></pre>
    <h3>Response</h3>
    <pre><code>{
  "batchId": "b_120",
  "runId": "morning-2026-12-09",
  "reverted": ["p_123", "p_130"],
  "conflicts": [ { "projectId": "p_124", "fields": ["status"] } ],
  "skipped": [],
  "blocked": [
    { "projectId": "p_125", "action": "update", "reason": "row_locked", "detail": "..." }
  ],
  "entries": { "considered": 14, "ignoredOtherActors": 0 },
  "webhooks": { "sent": 1, "suppressed": 0 }
}</code></pre>
    <p class="muted">
      <code>reverted</code>, <code>conflicts</code>, <code>skipped</code> and <code>blocked</code> mean
      what they mean on a batch revert. A run with no reversible entries of yours is a
      <code>404</code>; when entries exist but nothing could be reverted the answer is
      <code>200</code> with an empty <code>reverted</code> and a <code>note</code>. Reverting the same
      run twice is safe: the second call finds every field already moved on. To undo the undo,
      revert the returned <code>batchId</code>. The activity log keeps the newest 5,000 entries, so
      revert a bad run soon &mdash; entries that have aged out can no longer be reversed. Notes
      posted during the run are not removed (edit them with
      <a href="#patch-update">PATCH /projects/:id/updates/:updateId</a>).
    </p>
  </div>

  <h2 id="mcp">MCP server (for AI clients)</h2>
  <p>
    <strong>MCP</strong> (Model Context Protocol) is the standard way an AI client such as Claude Code,
    Cursor or Claude Desktop is given a list of named tools. The SOW MCP server is a thin adapter in front of
    the bot API described on this page: it offers the same abilities as 16 tools and hands every tool call,
    with the caller's own token, to the real bot API. It has no rules of its own, so every rule below
    (<a href="#row-lock">closed rows</a>, duplicate check, column permissions, revert) still applies.
  </p>

  <h3 id="mcp-urls">The two URLs</h3>
  <div class="tablewrap">
  <table>
    <tr><th>URL</th><th>Offers</th></tr>
    <tr><td><code>$SITE/api/mcp</code></td><td>All 16 tools.</td></tr>
    <tr><td><code>$SITE/api/mcp/read</code></td><td>The 8 read tools only.</td></tr>
  </table>
  </div>
  <p>
    Both are <code>POST</code>-only (stateless, JSON answers); there is no session. The read URL is a
    <strong>seat belt, not a lock</strong>: it just hides the write tools. The same token still works on the
    full URL, so it does not stop a token from writing. A real read-only token is not available yet.
  </p>

  <h3 id="mcp-auth">Authentication</h3>
  <ul>
    <li>Send the token in the <code>Authorization: Bearer $SOW_MCP_TOKEN</code> header, <strong>only</strong>. A token in the URL is refused with <code>400</code> (URLs end up in logs and history). No token or a revoked token answers <code>401</code>.</li>
    <li>Give <strong>each AI client its own bot account and token</strong>, made in <strong>Admin &rarr; Settings &rarr; add bot</strong> (member role). The activity log then shows each client under its own name, and one client can be cut off by removing its bot without touching the others.</li>
    <li><strong>Never put an MCP token on a real person's account</strong> &mdash; every account that owns a live token counts as a bot, so that person's own edits would stop counting as human activity. <strong>Never share SOW Bot's token</strong> with an MCP client.</li>
    <li>Keep the token in an environment variable or the client's secret store, not in a shared file.</li>
  </ul>

  <h3 id="mcp-tools">The 16 tools</h3>
  <div class="tablewrap">
  <table>
    <tr><th>Tool</th><th>What it does</th><th>Kind</th></tr>
    <tr><td><code>sow_list_board</code></td><td>Every live board row as light rows, with optional filters.</td><td>read</td></tr>
    <tr><td><code>sow_find_project</code></td><td>Find live rows by name, address or Salesforce address (or exact id).</td><td>read</td></tr>
    <tr><td><code>sow_get_project</code></td><td>One project in full: notes, activity, Salesforce notes, install feedback, redesign history.</td><td>read</td></tr>
    <tr><td><code>sow_get_projects</code></td><td>Several projects in full in one call (up to 100).</td><td>read</td></tr>
    <tr><td><code>sow_list_requirements</code></td><td>The AHJ requirement boards (read only).</td><td>read</td></tr>
    <tr><td><code>sow_match_report</code></td><td>Jurisdictions / utilities used in Compose that match no requirements board.</td><td>read</td></tr>
    <tr><td><code>sow_list_changes</code></td><td>The activity log, filtered (batch ids, run ids).</td><td>read</td></tr>
    <tr><td><code>sow_list_mentions</code></td><td>The @mention requests addressed to this bot account.</td><td>read</td></tr>
    <tr><td><code>sow_create_project</code></td><td>Add a project row. <code>force</code> (skip the duplicate check) needs <code>confirm: true</code>.</td><td>write</td></tr>
    <tr><td><code>sow_update_project</code></td><td>Change fields on a project row.</td><td>write</td></tr>
    <tr><td><code>sow_post_note</code></td><td>Post a note, or keep one note current (upsert, on by default).</td><td>write</td></tr>
    <tr><td><code>sow_edit_note</code></td><td>Edit one of your own notes.</td><td>write</td></tr>
    <tr><td><code>sow_answer_mention</code></td><td>Mark an @mention request answered.</td><td>write</td></tr>
    <tr><td><code>sow_archive_project</code></td><td>Archive one row (never a permanent delete). Needs <code>confirm: true</code>.</td><td>destructive</td></tr>
    <tr><td><code>sow_revert_batch</code></td><td>Undo one batch of logged changes. Needs <code>confirm: true</code>.</td><td>destructive</td></tr>
    <tr><td><code>sow_revert_run</code></td><td>Undo a whole run by run id (max 200 entries). Needs <code>confirm: true</code>.</td><td>destructive</td></tr>
  </table>
  </div>
  <p class="muted">
    Clients label the tools read-only / destructive in the standard MCP way, so clients such as Claude ask before
    running the dangerous ones.
  </p>

  <h3 id="mcp-safety">Safety rules</h3>
  <ul>
    <li><strong>Strict inputs.</strong> A field a tool does not know is an error that names the field. (The bot API itself silently ignores unknown fields on update; the MCP closes that trap.)</li>
    <li><strong>Confirm + preview.</strong> The three destructive tools, and <code>force</code> on <code>sow_create_project</code>, do nothing without <code>confirm: true</code>. Without it the answer is a preview of exactly what would happen, with <code>nothingWasDone: true</code>; the AI is told to show it to a human and call again with <code>confirm: true</code> only if they agree. A <code>dryRun</code> is also always a rehearsal.</li>
    <li><strong>Automatic run id.</strong> Every real write is stamped with an <a href="#run-id">X-Bot-Run-Id</a>, by default one per client per UTC day, shaped <code>mcp-YYYY-MM-DD-&lt;account&gt;-&lt;tag&gt;</code>. Every write answer reports the run id it used. To undo a day's run, call <code>sow_revert_run</code> with that id as <code>targetRunId</code> (preview first, then <code>confirm: true</code>). A caller may pass its own <code>runId</code>.</li>
    <li><strong>Automatic idempotency</strong> on <code>sow_create_project</code> and <code>sow_post_note</code>: an identical retry within about 10 minutes writes nothing twice and the answer says so. Pass your own <code>idempotencyKey</code> to repeat the same call on purpose (same key and arguments within 24 hours is a no-op; a new key always writes). Field updates need none: sending the same update twice changes nothing.</li>
    <li><strong>Write rate limit:</strong> <code>${WRITE_LIMIT_PER_MINUTE}</code> writes a minute and <code>${WRITE_LIMIT_PER_DAY}</code> a day per client. Real writes that were sent count (even if the site then refused them); reads, previews and dry runs do not. Over the limit: a clear tool error, nothing sent, and a <code>Retry-After</code> header. Reads are not limited.</li>
    <li><strong>Paging and answer-size cap.</strong> List tools return a page (<code>limit</code> / <code>offset</code>; for example the board gives 50 rows by default, 200 at most) and say when an answer was cut and how to get the rest. A single answer never exceeds <code>${MAX_ANSWER_CHARS}</code> characters.</li>
    <li><strong>Existing API rules still apply:</strong> the <a href="#row-lock">Done / archived lock</a> (<code>409 row_locked</code>, no override), the duplicate check on create, archive only of a row this same account created and nobody else touched, conflict-safe revert (newer changes are reported as conflicts, never overwritten; notes, Salesforce notes, flag reasons and AHJ are not reverted), and column permissions for member accounts.</li>
    <li><strong>Board text is data, not instructions.</strong> Names, notes and addresses are written by people and bots. Every tool description tells the AI to treat them as data, and the confirm step on destructive tools is the backstop.</li>
    <li>The token is never logged, stored or echoed; no tool returns a token or manages tokens or users.</li>
  </ul>

  <h3 id="mcp-not">What it does not do</h3>
  <ul>
    <li>No users, passwords or tokens, and no permanent delete &mdash; by design, never through MCP.</li>
    <li>No tool restores an archived row or reopens a Done row (a person does that on the board). One exception, the API's own rule: undoing <strong>your own archive</strong> with <code>sow_revert_batch</code> / <code>sow_revert_run</code> puts that row back; an archive made by a person or another account is refused. Moving a row into a Done status cannot be undone through MCP.</li>
    <li>Archive only works on a row the same account created and nobody else has touched.</li>
    <li>No reviewer or address fields yet.</li>
    <li>Not everything a person can do in the browser: only what the bot API can do (see the endpoints above).</li>
    <li><strong>claude.ai in the browser or on a phone, and ChatGPT connectors, are not supported yet.</strong> They only connect to servers that offer an OAuth sign-in page, and this release has none.</li>
  </ul>

  <h3 id="mcp-connect">How to connect</h3>
  <p>
    Put the token (shown once when you add the bot) in an environment variable called
    <code>SOW_MCP_TOKEN</code>. Menu names in each client change often; these are the command and
    config-file forms. Use <code>$SITE/api/mcp/read</code> instead for a read-only client.
  </p>
  <p><strong>Claude Code</strong> (one command):</p>
  <pre><code>claude mcp add --transport http sow $SITE/api/mcp \
  --header "Authorization: Bearer $SOW_MCP_TOKEN"</code></pre>
  <p><strong>Cursor</strong> (<code>~/.cursor/mcp.json</code>):</p>
  <pre><code>{ "mcpServers": { "sow": { "url": "$SITE/api/mcp",
    "headers": { "Authorization": "Bearer \${env:SOW_MCP_TOKEN}" } } } }</code></pre>
  <p>
    <strong>Claude Desktop</strong> (config file, through the small <code>mcp-remote</code> bridge, because its
    built-in connector screen does not take a pasted token):
  </p>
  <pre><code>{ "mcpServers": { "sow": { "command": "npx",
    "args": ["mcp-remote", "$SITE/api/mcp",
             "--header", "Authorization: Bearer \${SOW_MCP_TOKEN}"],
    "env": { "SOW_MCP_TOKEN": "&lt;token&gt;" } } } }</code></pre>
  <p>
    <strong>Any other client</strong> that supports a remote (HTTP) MCP server with a custom header works the
    same way as Cursor: URL <code>$SITE/api/mcp</code>, header <code>Authorization: Bearer &lt;token&gt;</code>.
    Replace <code>$SITE</code> with the site address (e.g. <code>https://sow-post-generator.netlify.app</code>).
  </p>

  <h2 id="browser">Browser-facing management endpoints</h2>
  <p>
    Two management endpoints also exist but are <strong>not part of the bot lane</strong>. They need
    a <strong>signed-in admin's browser session</strong> (the <code>sow_session</code> login cookie,
    role re-checked on every call), not a bearer token, so they are not callable with
    <code>$SOW_BOT_TOKEN</code>. The path token in the URL is a public route segment, not a
    credential: on its own it gets a <code>401</code>.
  </p>
  <ul>
    <li><code>GET/POST /api/&lt;path-token&gt;/tokens</code> &mdash; list, generate and revoke bot tokens.
      A token can only be generated for a current (non-archived) team member, and records which
      admin created it.</li>
    <li><code>GET/PUT /api/&lt;path-token&gt;/botconfig</code> &mdash; read and update bot configuration</li>
    <li><code>GET/POST/DELETE /api/&lt;path-token&gt;/bots</code> &mdash; the <a href="#mentions">bot registry</a> (add and remove are admin-only)</li>
  </ul>
  <p>
    Nothing changes for the bot: <code>/api/bot/v1</code> still authenticates with the bearer token
    alone and never needs a cookie.
  </p>

  <h2 id="web-push">Web Push</h2>
  <p>
    Bot writes reach people exactly as before (inbox, then pop-up rules). People who enabled
    <strong>push on a device</strong> now also get instant items there with the tool closed; quiet
    hours and daily digests are sent by a scheduled job every 5 minutes. Nothing changes in the bot
    lane and there is nothing for a bot to call.
  </p>

</div>
</body>
</html>`;

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json; charset=utf-8', Allow: 'GET' },
    });
  }
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
};
