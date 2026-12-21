// The Phase 2 write tools (PLAN_mcp_server.md §3): five tools, each ONE call to
// ONE bot-API route. Like every tool they hold no business rules — the bot API
// decides (row locks, duplicate check, roster/label names, column permissions,
// fill-only-empty notes, own-notes-only). A tool validates SHAPE and the API's
// own length caps, maps the arguments onto the route and returns `fromBot(...)`,
// so an API refusal (400 with close matches, 403, 409 row_locked / duplicate)
// reaches the AI as a clear tool error carrying the API's `code`.
//
// Strict schemas: `z.strictObject` at every level, so an unknown name is an
// error naming it — the bot API's PATCH would silently ignore it. Only fields
// the bot API on THIS branch understands are advertised; the contract test
// (mcpWrite.test.ts) walks these schemas and proves the API understands each.
//
// Phase 3 adds the three DESTRUCTIVE tools at the bottom (archive, batch
// revert, run revert) and `force` on create. Each declares only its safety
// FLAGS (`safety`: when confirm is needed, the read-only preview, automatic
// idempotency); the rules themselves — confirm, preview, run id, idempotency
// key, rate limit, size cap — are applied by the safety layer (lib/mcpSafety)
// at the one choke point `runTool` in mcpTools.ts, which also adds the
// `confirm` / `runId` / `idempotencyKey` arguments to the schemas.
//
// Not offered, on purpose (owner decisions): a tool to restore an archived
// row, reopening a Done row, archiving a row this account did not create,
// users, passwords, tokens, permanent delete. No tool or flag here loosens any
// of the API's refusals; the destructive tools are exactly the API's own routes.
//
// One thing to know (review finding 3): the API's revert undoes this account's
// OWN archive, which puts that row back on the board — "the way back out of a
// mistaken DELETE" (bot.mts revertBatch). So an AI can bring back a row that it
// created AND it archived, and nothing else: an archive by a person or another
// account is refused (not_own_action). The MCP neither adds nor blocks this.

import { z } from 'zod';
import { AHJ_FLOOD_ZONE_MAX, AHJ_NAME_MAX, AHJ_SOURCE_MAX, AHJ_SOURCE_URL_MAX, AHJ_TYPES } from './botAhj';
import { REDESIGN_DRIVERS, REDESIGN_HCO_SIGNED, REDESIGN_TYPES, REDESIGN_WAITING_ON, SF_ADDRESS_MAX, SOURCE_URL_MAX } from './botBoard';
import {
  CHANNEL_MAX,
  DETAIL_MAX,
  EVENT_ID_MAX,
  EVENT_TYPES,
  HEADLINE_MAX,
  MAX_EVENTS_PER_APPEND,
  MAX_EVENTS_PER_NOTE,
  SUMMARY_MAX,
  URL_MAX,
} from './botEvents';
import { FLAG_REASON_IDS } from './botFlagReasons';
import { SF_NOTE_MAX_CHARS } from './botSfNotes';
import { type Activity, type Project, type UpdateLike, botRemovable } from './botBoard';
import { RUN_ID_PATTERN, notTokenShaped, previewResult } from './mcpSafety';
import { type ToolContext, type ToolResult, defineTool, fromBot, withDataNote } from './mcpToolKit';

const id = z.string().trim().min(1).max(200);
const projectId = id.describe('Project id (the `id` field of a board row).');
const updateId = id.describe('Note (update) id.');
const answersLimit = 20;

const dryRun = z
  .boolean()
  .optional()
  .describe('true = validate and show what WOULD happen, write nothing. Use it to rehearse before the real call.');

/** An enum over one of the API's own string lists (imported, so they cannot drift). */
const oneOf = (values: readonly string[]) => z.enum(values as unknown as [string, ...string[]]);

// ---- shared field shapes -----------------------------------------------------

