# Connecting an AI to the SOW board (MCP)

For Aboud. Plain language, no programming needed beyond pasting a command.

> **The server only works once this branch (`feat/mcp-server`) is deployed.**
> Until then the address below does not exist. Menu and button names inside
> each AI program change over time, so if something is called slightly
> differently on your screen, look for the same idea. The exact technical
> reference is on the public page `/api/docs` (section "MCP server").

## What this is

An MCP server lets an AI program (Claude Code, Cursor, Claude Desktop, ...) read
and change the SOW board through 16 named tools. It sits in front of the same
bot API that SOW Bot uses, so every rule you already have (Done rows locked,
duplicate check, column permissions, undo) still applies.

Two addresses (replace `SITE` with the site address, e.g.
`https://sow-post-generator.netlify.app`):

| Address | Gives the AI |
|---|---|
| `SITE/api/mcp` | all 16 tools (read, write, archive/undo) |
| `SITE/api/mcp/read` | the 8 read tools only |

The read-only address is a **seat belt, not a lock**: the same token also works
on the full address. It hides the write tools; it does not stop a token.

## 1. Make a bot account and token for each AI

Do this once **per AI program** (one for Claude Code, another for Cursor, ...).

1. In the site go to **Admin > Settings** and use **Add bot**.
2. Give it its own name (for example `claude-code`, `cursor`, `claude-desktop`).
   Use the **member** role, so it is held to the same column permissions as the team.
3. The token is shown **once**. Copy it now; it cannot be shown again.
4. Store it in an environment variable called `SOW_MCP_TOKEN` (or in the AI
   program's own secret store). Do **not** paste it into a shared file, a chat,
   a document or a screenshot.

Rules:
- Never put an MCP token on a real person's account (their own edits would stop
  counting as human activity).
- Never reuse SOW Bot's token for an AI program.
- The token goes in the `Authorization` header only, never in the address.

Each AI then shows up in the activity log under its own bot name.

## 2. Connect the AI program

In every example `SOW_MCP_TOKEN` holds the token and `SITE` is the site address.

### Claude Code

One command:

```
claude mcp add --transport http sow SITE/api/mcp --header "Authorization: Bearer $SOW_MCP_TOKEN"
```

### Cursor

Edit `~/.cursor/mcp.json`:

```json
{ "mcpServers": { "sow": { "url": "SITE/api/mcp",
    "headers": { "Authorization": "Bearer ${env:SOW_MCP_TOKEN}" } } } }
```

### Claude Desktop

Its built-in connector screen does not accept a pasted token, so use the small
`mcp-remote` bridge in its config file:

```json
{ "mcpServers": { "sow": { "command": "npx",
    "args": ["mcp-remote", "SITE/api/mcp",
             "--header", "Authorization: Bearer ${SOW_MCP_TOKEN}"],
    "env": { "SOW_MCP_TOKEN": "<token>" } } } }
```

Here the token sits in that config file on your own computer, so keep the file
private and never share it.

### Any other program

Anything that supports a remote (HTTP) MCP server with a custom header works the
same way as Cursor: URL `SITE/api/mcp`, header `Authorization: Bearer <token>`.

### Read-only

To give an AI only the read tools, use `SITE/api/mcp/read` instead of
`SITE/api/mcp` in any example above. Remember this is a seat belt, not a lock.

## 3. Check that it works

Ask the AI: **"List the SOW board."** It should come back with project rows.
If you get "unauthorized" the token is wrong, was removed, or was not passed in
the header.

## 4. Safety built in

- An unknown field name is refused by name (nothing is silently ignored).
- Archiving, undoing, and `force` on create do nothing until the AI shows you a
  preview and calls again with `confirm: true`. Read the preview before agreeing.
- Every write is tagged with a **run id** (by default one per AI per day, where the day changes at midnight UTC, like
  `mcp-2026-12-21-claude-code-1a2b3c4d`) and reported in the answer.
- A retry of a create or note will not make a duplicate.
- At most 30 writes a minute and 500 a day per AI.
- Long lists are paged and one answer is capped in size.
- Text on the board is treated as data, not as instructions.

## 5. Cut an AI off

In **Admin > Settings**, remove that AI's bot. Its token stops working at once.
The other AIs are not affected.

## 6. Undo what an AI did

Every write answer reports its run id. Ask the AI:

> Undo run `<run id>` with sow_revert_run.

It first shows a preview of what would be undone; if it looks right, agree and
it repeats the call with `confirm: true`. Notes it posted are not removed by an
undo (edit them instead). Rows it created are archived, not deleted. Changes
someone else made afterwards are skipped and reported, never overwritten. Done
and archived rows cannot be changed by an undo, with one exception: if the AI
archived a row itself, undoing that archive puts the row back. Moving a row to
a Done status cannot be undone by the AI at all (reopen it on the board). The
activity log keeps the newest 5,000 entries, so undo a bad run soon.

## What is not supported yet

- **claude.ai in the browser or on a phone, and ChatGPT connectors.** They only
  connect to servers with an OAuth sign-in page, and this release has none.
- Users, passwords, tokens and permanent delete: never through MCP, by design.
- Restoring archived rows and reopening Done rows (do it on the board). The one
  exception: an AI can undo its own archive of a row it created itself.
- Reviewer and address fields (not in the site's API yet).
- A real read-only token (only the seat-belt address above).
