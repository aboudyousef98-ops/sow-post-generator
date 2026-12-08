// Ctrl+Z on the board (Aboud 2026-12-04) — pure-logic tests for the session
// undo stack. The conflict rule under test is the SAME one reversePatch
// already enforces for the per-entry "↩ Undo" in the activity log: a field
// someone has changed since is skipped, never clobbered.

import { describe, expect, it } from 'vitest';
import { newProject, seedLabels } from './board';
import type { BoardField } from './boardFields';
import {
  UNDO_CAP,
  describeUndo,
  popUndo,
  pushUndo,
  undoEntryFor,
  type UndoEntry,
} from './boardUndo';
import type { BoardProject } from '../board/types';

const labels = seedLabels();
const mk = (over: Partial<BoardProject>): BoardProject => ({
  ...newProject('John Smith', 'Aboud Yousef', labels, '2026-12-01T00:00:00.000Z'),
  id: 'p1',
  ...over,
});

const NOW = '2026-12-04T10:00:00.000Z';

const kw: BoardField = {
  id: 'f_kw',
  label: 'System kW',
  type: 'number',
  unit: 'kW',
  createdBy: 'Aboud Yousef',
  createdAt: NOW,
  updatedAt: NOW,
};

/** A one-field entry for the stack tests, without going through undoEntryFor. */
const entry = (over: Partial<UndoEntry> = {}): UndoEntry => ({
  projectId: 'p1',
  projectName: 'John Smith',
  patch: { coordinator: 'Omar Rajab' },
  forward: { coordinator: 'Anas Jaber' },
  fields: { coordinator: { name: 'SOW coordinator', value: 'Omar Rajab' } },
  label: 'SOW coordinator back to “Omar Rajab” — John Smith',
  at: NOW,
  ...over,
});

describe('undoEntryFor — what an edit puts on the stack', () => {
  it('captures the inverse patch, the forward values and a toast label', () => {
    const row = mk({ statusId: 'status-new' });
    const e = undoEntryFor(row, { statusId: 'status-working' }, labels, [], NOW)!;

    expect(e.patch).toEqual({ statusId: 'status-new' }); // back to where it was
    expect(e.forward).toEqual({ statusId: 'status-working' }); // the "changed since" probe
    expect(e.projectId).toBe('p1');
    expect(e.at).toBe(NOW);
    expect(e.label).toBe('Status back to “New project” — John Smith');
  });

  it('reads a rating as stars and an emptied field as a dash', () => {
    const rated = mk({ rating: 3 });
    expect(undoEntryFor(rated, { rating: 5 }, labels, [], NOW)!.label).toBe(
      'Rating back to “3 stars” — John Smith',
    );
    const unrated = mk({ rating: null });
    expect(undoEntryFor(unrated, { rating: 5 }, labels, [], NOW)!.label).toBe(
      'Rating back to “—” — John Smith',
    );
  });

  it('names a team-defined column by its own label and formats its value', () => {
    const row = mk({ f_kw: 7.6 } as Partial<BoardProject>);
    const e = undoEntryFor(row, { f_kw: 9.1 }, labels, [kw], NOW)!;
    expect(e.patch).toEqual({ f_kw: 7.6 });
    expect(e.label).toBe('System kW back to “7.6 kW” — John Smith');
  });

  it('records an archive as its own undoable step', () => {
    const row = mk({});
    const e = undoEntryFor(row, { archivedAt: NOW }, labels, [], NOW)!;
    expect(e.patch).toEqual({ archivedAt: undefined });
    expect(e.forward).toEqual({ archivedAt: NOW });
    expect(e.label).toBe('Archive undone — John Smith');
  });

  it('ignores the writes that are deliberately not undoable', () => {
    const row = mk({ archivedAt: NOW, position: 10 });
    // Drag reorders (position), permanent deletes, and the bot/import-owned
    // note fields never reach the stack.
    expect(undoEntryFor(row, { position: 99 }, labels, [], NOW)).toBeNull();
    expect(undoEntryFor(row, { deletedAt: NOW }, labels, [], NOW)).toBeNull();
    expect(undoEntryFor(row, { sfNotes: undefined, sfNotesAt: NOW }, labels, [], NOW)).toBeNull();
    // A RESTORE is not an archive: nothing to put back.
    expect(undoEntryFor(row, { archivedAt: undefined }, labels, [], NOW)).toBeNull();
  });

  it('is null when the patch changes nothing', () => {
    const row = mk({ statusId: 'status-working', coordinator: 'Omar Rajab' });
    expect(undoEntryFor(row, { statusId: 'status-working' }, labels, [], NOW)).toBeNull();
    expect(undoEntryFor(row, { coordinator: 'Omar Rajab' }, labels, [], NOW)).toBeNull();
  });

  it('carries every changed field of a multi-field write', () => {
    const row = mk({ statusId: 'status-new', preDesignStatusId: undefined });
    // What a status pick into Pre-Design actually writes: the status plus the
    // sub-status default withPredesignDefault seeds alongside it.
    const e = undoEntryFor(
      row,
      { statusId: 'status-predesign', preDesignStatusId: 'predesign-working' },
      labels,
      [],
      NOW,
    )!;
    expect(e.patch).toEqual({ statusId: 'status-new', preDesignStatusId: undefined });
    expect(e.label).toBe('2 fields back — John Smith');
  });
});

