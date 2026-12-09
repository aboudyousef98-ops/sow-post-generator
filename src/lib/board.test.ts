import { describe, expect, it } from 'vitest';
import type { BoardLabel, BoardProject, BoardState } from '../board/types';
import {
  activityForPatch,
  autoSortOn,
  boardSignature,
  cancelledStatusIds,
  cleanName,
  defaultLabel,
  emptyBoard,
  fieldLabel,
  findDuplicate,
  isCancelledLabel,
  isOutOfScopeLabel,
  isPredesignLabel,
  labelTextColor,
  labelsFor,
  linkedPosts,
  matchProjectByCustomer,
  mergeBoard,
  nameKey,
  newProject,
  nextPrefs,
  patchProject,
  positionForMove,
  predesignStatusIds,
  sameReasons,
  seedLabels,
  withPredesignDefault,
} from './board';

const T0 = '2026-10-02T10:00:00.000Z';
const T1 = '2026-10-02T11:00:00.000Z';
const T2 = '2026-10-02T12:00:00.000Z';

function proj(over: Partial<BoardProject> = {}): BoardProject {
  return { ...newProject('Martha Thompson', 'Aboud Yousef', seedLabels(), T0), id: over.id ?? 'p1', ...over };
}

describe('labelTextColor', () => {
  it('dark ink on light swatches, white on dark ones', () => {
    expect(labelTextColor('#FFCB00')).toBe('#323338'); // yellow
    expect(labelTextColor('#C4C4C4')).toBe('#323338'); // light grey
    expect(labelTextColor('#BB3354')).toBe('#ffffff'); // dark red
    expect(labelTextColor('#043d4f')).toBe('#ffffff'); // brand navy
  });
  it('falls back to ink on malformed input', () => {
    expect(labelTextColor('red')).toBe('#323338');
  });
});

describe('seed labels', () => {
  it('seeds 5 status + 2 phase + 4 pre-design, New project is the default', () => {
    const labels = seedLabels();
    // Status order is the PIPELINE RANK the always-ordered board sorts by, so
    // work in progress leads and untouched work trails (Aboud 2026-11-05).
    // Pre-Design joined 2026-11-15 (the SVT collab taskforce), ranked just
    // before the live board's "Installation Review" (180). Cancelled joined
    // 2026-11-24, ranked 950 (terminal, trails the pipeline, before "New").
    expect(labelsFor(labels, 'status').map((l) => l.name)).toEqual([
      'Working on it',
      'Done',
      'Pre-Design',
      'Cancelled',
      'New project',
    ]);
    expect(labelsFor(labels, 'phase').map((l) => l.name)).toEqual(['Design', 'Schedule']);
    // The Pre-Design sub-status column (Aboud 2026-11-15): the four states he
    // named, Working on it first and the default.
    expect(labelsFor(labels, 'predesign').map((l) => l.name)).toEqual([
      'Working on it',
      'Done',
      'Pending Additional Information',
      'Pending Updates',
    ]);
    expect(defaultLabel(labels, 'predesign')?.name).toBe('Working on it');
    // Last in the order, still the label a new row gets — the two are
    // independent, which is the whole point of "new project at last".
    expect(defaultLabel(labels, 'status')?.name).toBe('New project');
    expect(labels.find((l) => l.name === 'Done')?.isDone).toBe(true);
  });

  it('seeds Cancelled as a neutral-grey status that routes to Out of SOW scope', () => {
    const labels = seedLabels();
    const cancelled = labels.find((l) => l.id === 'status-cancelled');
    expect(cancelled?.name).toBe('Cancelled');
    expect(cancelled?.color).toBe('#808080'); // neutral grey from LABEL_PALETTE
    expect(cancelled?.isDone).toBe(false);
    expect(cancelled?.isDefault).toBe(false);
    // Routes to Out of SOW scope on the name default, like Hold/Sonnen.
    expect(isOutOfScopeLabel(cancelled)).toBe(true);
    // ...and is recognised as cancelled (the narrower flag-muting check).
    expect(isCancelledLabel(cancelled)).toBe(true);
    expect(cancelledStatusIds(labels)).toEqual(new Set(['status-cancelled']));
    // 'Done' and 'Hold' are NOT cancelled — the narrow check must not widen.
    expect(isCancelledLabel(labels.find((l) => l.id === 'status-done'))).toBe(false);
  });

  it('the Pre-Design seeds can be archived if the team retires them (not system labels)', () => {
    for (const l of seedLabels().filter((l) => l.id.startsWith('predesign-') || l.id === 'status-predesign')) {
      expect(l.isSystem).toBe(false);
    }
  });

  it('the seed ranks bracket the team\'s own labels rather than colliding with them', () => {
    const status = seedLabels().filter((l) => l.columnKey === 'status');
    const working = status.find((l) => l.name === 'Working on it')!.sortOrder;
    const brandNew = status.find((l) => l.name === 'New project')!.sortOrder;
    // The live board's team-created statuses sit at 30–180 (Hold, Pending …,
    // Installed, Installation Review), so these two must sit outside that.
    expect(working).toBeLessThan(30);
    expect(brandNew).toBeGreaterThan(180);
  });

  it('a user rename survives merging with a fresh seed (fixed ids, epoch stamp)', () => {
    const base = emptyBoard();
    const renamed = base.labels.map((l) =>
      l.id === 'status-done' ? { ...l, name: 'Shipped', updatedAt: T1 } : l,
    );
    const merged = mergeBoard({ ...base, labels: renamed }, emptyBoard());
    expect(merged.labels.find((l) => l.id === 'status-done')?.name).toBe('Shipped');
    expect(merged.labels.filter((l) => l.columnKey === 'status')).toHaveLength(5);
  });
});

