// Insights aggregation — the numbers behind the admin analytics tab.
//
// Every timestamp here is at 12:00Z on purpose: the rollups bucket by LOCAL
// day (lib/dates.localDateOf), and midday UTC is the same calendar day in
// every timezone this team works in, so these tests can never go flaky on
// whichever machine runs them.

import { describe, expect, it } from 'vitest';
import type { BoardActivity, BoardLabel, BoardProject, BoardState, ProjectUpdate } from '../board/types';
import { emptyBoard, seedLabels } from './board';
import {
  SOW_BOT,
  UNASSIGNED,
  attentionList,
  computeInsights,
  finishedInWin,
  normActor,
  rangeWin,
  receivedInWin,
  receivedOn,
  stageOf,
  weeklyFlow,
  weekStartOf,
} from './insights';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const at = (day: string) => `${day}T12:00:00.000Z`;

function label(id: string, name: string, extra: Partial<BoardLabel> = {}): BoardLabel {
  return {
    id,
    columnKey: 'status',
    name,
    color: '#579BFC',
    sortOrder: 100,
    isDefault: false,
    isDone: false,
    isSystem: false,
    archived: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...extra,
  };
}

function proj(over: Partial<BoardProject> & { id: string }): BoardProject {
  return {
    name: over.id,
    coordinator: '',
    statusId: null,
    phaseId: null,
    designedDate: null,
    rating: null,
    position: 0,
    createdAt: at('2026-11-01'),
    createdBy: 'Aboud Yousef',
    updatedAt: at('2026-11-01'),
    updatedBy: 'Aboud Yousef',
    schemaVersion: 1,
    ...over,
  };
}

function statusMove(over: Partial<BoardActivity> & { id: string; projectId: string; to: string }): BoardActivity {
  return {
    actor: 'Aboud Yousef',
    action: 'update',
    at: at('2026-12-01'),
    changes: { statusId: { old: 'Working on it', new: over.to } },
    ...over,
  };
}

function board(over: Partial<BoardState> = {}): BoardState {
  return { ...emptyBoard(), ...over };
}

/** The live board's own labels, beyond the seeds. */
const HOLD = label('l-hold', 'Hold');
const SONNEN = label('l-sonnen', 'Sonnen');
const REVIEW = label('l-review', 'Installation Review');
const PENDING = label('l-pending', 'Pending Engineering Set');
const TEAM_LABELS = [...seedLabels(), HOLD, SONNEN, REVIEW, PENDING];

const byName = (name: string) => TEAM_LABELS.find((l) => l.name === name)!;

describe('stageOf — status resolution', () => {
  it('buckets the live board\'s statuses into pipeline stages', () => {
    expect(stageOf(byName('New project'))).toBe('New project');
    expect(stageOf(byName('Working on it'))).toBe('Working on it');
    expect(stageOf(byName('Pre-Design'))).toBe('Pre-Design');
    expect(stageOf(byName('Installation Review'))).toBe('Installation Review');
    expect(stageOf(byName('Pending Engineering Set'))).toBe('Other pending');
    expect(stageOf(byName('Hold'))).toBe('Hold / Scope');
    expect(stageOf(byName('Sonnen'))).toBe('Hold / Scope');
    expect(stageOf(byName('Done'))).toBe('Done');
    expect(stageOf(byName('Cancelled'))).toBe('Cancelled');
    expect(stageOf(undefined)).toBe('Other');
  });

  it('cancelled beats done, and an explicit out-of-scope tick beats the name', () => {
    // A label ticked BOTH (older client) is still cancelled, not throughput.
    expect(stageOf(label('x', 'Cancelled — duplicate', { isDone: true }))).toBe('Cancelled');
    // Teams can park any status by ticking it in Edit labels.
    expect(stageOf(label('y', 'Waiting on Solrite', { outOfScope: true }))).toBe('Hold / Scope');
    // …and un-park Hold the same way.
    expect(stageOf(label('z', 'Hold', { outOfScope: false }))).toBe('Other pending');
  });

  it('counts the ACTIVE board only, and ignores deleted rows', () => {
    const ins = computeInsights(
      board({
        labels: TEAM_LABELS,
        projects: [
          proj({ id: 'a', statusId: 'status-working' }),
          proj({ id: 'b', statusId: 'l-hold' }),
          proj({ id: 'c', statusId: 'status-done' }),
          proj({ id: 'd', statusId: 'status-new', archivedAt: at('2026-12-01') }),
          proj({ id: 'e', statusId: 'status-working', deletedAt: at('2026-12-01') }),
          proj({ id: 'f', statusId: null }),
        ],
      }),
      { now: NOW },
    );
    expect(ins.stageCounts['Working on it']).toBe(1);
    expect(ins.stageCounts['Hold / Scope']).toBe(1);
    expect(ins.stageCounts['Done']).toBe(1);
    expect(ins.stageCounts['New project']).toBe(0); // archived
    expect(ins.stageCounts['Other']).toBe(1); // no status set
    expect(ins.statusCounts['(no status)']).toBe(1);
    expect(ins.totals.archived).toBe(1);
    expect(ins.archivedByStatus['New project']).toBe(1);
    expect(ins.totals.projects).toBe(5); // the tombstone is gone entirely
    expect(ins.totals.unassigned).toBe(4);
  });
});

