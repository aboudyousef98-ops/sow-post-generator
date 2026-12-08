import { describe, it, expect } from 'vitest';
import {
  type Activity,
  type Label,
  type Project,
  agingState,
  coordinatorLoads,
  daysInStatus,
  findSimilar,
  installFeedbackOf,
  isRedesignStale,
  linkFromRecords,
  resolveLabelName,
  reverseFromActivity,
  sectionOf,
  serializeRow,
} from './botBoard';

const labels: Label[] = [
  { id: 'status-working', columnKey: 'status', name: 'Working on it', isDefault: false, isDone: false },
  { id: 'status-done', columnKey: 'status', name: 'Done', isDone: true },
  { id: 'status-predesign', columnKey: 'status', name: 'Pre-Design' },
  { id: 'status-new', columnKey: 'status', name: 'New project', isDefault: true },
  { id: 'status-review', columnKey: 'status', name: 'Installation Review' },
  { id: 'status-hold', columnKey: 'status', name: 'Hold' },
  { id: 'status-cancelled', columnKey: 'status', name: 'Cancelled' },
  { id: 'predesign-working', columnKey: 'predesign', name: 'Working on it', isDefault: true },
  { id: 'predesign-done', columnKey: 'predesign', name: 'Done' },
  // The board's own two phase labels, exact ids and names from
  // src/lib/board.ts's seed (SOW Bot request, 2026-12-04).
  { id: 'phase-design', columnKey: 'phase', name: 'Design', sortOrder: 10 },
  { id: 'phase-schedule', columnKey: 'phase', name: 'Schedule', sortOrder: 20 },
];

describe('botBoard — labels & sections', () => {
  it('resolves a label by name within its column', () => {
    expect(resolveLabelName(labels, 'status', 'working on it')).toBe('status-working');
    expect(resolveLabelName(labels, 'predesign', 'Done')).toBe('predesign-done');
    expect(resolveLabelName(labels, 'status', 'nope')).toBeNull();
  });

  it('derives the section with the right precedence', () => {
    expect(sectionOf(labels, 'status-done')).toBe('completed');
    expect(sectionOf(labels, 'status-review')).toBe('review');
    expect(sectionOf(labels, 'status-predesign')).toBe('predesign');
    expect(sectionOf(labels, 'status-hold')).toBe('scope');
    expect(sectionOf(labels, 'status-cancelled')).toBe('scope');
    expect(sectionOf(labels, 'status-working')).toBe('active');
  });
});

describe('botBoard — daysInStatus', () => {
  const p: Project = { id: 'p1', name: 'X', createdAt: '2026-11-01T00:00:00.000Z' };
  const activity: Activity[] = [
    { id: 'a', projectId: 'p1', action: 'update', changes: { statusId: { old: 'A', new: 'B' } }, at: '2026-11-20T00:00:00.000Z' },
  ];
  it('reads the newest status change, with a created fallback', () => {
    expect(daysInStatus(activity, p, '2026-11-23')).toEqual({ days: 3, source: 'activity' });
    expect(daysInStatus([], p, '2026-11-23')).toEqual({ days: 22, source: 'created' });
  });
});

describe('botBoard — findSimilar (dedupe)', () => {
  const projects: Project[] = [{ id: 'p1', name: 'Anthony S Torres' }];
  it('flags the antony/Anthony pair, not a different name', () => {
    expect(findSimilar(projects, 'antony torres').map((d) => d.name)).toEqual(['Anthony S Torres']);
    expect(findSimilar(projects, 'John Smith')).toEqual([]);
  });
});