describe('mergeBoard', () => {
  it('newer updatedAt wins per project; unknown rows are added', () => {
    const a = proj({ name: 'Old', updatedAt: T0 });
    const b = { ...a, name: 'New', updatedAt: T1 };
    const other = proj({ id: 'p2', name: 'Second' });
    const merged = mergeBoard(
      { ...emptyBoard(), projects: [a] },
      { projects: [b, other] },
    );
    expect(merged.projects.find((p) => p.id === 'p1')?.name).toBe('New');
    expect(merged.projects).toHaveLength(2);
  });

  it('a tombstone with a newer stamp wins the merge (delete propagates)', () => {
    const alive = proj({ updatedAt: T0 });
    const dead = { ...alive, deletedAt: T1, updatedAt: T1 };
    const merged = mergeBoard({ ...emptyBoard(), projects: [dead] }, { projects: [alive] });
    expect(merged.projects[0].deletedAt).toBe(T1);
  });

  it('activity is a union by id, newest first, never duplicated', () => {
    const e1 = { id: 'a1', projectId: 'p1', actor: 'A', action: 'create' as const, at: T0 };
    const e2 = { id: 'a2', projectId: 'p1', actor: 'B', action: 'update' as const, at: T1 };
    const merged = mergeBoard(
      { ...emptyBoard(), activity: [e1] },
      { activity: [e1, e2] },
    );
    expect(merged.activity.map((a) => a.id)).toEqual(['a2', 'a1']);
  });

  it('a bot-written ahj survives a JSON save/load, the merge, and a later browser edit of another field', () => {
    const ahj = { name: 'Harris County', type: 'COUNTY' as const, floodZone: 'AE', checkedAt: '2026-12-09' };
    const server = proj({ ahj, updatedAt: T1 });
    // Browser cache round-trip is JSON.
    const loaded = JSON.parse(JSON.stringify({ ...emptyBoard(), projects: [server] })) as BoardState;
    const merged = mergeBoard({ ...emptyBoard(), projects: [proj({ updatedAt: T0 })] }, loaded);
    expect(merged.projects[0].ahj).toEqual(ahj);
    const edited = patchProject(merged.projects[0], { name: 'Renamed' }, 'Omar', T2);
    expect(edited.ahj).toEqual(ahj);
    const back = mergeBoard(merged, { projects: [edited] });
    expect(back.projects[0]).toMatchObject({ name: 'Renamed', ahj });
  });
});

describe('duplicate guard', () => {
  it('collapses case and repeated spaces (T6)', () => {
    expect(nameKey('martha  thompson ')).toBe('martha thompson');
    expect(cleanName('  martha  thompson ')).toBe('martha thompson');
    const existing = proj({ name: 'Martha Thompson' });
    expect(findDuplicate([existing], 'martha  thompson')?.id).toBe('p1');
  });
  it('ignores archived and deleted rows', () => {
    const archived = proj({ archivedAt: T1 });
    expect(findDuplicate([archived], 'Martha Thompson')).toBeUndefined();
  });
});