describe('pushUndo — the session stack', () => {
  it('stacks newest last', () => {
    const stack = pushUndo(pushUndo([], entry({ at: 'a' })), entry({ at: 'b' }));
    expect(stack.map((e) => e.at)).toEqual(['a', 'b']);
  });

  it(`caps at ${UNDO_CAP}, dropping the oldest`, () => {
    let stack: UndoEntry[] = [];
    for (let i = 0; i < UNDO_CAP + 5; i++) stack = pushUndo(stack, entry({ at: `e${i}` }));
    expect(stack).toHaveLength(UNDO_CAP);
    expect(stack[0].at).toBe('e5'); // e0–e4 fell off the bottom
    expect(stack.at(-1)!.at).toBe(`e${UNDO_CAP + 4}`);
  });

  it('never mutates the stack it is given', () => {
    const before: UndoEntry[] = [];
    pushUndo(before, entry());
    expect(before).toHaveLength(0);
  });
});

describe('popUndo — LIFO, conflict-safe', () => {
  it('says so when there is nothing to undo', () => {
    expect(popUndo([], []).kind).toBe('empty');
  });

  it('applies the inverse while the row still holds what the edit set', () => {
    const row = mk({ coordinator: 'Anas Jaber' });
    const out = popUndo([entry()], [row]);
    if (out.kind !== 'apply') throw new Error(`expected apply, got ${out.kind}`);
    expect(out.patch).toEqual({ coordinator: 'Omar Rajab' });
    expect(out.label).toBe('SOW coordinator back to “Omar Rajab” — John Smith');
    expect(out.stack).toEqual([]); // popped off, undo-of-undo impossible
  });

  it('walks to the previous edit on a second pop', () => {
    const row = mk({ coordinator: 'Anas Jaber', statusId: 'status-done' });
    const stack = [
      entry({
        at: 'older',
        patch: { statusId: 'status-working' },
        forward: { statusId: 'status-done' },
        fields: { statusId: { name: 'Status', value: 'Working on it' } },
      }),
      entry({ at: 'newer' }),
    ];
    const first = popUndo(stack, [row]);
    if (first.kind !== 'apply') throw new Error('expected apply');
    expect(first.entry.at).toBe('newer');

    const second = popUndo(first.stack, [row]);
    if (second.kind !== 'apply') throw new Error('expected apply');
    expect(second.entry.at).toBe('older');
    expect(second.patch).toEqual({ statusId: 'status-working' });
    expect(second.stack).toEqual([]);
  });

  it('skips a field someone changed since and applies the rest', () => {
    const row = mk({ statusId: 'status-done', coordinator: 'Khaled Mattar' });
    const multi = entry({
      patch: { statusId: 'status-working', coordinator: 'Omar Rajab' },
      forward: { statusId: 'status-done', coordinator: 'Anas Jaber' },
      fields: {
        statusId: { name: 'Status', value: 'Working on it' },
        coordinator: { name: 'SOW coordinator', value: 'Omar Rajab' },
      },
    });
    const out = popUndo([multi], [row]);
    if (out.kind !== 'partial') throw new Error(`expected partial, got ${out.kind}`);
    expect(out.patch).toEqual({ statusId: 'status-working' }); // the coordinator is left alone
    expect(out.skipped).toEqual(['SOW coordinator']);
    expect(out.label).toBe('Status back to “Working on it” — John Smith');
  });

  it('applies nothing when every field has changed since', () => {
    const row = mk({ coordinator: 'Khaled Mattar' }); // not the value the edit set
    const out = popUndo([entry()], [row]);
    if (out.kind !== 'conflict') throw new Error(`expected conflict, got ${out.kind}`);
    expect(out.skipped).toEqual(['SOW coordinator']);
    expect(out.stack).toEqual([]); // still popped — a stuck entry must not block the next Ctrl+Z
  });

  it('treats a row that is gone as a conflict', () => {
    const out = popUndo([entry()], []);
    expect(out.kind).toBe('conflict');
  });

  it('counts an emptied value as unchanged whichever empty it stores', () => {
    // A cleared coordinator stores '', a cleared status stores null, an absent
    // team-column value is undefined — all three mean "empty", so none of them
    // may read as a conflict against the others.
    const row = mk({ coordinator: '' });
    const cleared = entry({
      patch: { coordinator: 'Omar Rajab' },
      forward: { coordinator: undefined },
    });
    expect(popUndo([cleared], [row]).kind).toBe('apply');
  });

  it('archive: restores while still archived, conflicts once someone restored it', () => {
    const archived = entry({
      patch: { archivedAt: undefined },
      forward: { archivedAt: NOW },
      fields: { archivedAt: { name: 'Archived', value: '' } },
      label: 'Archive undone — John Smith',
    });
    const stillArchived = popUndo([archived], [mk({ archivedAt: NOW })]);
    if (stillArchived.kind !== 'apply') throw new Error('expected apply');
    expect(stillArchived.patch).toEqual({ archivedAt: undefined });
    expect(stillArchived.label).toBe('Archive undone — John Smith');

    expect(popUndo([archived], [mk({ archivedAt: undefined })]).kind).toBe('conflict');
  });

  it('compares a multi-select value by contents, not by identity', () => {
    const row = mk({ f_tags: ['a', 'b'] } as Partial<BoardProject>);
    const tagged = entry({
      patch: { f_tags: ['a'] },
      forward: { f_tags: ['a', 'b'] },
      fields: { f_tags: { name: 'Tags', value: 'A, B' } },
    });
    expect(popUndo([tagged], [row]).kind).toBe('apply');
  });
});