describe('botBoard — serializeRow & records join', () => {
  it('joins install date + address from records and resolves names', () => {
    const p: Project = { id: 'p1', name: 'Row', coordinator: 'Anas', statusId: 'status-working', rating: 4, updatedBy: 'Anas', updatedAt: '2026-11-22T00:00:00.000Z' };
    const records = [{ projectId: 'p1', status: 'draft', updatedAt: '2026-11-10', sf: { installScheduledDate: '2026-12-01', siteAddress: '1 Main St' } }];
    const link = linkFromRecords(records, 'p1');
    const row = serializeRow(p, labels, [], link, '2026-11-23');
    expect(row.status).toBe('Working on it');
    expect(row.installDate).toBe('2026-12-01');
    expect(row.address).toBe('1 Main St');
    expect(row.stars).toBe(4);
    expect(row.section).toBe('active');
  });

  it('joins jurisdiction + utility from records (SOW Bot, idea #2), null when not stored', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-working' };
    const records = [
      { projectId: 'p1', status: 'draft', updatedAt: '2026-11-10', sf: { jurisdiction: 'Harris County', utility: 'CenterPoint' } },
    ];
    const row = serializeRow(p, labels, [], linkFromRecords(records, 'p1'), '2026-11-23');
    expect(row.jurisdiction).toBe('Harris County');
    expect(row.utility).toBe('CenterPoint');

    const row2 = serializeRow(p, labels, [], linkFromRecords([], 'p1'), '2026-11-23');
    expect(row2.jurisdiction).toBeNull();
    expect(row2.utility).toBeNull();
  });

  it('posted beats draft for jurisdiction/utility, same precedence as install date/address', () => {
    const records = [
      { projectId: 'p1', status: 'draft', updatedAt: '2026-11-10', sf: { jurisdiction: 'Draft County' } },
      { projectId: 'p1', status: 'posted', postedAt: '2026-11-15', sf: { jurisdiction: 'Posted County' } },
    ];
    const link = linkFromRecords(records, 'p1');
    expect(link.jurisdiction).toBe('Posted County');
  });

  it('carries stale/overdue and the coordinator load, null when unassigned', () => {
    const p: Project = { id: 'p1', name: 'Row', coordinator: 'Anas', statusId: 'status-working' };
    const load = { load: 2, cap: 3 };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-11-23', load);
    expect(row.coordinatorLoad).toBe(2);
    expect(row.coordinatorCap).toBe(3);

    const unassigned: Project = { id: 'p2', name: 'Row 2', coordinator: '', statusId: 'status-working' };
    const row2 = serializeRow(unassigned, labels, [], { installDate: null, address: null }, '2026-11-23');
    expect(row2.coordinatorLoad).toBeNull();
    expect(row2.coordinatorCap).toBeNull();
  });

  it('stale reads "none" for Done and out-of-scope rows, even when overdue/untouched (SOW Bot, 2026-11-27)', () => {
    const overdueInstall = '2026-01-01'; // long passed — would be 'overdue' if eligible
    const staleUpdatedAt = '2020-01-01T00:00:00.000Z'; // untouched for years — would be 'stale' if eligible
    const done: Project = { id: 'p1', name: 'Done job', statusId: 'status-done', updatedAt: staleUpdatedAt };
    const cancelled: Project = { id: 'p2', name: 'Cancelled job', statusId: 'status-cancelled', updatedAt: staleUpdatedAt };
    const hold: Project = { id: 'p3', name: 'Hold job', statusId: 'status-hold', updatedAt: staleUpdatedAt };
    for (const p of [done, cancelled, hold]) {
      expect(serializeRow(p, labels, [], { installDate: overdueInstall, address: null }, '2026-11-23').stale).toBe('none');
    }
    // Control: the same install/updatedAt on an active row DOES read overdue.
    const active: Project = { id: 'p4', name: 'Active job', statusId: 'status-working', updatedAt: staleUpdatedAt };
    expect(serializeRow(active, labels, [], { installDate: overdueInstall, address: null }, '2026-11-23').stale).toBe('overdue');
  });
});