const sfNotesField = z
  .strictObject({
    alerts: z.string().max(SF_NOTE_MAX_CHARS).optional().describe('Scheduling alerts.'),
    ahjDesign: z.string().max(SF_NOTE_MAX_CHARS).optional().describe('AHJ design / city requirements.'),
    ahjBattery: z.string().max(SF_NOTE_MAX_CHARS).optional().describe('AHJ battery requirements.'),
    utilityDesign: z.string().max(SF_NOTE_MAX_CHARS).optional().describe('Utility design requirements.'),
    utilityBattery: z.string().max(SF_NOTE_MAX_CHARS).optional().describe('Utility battery requirements.'),
  })
  .describe(
    `Salesforce notes, up to ${SF_NOTE_MAX_CHARS} characters per section. FILLS EMPTY SECTIONS ONLY: a section that already has ` +
      'text is skipped and left untouched (reported in sfNotesSkipped); this can never overwrite or clear notes.',
  );

const ahjField = z
  .strictObject({
    name: z.string().trim().min(1).max(AHJ_NAME_MAX).describe('The AHJ name, e.g. "Harris County".'),
    type: oneOf(AHJ_TYPES),
    floodZone: z.string().trim().min(1).max(AHJ_FLOOD_ZONE_MAX).optional().describe('e.g. "AE", "X", "pending".'),
    source: z.string().trim().min(1).max(AHJ_SOURCE_MAX).optional().describe('Where it came from, e.g. "Census".'),
    sourceUrl: z.string().trim().min(1).max(AHJ_SOURCE_URL_MAX).optional().describe('http(s) link backing `source`.'),
    checkedAt: z.string().trim().min(1).max(40).optional().describe('ISO date (YYYY-MM-DD) or date-time of the lookup.'),
  })
  .describe('The structured AHJ for the Compose banner. A new object REPLACES the stored one whole (no key-by-key merge).');

const flagReasonsField = z
  .array(oneOf(FLAG_REASON_IDS))
  .max(FLAG_REASON_IDS.length)
  .describe(`Pre-Design flag reasons, ids from: ${FLAG_REASON_IDS.join(', ')}.`);

const eventSchema = z.strictObject({
  id: z.string().trim().min(1).max(EVENT_ID_MAX).optional().describe('A stable id YOU choose, so a repeat is not appended twice. Omit for a new event every time.'),
  date: z.string().trim().min(1).describe('Calendar day, YYYY-MM-DD.'),
  type: oneOf(EVENT_TYPES),
  summary: z.string().trim().min(1).max(SUMMARY_MAX).describe('One line, no line breaks.'),
  detail: z.string().max(DETAIL_MAX).optional(),
  channel: z.string().trim().max(CHANNEL_MAX).optional().describe('Slack channel, e.g. "#design-sow-team".'),
  url: z.string().trim().max(URL_MAX).optional().describe('An https:// link.'),
});

const headlineText = z.string().trim().min(1).max(HEADLINE_MAX);
const answersField = z
  .array(id)
  .max(answersLimit)
  .describe(`Ids of up to ${answersLimit} of YOUR open @mention requests on this project that this note answers (only a registered bot account has any).`);

// ---- sow_create_project --------------------------------------------------------

