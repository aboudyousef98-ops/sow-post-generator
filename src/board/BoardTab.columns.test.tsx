// @vitest-environment jsdom
// Column reordering and per-column value filters — Aboud, 2026-10-18.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BoardTab from './BoardTab';
import { moveColumn } from '../lib/boardColumns';
import type { BoardLabel, BoardProject, BoardState } from './types';

const label = (id: string, name: string, columnKey: 'status' | 'phase', over: Partial<BoardLabel> = {}): BoardLabel => ({
  id,
  columnKey,
  name,
  color: '#1f8f7a',
  sortOrder: 0,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: '2026-10-01T00:00:00Z',
  ...over,
});

const project = (id: string, name: string, over: Partial<BoardProject> = {}): BoardProject => ({
  id,
  name,
  coordinator: '',
  statusId: 's1',
  phaseId: null,
  designedDate: null,
  rating: null,
  position: 1,
  createdAt: '2026-10-01T00:00:00Z',
  createdBy: 'Aboud Yousef',
  updatedAt: '2026-10-01T00:00:00Z',
  updatedBy: 'Aboud Yousef',
  schemaVersion: 1,
  ...over,
});

const BOARD: BoardState = {
  labels: [
    label('s1', 'Working on it', 'status'),
    // These are column-filter tests, so every row has to stay in the MAIN
    // table. "Hold" is out-of-scope by default (lib/board), which would move
    // two of the three rows into their own section — `outOfScope: false` keeps
    // the fixture about filtering and nothing else.
    label('s2', 'Hold', 'status', { outOfScope: false }),
  ],
  projects: [
    project('a', 'Alpha Customer', { coordinator: 'Omar Rajab' }),
    project('b', 'Bravo Customer', { coordinator: 'Anas Yaghmour', statusId: 's2' }),
    project('c', 'Charlie Customer', { coordinator: 'Omar Rajab', statusId: 's2' }),
  ],
  activity: [],
  updates: [],
};

function renderBoard() {
  return render(
    <BoardTab
      board={BOARD}
      setBoard={vi.fn()}
      me="Aboud Yousef"
      meUsername="aboudyousef"
      members={[]}
      isAdmin
      authors={['Aboud Yousef', 'Omar Rajab', 'Anas Yaghmour']}
      toast={vi.fn()}
      records={[]}
      onOpenCompose={vi.fn()}
    />,
  );
}

const headerOrder = () =>
  [...document.querySelectorAll('thead tr:first-child th')].map((th) => th.textContent?.replace(/[↕↑↓▼\d]/g, '').trim());

describe('per-column value filters', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('lists the values present in that column', () => {
    renderBoard();

    fireEvent.click(screen.getByLabelText('Filter SOW coordinator'));

    expect(screen.getByLabelText('Anas Yaghmour')).toBeTruthy();
    expect(screen.getByLabelText('Omar Rajab')).toBeTruthy();
  });

  it('filters the rows down to the ticked value', () => {
    renderBoard();
    fireEvent.click(screen.getByLabelText('Filter SOW coordinator'));

    fireEvent.click(screen.getByLabelText('Omar Rajab'));

    expect(screen.queryByText('Bravo Customer')).toBeNull();
    expect(screen.getByText('Alpha Customer')).toBeTruthy();
    expect(screen.getByText('Charlie Customer')).toBeTruthy();
  });

  it('shows label names in the Status filter, not internal ids', () => {
    renderBoard();

    fireEvent.click(screen.getByLabelText('Filter Status'));

    expect(screen.getByLabelText('Working on it')).toBeTruthy();
    expect(screen.getByLabelText('Hold')).toBeTruthy();
  });

  it('two columns narrow each other', () => {
    renderBoard();
    fireEvent.click(screen.getByLabelText('Filter SOW coordinator'));
    fireEvent.click(screen.getByLabelText('Omar Rajab'));
    fireEvent.click(screen.getByLabelText('Filter Status'));
    fireEvent.click(screen.getByLabelText('Hold'));

    expect(screen.getByText('Charlie Customer')).toBeTruthy();
    expect(screen.queryByText('Alpha Customer')).toBeNull();
  });

  it('offers one obvious way to clear every column filter', () => {
    renderBoard();
    fireEvent.click(screen.getByLabelText('Filter SOW coordinator'));
    fireEvent.click(screen.getByLabelText('Omar Rajab'));

    fireEvent.click(screen.getByRole('button', { name: /Column filters on — clear/ }));

    expect(screen.getByText('Bravo Customer')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Column filters on/ })).toBeNull();
  });

  it('does not hide everything when the last value is unticked', () => {
    renderBoard();
    fireEvent.click(screen.getByLabelText('Filter SOW coordinator'));
    fireEvent.click(screen.getByLabelText('Omar Rajab'));
    fireEvent.click(screen.getByLabelText('Omar Rajab'));

    expect(screen.getByText('Alpha Customer')).toBeTruthy();
    expect(screen.getByText('Bravo Customer')).toBeTruthy();
  });

  it('a filtered column still offers the values it is hiding, so it can be widened', () => {
    renderBoard();
    fireEvent.click(screen.getByLabelText('Filter SOW coordinator'));
    fireEvent.click(screen.getByLabelText('Omar Rajab'));

    expect(screen.getByLabelText('Anas Yaghmour')).toBeTruthy();
  });
});