// Phase (SOW Bot request, 2026-12-04). The board has carried `phaseId` all
// along — it was simply never serialized onto an API row, so until now the bot
// could neither read a row's phase nor tell Design from Schedule. Exposed as
// the label NAME, like `status`/`preDesignStatus`, never the raw id.
describe('botBoard — serializeRow carries the phase NAME', () => {
  it('resolves phaseId to its label name, both ways', () => {
    const design: Project = { id: 'p1', name: 'Row', statusId: 'status-working', phaseId: 'phase-design' };
    expect(serializeRow(design, labels, [], { installDate: null, address: null }, '2026-12-04').phase).toBe('Design');

    const scheduled: Project = { id: 'p2', name: 'Row', statusId: 'status-working', phaseId: 'phase-schedule' };
    expect(serializeRow(scheduled, labels, [], { installDate: null, address: null }, '2026-12-04').phase).toBe('Schedule');
  });

  it('is null on a row nobody has placed on a phase yet, and for an unknown id', () => {
    const unplaced: Project = { id: 'p1', name: 'Row', statusId: 'status-working' };
    expect(serializeRow(unplaced, labels, [], { installDate: null, address: null }, '2026-12-04').phase).toBeNull();

    const explicitNull: Project = { id: 'p2', name: 'Row', statusId: 'status-working', phaseId: null };
    expect(serializeRow(explicitNull, labels, [], { installDate: null, address: null }, '2026-12-04').phase).toBeNull();

    // A label that was deleted from the board leaves a dangling id — the row
    // must still serialize, with `phase: null`, rather than leaking the id.
    const dangling: Project = { id: 'p3', name: 'Row', statusId: 'status-working', phaseId: 'phase-gone' };
    expect(serializeRow(dangling, labels, [], { installDate: null, address: null }, '2026-12-04').phase).toBeNull();
  });

  it('never exposes the raw phaseId on the row', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-working', phaseId: 'phase-design' };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-12-04');
    expect((row as unknown as { phaseId?: unknown }).phaseId).toBeUndefined();
  });
});

describe('botBoard — serializeRow carries the Redesign fields (Aboud 2026-11-29)', () => {
  it('nulls/empties every field when redesign was never set', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-working' };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-11-29');
    expect(row.redesign).toBeNull();
    expect(row.redesignTypes).toEqual([]);
    expect(row.redesignDriver).toBeNull();
    expect(row.redesignNote).toBeNull();
    expect(row.redesignSource).toBeNull();
    expect(row.redesignWaitingOn).toBeNull();
    expect(row.redesignHcoSigned).toBeNull();
    expect(row.redesignConflict).toBeNull();
    expect(row.redesignHistoryCount).toBe(0);
    expect(row.redesignUpdatedAt).toBeNull();
    expect(row.redesignStale).toBe(false);
  });

  it('carries every Redesign field through, including the history COUNT not the array', () => {
    const p: Project = {
      id: 'p1',
      name: 'Row',
      statusId: 'status-working',
      redesign: 'confirmed',
      redesignTypes: ['Battery move', 'Panel add/remove'],
      redesignDriver: 'homeowner',
      redesignNote: 'Panel count dropped from 24 to 18',
      redesignSource: 'https://workspace.slack.com/archives/C1/p1',
      redesignWaitingOn: 'CLR',
      redesignHcoSigned: 'yes',
      redesignConflict: 'Designer says battery stays put',
      redesignHistory: [
        { value: 'possible', note: 'first note', source: null, at: '2026-11-28T00:00:00.000Z', by: 'SOW Bot - Aboud' },
        { value: 'confirmed', note: 'Panel count dropped from 24 to 18', source: null, at: '2026-11-29T00:00:00.000Z', by: 'SOW Bot - Aboud' },
      ],
      redesignUpdatedAt: '2026-11-29T00:00:00.000Z',
    };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-11-29');
    expect(row.redesign).toBe('confirmed');
    expect(row.redesignTypes).toEqual(['Battery move', 'Panel add/remove']);
    expect(row.redesignDriver).toBe('homeowner');
    expect(row.redesignNote).toBe('Panel count dropped from 24 to 18');
    expect(row.redesignSource).toBe('https://workspace.slack.com/archives/C1/p1');
    expect(row.redesignWaitingOn).toBe('CLR');
    expect(row.redesignHcoSigned).toBe('yes');
    expect(row.redesignConflict).toBe('Designer says battery stays put');
    expect(row.redesignHistoryCount).toBe(2);
    expect((row as unknown as { redesignHistory?: unknown }).redesignHistory).toBeUndefined();
    expect(row.redesignUpdatedAt).toBe('2026-11-29T00:00:00.000Z');
  });
});