const createProject = defineTool({
  name: 'sow_create_project',
  title: 'Create a project row',
  kind: 'write',
  description: withDataNote(
    'Add a new project row to the SOW board (POST /projects). Only `name` is required. Names (status, phase, coordinator, ' +
      'svtPartner) are matched case-insensitively against the live board/roster; a name that does not match is refused with ' +
      'the close matches. The site runs a duplicate check on the name and sourceUrl: a possible duplicate is refused with a ' +
      '409 listing the look-alike rows — look at them (sow_get_project) before deciding; do not retry blindly. A new row is ' +
      'unassigned unless `coordinator` is given. sfNotes fills sections (a new row has none). Use dryRun to rehearse: ' +
      'it runs every check, including the duplicate check, and writes nothing. `force: true` skips the duplicate check and ' +
      'needs confirm: true (without it: a preview of the row and of the look-alikes it would override). A retry of the ' +
      'same call is automatically harmless (see idempotencyKey).',
  ),
  safety: {
    needsConfirm: (a) => a.force === true,
    preview: (a, ctx) => forcedCreatePreview(a, ctx),
    autoIdempotency: true,
  },
  inputSchema: z.strictObject({
    name: z.string().trim().min(1).describe('Project (customer) name.'),
    status: z.string().trim().min(1).optional().describe('Status name. Default: the board default status.'),
    preDesignStatus: z.string().trim().min(1).optional().describe('Pre-Design sub-status name.'),
    phase: z.string().trim().min(1).optional().describe('Phase name ("Design" or "Schedule").'),
    coordinator: z.string().trim().nullable().optional().describe('Coordinator display name (must be on the roster); null or omitted = unassigned.'),
    svtPartner: z.string().trim().nullable().optional().describe('SVT partner display name (must be on the roster).'),
    flagReasons: flagReasonsField.optional(),
    designedDate: z.string().trim().optional().describe('Design completion date, YYYY-MM-DD.'),
    sourceUrl: z.string().trim().max(SOURCE_URL_MAX).optional().describe('https:// link to where the request came from (also used by the duplicate check).'),
    sfAddress: z.string().max(SF_ADDRESS_MAX).optional().describe('The address as Salesforce has it (one line).'),
    requestedBy: z.string().optional().describe('Who asked for the project.'),
    sfNotes: sfNotesField.optional(),
    ahj: ahjField.optional(),
    force: z
      .boolean()
      .optional()
      .describe(
        'true = create even though the duplicate check found look-alike rows. NEEDS confirm: true; without it you get a preview ' +
          'of the row and the look-alikes it would override, to show the human first. Never use it to get past a 409 blindly.',
      ),
    dryRun,
  }),
  run: async (args, { bot }) => fromBot(await bot({ method: 'POST', path: ['projects'], body: args })),
});

// ---- sow_update_project --------------------------------------------------------

const updateProject = defineTool({
  name: 'sow_update_project',
  title: 'Update a project row',
  kind: 'write',
  description: withDataNote(
    'Change fields of one existing project row (PATCH /projects/:id); send only the fields to change, at least one. ' +
      'null clears a field where noted. Names (status, phase, coordinator, svtPartner) must match the live board/roster ' +
      'or the call is refused with the close matches. A Done or archived row refuses field changes (409 row_locked) — ' +
      'a person reopens it on the board. A member account is also held to the board\'s column permissions (403). ' +
      'sfNotes FILLS EMPTY SECTIONS ONLY and never overwrites or clears; the answer lists sfNotesFilled / sfNotesSkipped. ' +
      'Every change is logged and can be reverted — EXCEPT a move into a Done status: a Done row is locked, so neither this ' +
      'account nor a revert can change it afterwards; only a person can reopen it on the board. Ask the human before ' +
      'setting a Done status. Use dryRun to see `wouldChange` without writing.',
  ),
  inputSchema: z.strictObject({
    id: projectId,
    status: z.string().trim().min(1).optional().describe('Status name.'),
    preDesignStatus: z.string().trim().min(1).optional().describe('Pre-Design sub-status name.'),
    phase: z.string().trim().min(1).nullable().optional().describe('Phase name; null clears it.'),
    coordinator: z.string().trim().nullable().optional().describe('Coordinator display name (roster); null or "" unassigns.'),
    svtPartner: z.string().trim().nullable().optional().describe('SVT partner display name (roster); null or "" unpairs.'),
    flagReasons: flagReasonsField.nullable().optional().describe(`Pre-Design flag reasons (ids: ${FLAG_REASON_IDS.join(', ')}); replaces the list; null or [] clears.`),
    sourceUrl: z.string().trim().max(SOURCE_URL_MAX).nullable().optional().describe('https:// source link; null or "" clears it.'),
    sfAddress: z.string().max(SF_ADDRESS_MAX).nullable().optional().describe('Address as Salesforce has it; null or "" clears it.'),
    stars: z.number().min(1).max(5).nullable().optional().describe('Rating 1 to 5; null clears it.'),
    designedDate: z.string().trim().nullable().optional().describe('Design completion date, YYYY-MM-DD; null clears it.'),
    redesign: oneOf(['confirmed', 'possible']).nullable().optional().describe('Redesign flag; null clears it.'),
    redesignTypes: z.array(oneOf(REDESIGN_TYPES)).nullable().optional().describe('Redesign types; null clears.'),
    redesignDriver: oneOf(REDESIGN_DRIVERS).nullable().optional().describe('Who drove the redesign; null clears.'),
    redesignNote: z.string().nullable().optional().describe('Redesign note; null clears.'),
    redesignSource: z.string().nullable().optional().describe('Where the redesign info came from; null clears.'),
    redesignWaitingOn: oneOf(REDESIGN_WAITING_ON).nullable().optional().describe('Who the redesign waits on; null clears.'),
    redesignHcoSigned: oneOf(REDESIGN_HCO_SIGNED).nullable().optional().describe('HCO signed?; null clears.'),
    redesignConflict: z.string().nullable().optional().describe('"Saw conflicting info, did not overwrite" note; null clears.'),
    ahj: ahjField.nullable().optional(),
    sfNotes: sfNotesField.optional(),
    dryRun,
  }),
  run: async ({ id, ...body }, { bot }) => fromBot(await bot({ method: 'PATCH', path: ['projects', id], body })),
});