describe('bulk-import exclusion', () => {
  // The rule is DERIVED, not a hardcoded date or count: a bot-created row that
  // is archived and still sitting in "New project" was never worked, so it is
  // not intake. 2026-11-30's ~321 rows are exactly that set.
  const imported = (id: string) =>
    proj({
      id,
      statusId: 'status-new',
      createdAt: at('2026-11-30'),
      createdBy: 'SOW Bot - Aboud',
      archivedAt: at('2026-12-01'),
    });

  const ins = computeInsights(
    board({
      labels: TEAM_LABELS,
      projects: [
        imported('i1'),
        imported('i2'),
        imported('i3'),
        // Same day, a real one typed by a human.
        proj({ id: 'real', statusId: 'status-working', createdAt: at('2026-11-30') }),
        // Bot-created and archived, but FINISHED — that is real work.
        proj({
          id: 'botdone',
          statusId: 'status-done',
          createdAt: at('2026-11-30'),
          createdBy: 'SOW Bot - Aboud',
          archivedAt: at('2026-12-01'),
        }),
        // Human-created, archived, still "New project" — not an import artifact.
        proj({ id: 'human-arch', statusId: 'status-new', createdAt: at('2026-11-30'), archivedAt: at('2026-12-01') }),
        proj({ id: 'later', statusId: 'status-working', createdAt: at('2026-12-02') }),
      ],
    }),
    { now: NOW },
  );

  it('subtracts only the never-worked bot rows from Received', () => {
    expect(ins.newPerDay['2026-11-30']).toBe(6);
    expect(ins.importPerDay['2026-11-30']).toBe(3);
    expect(ins.importTotal).toBe(3);
    expect(receivedOn(ins, '2026-11-30')).toBe(3);
  });

  it('still counts them in the archived backlog — they exist, they are just not intake', () => {
    expect(ins.totals.archived).toBe(5);
  });

  it('nets out of every window figure', () => {
    const all = rangeWin('all', null, ins.today);
    expect(receivedInWin(ins, all)).toBe(4); // 3 real on the 30th + 1 on the 2nd
    const weeks = weeklyFlow(ins, all);
    expect(weeks.find((w) => w.weekStart === weekStartOf('2026-11-30'))?.received).toBe(4);
  });
});