describe('newProject / patchProject', () => {
  it('defaults: status = default label, coordinator unassigned, newest on top', () => {
    const p = newProject('  Test   Project ', 'Omar Rajab', seedLabels(), T1);
    expect(p.name).toBe('Test Project');
    expect(p.statusId).toBe('status-new');
    // Adding a project is not claiming it (Aboud 2026-11-26) — the author only
    // lands in createdBy/updatedBy, never in coordinator.
    expect(p.coordinator).toBe('');
    expect(p.createdBy).toBe('Omar Rajab');
    expect(p.position).toBe(Date.parse(T1));
    expect(p.rating).toBeNull();
  });
  it('patch stamps updatedAt/updatedBy and never mutates', () => {
    const p = proj();
    const next = patchProject(p, { rating: 2 }, 'Omar Rajab', T2);
    expect(next.rating).toBe(2);
    expect(next.updatedBy).toBe('Omar Rajab');
    expect(next.updatedAt).toBe(T2);
    expect(p.rating).toBeNull();
  });
});

describe('activityForPatch', () => {
  it('records only changed fields, with label names resolved', () => {
    const labels = seedLabels();
    const p = proj();
    const entry = activityForPatch(p, { statusId: 'status-working', rating: null }, 'Omar Rajab', labels, T2);
    expect(entry).not.toBeNull();
    expect(entry!.changes).toEqual({
      statusId: { old: 'New project', new: 'Working on it' },
    });
    expect(entry!.actor).toBe('Omar Rajab');
  });
  it('returns null when nothing actually changed', () => {
    const p = proj();
    expect(activityForPatch(p, { rating: null }, 'X', seedLabels(), T2)).toBeNull();
  });
  it('ignores position — reorders are not activity noise', () => {
    const p = proj();
    expect(activityForPatch(p, { position: 42 }, 'X', seedLabels(), T2)).toBeNull();
  });
});

// ---- SVT pairing + flag reasons (Aboud 2026-12-07) --------------------------
// Both are OPTIONAL with the same contract as `reviewer`: a row written before
// today has neither, and must render and merge exactly as it does today.

describe('svtPartner and flagReasons on a row', () => {
  it('undefined renders as the dash, exactly like an unassigned reviewer', () => {
    const p = proj();
    expect(p.svtPartner).toBeUndefined();
    expect(p.flagReasons).toBeUndefined();
    const entry = activityForPatch(p, { svtPartner: 'Sara Al Najjar' }, 'Omar Rajab', seedLabels(), T2);
    expect(entry!.changes).toEqual({ svtPartner: { old: '—', new: 'Sara Al Najjar' } });
  });

  it('both fields carry their own human label in the activity log', () => {
    expect(fieldLabel('svtPartner')).toBe('SVT partner');
    expect(fieldLabel('flagReasons')).toBe('Flag reasons');
    // Unchanged for the field it was mirrored from.
    expect(fieldLabel('reviewer')).toBe('Reviewer');
  });

  it('the log spells flag reasons in WORDS, never as stored ids', () => {
    const entry = activityForPatch(proj(), { flagReasons: ['svt_request', 'kw15'] }, 'X', seedLabels(), T2);
    expect(entry!.changes).toEqual({ flagReasons: { old: '—', new: '≥15 kW, SVT request' } });
  });

  it('re-saving the SAME reasons in another order is not a change', () => {
    // An array compares by reference, so without the set compare every board
    // save would have written a fresh "Flag reasons" entry forever.
    const p = proj({ flagReasons: ['kw15', 'multi_story'] });
    expect(activityForPatch(p, { flagReasons: ['multi_story', 'kw15'] }, 'X', seedLabels(), T2)).toBeNull();
  });

  it('absent and [] are the same statement — clearing a never-set list logs nothing', () => {
    expect(activityForPatch(proj(), { flagReasons: [] }, 'X', seedLabels(), T2)).toBeNull();
    expect(sameReasons(undefined, [])).toBe(true);
    expect(sameReasons(['kw15'], [])).toBe(false);
    expect(sameReasons(['kw15', 'kw15'], ['kw15'])).toBe(true);
  });

  it('clearing real reasons IS logged, and reads as the dash', () => {
    const p = proj({ flagReasons: ['kw20'] });
    const entry = activityForPatch(p, { flagReasons: [] }, 'X', seedLabels(), T2);
    expect(entry!.changes).toEqual({ flagReasons: { old: '≥20 kW (big)', new: '—' } });
  });

  it('a row carrying both survives the merge, newer wins, LWW — nothing special needed', () => {
    const old = proj({ svtPartner: 'Sara Al Najjar', flagReasons: ['kw15'], updatedAt: T0 });
    const next = { ...old, svtPartner: 'Rana Odeh', flagReasons: ['kw20', 'detached'], updatedAt: T1 };
    const merged = mergeBoard({ ...emptyBoard(), projects: [old] }, { projects: [next] });
    expect(merged.projects[0].svtPartner).toBe('Rana Odeh');
    expect(merged.projects[0].flagReasons).toEqual(['kw20', 'detached']);
  });

  it('a row WITHOUT them is not given them by a merge', () => {
    const bare = proj({ updatedAt: T1 });
    const merged = mergeBoard({ ...emptyBoard(), projects: [bare] }, { projects: [proj({ updatedAt: T0 })] });
    expect('svtPartner' in merged.projects[0]).toBe(false);
    expect('flagReasons' in merged.projects[0]).toBe(false);
  });

  it('patchProject writes them without touching anything else', () => {
    const after = patchProject(proj(), { svtPartner: 'Sara Al Najjar', flagReasons: ['svt_request'] }, 'X', T2);
    expect(after.svtPartner).toBe('Sara Al Najjar');
    expect(after.flagReasons).toEqual(['svt_request']);
    expect(after.updatedAt).toBe(T2);
    expect(after.schemaVersion).toBe(1);
  });
});

