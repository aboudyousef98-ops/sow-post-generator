// Phase 2.3 (2026-12-18): the two pure helpers the phone board's view
// presets share with the web — `needsAttention` (the web's staleOnly filter,
// now called by BoardTab too) and `sortByInstallDate` (the "Scheduled"
// preset's order, undated last).

import { describe, expect, it } from 'vitest';
import type { BoardProject } from '../board/types';
import { cancelledStatusIds, emptyBoard, newProject } from './board';
import { needsAttention, sortByInstallDate } from './boardViews';

const TODAY = '2026-12-18';
const labels = emptyBoard().labels;
const cancelled = cancelledStatusIds(labels);
const p = (id: string, over: Partial<BoardProject> = {}): BoardProject => ({
  ...newProject(id, 'x', labels, '2026-12-17T10:00:00.000Z'),
  id,
  statusId: 'status-working',
  ...over,
});

describe('needsAttention', () => {
  it('a row touched recently with no install date is fine', () => {
    expect(needsAttention(p('a'), null, TODAY, cancelled)).toBe(false);
  });
  it('untouched for 14+ days needs attention', () => {
    expect(needsAttention(p('a', { updatedAt: '2026-12-04T09:00:00.000Z' }), null, TODAY, cancelled)).toBe(true);
    expect(needsAttention(p('a', { updatedAt: '2026-12-05T09:00:00.000Z' }), null, TODAY, cancelled)).toBe(false);
  });
  it('an install date already passed needs attention', () => {
    expect(needsAttention(p('a'), '2026-12-17', TODAY, cancelled)).toBe(true);
    expect(needsAttention(p('a'), TODAY, TODAY, cancelled)).toBe(false);
  });
  it('a cancelled row never does, however old', () => {
    const c = p('a', { statusId: 'status-cancelled', updatedAt: '2026-01-01T00:00:00.000Z' });
    expect(needsAttention(c, '2026-01-02', TODAY, cancelled)).toBe(false);
  });
});

describe('sortByInstallDate', () => {
  it('soonest first, undated last, incoming order kept among equals, input untouched', () => {
    const rows = [p('none1'), p('late'), p('soon'), p('none2'), p('soon2')];
    const install: Record<string, string> = { late: '2026-12-30', soon: '2026-12-20', soon2: '2026-12-20' };
    const input = [...rows];
    const out = sortByInstallDate(rows, (r) => install[r.id] ?? null);
    expect(out.map((r) => r.id)).toEqual(['soon', 'soon2', 'late', 'none1', 'none2']);
    expect(rows).toEqual(input);
  });
});