describe('describeUndo — the toast line', () => {
  const e = entry({
    patch: { statusId: 'status-working', coordinator: 'Omar Rajab' },
    fields: {
      statusId: { name: 'Status', value: 'Working on it' },
      coordinator: { name: 'SOW coordinator', value: 'Omar Rajab' },
    },
  });

  it('names the field and the value it goes back to', () => {
    expect(describeUndo(e, ['statusId'])).toBe('Status back to “Working on it” — John Smith');
  });

  it('counts the fields instead of listing them when there are several', () => {
    expect(describeUndo(e, ['statusId', 'coordinator'])).toBe('2 fields back — John Smith');
  });

  it('says what an archive undo did', () => {
    expect(describeUndo(entry({ fields: { archivedAt: { name: 'Archived', value: '' } } }), ['archivedAt'])).toBe(
      'Archive undone — John Smith',
    );
  });
});

// ---- the Pre-Design collab fields (Aboud 2026-12-07/08) ---------------------

describe('svtPartner and flagReasons', () => {
  it('svtPartner IS undoable — it is one display-name string, like coordinator', () => {
    const row = mk({ svtPartner: 'Sara Al Najjar' });
    const e = undoEntryFor(row, { svtPartner: '' }, labels, [], NOW)!;

    expect(e.patch).toEqual({ svtPartner: 'Sara Al Najjar' });
    expect(e.forward).toEqual({ svtPartner: '' });
    expect(e.label).toBe('SVT partner back to “Sara Al Najjar” — John Smith');
  });

  it('picking up a FREE row undoes back to unclaimed, shown as the dash', () => {
    const row = mk({});
    const e = undoEntryFor(row, { svtPartner: 'Sara Al Najjar' }, labels, [], NOW)!;

    expect(e.patch).toEqual({ svtPartner: undefined });
    expect(e.label).toBe('SVT partner back to “—” — John Smith');
  });

  it('flagReasons is NOT undoable — the labels are not the ids (stage A)', () => {
    const row = mk({ flagReasons: ['kw15'] });
    // Alone, there is nothing to put on the stack at all.
    expect(undoEntryFor(row, { flagReasons: ['kw15', 'multi_story'] }, labels, [], NOW)).toBeNull();
  });

  it('a write touching both puts back only the partner, and says so', () => {
    const row = mk({ svtPartner: '', flagReasons: [] });
    const e = undoEntryFor(
      row,
      { svtPartner: 'Sara Al Najjar', flagReasons: ['kw20'] },
      labels,
      [],
      NOW,
    )!;

    expect(Object.keys(e.patch)).toEqual(['svtPartner']);
    expect(e.label).toContain('SVT partner');
  });

  it('the conflict probe still protects it: a partner changed since is skipped', () => {
    const row = mk({ svtPartner: 'Sara Al Najjar' });
    const e = undoEntryFor(row, { svtPartner: '' }, labels, [], NOW)!;
    // Somebody else (or a poll merge) paired the row again in between.
    const moved = mk({ svtPartner: 'Another Person' });

    expect(popUndo([e], [moved]).kind).toBe('conflict');
  });
});