describe('positionForMove', () => {
  // Displayed order is position-DESC: a (top) … c (bottom).
  const rows = [
    proj({ id: 'a', position: 3000 }),
    proj({ id: 'b', position: 2000 }),
    proj({ id: 'c', position: 1000 }),
  ];

  it('midpoint between the new neighbours', () => {
    expect(positionForMove(rows, 2, 1)).toBe(2500); // c dropped between a and b
  });
  it('dropped on top: lands above the current max', () => {
    expect(positionForMove(rows, 2, 0)!).toBeGreaterThan(3000);
  });
  it('dropped at the bottom: lands below the current min', () => {
    expect(positionForMove(rows, 0, 3)!).toBeLessThan(1000);
  });
  it('dropping a row where it already sits is a no-op', () => {
    expect(positionForMove(rows, 1, 1)).toBeNull(); // before itself
    expect(positionForMove(rows, 1, 2)).toBeNull(); // right after itself
  });
});

describe('linkedPosts', () => {
  const rec = (over: Record<string, unknown>) =>
    ({ id: 'r', status: 'draft', updatedAt: T0, projectId: 'p1', ...over }) as never;

  it('picks the newest draft and the newest posted, ignoring other projects and deleted', () => {
    const result = linkedPosts(
      [
        rec({ id: 'd1', updatedAt: T0 }),
        rec({ id: 'd2', updatedAt: T1 }),
        rec({ id: 'dead', updatedAt: T2, deletedAt: T2 }),
        rec({ id: 'other', updatedAt: T2, projectId: 'p2' }),
        rec({ id: 'po1', status: 'posted', postedAt: T0 }),
        rec({ id: 'po2', status: 'posted', postedAt: T1 }),
      ],
      'p1',
    );
    expect(result.draft?.id).toBe('d2');
    expect(result.posted?.id).toBe('po2');
  });

  it('returns empty for an unlinked project', () => {
    expect(linkedPosts([rec({})], 'p9')).toEqual({});
  });
});

describe('matchProjectByCustomer', () => {
  it('matches case/space-insensitively, skips archived rows', () => {
    const row = proj({ name: 'Martha Thompson' });
    expect(matchProjectByCustomer([row], ' martha  THOMPSON ')?.id).toBe('p1');
    expect(matchProjectByCustomer([proj({ archivedAt: T1 })], 'Martha Thompson')).toBeUndefined();
    expect(matchProjectByCustomer([row], '')).toBeUndefined();
  });
});