describe('actor normalisation and →Done counting', () => {
  it('merges every spelling of one person, and keeps SOW Bot separate', () => {
    expect(normActor("Ya'rob Alnabelsi")).toBe('Yarob Alnabelsi');
    expect(normActor('Ya’rob Alnabelsi')).toBe('Yarob Alnabelsi');
    expect(normActor('Yarob Alnabelsi')).toBe('Yarob Alnabelsi');
    expect(normActor('SOW Bot - Aboud')).toBe(SOW_BOT);
    expect(normActor('sow_bot')).toBe(SOW_BOT);
    expect(normActor('')).toBe('Unknown');
    expect(normActor('Omar Rajab')).toBe('Omar Rajab');
  });

  const ins = computeInsights(
    board({
      labels: TEAM_LABELS,
      projects: [proj({ id: 'p1', statusId: 'status-done' }), proj({ id: 'p2', statusId: 'l-hold' })],
      activity: [
        statusMove({ id: 'a1', projectId: 'p1', to: 'Done', actor: "Ya'rob Alnabelsi" }),
        statusMove({ id: 'a2', projectId: 'p2', to: 'Done', actor: 'Yarob Alnabelsi' }),
        statusMove({ id: 'a3', projectId: 'p2', to: 'Hold', actor: 'Ya’rob Alnabelsi' }),
        { id: 'a4', projectId: 'p1', actor: 'SOW Bot - Aboud', action: 'create', at: at('2026-12-01') },
        { id: 'a5', projectId: 'p1', actor: 'Omar Rajab', action: 'update-post', at: at('2026-12-01') },
        {
          id: 'a6',
          projectId: 'p1',
          actor: 'Omar Rajab',
          action: 'update',
          at: at('2026-12-01'),
          changes: { rating: { old: '—', new: '4 stars' } },
        },
      ],
    }),
    { now: NOW },
  );

  it('rolls the three spellings into one actor with one toDone total', () => {
    const day = ins.dayActor['2026-12-01'];
    expect(Object.keys(day).sort()).toEqual(['Omar Rajab', 'SOW Bot', 'Yarob Alnabelsi']);
    expect(day['Yarob Alnabelsi'].statusMoves).toBe(3);
    expect(day['Yarob Alnabelsi'].toDone).toBe(2);
    expect(day['SOW Bot'].creates).toBe(1);
    expect(day['Omar Rajab'].updates).toBe(1);
    // A non-status field change is an action, not a status move.
    expect(day['Omar Rajab'].statusMoves).toBe(0);
    expect(day['Omar Rajab'].total).toBe(2);
  });

  it('finishedInWin answers team-wide and per person from the same rollup', () => {
    const all = rangeWin('all', null, ins.today);
    expect(finishedInWin(ins, all)).toBe(2);
    expect(finishedInWin(ins, all, 'Yarob Alnabelsi')).toBe(2);
    expect(finishedInWin(ins, all, 'Omar Rajab')).toBe(0);
  });

  it('lists the bot outside `humans` so it can never be ranked against people', () => {
    expect(ins.humans).toContain('Yarob Alnabelsi');
    expect(ins.humans).not.toContain(SOW_BOT);
    expect(ins.humans).not.toContain(UNASSIGNED);
  });

  it('a 7-day window is seven days, today included', () => {
    const w = rangeWin('7', null, '2026-12-03');
    expect(w.from).toBe('2026-11-27');
    const m = rangeWin('30', '2026-11', '2026-12-03');
    expect(m).toEqual({ from: '2026-11-01', to: '2026-12-01' }); // a month focus wins
  });
});

describe('stuck list', () => {
  const ins = computeInsights(
    board({
      labels: TEAM_LABELS,
      projects: [
        // Last status change 2 Dec → 1 day. Exact.
        proj({ id: 'fresh', name: 'Fresh Row', statusId: 'status-working', coordinator: 'Omar Rajab' }),
        // No status change in the log → counts from createdAt, flagged approx.
        proj({ id: 'old', name: 'Old Row', statusId: 'l-review', createdAt: at('2026-11-01') }),
        // Parked, not stuck.
        proj({ id: 'hold', name: 'Parked Row', statusId: 'l-hold', createdAt: at('2026-10-01') }),
        // Finished and cancelled rows are not in the pipeline at all.
        proj({ id: 'done', name: 'Done Row', statusId: 'status-done', createdAt: at('2026-10-01') }),
        proj({ id: 'cancel', name: 'Cancelled Row', statusId: 'status-cancelled', createdAt: at('2026-10-01') }),
        // Archived rows are off the board.
        proj({ id: 'arch', name: 'Archived Row', statusId: 'status-working', archivedAt: at('2026-11-02'), createdAt: at('2026-10-01') }),
      ],
      activity: [statusMove({ id: 'a1', projectId: 'fresh', to: 'Working on it', at: at('2026-12-02') })],
    }),
    { now: NOW },
  );

  it('measures days from the last status change, or from creation as a lower bound', () => {
    const fresh = ins.stuck.find((r) => r.id === 'fresh')!;
    expect(fresh).toMatchObject({ days: 1, approx: false, coordinator: 'Omar Rajab', status: 'Working on it' });
    const old = ins.stuck.find((r) => r.id === 'old')!;
    expect(old).toMatchObject({ days: 32, approx: true, coordinator: '—' });
  });

  it('holds only open, live rows — done, cancelled and archived are out', () => {
    expect(ins.stuck.map((r) => r.id).sort()).toEqual(['fresh', 'hold', 'old']);
    expect(ins.stuckSummary).toEqual({ open: 3, over7: 2, over14: 2, over30: 2 });
  });

  it('the needs-attention view drops Hold / Scope — parked is not stuck', () => {
    const rows = attentionList(ins, 8);
    expect(rows.map((r) => r.id)).toEqual(['old', 'fresh']); // longest first
    expect(rows.some((r) => r.stage === 'Hold / Scope')).toBe(false);
    // The full list still has it, for the Stuck card's "include Hold" toggle.
    expect(ins.stuck.some((r) => r.stage === 'Hold / Scope')).toBe(true);
  });
});