describe('botBoard — isRedesignStale (Aboud 2026-11-30)', () => {
  it('never flags Confirmed, regardless of age', () => {
    const p: Project = { id: 'p1', name: 'Row', redesign: 'confirmed', redesignUpdatedAt: '2026-01-01T00:00:00.000Z' };
    expect(isRedesignStale(p, '2026-11-30')).toBe(false);
  });
  it('flags Possible untouched for 7+ days, not before', () => {
    const fresh: Project = { id: 'p1', name: 'Row', redesign: 'possible', redesignUpdatedAt: '2026-11-24T00:00:00.000Z' };
    const old: Project = { id: 'p2', name: 'Row', redesign: 'possible', redesignUpdatedAt: '2026-11-23T00:00:00.000Z' };
    expect(isRedesignStale(fresh, '2026-11-30')).toBe(false); // exactly 6 days
    expect(isRedesignStale(old, '2026-11-30')).toBe(true); // exactly 7 days
  });
  it('is false with no redesignUpdatedAt at all', () => {
    const p: Project = { id: 'p1', name: 'Row', redesign: 'possible' };
    expect(isRedesignStale(p, '2026-11-30')).toBe(false);
  });
});

describe('botBoard — reverseFromActivity restores Redesign fields', () => {
  it('restores redesign/redesignNote/redesignSource from a logged change', () => {
    const p: Project = {
      id: 'p1',
      name: 'Row',
      statusId: 'status-working',
      redesign: 'confirmed',
      redesignNote: 'New note',
      redesignSource: 'https://workspace.slack.com/archives/C1/new',
    };
    // Logged "new" values match the CURRENT stored values exactly (the real
    // contract: whatever displayValue() wrote when the patch landed) — no
    // conflict, every field reverts to its "old" value.
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: {
        redesign: { old: '—', new: 'confirmed' },
        redesignNote: { old: '—', new: 'New note' },
        redesignSource: { old: '—', new: 'https://workspace.slack.com/archives/C1/new' },
      },
      at: '2026-11-29T00:00:00.000Z',
    };
    const { patch, conflicts } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual([]);
    // "old" was the dash (field was absent before) → reverts to undefined.
    expect(patch.redesign).toBeUndefined();
    expect(patch.redesignNote).toBeUndefined();
    expect(patch.redesignSource).toBeUndefined();
  });

  it('reverts to a prior non-dash value when the log says so', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-working', redesignNote: 'Updated note' };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { redesignNote: { old: 'Original note', new: 'Updated note' } },
      at: '2026-11-29T00:00:00.000Z',
    };
    const { patch, conflicts } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual([]);
    expect(patch.redesignNote).toBe('Original note');
  });

  it('flags a conflict when the project changed since the logged entry', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-working', redesignNote: 'Someone else edited this' };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { redesignNote: { old: '—', new: 'The value this entry logged' } },
      at: '2026-11-29T00:00:00.000Z',
    };
    const { patch, conflicts } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual(['redesignNote']);
    expect(patch.redesignNote).toBeUndefined();
  });

  it('restores redesignTypes (array) by re-splitting the logged display string', () => {
    const p: Project = { id: 'p1', name: 'Row', redesignTypes: ['Battery move', 'Panel add/remove'] };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { redesignTypes: { old: 'Battery move', new: 'Battery move, Panel add/remove' } },
      at: '2026-11-30T00:00:00.000Z',
    };
    const { patch, conflicts } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual([]);
    expect(patch.redesignTypes).toEqual(['Battery move']);
  });

  it('clears redesignTypes back to undefined when the logged old value was the dash', () => {
    const p: Project = { id: 'p1', name: 'Row', redesignTypes: ['AHJ-driven'] };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { redesignTypes: { old: '—', new: 'AHJ-driven' } },
      at: '2026-11-30T00:00:00.000Z',
    };
    const { patch, conflicts } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual([]);
    expect(patch.redesignTypes).toBeUndefined();
  });

  it('restores the newer enum fields — redesignDriver, redesignWaitingOn, redesignHcoSigned, redesignConflict', () => {
    const p: Project = {
      id: 'p1',
      name: 'Row',
      redesignDriver: 'site',
      redesignWaitingOn: 'AHJ',
      redesignHcoSigned: 'yes',
      redesignConflict: 'Designer says battery stays put',
    };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: {
        redesignDriver: { old: 'homeowner', new: 'site' },
        redesignWaitingOn: { old: '—', new: 'AHJ' },
        redesignHcoSigned: { old: 'no', new: 'yes' },
        redesignConflict: { old: '—', new: 'Designer says battery stays put' },
      },
      at: '2026-11-30T00:00:00.000Z',
    };
    const { patch, conflicts } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual([]);
    expect(patch.redesignDriver).toBe('homeowner');
    expect(patch.redesignWaitingOn).toBeUndefined();
    expect(patch.redesignHcoSigned).toBe('no');
    expect(patch.redesignConflict).toBeUndefined();
  });
});