describe('BoardState shape', () => {
  it('emptyBoard matches the store contract', () => {
    const b: BoardState = emptyBoard();
    expect(b.projects).toEqual([]);
    expect(b.activity).toEqual([]);
    // 5 status + 2 phase + 4 pre-design sub-status (Cancelled added 2026-11-24).
    expect(b.labels.length).toBe(11);
  });
});

// ---- Pre-Design section flag (Aboud 2026-11-15) -----------------------------
// Same contract as isReviewLabel: an explicit tick wins, the name default makes
// the seeded "Pre-Design" status work with no migration, and isDone beats it.
describe('isPredesignLabel / predesignStatusIds', () => {
  const label = (over: Partial<BoardLabel>): BoardLabel => ({
    id: 'x',
    columnKey: 'status',
    name: 'Pre-Design',
    color: '#66CCFF',
    sortOrder: 175,
    isDefault: false,
    isDone: false,
    isSystem: false,
    archived: false,
    updatedAt: T0,
    ...over,
  });

  it('matches the name by default, case-insensitively, with or without the dash', () => {
    expect(isPredesignLabel(label({}))).toBe(true);
    expect(isPredesignLabel(label({ name: 'pre-design' }))).toBe(true);
    expect(isPredesignLabel(label({ name: 'Predesign' }))).toBe(true);
    expect(isPredesignLabel(label({ name: 'Working on it' }))).toBe(false);
  });

  it('an explicit flag wins over the name default', () => {
    expect(isPredesignLabel(label({ name: 'Survey analysis', predesign: true }))).toBe(true);
    expect(isPredesignLabel(label({ predesign: false }))).toBe(false);
  });

  it('isDone wins, and non-status columns never match', () => {
    expect(isPredesignLabel(label({ isDone: true }))).toBe(false);
    expect(isPredesignLabel(label({ columnKey: 'predesign' }))).toBe(false);
    expect(isPredesignLabel(undefined)).toBe(false);
  });

  it('predesignStatusIds collects every flagged status label', () => {
    const ids = predesignStatusIds([label({ id: 'a' }), label({ id: 'b', name: 'Hold' })]);
    expect(ids).toEqual(new Set(['a']));
  });
});

// Entering Pre-Design seeds the sub-status default in EVERY write path —
// the cell pick, bulk "Set status", a gate resolution, an automation. Found
// by the 2026-11-15 pre-deploy audit: only the cell pick did it at first.
describe('withPredesignDefault', () => {
  const labels = seedLabels();

  it('adds the default sub-status when moving into Pre-Design with none set', () => {
    const p = proj();
    expect(withPredesignDefault(p, { statusId: 'status-predesign' }, labels)).toEqual({
      statusId: 'status-predesign',
      preDesignStatusId: 'predesign-working',
    });
  });

  it('keeps an existing sub-status', () => {
    const p = proj({ preDesignStatusId: 'predesign-done' });
    expect(withPredesignDefault(p, { statusId: 'status-predesign' }, labels)).toEqual({
      statusId: 'status-predesign',
    });
  });

  it('leaves every other patch alone', () => {
    const p = proj();
    expect(withPredesignDefault(p, { statusId: 'status-done' }, labels)).toEqual({ statusId: 'status-done' });
    expect(withPredesignDefault(p, { rating: 3 }, labels)).toEqual({ rating: 3 });
    expect(withPredesignDefault(p, { statusId: null }, labels)).toEqual({ statusId: null });
  });
});