describe('average days in status', () => {
  it('measures completed stays only and needs 5 of them before reporting', () => {
    // Six stays in "Working on it" of 1 day each, then one more status.
    const activity: BoardActivity[] = [];
    for (let i = 1; i <= 6; i++) {
      activity.push(
        statusMove({ id: `w${i}`, projectId: `p${i}`, to: 'Working on it', at: at(`2026-11-0${i}`) }),
        statusMove({ id: `d${i}`, projectId: `p${i}`, to: 'Done', at: at(`2026-11-0${i + 1}`) }),
      );
    }
    // Only two stays in Pending — below the floor, so it is not reported.
    activity.push(
      statusMove({ id: 'q1', projectId: 'q', to: 'Pending Engineering Set', at: at('2026-11-01') }),
      statusMove({ id: 'q2', projectId: 'q', to: 'Done', at: at('2026-11-03') }),
    );
    const ins = computeInsights(board({ labels: TEAM_LABELS, activity }), { now: NOW });
    const working = ins.avgDaysInStatus.find((r) => r.status === 'Working on it')!;
    expect(working).toEqual({ status: 'Working on it', n: 6, avg: 1, median: 1 });
    expect(ins.avgDaysInStatus.find((r) => r.status === 'Pending Engineering Set')).toBeUndefined();
    // The last stay of each project is still OPEN, so "Done" is never measured.
    expect(ins.avgDaysInStatus.find((r) => r.status === 'Done')).toBeUndefined();
  });
});

