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
// Not here on purpose (Phase 3 hooks at `runTool` in mcpTools.ts): `force` on
// create (duplicate override, to sit behind a confirm step), confirm/preview,
// run ids, idempotency keys, rate limits, size caps.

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
import { defineTool, fromBot, withDataNote } from './mcpToolKit';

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
      'it runs every check, including the duplicate check, and writes nothing.',
  ),
  // `force` (the duplicate override) is NOT offered in Phase 2; Phase 3 adds it behind a confirm step.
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
      'Every change is logged and can be reverted. Use dryRun to see `wouldChange` without writing.',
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