describe('Salesforce notes on the board (Aboud 2026-10-21)', () => {
  const NOTES = { alerts: 'Tree trims.', utilityDesign: 'Main breaker.' };

  it('activityForPatch logs a notes change as a section summary, not the full text', () => {
    const entry = activityForPatch(
      proj(),
      { sfNotes: NOTES, sfNotesAt: T2 },
      'Omar Rajab',
      seedLabels(),
      T2,
    )!;
    expect(entry.changes!.sfNotes).toEqual({
      old: '—',
      new: 'Scheduling alerts · Utility — design requirements',
    });
    expect(entry.changes!.sfNotesAt).toBeUndefined(); // timestamp is not activity noise
  });

  it('clearing the notes logs back to the em dash', () => {
    const entry = activityForPatch(
      proj({ sfNotes: NOTES }),
      { sfNotes: undefined, sfNotesAt: T2 },
      'Omar Rajab',
      seedLabels(),
      T2,
    )!;
    expect(entry.changes!.sfNotes.old).toBe('Scheduling alerts · Utility — design requirements');
    expect(entry.changes!.sfNotes.new).toBe('—');
  });

  it('equal notes are not a change, even as different objects', () => {
    const entry = activityForPatch(
      proj({ sfNotes: NOTES }),
      { sfNotes: { ...NOTES }, sfNotesAt: T2 },
      'Omar Rajab',
      seedLabels(),
      T2,
    );
    expect(entry).toBeNull();
  });

  it('patchProject can clear the notes with an explicit undefined', () => {
    const cleared = patchProject(proj({ sfNotes: NOTES, sfNotesAt: T1 }), { sfNotes: undefined }, 'X', T2);
    expect(cleared.sfNotes).toBeUndefined();
  });
});

describe('activity cap', () => {
  it('holds 5000 entries — a 62-row import must not truncate real history (was 1000)', () => {
    const activity = Array.from({ length: 5100 }, (_, i) => ({
      id: `a${i}`,
      projectId: 'p1',
      actor: 'X',
      action: 'update' as const,
      at: new Date(1700000000000 + i * 1000).toISOString(),
    }));
    const merged = mergeBoard({ ...emptyBoard(), activity }, {});
    expect(merged.activity).toHaveLength(5000);
  });
});

// Aboud 2026-11-05: auto-sort "is on for everybody not only the user using
// it", so it is shared board data rather than a localStorage preference —
// which means the merge has to resolve it, and it is not an id-keyed list.
describe('shared view prefs', () => {
  const base = (): BoardState => ({ ...emptyBoard(), projects: [proj()] });

  it('absent prefs mean auto-sort is ON — no board needs a migration', () => {
    expect(autoSortOn(emptyBoard())).toBe(true);
    expect(autoSortOn({ prefs: undefined })).toBe(true);
  });

  it('an explicit value is read back, both ways', () => {
    expect(autoSortOn({ prefs: nextPrefs(false, 'Aboud Yousef', T0) })).toBe(false);
    expect(autoSortOn({ prefs: nextPrefs(true, 'Aboud Yousef', T0) })).toBe(true);
  });

  it('newer updatedAt wins', () => {
    const mine = { ...base(), prefs: nextPrefs(false, 'Aboud Yousef', T0) };
    const theirs = { ...base(), prefs: nextPrefs(true, 'Omar Rajab', T1) };
    expect(mergeBoard(mine, theirs).prefs).toEqual(theirs.prefs);
    expect(mergeBoard(theirs, mine).prefs).toEqual(theirs.prefs);
  });

  it('a side that HAS prefs beats a side that does not', () => {
    // Otherwise the person who turned it off would have it turned back on by
    // the next sync from a teammate whose cache predates the feature.
    const off = { ...base(), prefs: nextPrefs(false, 'Aboud Yousef', T0) };
    expect(mergeBoard(base(), off).prefs).toEqual(off.prefs);
    expect(mergeBoard(off, base()).prefs).toEqual(off.prefs);
  });

  it('two boards with no prefs stay without — nothing is invented', () => {
    expect(mergeBoard(base(), base()).prefs).toBeUndefined();
  });

  it('merging prefs does not disturb the rest of the board', () => {
    const withPrefs = { ...base(), prefs: nextPrefs(false, 'Aboud Yousef', T1) };
    const merged = mergeBoard(base(), withPrefs);
    expect(merged.projects).toHaveLength(1);
    expect(merged.labels.length).toBe(seedLabels().length);
  });
});