// ---- sow_post_note -------------------------------------------------------------

const postNote = defineTool({
  name: 'sow_post_note',
  title: 'Post (or update) your note on a project',
  kind: 'write',
  description: withDataNote(
    'Write this account\'s note on a project (POST /projects/:id/updates). `upsert` is ON by default: if this account ' +
      'already has a live note on the project, THAT note is edited in place (text replaced; headline and events only when ' +
      'you send them; the answer says result "updated" or "unchanged"); only when it has none is a new note created (result ' +
      '"created"). That stops a daily run stacking a new card each day; if several already exist the newest is kept ' +
      'current and the rest are listed in duplicatesFound. Pass upsert:false to always add another note. Notes stay ' +
      'open on a Done row but an archived row refuses them (409 row_locked). Use `events` to replace the timeline or ' +
      '`appendEvents` (needs upsert) to add to it; never both. `text` is required. Use dryRun to preview without writing.',
  ),
  inputSchema: z.strictObject({
    projectId,
    text: z.string().trim().min(1).describe('The note text.'),
    headline: headlineText.optional().describe(`The red line at the top of the card; one line, up to ${HEADLINE_MAX} characters.`),
    events: z.array(eventSchema).max(MAX_EVENTS_PER_NOTE).optional().describe(`The whole timeline (replaces any existing one), up to ${MAX_EVENTS_PER_NOTE} events.`),
    appendEvents: z
      .array(eventSchema)
      .max(MAX_EVENTS_PER_APPEND)
      .optional()
      .describe(`Events to append (deduplicated by event id), up to ${MAX_EVENTS_PER_APPEND} per call. Needs upsert (the default).`),
    answers: answersField.optional(),
    upsert: z.boolean().default(true).describe('Default true: edit this account\'s existing note if it has one. false = always create a new note.'),
    dryRun,
  }),
  // A retried post (client timeout) must not leave two notes when upsert is off.
  safety: { autoIdempotency: true },
  run: async (args, { bot }) => {
    const { projectId: pid, ...body } = args;
    return fromBot(await bot({ method: 'POST', path: ['projects', pid, 'updates'], body }));
  },
});

// ---- sow_edit_note -------------------------------------------------------------

const editNote = defineTool({
  name: 'sow_edit_note',
  title: 'Edit one of your notes',
  kind: 'write',
  description: withDataNote(
    'Edit a specific note on a project (PATCH /projects/:id/updates/:updateId). A note can only be edited by its author: ' +
      'this account\'s own notes; anyone else\'s is refused (403). Send at least one of text, headline, events, appendEvents ' +
      '(or answers). `headline: null` clears the headline; `events: []` clears the timeline; `events` replaces it and ' +
      '`appendEvents` adds to it (never both). A repeated append is a no-op, not a duplicate. An archived project refuses ' +
      'edits (409 row_locked). To keep ONE current note per project, prefer sow_post_note (upsert). Use dryRun to preview.',
  ),
  inputSchema: z.strictObject({
    projectId,
    updateId,
    text: z.string().trim().min(1).optional().describe('New note text (cannot be empty; omit to leave unchanged).'),
    headline: headlineText.nullable().optional().describe(`New headline (one line, up to ${HEADLINE_MAX} characters); null clears it.`),
    events: z.array(eventSchema).max(MAX_EVENTS_PER_NOTE).optional().describe(`Replace the whole timeline (up to ${MAX_EVENTS_PER_NOTE}); [] clears it.`),
    appendEvents: z.array(eventSchema).max(MAX_EVENTS_PER_APPEND).optional().describe(`Events to append (deduplicated by event id), up to ${MAX_EVENTS_PER_APPEND} per call.`),
    answers: answersField.optional(),
    dryRun,
  }),
  run: async ({ projectId: pid, updateId: uid, ...body }, { bot }) =>
    fromBot(await bot({ method: 'PATCH', path: ['projects', pid, 'updates', uid], body })),
});