// Salesforce notes (SOW Bot request, 2026-12-04). The light row carries only
// the TIMESTAMP — the five note bodies are `GET /projects/:id`-only, same
// "light row, full object on request" rule as installFeedback.
describe('botBoard — serializeRow carries sfNotesAt (not the notes)', () => {
  it('is null on a row that was never mirrored', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-working' };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-12-04');
    expect(row.sfNotesAt).toBeNull();
  });

  it('carries the timestamp, and never the note text itself', () => {
    const p: Project = {
      id: 'p1',
      name: 'Row',
      statusId: 'status-working',
      sfNotes: { alerts: 'Tree trims.', utilityDesign: 'Main breaker upgrade.' },
      sfNotesAt: '2026-12-04T06:30:00.000Z',
    };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-12-04');
    expect(row.sfNotesAt).toBe('2026-12-04T06:30:00.000Z');
    expect((row as unknown as { sfNotes?: unknown }).sfNotes).toBeUndefined();
  });
});

// A summary string ("Scheduling alerts · AHJ — design requirements") is NOT a
// value — there is no way back from it to the five note bodies. So a logged
// sfNotes change is reported as SKIPPED and no patch is built for it: revert
// must never crash on it, and must never write a half-understood object over
// real notes.
describe('botBoard — reverseFromActivity refuses to reverse sfNotes', () => {
  const p: Project = {
    id: 'p1',
    name: 'Row',
    statusId: 'status-working',
    sfNotes: { alerts: 'Tree trims.' },
    sfNotesAt: '2026-12-04T06:30:00.000Z',
  };

  it('skips it — no patch key, no conflict, nothing thrown', () => {
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { sfNotes: { old: '—', new: 'Scheduling alerts' } },
      at: '2026-12-04T06:30:00.000Z',
    };
    const { patch, conflicts, skipped } = reverseFromActivity(entry, p, labels);
    expect(patch).toEqual({});
    expect(conflicts).toEqual([]);
    expect(skipped).toEqual(['sfNotes']);
  });

  it('reverses the OTHER fields in the same entry and leaves sfNotes alone', () => {
    const withDate: Project = { ...p, designedDate: '2026-12-09' };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: {
        designedDate: { old: '2026-12-04', new: '2026-12-09' },
        sfNotes: { old: '—', new: 'Scheduling alerts' },
      },
      at: '2026-12-04T06:30:00.000Z',
    };
    const { patch, conflicts, skipped } = reverseFromActivity(entry, withDate, labels);
    expect(patch).toEqual({ designedDate: '2026-12-04' });
    expect(conflicts).toEqual([]);
    expect(skipped).toEqual(['sfNotes']);
  });

  it('displays as the section summary, so a moved-on row reads as a conflict rather than garbage', () => {
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      // The row now carries MORE sections than this entry logged — somebody
      // (an xlsx import) wrote to it since.
      changes: { sfNotes: { old: '—', new: 'AHJ — battery requirements' } },
      at: '2026-12-04T06:30:00.000Z',
    };
    const { patch, conflicts, skipped } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual(['sfNotes']);
    expect(skipped).toEqual([]);
    expect(patch).toEqual({});
  });
});

describe('botBoard — agingState (mirror of src/lib/boardViews.agingState)', () => {
  it('overdue wins when the install date has passed, even if also stale', () => {
    const p: Project = { id: 'p1', name: 'X', updatedAt: '2026-10-01T00:00:00.000Z' };
    expect(agingState(p, '2026-11-01', '2026-11-23')).toBe('overdue');
  });
  it('stale after 14+ untouched days with no overdue install', () => {
    const p: Project = { id: 'p1', name: 'X', updatedAt: '2026-11-01T00:00:00.000Z' };
    expect(agingState(p, null, '2026-11-23')).toBe('stale');
  });
  it('none when recently touched and install is in the future', () => {
    const p: Project = { id: 'p1', name: 'X', updatedAt: '2026-11-20T00:00:00.000Z' };
    expect(agingState(p, '2026-12-01', '2026-11-23')).toBe('none');
  });
});