describe('blockers from SOW Bot notes', () => {
  const note = (over: Partial<ProjectUpdate> & { id: string; projectId: string; text: string }): ProjectUpdate => ({
    by: 'SOW Bot - Aboud',
    at: at('2026-12-02'),
    kind: 'note',
    updatedAt: at('2026-12-02'),
    ...over,
  });
  const body = (blockers: string | null, extra = '• *Status*: Pending: waiting on the CLR') =>
    ['*SOW Bot notes*', extra, blockers === null ? '' : `• *Blockers*: ${blockers}`].filter(Boolean).join('\n');

  const ins = computeInsights(
    board({
      labels: TEAM_LABELS,
      projects: [
        proj({ id: 'p1', name: 'Robert Cook', statusId: 'status-working' }),
        proj({ id: 'p2', name: 'Caitlin Goodman', statusId: 'status-working' }),
        proj({ id: 'p3', name: 'Tina Smith', statusId: 'status-working' }),
        proj({ id: 'p4', name: 'Don Willey', statusId: 'l-hold' }),
        proj({ id: 'p5', name: 'Susan Stark', statusId: 'l-hold' }),
        proj({ id: 'p6', name: 'Paul Clapp', statusId: 'status-working' }),
      ],
      updates: [
        // Two categories from one bullet — a project can hit several.
        note({ id: 'u1', projectId: 'p1', text: body('roof decking questionable, AHJ wants a letter') }),
        note({ id: 'u2', projectId: 'p2', text: body('tree trim needed, survey photos missing') }),
        note({ id: 'u3', projectId: 'p3', text: body('None') }),
        // The bot's own state prefix also reads as clear.
        note({ id: 'u4', projectId: 'p6', text: body('Done: nothing outstanding') }),
        // No Blockers bullet at all — NOT an all-clear (Aboud 2026-11-27).
        note({ id: 'u5', projectId: 'p4', text: body(null, '• *SF check*: matches') }),
        // Not even a recognisable bot body.
        note({ id: 'u6', projectId: 'p5', text: '*SOW Bot notes*\nfree text, no bullets' }),
        // Superseded by a newer note on the same project, and a tombstone.
        note({ id: 'u7', projectId: 'p3', text: body('HOA approval pending'), at: at('2026-12-03') }),
        note({
          id: 'u8',
          projectId: 'p6',
          text: body('roof'),
          at: at('2026-12-03'),
          deleted: { at: at('2026-12-03'), by: 'Aboud Yousef' },
        }),
        // A human note is not a bot note.
        { id: 'u9', projectId: 'p1', text: 'blockers everywhere', by: 'Omar Rajab', at: at('2026-12-03'), kind: 'note', updatedAt: at('2026-12-03') },
      ],
    }),
    { now: NOW },
  );

  it('classifies the latest bot note per project, several categories per bullet', () => {
    expect(ins.blockers.counts['Roof']).toBe(1);
    expect(ins.blockers.counts['AHJ / permit']).toBe(1);
    expect(ins.blockers.counts['Tree / shading']).toBe(1);
    expect(ins.blockers.counts['Survey / photos']).toBe(1);
    // p3's newer note replaced its "None" — latest wins.
    expect(ins.blockers.counts['HOA']).toBe(1);
    expect(ins.blockers.examples['Roof']).toEqual(['Robert Cook']);
  });

  it('separates all-clear from "not assessed" — an absent bullet is never an all-clear', () => {
    expect(ins.blockers.ok).toBe(1); // only p6's "Done: nothing outstanding"
    expect(ins.blockers.unknown).toBe(2); // p4 (no bullet) and p5 (unparseable)
    expect(ins.blockers.other).toBe(0);
  });

  it('counts the notes themselves, skipping tombstones and human posts', () => {
    expect(ins.totals.botNotes).toBe(7);
    // Six projects carry a live bot note; p6's newer one is a tombstone, so it
    // falls back to the older note rather than dropping off the list.
    expect(ins.totals.botNoteProjects).toBe(6);
    expect(ins.notesPerDay['2026-12-02']).toBe(6);
    expect(ins.notesPerDay['2026-12-03']).toBe(1);
  });
});

describe('coordinator load', () => {
  it('splits open from done per person and keeps unassigned as a board gap', () => {
    const ins = computeInsights(
      board({
        labels: TEAM_LABELS,
        projects: [
          proj({ id: 'a', statusId: 'status-working', coordinator: 'Omar Rajab' }),
          proj({ id: 'b', statusId: 'status-done', coordinator: 'Omar Rajab' }),
          proj({ id: 'c', statusId: 'status-cancelled', coordinator: 'Omar Rajab' }),
          proj({ id: 'd', statusId: 'l-hold', coordinator: "Ya'rob Alnabelsi" }),
          proj({ id: 'e', statusId: 'status-new' }),
        ],
      }),
      { now: NOW, roster: ['Khaled Mattar'] },
    );
    expect(ins.coordLoad['Omar Rajab']).toEqual({ open: 1, done: 1, total: 3 });
    expect(ins.coordLoad['Yarob Alnabelsi']).toEqual({ open: 1, done: 0, total: 1 });
    expect(ins.coordLoad[UNASSIGNED]).toEqual({ open: 1, done: 0, total: 1 });
    // The roster is in `humans` even with no board rows and no activity, so
    // "Active members 0 of 4" counts the real team.
    expect(ins.humans).toContain('Khaled Mattar');
  });
});

describe('an empty board', () => {
  it('computes without throwing and reports zeroes', () => {
    const ins = computeInsights(emptyBoard(), { now: NOW });
    expect(ins.today).toBe('2026-12-03');
    expect(ins.stuck).toEqual([]);
    expect(ins.stuckSummary.open).toBe(0);
    expect(ins.months).toEqual([]);
    expect(receivedInWin(ins, rangeWin('all', null, ins.today))).toBe(0);
    expect(ins.blockers.unknown).toBe(0);
  });
});