// ---- sow_answer_mention --------------------------------------------------------

const answerMention = defineTool({
  name: 'sow_answer_mention',
  title: 'Mark an @mention request answered',
  kind: 'write',
  description: withDataNote(
    'Mark one @mention request addressed to this account\'s bot as answered (POST /mentions/:updateId/answer). `updateId` is ' +
      'the id of the note that mentioned the bot (see sow_list_mentions). Only a registered bot account has a queue (anything ' +
      'else gets 403), and a request addressed to a different bot is refused (403). It writes a log entry only, so it ' +
      'works on archived projects too. Answering twice is harmless (result "already_answered"); a request its author ' +
      'withdrew is refused (409). It does not post a reply — post that with sow_post_note (use `answers` there to do both ' +
      'in one call). Use dryRun to preview.',
  ),
  inputSchema: z.strictObject({
    updateId: updateId.describe('The id of the note that @mentioned the bot (`updateId` in sow_list_mentions).'),
    dryRun,
  }),
  run: async ({ updateId: uid, ...body }, { bot }) => fromBot(await bot({ method: 'POST', path: ['mentions', uid, 'answer'], body })),
});

/** The five Phase 2 write tools, appended to TOOLS in mcpTools.ts. */
export const WRITE_TOOLS = [createProject, updateProject, postNote, editNote, answerMention];

// ---- previews (read-only: the safety layer hands them a bridge that refuses writes) ----

/** The light board row as GET /board and GET /projects/:id serialize it — only what a preview shows. */
interface RowLike {
  id: string;
  name?: string;
  section?: string;
  status?: string | null;
  coordinator?: string;
  lastUpdatedBy?: string | null;
}

const rowSummary = (r: RowLike) => ({
  id: r.id,
  name: r.name,
  status: r.status ?? null,
  section: r.section ?? null,
  coordinator: r.coordinator || null,
  lastUpdatedBy: r.lastUpdatedBy ?? null,
});

/** Ids of the rows on the live board (archived rows are not on it), or null when the board could not be read. */
async function liveIds(ctx: ToolContext): Promise<Set<string> | null> {
  const res = await ctx.bot({ method: 'GET', path: ['board'] });
  if (!res.ok) return null;
  return new Set((((res.body as { projects?: RowLike[] } | null)?.projects ?? []) as RowLike[]).map((p) => p.id));
}

/**
 * Would `DELETE /projects/:id` (or reverting a create) be refused for this
 * account? Predicted with the API's OWN rule (botRemovable, lib/botBoard) over
 * the project payload — a courtesy for the preview, never the gate.
 */
function removalPrediction(row: RowLike, activity: Activity[], updates: UpdateLike[], displayName: string) {
  return botRemovable({ id: row.id, name: row.name ?? '', updatedBy: row.lastUpdatedBy ?? undefined } as Project, activity, updates, displayName);
}