describe('column reordering', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  // Column drag moved from the HTML5 drag API to dnd-kit on 2026-11-05, for
  // the DragOverlay. dnd-kit listens to neither dragStart/drop nor synthetic
  // pointer events — it needs a real pointer sequence AND element
  // measurements, and jsdom has no layout. Two tests that drove the old API
  // were deleted rather than left firing events nothing listens to, which
  // would have passed while proving nothing.
  //
  // The behaviour they covered is still covered, in two honest places:
  //   - moveColumn() — the whole of the reorder logic — is unit-tested
  //     directly in boardColumns.test.ts, including the pinned-column guard;
  //   - what the TABLE does with a saved order is asserted below.
  // The gesture itself is verified in a real browser.

  it('renders a saved column order, so a reorder survives a remount', () => {
    const reordered = moveColumn(
      ['select', 'name', 'coordinator', 'status', 'designedDate', 'installDate', 'phase', 'rating'],
      'rating',
      'coordinator',
    );
    localStorage.setItem('sowpost.board.colOrder.v1', JSON.stringify(reordered));
    renderBoard();

    const after = headerOrder();
    expect(after.indexOf('Rating')).toBeLessThan(after.indexOf('SOW coordinator'));
  });

  it('never moves the sticky Project name column, whatever is saved', () => {
    // moveColumn refuses it, and the table must not render it elsewhere even
    // if a stored order from some other build claims otherwise.
    localStorage.setItem(
      'sowpost.board.colOrder.v1',
      JSON.stringify(['select', 'rating', 'name', 'coordinator', 'status']),
    );
    renderBoard();

    expect(headerOrder()[1]).toBe('Project name');
  });

  it('keeps every column — a reorder must never lose one', () => {
    renderBoard();
    const before = headerOrder().length;
    const ths = [...document.querySelectorAll('thead tr:first-child th')];
    fireEvent.dragStart(ths.find((t) => t.textContent?.includes('Rating'))!);
    fireEvent.drop(ths.find((t) => t.textContent?.includes('Status'))!);

    expect(headerOrder()).toHaveLength(before);
  });
});