describe('channel rotation (2026-12-09)', () => {
  const base = (): BoardState => ({ ...emptyBoard(), projects: [proj()] });
  const cfg = (hour: string, updatedAt: string) => ({
    order: ['Aboud Yousef', 'Omar Rajab'],
    startDate: '2026-12-07',
    hour,
    updatedAt,
    updatedBy: 'Aboud Yousef',
  });
  const ovr = (id: string, person: string, updatedAt: string, extra: Record<string, unknown> = {}) => ({
    id,
    person,
    updatedAt,
    updatedBy: 'Aboud Yousef',
    ...extra,
  });

  it('resolves the config by updatedAt, like prefs — it is one object', () => {
    const mine = { ...base(), rotation: cfg('10:00', T0) };
    const theirs = { ...base(), rotation: cfg('11:00', T1) };
    expect(mergeBoard(mine, theirs).rotation).toEqual(theirs.rotation);
    expect(mergeBoard(theirs, mine).rotation).toEqual(theirs.rotation);
  });

  it('a side that HAS a config beats a side that does not', () => {
    const set = { ...base(), rotation: cfg('10:00', T0) };
    expect(mergeBoard(base(), set).rotation).toEqual(set.rotation);
    expect(mergeBoard(set, base()).rotation).toEqual(set.rotation);
  });

  it('invents no config when neither side has one', () => {
    expect(mergeBoard(base(), base()).rotation).toBeUndefined();
  });

  it('keeps two different days of override — this is why they are a separate key', () => {
    // Folded into the config object, these would resolve by whole-object LWW
    // and one person's swap would vanish without a trace.
    const mine = { ...base(), rotationOverrides: [ovr('2026-12-10', 'Lozi', T0)] };
    const theirs = { ...base(), rotationOverrides: [ovr('2026-12-11', 'Anas', T1)] };

    const merged = mergeBoard(mine, theirs);

    expect(merged.rotationOverrides?.map((o) => o.id).sort()).toEqual(['2026-12-10', '2026-12-11']);
  });

  it('resolves two edits of the SAME day by updatedAt', () => {
    const mine = { ...base(), rotationOverrides: [ovr('2026-12-10', 'Lozi', T0)] };
    const theirs = { ...base(), rotationOverrides: [ovr('2026-12-10', 'Anas', T1)] };
    expect(mergeBoard(mine, theirs).rotationOverrides).toEqual([ovr('2026-12-10', 'Anas', T1)]);
  });

  it('propagates an override tombstone rather than resurrecting the row', () => {
    const live = { ...base(), rotationOverrides: [ovr('2026-12-10', 'Lozi', T0)] };
    const killed = { ...base(), rotationOverrides: [ovr('2026-12-10', 'Lozi', T1, { deletedAt: T1 })] };
    expect(mergeBoard(live, killed).rotationOverrides?.[0].deletedAt).toBe(T1);
    expect(mergeBoard(killed, live).rotationOverrides?.[0].deletedAt).toBe(T1);
  });

  it('does not disturb the rest of the board', () => {
    const withRotation = { ...base(), rotation: cfg('10:00', T1) };
    const merged = mergeBoard(base(), withRotation);
    expect(merged.projects).toEqual(base().projects);
    expect(merged.labels.length).toBe(mergeBoard(base(), base()).labels.length);
  });
});

describe('boardSignature covers the rotation keys', () => {
  // Without this, a teammate changing the rotation would not re-render until
  // some OTHER change happened to move the signature — the same trap the
  // `fields` line in boardSignature was added for.
  const base = (): BoardState => ({ ...emptyBoard(), projects: [proj()] });
  const cfg = (hour: string, updatedAt: string) => ({
    order: ['Aboud Yousef'],
    startDate: '2026-12-07',
    hour,
    updatedAt,
    updatedBy: 'Aboud Yousef',
  });

  it('changes when the rotation config is edited', () => {
    expect(boardSignature({ ...base(), rotation: cfg('10:00', T0) })).not.toBe(
      boardSignature({ ...base(), rotation: cfg('11:00', T1) }),
    );
  });

  it('changes when the config appears for the first time', () => {
    expect(boardSignature(base())).not.toBe(boardSignature({ ...base(), rotation: cfg('10:00', T0) }));
  });

  it('changes when a one-off override is added', () => {
    const ovr = { id: '2026-12-10', person: 'Lozi', updatedAt: T0, updatedBy: 'Aboud Yousef' };
    expect(boardSignature(base())).not.toBe(boardSignature({ ...base(), rotationOverrides: [ovr] }));
  });

  it('is unchanged when nothing about the rotation moved', () => {
    const a = { ...base(), rotation: cfg('10:00', T0) };
    expect(boardSignature(a)).toBe(boardSignature({ ...base(), rotation: cfg('10:00', T0) }));
  });
});