async function forcedCreatePreview(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const forced = await ctx.bot({ method: 'POST', path: ['projects'], body: { ...args, force: true, dryRun: true } });
  if (!forced.ok) return fromBot(forced);
  const plainArgs = { ...args };
  delete plainArgs.force;
  const plain = await ctx.bot({ method: 'POST', path: ['projects'], body: { ...plainArgs, dryRun: true } });
  const dupBody = (plain.body ?? {}) as { duplicates?: unknown[]; certain?: boolean };
  const duplicates = plain.status === 409 ? (dupBody.duplicates ?? []) : [];
  const predictions = duplicates.length
    ? [
        `The duplicate check finds ${duplicates.length} look-alike row(s) (listed in wouldDo.overrides${dupBody.certain ? '; at least one has the SAME source link, so this is almost certainly the same project' : ''}). ` +
          'force: true creates the new row anyway. Look at them (sow_get_project) with the human before confirming.',
      ]
    : ['The duplicate check finds NO look-alike rows: force is not needed — call sow_create_project without force instead.'];
  return previewResult(
    'sow_create_project',
    { action: 'create a new project row, skipping the duplicate check', row: (forced.body as { project?: unknown }).project, overrides: duplicates },
    predictions,
  );
}

async function archivePreview({ id }: { id: string }, ctx: ToolContext): Promise<ToolResult> {
  const res = await ctx.bot({ method: 'GET', path: ['projects', id] });
  if (!res.ok) return fromBot(res);
  const payload = res.body as { project: RowLike; activity?: Activity[]; updates?: UpdateLike[] };
  const row = payload.project;
  const live = await liveIds(ctx);
  const predictions: string[] = [];
  if (live && !live.has(id)) predictions.push('WILL BE REFUSED (409 row_locked): this row is already archived (it is not on the live board).');
  else if (row.section === 'completed') predictions.push('WILL BE REFUSED (409 row_locked): this row is Done. A person can archive it on the board.');
  const verdict = removalPrediction(row, payload.activity ?? [], payload.updates ?? [], ctx.client.displayName);
  if (!verdict.ok) {
    predictions.push(
      `WILL BE REFUSED (403 forbidden, reason ${verdict.reason}): ${verdict.detail}. This account may only archive a row it created ` +
        'through the API that nobody else has touched since.',
    );
  }
  if (!predictions.length) predictions.push('Expected to succeed: this account created the row through the API and nobody else has touched it.');
  return previewResult(
    'sow_archive_project',
    {
      action: 'archive (file away) this row',
      effect:
        'The row leaves the live board and is kept under "Show archived". It is NOT permanently deleted; a person can restore it ' +
        'on the board. Its notes stay.',
      project: rowSummary(row),
    },
    predictions,
  );
}

const REVERSIBLE = new Set(['update', 'create', 'archive', 'restore']);

