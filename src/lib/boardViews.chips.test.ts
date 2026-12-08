import { describe, expect, it } from 'vitest';
import type { BoardLabel } from '../board/types';
import { filterChips, NO_FILTERS, type Filters } from './boardViews';

const labels: BoardLabel[] = [
  {
    id: 's1',
    columnKey: 'status',
    name: 'Working on it',
    color: '#1f8f7a',
    sortOrder: 0,
    isDefault: false,
    isDone: false,
    isSystem: false,
    archived: false,
    updatedAt: '2026-10-01T00:00:00Z',
  },
];
const f = (over: Partial<Filters> = {}): Filters => ({ ...NO_FILTERS, ...over });

describe('filterChips', () => {
  it('is empty when nothing is filtered — so the chips row can simply not render', () => {
    expect(filterChips(f(), labels)).toEqual([]);
  });

  it('search is NOT a chip — the box is its own visible, clearable control', () => {
    expect(filterChips(f({ search: 'torres' }), labels)).toEqual([]);
  });

  it('one chip per selected person, each clearing only itself', () => {
    const chips = filterChips(f({ coordinators: ['Omar Rajab', 'Anas Yaghmour'] }), labels);
    // "Person:", not "Coordinator:", since 2026-12-07 — the filter matches the
    // SOW coordinator OR the SVT partner (matchesPerson), so a chip saying
    // "Coordinator" would be describing a filter the board no longer has. The
    // `coordinators` KEY is unchanged on purpose: renaming a persisted filter
    // field would need a migration, and this board does not do those.
    expect(chips.map((c) => c.label)).toEqual(['Person: Omar Rajab', 'Person: Anas Yaghmour']);
    // Removing Omar leaves Anas — per-chip clearing, not clear-everything.
    expect(chips[0].patch.coordinators).toEqual(['Anas Yaghmour']);
  });

  it('a status chip shows the label NAME, not the id', () => {
    const chips = filterChips(f({ statusIds: ['s1'] }), labels);
    expect(chips[0].label).toBe('Status: Working on it');
    expect(chips[0].patch.statusIds).toEqual([]);
  });

  it('Redesign Confirmed and + Possible read and clear as ONE chip', () => {
    const chips = filterChips(f({ redesignConfirmed: true, redesignIncludePossible: true }), labels);
    expect(chips).toHaveLength(1);
    expect(chips[0].label).toBe('Redesign: Confirmed + Possible');
    expect(chips[0].patch).toEqual({ redesignConfirmed: false, redesignIncludePossible: false });
  });

  it('a date range is one chip, phrased by which bounds exist', () => {
    expect(filterChips(f({ dateFrom: '2026-10-01', dateTo: '2026-10-31' }), labels)[0].label).toBe(
      'Designed 2026-10-01 – 2026-10-31',
    );
    expect(filterChips(f({ dateFrom: '2026-10-01' }), labels)[0].label).toBe('Designed from 2026-10-01');
    expect(filterChips(f({ dateTo: '2026-10-31' }), labels)[0].label).toBe('Designed until 2026-10-31');
  });

  it('the boolean toggles each produce one named chip', () => {
    const chips = filterChips(
      f({ mine: true, unratedInstallSoon: true, showArchived: true, hideCancelled: true }),
      labels,
    );
    expect(chips.map((c) => c.key).sort()).toEqual(['archived', 'hide-cancelled', 'mine', 'unrated-soon']);
  });
});