describe('botBoard — coordinatorLoads (mirror of src/lib/boardViews.coordinatorLoads)', () => {
  it('counts active rows, and Pre-Design rows that are not Done, per coordinator', () => {
    const projects: Project[] = [
      { id: 'p1', name: 'A', coordinator: 'Anas', statusId: 'status-working' },
      { id: 'p2', name: 'B', coordinator: 'Anas', statusId: 'status-predesign', preDesignStatusId: 'predesign-working' },
      { id: 'p3', name: 'C', coordinator: 'Anas', statusId: 'status-predesign', preDesignStatusId: 'predesign-done' },
      { id: 'p4', name: 'D', coordinator: 'Khaled', statusId: 'status-done' },
      { id: 'p5', name: 'E', coordinator: '', statusId: 'status-working' },
    ];
    const loads = coordinatorLoads(projects, labels);
    expect(loads.get('Anas')).toEqual({ load: 2, cap: 3 });
    expect(loads.has('Khaled')).toBe(false);
    expect(loads.has('')).toBe(false);
  });

  it('excludes deleted and archived rows', () => {
    const projects: Project[] = [
      { id: 'p1', name: 'A', coordinator: 'Anas', statusId: 'status-working', deletedAt: '2026-11-01' },
      { id: 'p2', name: 'B', coordinator: 'Anas', statusId: 'status-working', archivedAt: '2026-11-01' },
    ];
    expect(coordinatorLoads(projects, labels).has('Anas')).toBe(false);
  });
});

describe('botBoard — reverseFromActivity', () => {
  const entry: Activity = {
    id: 'e', projectId: 'p1', action: 'update',
    changes: { statusId: { old: 'New project', new: 'Done' } }, at: '2026-11-20T00:00:00.000Z',
  };
  it('reverses a status change back to its id when the row still shows it', () => {
    const p: Project = { id: 'p1', name: 'X', statusId: 'status-done' };
    expect(reverseFromActivity(entry, p, labels).patch).toEqual({ statusId: 'status-new' });
  });
  it('skips a field changed since (conflict)', () => {
    const p: Project = { id: 'p1', name: 'X', statusId: 'status-working' };
    const r = reverseFromActivity(entry, p, labels);
    expect(r.patch).toEqual({});
    expect(r.conflicts).toEqual(['statusId']);
  });
});

describe('botBoard — install feedback (Aboud / SOW Bot, 2026-11-27)', () => {
  it('linkFromRecords exposes the outcome only, null when nobody has entered any', () => {
    const records = [{ projectId: 'p1', status: 'posted', postedAt: '2026-11-27', installFeedback: { outcome: 'minor-changes' } }];
    expect(linkFromRecords(records, 'p1').installFeedbackOutcome).toBe('minor-changes');
    expect(linkFromRecords([], 'p1').installFeedbackOutcome).toBeNull();
  });

  it('installFeedbackOf returns the full object, null when no outcome is picked yet', () => {
    const records = [
      {
        projectId: 'p1',
        status: 'posted',
        postedAt: '2026-11-27',
        installFeedback: {
          outcome: 'rework',
          whatChanged: ['Panel layout'],
          notes: 'Moved 2 panels west',
          link: 'https://workspace.slack.com/archives/C1/p1',
          editedBy: 'Omar Rajab',
          editedAt: '2026-11-27T18:00:00.000Z',
        },
      },
    ];
    expect(installFeedbackOf(records, 'p1')).toEqual({
      outcome: 'rework',
      whatChanged: ['Panel layout'],
      notes: 'Moved 2 panels west',
      link: 'https://workspace.slack.com/archives/C1/p1',
      editedBy: 'Omar Rajab',
      editedAt: '2026-11-27T18:00:00.000Z',
    });
    expect(installFeedbackOf([], 'p1')).toBeNull();
    expect(installFeedbackOf([{ projectId: 'p1', status: 'posted', installFeedback: {} }], 'p1')).toBeNull();
  });

  it('posted wins the whole object atomically — never mixed field-by-field with draft', () => {
    const records = [
      { projectId: 'p1', status: 'draft', updatedAt: '2026-11-20', installFeedback: { outcome: 'rework', notes: 'draft note' } },
      { projectId: 'p1', status: 'posted', postedAt: '2026-11-27', installFeedback: { outcome: 'as-designed', notes: 'posted note' } },
    ];
    const fb = installFeedbackOf(records, 'p1')!;
    expect(fb.outcome).toBe('as-designed');
    expect(fb.notes).toBe('posted note');
  });

  it('falls back to the draft entry when posted exists but has no outcome yet', () => {
    const records = [
      { projectId: 'p1', status: 'draft', updatedAt: '2026-11-20', installFeedback: { outcome: 'minor-changes', notes: 'draft note' } },
      { projectId: 'p1', status: 'posted', postedAt: '2026-11-27' },
    ];
    expect(installFeedbackOf(records, 'p1')?.notes).toBe('draft note');
  });
});