async function revertBatchPreview({ batchId }: { batchId: string }, ctx: ToolContext): Promise<ToolResult> {
  const ch = await ctx.bot({ method: 'GET', path: ['changes'], query: { batchId } });
  if (!ch.ok) return fromBot(ch);
  const entries = ((ch.body as { changes?: Activity[] } | null)?.changes ?? []) as Activity[];
  const reversible = entries.filter((e) => REVERSIBLE.has(e.action ?? ''));
  const ignored = entries.filter((e) => !REVERSIBLE.has(e.action ?? '')).map((e) => ({ projectId: e.projectId, action: e.action, at: e.at }));
  if (!reversible.length) {
    return previewResult('sow_revert_batch', { batchId, entries: [], notReversible: ignored }, [
      'WILL BE REFUSED (404): this batch has no reversible changes' + (ignored.length ? ' (notes and mention answers are never reverted).' : '.'),
    ]);
  }
  // GET /projects?ids= takes 100 ids a call; a batch written by a run revert can touch up to 200 rows.
  const ids = [...new Set(reversible.map((e) => e.projectId))];
  const payloads = new Map<string, { project: RowLike; activity?: Activity[]; updates?: UpdateLike[] }>();
  for (let i = 0; i < ids.length; i += 100) {
    const projRes = await ctx.bot({ method: 'GET', path: ['projects'], query: { ids: ids.slice(i, i + 100).join(',') } });
    if (!projRes.ok) return fromBot(projRes);
    for (const p of ((projRes.body as { projects?: { project: RowLike }[] } | null)?.projects ?? []) as { project: RowLike; activity?: Activity[]; updates?: UpdateLike[] }[]) {
      payloads.set(p.project.id, p);
    }
  }
  const live = await liveIds(ctx);
  const me = ctx.client.displayName;
  const predictions: string[] = [];
  const described = reversible.map((e) => {
    const p = payloads.get(e.projectId);
    const archived = live ? !live.has(e.projectId) : null;
    const done = p?.project.section === 'completed';
    let effect: string;
    let prediction: string;
    if (!p) {
      effect = 'nothing';
      prediction = 'SKIPPED: the project no longer exists.';
    } else if (e.action !== 'update') {
      const inverse = e.action === 'archive' ? 'restore' : 'archive';
      effect = inverse === 'restore' ? 'RESTORE the row (undo this account\'s own archive)' : 'ARCHIVE the row';
      if (e.actor !== me || e.source !== 'api') {
        prediction = `BLOCKED (not_own_action): ${e.actor ?? 'someone else'} did this ${e.action}; only that account can revert it through the API.`;
      } else if (inverse === 'archive' && archived) {
        prediction = 'SKIPPED as a conflict: the row is already archived.';
      } else if (inverse === 'restore' && archived === false) {
        prediction = 'SKIPPED as a conflict: the row is already back on the board.';
      } else if (inverse === 'archive' && done) {
        prediction = 'BLOCKED (row_locked): the row is Done.';
      } else if (e.action === 'create') {
        const v = removalPrediction(p.project, p.activity ?? [], p.updates ?? [], me);
        prediction = v.ok ? 'Expected to archive the row.' : `BLOCKED (${v.reason}): ${v.detail}.`;
      } else {
        prediction = inverse === 'restore' ? 'Expected to restore the row.' : 'Expected to archive the row.';
      }
    } else {
      effect = `put these fields back: ${Object.entries(e.changes ?? {})
        .map(([k, v]) => `${k}: "${v.new}" → "${v.old}"`)
        .join('; ')}`;
      if (archived) prediction = 'BLOCKED (row_locked): the row is archived.';
      else if (done) prediction = 'BLOCKED (row_locked): the row is Done.';
      else prediction = 'Expected to revert; any field changed since is skipped and reported as a conflict, never overwritten. Notes, sfNotes, flagReasons and ahj are never reverted.';
      if (e.actor && e.actor !== me) prediction += ` NOTE: this change was made by ${e.actor}, not by this account — reverting puts back the value from before THEIR change.`;
    }
    return { projectId: e.projectId, projectName: p?.project.name ?? null, action: e.action, by: e.actor ?? null, at: e.at, effect, prediction };
  });
  for (const d of described) {
    if (/^(BLOCKED|SKIPPED)/.test(d.prediction) || d.prediction.includes('NOTE:')) predictions.push(`${d.projectId}: ${d.prediction}`);
  }
  if (!predictions.length) predictions.push(`Expected to revert all ${described.length} reversible change(s) listed in wouldDo.entries.`);
  return previewResult('sow_revert_batch', { batchId, entries: described, notReversible: ignored }, predictions);
}

interface RunReport {
  reverted?: string[];
  conflicts?: unknown[];
  skipped?: unknown[];
  blocked?: { projectId: string; action: string; reason: string; detail: string }[];
  entries?: { considered: number; ignoredOtherActors: number };
}

async function revertRunPreview({ targetRunId }: { targetRunId: string }, ctx: ToolContext): Promise<ToolResult> {
  // The API's own rehearsal of exactly this call.
  const dry = await ctx.bot({ method: 'POST', path: ['changes', 'runs', targetRunId, 'revert'], body: { dryRun: true } });
  if (!dry.ok) return fromBot(dry);
  const r = (dry.body ?? {}) as RunReport;
  const predictions = [
    `Would revert ${r.reverted?.length ?? 0} row(s) (wouldDo.reverted), from ${r.entries?.considered ?? 0} reversible entries this account wrote under the run.` +
      (r.entries?.ignoredOtherActors ? ` ${r.entries.ignoredOtherActors} entries by other accounts under the same run id are left alone.` : ''),
    ...(r.blocked ?? []).map((b) => `${b.projectId}: BLOCKED (${b.reason}): ${b.detail}`),
    ...(r.conflicts?.length ? [`${r.conflicts.length} row(s) have fields changed since; those fields are skipped (wouldDo.conflicts), never overwritten.`] : []),
    'Rows this run CREATED are archived (not deleted). Notes posted or edited are NOT undone by a revert.',
  ];
  return previewResult('sow_revert_run', { runId: targetRunId, ...r }, predictions);
}

