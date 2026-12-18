// Phase 3 second-pass review: the pure helpers behind findings 2 and 3
// (lib/deltaSync — replayAcks, chainEtag, composeRecovery).

import { describe, expect, it } from 'vitest';
import type { BoardState } from '../board/types';
import type { PostRecord } from '../types';
import { emptyBoard, newProject } from './board';
import { chainEtag, composeRecovery, replayAcks, type LandedAck } from './deltaSync';
import { blankRecord } from './record';
import { defaultSettings } from './storage';

const T = (s: number) => `2026-12-18T10:00:${String(s).padStart(2, '0')}.000Z`;

function rec(over: Partial<PostRecord> = {}): PostRecord {
  return { ...blankRecord('A', defaultSettings()), id: 'r1', updatedAt: T(0), ...over };
}
const withNotes = (r: PostRecord, notes: Partial<PostRecord['notes']>, at: string): PostRecord => ({
  ...r,
  notes: { ...r.notes, ...notes },
  updatedAt: at,
});
const ack = (rows: PostRecord[], prevEtag?: string, etag?: string): LandedAck => ({
  prevEtag,
  etag,
  touched: { rows: rows.map((row) => ({ coll: 'records' as const, row: row as never })) },
});

describe('replayAcks', () => {
  it('puts an answer row on top of an OLDER snapshot row', () => {
    const snap = [rec()];
    const acked = withNotes(rec(), { design: 'mine' }, T(5));
    const out = replayAcks('records', snap, [ack([acked])]);
    expect(out[0]).toBe(acked);
  });

  it('never puts an answer row over a NEWER snapshot row (a teammate wrote after the op)', () => {
    const acked = withNotes(rec(), { design: 'mine' }, T(5));
    const newer = withNotes(acked, { homeowner: 'teammate' }, T(9));
    const out = replayAcks('records', [newer], [ack([acked])]);
    expect(out[0]).toBe(newer);
  });

  it('a tombstone in the snapshot newer than the answer stays', () => {
    const acked = withNotes(rec(), { design: 'mine' }, T(5));
    const gone = { ...acked, deletedAt: T(8), updatedAt: T(8) };
    const out = replayAcks('records', [gone], [ack([acked])]);
    expect(out[0].deletedAt).toBe(T(8));
  });

  it('a row the snapshot lacks (created by the op after the read) is added; equal stamps keep the snapshot', () => {
    const created = rec({ id: 'r2', updatedAt: T(3) });
    const same = rec({ updatedAt: T(0) });
    const snap = [rec()];
    const out = replayAcks('records', snap, [ack([created, same])]);
    expect(out.map((r) => r.id).sort()).toEqual(['r1', 'r2']);
    expect(out.find((r) => r.id === 'r1')).toBe(snap[0]);
  });

  it('board singles and activity: later single wins, activity is a union', () => {
    const b: BoardState = { ...emptyBoard(), projects: [{ ...newProject('P', 'A', emptyBoard().labels, T(0)), id: 'p1' }] };
    const prefs = { ...(b.prefs as object), autoSortByStatus: false, updatedAt: T(1) } as unknown as Record<string, unknown>;
    const snap = { ...b, prefs } as unknown as BoardState;
    const later = { ...prefs, autoSortByStatus: true, updatedAt: T(4) };
    const out = replayAcks('board', snap, [
      { touched: { singles: [{ key: 'prefs', value: later }], activity: [{ id: 'a1', at: T(4) } as never] } },
    ]);
    expect(out.prefs).toBe(later);
    expect(out.activity.map((e) => e.id)).toContain('a1');
  });
});

describe('chainEtag', () => {
  const a1 = ack([], 'E1', 'E2');
  const a2 = ack([], 'E2', 'E3');
  it('snapshot before the first answer → the end of the chain', () => {
    expect(chainEtag('E1', [a1, a2])).toBe('E3');
  });
  it('snapshot already includes the first answer → the end of the chain', () => {
    expect(chainEtag('E2', [a1, a2])).toBe('E3');
  });
  it('snapshot newer than every answer → its own etag', () => {
    expect(chainEtag('E7', [a1, a2])).toBe('E7');
  });
  it('a broken chain (another writer between) stops the walk there', () => {
    expect(chainEtag('E1', [a1, ack([], 'E5', 'E6')])).toBe('E2');
  });
  it('no snapshot etag → none', () => {
    expect(chainEtag(undefined, [a1])).toBeUndefined();
  });
});

describe('composeRecovery (boot, records in delta mode)', () => {
  const base = rec({ notes: { ...rec().notes, design: 'old' } });
  const disk = withNotes(base, { homeowner: 'teammate' }, T(30));

  it('keystrokes not committed → restored on the stored base, whatever the stamps say', () => {
    const live = withNotes(base, { design: 'typed' }, '2020-01-01T00:00:00.000Z');
    expect(composeRecovery(live, disk, { id: 'r1', rec: base })).toEqual({ restore: true, base });
  });
  it('nothing uncommitted (equal to the base apart from the stamp) → not restored', () => {
    const live = { ...base, updatedAt: '2099-01-01T00:00:00.000Z' };
    expect(composeRecovery(live, disk, { id: 'r1', rec: base })).toEqual({ restore: false });
  });
  it('Compose moved on to another record → not restored', () => {
    const live = withNotes(base, { design: 'typed' }, T(40));
    expect(composeRecovery(live, disk, { id: 'r9', rec: null })).toEqual({ restore: false });
  });
  it('deleted on disk → not restored', () => {
    const live = withNotes(base, { design: 'typed' }, T(40));
    expect(composeRecovery(live, { ...disk, deletedAt: T(31) }, { id: 'r1', rec: base })).toEqual({ restore: false });
  });
  it('a brand-new draft never committed → restored as a create', () => {
    const live = withNotes(rec({ id: 'n1' }), { design: 'typed' }, T(40));
    expect(composeRecovery(live, undefined, { id: 'n1', rec: null })).toEqual({ restore: true, base: null });
  });
  it('no stored base (first delta boot / refused write) → the legacy stamp rule', () => {
    expect(composeRecovery(withNotes(base, { design: 'typed' }, T(40)), disk, null)).toBe('legacy');
    expect(composeRecovery(withNotes(base, { design: 'typed' }, T(40)), disk, { id: 'r1', rec: null })).toBe('legacy');
  });
});