// svtPartner / flagReasons on the light row (Aboud 2026-12-07). Both OPTIONAL
// on the stored project and both have a NON-NULL empty value on the row, each
// mirroring the field it shares a contract with: '' like `coordinator`, []
// like `redesignTypes`.
describe('botBoard — serializeRow carries svtPartner and flagReasons', () => {
  const base: Project = { id: 'p1', name: 'Row', statusId: 'status-predesign' };

  it('answers "" and [] for a row written before the fields existed', () => {
    const row = serializeRow(base, labels, [], { installDate: null, address: null }, '2026-12-07');
    expect(row.svtPartner).toBe('');
    expect(row.flagReasons).toEqual([]);
  });

  it('carries the stored values', () => {
    const p: Project = { ...base, svtPartner: 'Hamza Qadri', flagReasons: ['kw20', 'multi_story'] };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-12-07');
    expect(row.svtPartner).toBe('Hamza Qadri');
    expect(row.flagReasons).toEqual(['kw20', 'multi_story']);
  });

  it('passes an UNKNOWN id straight through — a reader never drops what a newer client stored', () => {
    const p: Project = { ...base, flagReasons: ['kw15', 'kw30'] };
    const row = serializeRow(p, labels, [], { installDate: null, address: null }, '2026-12-07');
    expect(row.flagReasons).toEqual(['kw15', 'kw30']);
  });
});

describe('botBoard — reverseFromActivity on svtPartner / flagReasons', () => {
  it('reverses svtPartner exactly like coordinator, with — meaning ""', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-predesign', svtPartner: '' };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { svtPartner: { old: 'Hamza Qadri', new: '—' } },
      at: '2026-12-07T06:30:00.000Z',
    };
    const { patch, conflicts, skipped } = reverseFromActivity(entry, p, labels);
    expect(patch).toEqual({ svtPartner: 'Hamza Qadri' });
    expect(conflicts).toEqual([]);
    expect(skipped).toEqual([]);
  });

  // The log holds the LABELS; the ids are frozen but the labels explicitly are
  // not, so there is no reliable way back from "≥15 kW" to 'kw15' in a later
  // build. Skipped and reported, exactly like sfNotes.
  it('skips flagReasons — no patch key, no conflict, nothing thrown', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-predesign', flagReasons: ['kw15'] };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { flagReasons: { old: '—', new: '≥15 kW' } },
      at: '2026-12-07T06:30:00.000Z',
    };
    const { patch, conflicts, skipped } = reverseFromActivity(entry, p, labels);
    expect(patch).toEqual({});
    expect(conflicts).toEqual([]);
    expect(skipped).toEqual(['flagReasons']);
  });

  it('displays flagReasons as the LABEL summary, so a moved-on row is a conflict, not garbage', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-predesign', flagReasons: ['detached'] };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { flagReasons: { old: '—', new: '≥15 kW' } },
      at: '2026-12-07T06:30:00.000Z',
    };
    const { conflicts, skipped } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual(['flagReasons']);
    expect(skipped).toEqual([]);
  });

  it('an EMPTY stored list displays as — , so clearing them reads as no conflict', () => {
    const p: Project = { id: 'p1', name: 'Row', statusId: 'status-predesign', flagReasons: [] };
    const entry: Activity = {
      id: 'a1',
      projectId: 'p1',
      action: 'update',
      changes: { flagReasons: { old: '≥15 kW', new: '—' } },
      at: '2026-12-07T06:30:00.000Z',
    };
    const { conflicts, skipped } = reverseFromActivity(entry, p, labels);
    expect(conflicts).toEqual([]);
    expect(skipped).toEqual(['flagReasons']);
  });
});