// ---- the destructive tools (Phase 3) ----------------------------------------------

const archiveProject = defineTool({
  name: 'sow_archive_project',
  title: 'Archive a project row (needs confirm)',
  kind: 'destructive',
  description: withDataNote(
    'Archive (file away) ONE project row (DELETE /projects/:id). Never a permanent delete: the row is kept under "Show ' +
      'archived" and a person can restore it. The site only lets this account archive a row IT created through the API ' +
      'that nobody else has touched since (otherwise 403), and refuses a Done or already-archived row (409 row_locked). ' +
      'Without confirm: true it only shows the row and whether the site is expected to allow it.',
  ),
  inputSchema: z.strictObject({ id: projectId }),
  safety: { preview: (a, ctx) => archivePreview(a, ctx) },
  run: async ({ id }, { bot }) => fromBot(await bot({ method: 'DELETE', path: ['projects', id] })),
});

const revertBatch = defineTool({
  name: 'sow_revert_batch',
  title: 'Revert one batch of changes (needs confirm)',
  kind: 'destructive',
  description: withDataNote(
    'Undo ONE batch of logged changes (POST /changes/:batchId/revert) — the `batchId` every write answer and every ' +
      'sow_list_changes entry carries. Field changes are put back to their old values unless changed since (reported as ' +
      'conflicts, never overwritten); reverting this account\'s own create archives that row (same rule as ' +
      'sow_archive_project); reverting this account\'s own archive restores it. Another account\'s create/archive/restore ' +
      'is refused (blocked: not_own_action); a Done or archived row is refused (row_locked). Notes are never reverted. ' +
      'Without confirm: true it only lists the batch and what reverting it would do.',
  ),
  inputSchema: z.strictObject({ batchId: id.describe('The batch id to undo (from a write answer or sow_list_changes).') }),
  safety: { preview: (a, ctx) => revertBatchPreview(a, ctx) },
  run: async ({ batchId }, { bot }) => fromBot(await bot({ method: 'POST', path: ['changes', batchId, 'revert'] })),
});

const revertRun = defineTool({
  name: 'sow_revert_run',
  title: 'Revert a whole run (needs confirm)',
  kind: 'destructive',
  description: withDataNote(
    'Undo everything THIS account wrote under one run id (POST /changes/runs/:runId/revert), newest first, in one call — ' +
      'e.g. "undo everything this AI did today": every write answer reports its run id (by default one per client per UTC ' +
      'day). Only this account\'s own entries are reverted; other accounts\' writes under the same id are left alone. Rows ' +
      'the run created are archived; field changes are put back unless changed since (conflicts are skipped, never ' +
      'overwritten); Done or archived rows are refused (row_locked), except that this account\'s OWN archive made in the run ' +
      'is undone (the row comes back). Notes are never reverted. At most 200 entries per run. ' +
      'Without confirm: true it shows the site\'s own dry run of exactly this revert.',
  ),
  inputSchema: z.strictObject({
    targetRunId: z
      .string()
      .regex(RUN_ID_PATTERN, 'targetRunId must be 1 to 80 characters of letters, digits, ".", "_", ":" or "-"')
      .refine(notTokenShaped, 'targetRunId must not be (or contain) an API token')
      .describe('The run id to undo (reported as `runId` in every write answer).'),
  }),
  safety: {
    preview: (a, ctx) => revertRunPreview(a, ctx),
    // The API refuses a revert stamped with the very run it reverts.
    avoidRunId: (a) => a.targetRunId,
  },
  run: async ({ targetRunId }, { bot }) => fromBot(await bot({ method: 'POST', path: ['changes', 'runs', targetRunId, 'revert'], body: {} })),
});

/** The three Phase 3 destructive tools, appended to TOOLS in mcpTools.ts. */
export const DESTRUCTIVE_TOOLS = [archiveProject, revertBatch, revertRun];
