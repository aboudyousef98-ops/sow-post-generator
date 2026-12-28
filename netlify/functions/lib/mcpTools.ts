// The MCP tool registry (PLAN_mcp_server.md §3) and the Phase 1 read tools.
//
// Each tool is a plain object: a name, a KIND, a strict zod input schema and a
// `run` that turns validated arguments into ONE bot-API call through the bridge
// (lib/mcpBridge). Tools hold no rules of their own — the bot API decides
// everything; a tool only maps arguments onto a route and the answer back.
//
// KIND drives three things, all here so a new tool only declares it:
//   - which URL offers it: `/api/mcp` everything, `/api/mcp/read` kind 'read'
//     only (toolsForLane);
//   - the standard MCP annotations clients use to decide when to ask the
//     human first (annotationsFor);
//   - the safety layer (lib/mcpSafety), applied at the ONE choke point
//     `runTool` below: confirm + preview for destructive calls (and create
//     with force), a run id on every real write, automatic idempotency keys,
//     the write rate limit, paging of list answers and the answer-size cap.
//
// Adding a tool: write a `defineTool({...})` with kind 'write' or
// 'destructive' (a destructive one also needs `safety.preview`) and add it to
// TOOLS. Nothing else needs touching: `secureTool` adds the safety arguments
// to its schema and `runTool` applies the rules by kind.
//
// Strict schemas: every input object is `z.strictObject`, so an unknown field
// is an error that names the field — never silently ignored the way the bot
// API's PATCH ignores names it does not know.

import { z } from 'zod';
import { BridgePathError, scrubLog } from './mcpBridge';
import { PAGE_LIMITS, capAnswer, runGuarded, secureTool } from './mcpSafety';
import { DESTRUCTIVE_TOOLS, WRITE_TOOLS } from './mcpWriteTools';
import {
  type Lane,
  type SowTool,
  type ToolAnnotations,
  type ToolContext,
  type ToolResult,
  defineTool,
  errorResult,
  fromBot,
  okResult,
  withDataNote,
} from './mcpToolKit';

// The tool shape, `defineTool` and the result helpers live in mcpToolKit (so
// the write tools can share them); re-exported so callers keep one import.
export * from './mcpToolKit';