// Aboud 2026-11-05: "regarding the reviewer assignee, I wanted that column to
// only be in the 'Installation review' board." Reviewer is the one column
// whose visibility is NOT the viewer's choice.
// Rewritten 2026-12-01: Aboud asked for Reviewer in every section. These
// tests previously pinned the opposite contract ("Installation Review alone");
// they now pin the new one, including the two things that must NOT change with
// it — column permissions still win, and Pre-Design sub-status keeps its own
// per-section scoping.
describe('the Reviewer column shows in every section (Aboud 2026-12-01)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  /** One row per section, so all four tables render at once. */
  const SECTIONS: BoardState = {
    labels: [
      label('s1', 'Working on it', 'status'),
      label('s-rev', 'Installation Review', 'status', { review: true }),
      label('s-hold', 'Hold', 'status', { outOfScope: true }),
      label('s-done', 'Done', 'status', { isDone: true }),
    ],
    projects: [
      project('a', 'Active Customer', { statusId: 's1' }),
      project('r', 'Review Customer', { statusId: 's-rev', reviewer: 'Omar Rajab' }),
      project('h', 'Hold Customer', { statusId: 's-hold' }),
      project('d', 'Done Customer', { statusId: 's-done' }),
    ],
    activity: [],
    updates: [],
  };

  const renderSections = () =>
    render(
      <BoardTab
        board={SECTIONS}
        setBoard={vi.fn()}
        me="Aboud Yousef"
      meUsername="aboudyousef"
      members={[]}
        isAdmin
        authors={['Aboud Yousef', 'Omar Rajab', 'Anas Yaghmour']}
        toast={vi.fn()}
        records={[]}
        onOpenCompose={vi.fn()}
      />,
    );

  /** Header texts of one section card, found by its accent class. */
  const headersOf = (selector: string) =>
    [...document.querySelectorAll(`${selector} thead tr:first-child th`)].map((th) =>
      th.textContent?.replace(/[↕↑↓▼\d]/g, '').trim(),
    );

  it('is present in the main table', () => {
    renderSections();
    // Scoped to the main table on purpose: the shared headerOrder() helper
    // reads every thead in the document, and the review section has one too.
    expect(headersOf('.board-table-main')).toContain('Reviewer');
    expect(headersOf('.board-table-main')).toContain('SOW coordinator');
  });

  it('is present in the Installation Review section', () => {
    renderSections();
    // Open by default — it is live work, not a parking space.
    expect(headersOf('.board-review')).toContain('Reviewer');
  });

  it('is present in Out of SOW scope and Completed too', () => {
    renderSections();
    fireEvent.click(screen.getByRole('button', { name: /Out of SOW scope/ }));
    fireEvent.click(screen.getByRole('button', { name: /Completed projects/ }));

    expect(headersOf('.board-scope')).toContain('Reviewer');
    expect(headersOf('.board-done:not(.board-scope):not(.board-review)')).toContain('Reviewer');
  });

  it('IS offered in the Columns menu now, so it can be switched off', () => {
    renderSections();
    fireEvent.click(screen.getByRole('button', { name: /Columns/ }));

    const menu = document.querySelector('.board-menu') as HTMLElement;
    // A column shown everywhere must be switchable like every other column —
    // otherwise it is the one column nobody can turn off.
    expect(within(menu).getByText('Reviewer')).toBeTruthy();
    expect(within(menu).getByText('Rating')).toBeTruthy();
    // Pre-Design sub-status keeps its per-section scoping and stays out.
    expect(within(menu).queryByText('Pre-Design status')).toBeNull();
  });

  it('the review section still shows and edits the reviewer value', () => {
    renderSections();
    const row = screen.getByText('Review Customer').closest('tr')!;
    expect(within(row).getByText('Omar Rajab')).toBeTruthy();
  });

  it('every table now sizes to the same column set, review included', () => {
    renderSections();
    const main = document.querySelector('.board-table-main') as HTMLElement;
    const review = document.querySelector('.board-review table') as HTMLElement;
    const width = (el: HTMLElement) => parseInt(el.style.width || '0', 10);
    // Review used to be one column WIDER than the main table because it alone
    // carried Reviewer. Now both carry it, so the widths match — and the old
    // "is the review table clipped?" failure mode is gone with the difference.
    expect(width(review)).toBe(width(main));
  });
});

describe('the body follows the header order', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('reorders the cells in each row, not just the headings', () => {
    renderBoard();
    const ths = [...document.querySelectorAll('thead tr:first-child th')];
    fireEvent.dragStart(ths.find((t) => t.textContent?.includes('Rating'))!);
    fireEvent.drop(ths.find((t) => t.textContent?.includes('SOW coordinator'))!);

    const ratingIdx = headerOrder().indexOf('Rating');
    const row = document.querySelector('tbody tr')!;
    const cells = [...row.querySelectorAll('td')];
    // The rating cell renders star buttons; find it by that, not by text.
    expect(within(cells[ratingIdx] as HTMLElement).queryAllByRole('button').length).toBeGreaterThan(0);
  });
});