/** The MCP annotations for a tool: the kind's defaults, then its overrides. */
export function annotationsFor(tool: SowTool): ToolAnnotations {
  const base: ToolAnnotations =
    tool.kind === 'read'
      ? { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      : tool.kind === 'write'
        ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
        : { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
  return { title: tool.title, ...base, ...tool.annotations };
}

/** The tools one URL offers. The read lane is a seat belt, not a lock (plan §4). */
export function toolsForLane(tools: readonly SowTool[], lane: Lane): SowTool[] {
  return lane === 'read' ? tools.filter((t) => t.kind === 'read') : [...tools];
}

/**
 * THE choke point every tool call passes through, after the MCP layer has
 * validated the arguments against the SECURED schema (secureTool). The safety
 * layer (mcpSafety.runGuarded) applies the rules by kind; every answer —
 * success, API error, preview, rate-limit refusal, internal error — then
 * leaves through capAnswer (scrubbed, size-capped). An unexpected throw never
 * leaks its message: it is logged scrubbed and answered with a generic error.
 */
export async function runTool(tool: SowTool, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const safe = secureTool(tool);
  try {
    return capAnswer(await runGuarded(safe, args, ctx));
  } catch (e) {
    if (e instanceof BridgePathError) return capAnswer(errorResult(`${tool.name}: ${e.message}`));
    console.log(JSON.stringify({ at: new Date().toISOString(), endpoint: 'mcp', tool: tool.name, error: scrubLog(String(e)) }));
    return errorResult(`${tool.name} failed with an internal error`);
  }
}

const id = z.string().trim().min(1).max(200);
const projectId = id.describe('Project id (the `id` field of a board row).');
const isoTime = z.string().trim().min(1).max(64);

// ---- the read tools (Phase 1) ------------------------------------------------

const BOARD_FILTERS = {
  section: z
    .enum(['active', 'predesign', 'review', 'scope', 'completed'])
    .optional()
    .describe('Only rows in this board section.'),
  status: z.string().trim().min(1).max(200).optional().describe('Only rows with this status name (case-insensitive).'),
  coordinator: z.string().trim().min(1).max(200).optional().describe('Only rows with this coordinator (case-insensitive).'),
  preDesignStatus: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('Only rows with this Pre-Design sub-status (case-insensitive). Add section "predesign" for rows in Pre-Design now.'),
  redesign: z.enum(['confirmed', 'possible']).optional().describe('Only rows flagged as a redesign of this kind.'),
  humanIdleDays: z
    .number()
    .int()
    .min(0)
    .max(100000)
    .optional()
    .describe('Only rows no person has touched for at least this many whole days (plus rows with no human touch at all).'),
};

const listBoard = defineTool({
  name: 'sow_list_board',
  title: 'List the board',
  kind: 'read',
  description: withDataNote(
    'Every live (not archived) project row on the SOW board, as light rows: name, address, section, status, ' +
      'coordinator, dates, staleness, last human activity. Optional filters narrow the list. ' +
      'For notes, activity and Salesforce notes of one project use sow_get_project.',
  ),
  inputSchema: z.strictObject(BOARD_FILTERS),
  page: { key: 'projects', ...PAGE_LIMITS.board },
  run: async (args, { bot }) => fromBot(await bot({ method: 'GET', path: ['board'], query: args })),
});

const norm = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

interface BoardRowLike {
  id?: unknown;
  name?: unknown;
  address?: unknown;
  sfAddress?: unknown;
}

const findProject = defineTool({
  name: 'sow_find_project',
  title: 'Find a project by name or address',
  kind: 'read',
  description: withDataNote(
    'Find live board rows whose name, address or Salesforce address contains the query (case-insensitive), or ' +
      'whose id equals it. Returns the matching light rows (same shape as sow_list_board), best matches first; `total` ' +
      'is how many matched.',
  ),
  inputSchema: z.strictObject({
    query: z.string().trim().min(2).max(200).describe('Part of the project name or address, or a project id.'),
  }),
  // `limit` / `offset` come from the safety layer's paging (default 10, max 50).
  page: { key: 'projects', ...PAGE_LIMITS.find },
  run: async ({ query }, { bot }) => {
    const res = await bot({ method: 'GET', path: ['board'] });
    if (!res.ok) return fromBot(res);
    const rows = ((res.body as { projects?: BoardRowLike[] } | null)?.projects ?? []) as BoardRowLike[];
    const q = norm(query);
    // Rank: exact id or name, then name starts with, then any contains.
    const scored: { row: BoardRowLike; score: number }[] = [];
    for (const row of rows) {
      const name = norm(row.name);
      let score = 0;
      if (row.id === query.trim() || name === q) score = 3;
      else if (name.startsWith(q)) score = 2;
      else if (name.includes(q) || norm(row.address).includes(q) || norm(row.sfAddress).includes(q)) score = 1;
      if (score) scored.push({ row, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return okResult({ query, total: scored.length, projects: scored.map((s) => s.row) });
  },
});

const getProject = defineTool({
  name: 'sow_get_project',
  title: 'Get one project',
  kind: 'read',
  description: withDataNote(
    'One project in full: its board row plus notes (updates), activity log, Salesforce notes, install feedback and ' +
      'redesign history. Archived projects are still returned; a permanently deleted one is not found.',
  ),
  inputSchema: z.strictObject({ id: projectId }),
  run: async ({ id }, { bot }) => fromBot(await bot({ method: 'GET', path: ['projects', id] })),
});

const getProjects = defineTool({
  name: 'sow_get_projects',
  title: 'Get several projects',
  kind: 'read',
  description: withDataNote(
    'Several projects in full (same payload as sow_get_project each), up to 100 per call, in the order asked. ' +
      'Unknown ids are listed in `notFound` rather than failing the call.',
  ),
  inputSchema: z.strictObject({
    ids: z
      .array(id.refine((s) => !s.includes(','), 'a project id cannot contain a comma'))
      .min(1)
      .max(100)
      .describe('Project ids, 1 to 100.'),
  }),
  page: { key: 'projects', ...PAGE_LIMITS.getProjects },
  run: async ({ ids }, { bot }) => fromBot(await bot({ method: 'GET', path: ['projects'], query: { ids: ids.join(',') } })),
});

const listRequirements = defineTool({
  name: 'sow_list_requirements',
  title: 'List AHJ requirement boards',
  kind: 'read',
  description: withDataNote('The AHJ (jurisdiction / utility) requirement boards, read only.'),
  inputSchema: z.strictObject({}),
  page: { key: 'requirements', ...PAGE_LIMITS.requirements },
  run: async (_args, { bot }) => fromBot(await bot({ method: 'GET', path: ['requirements'] })),
});

const matchReportTool = defineTool({
  name: 'sow_match_report',
  title: 'Requirements match report',
  kind: 'read',
  description: withDataNote('Which jurisdictions / utilities used in Compose match no AHJ requirements board — the gaps.'),
  inputSchema: z.strictObject({}),
  run: async (_args, { bot }) => fromBot(await bot({ method: 'GET', path: ['match-report'] })),
});

const listChanges = defineTool({
  name: 'sow_list_changes',
  title: 'List changes (activity log)',
  kind: 'read',
  description: withDataNote(
    'The board activity log (newest 5,000 entries kept), filtered. Every write has a batchId (undo unit) and, when ' +
      'the writer sent one, a runId. Entries come OLDEST FIRST and the answer is paged: for recent activity pass `since` ' +
      '(e.g. the start of today), or use the `page.total` of a first call to ask for the last page with `offset`.',
  ),
  inputSchema: z.strictObject({
    projectId: id.optional().describe('Only entries for this project.'),
    batchId: id.optional().describe('Only entries of this batch.'),
    since: isoTime.optional().describe('Only entries at or after this ISO 8601 time.'),
    runId: id.optional().describe('Only entries written under this run id.'),
    actor: z.string().trim().min(1).max(200).optional().describe('Only entries by this display name (case-insensitive).'),
    action: z
      .array(z.string().trim().min(1).max(60))
      .min(1)
      .max(20)
      .optional()
      .describe('Only entries with one of these actions, e.g. ["create", "update"].'),
  }),
  // In the API's order (oldest first); use `since` to start from recent entries.
  page: { key: 'changes', ...PAGE_LIMITS.changes },
  run: async ({ action, ...rest }, { bot }) =>
    fromBot(await bot({ method: 'GET', path: ['changes'], query: { ...rest, action: action?.join(',') } })),
});

const listMentions = defineTool({
  name: 'sow_list_mentions',
  title: 'List @mentions for this bot',
  kind: 'read',
  description: withDataNote(
    'The @mention requests people addressed to the bot account this token belongs to. Only a registered bot ' +
      'account has a mention queue; any other account gets a 403.',
  ),
  inputSchema: z.strictObject({
    status: z.enum(['open', 'answered', 'all']).default('open').describe('Which requests (default open).'),
    since: isoTime.optional().describe('Only requests at or after this ISO 8601 time.'),
  }),
  page: { key: 'mentions', ...PAGE_LIMITS.mentions },
  run: async (args, { bot }) => fromBot(await bot({ method: 'GET', path: ['mentions'], query: args })),
});

/**
 * Every tool the server knows, in the order tools/list shows them — SECURED:
 * each schema already carries the safety arguments its kind calls for.
 */
export const TOOLS: readonly SowTool[] = [
  listBoard,
  findProject,
  getProject,
  getProjects,
  listRequirements,
  matchReportTool,
  listChanges,
  listMentions,
  // Phase 2: the five write tools (lib/mcpWriteTools).
  ...WRITE_TOOLS,
  // Phase 3: the three destructive tools (lib/mcpWriteTools), confirm-gated.
  ...DESTRUCTIVE_TOOLS,
].map(secureTool);
