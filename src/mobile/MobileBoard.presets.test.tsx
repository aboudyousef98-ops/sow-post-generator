// @vitest-environment jsdom
// Phase 2.3 (2026-12-18): the web's view presets on the phone board — the
// same lib/boardViews.viewPresets / isPresetActive, the web's "Needs
// attention" predicate (needsAttention), the "Scheduled" install-date sort,
// "Mine" = coordinator OR SVT partner, and all of it remembered per person
// per device (lib/mobilePrefs).

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardProject, BoardState } from '../board/types';
import type { PostRecord } from '../types';
import { emptyBoard, newProject } from '../lib/board';
import { MOBILE_PREFS_PREFIX, loadMobileBoardPrefs } from '../lib/mobilePrefs';
import MobileBoard from './MobileBoard';

const ME = 'Omar Rajab';
const NOW = new Date();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const isoDay = (offset: number) => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function Harness({ board: initial, username = 'omar', records = [] }: { board: BoardState; username?: string; records?: PostRecord[] }) {
  const [board, setBoard] = useState(initial);
  return (
    <MobileBoard
      board={board}
      setBoard={setBoard}
      records={records}
      me={ME}
      meUsername={username}
      isAdmin
      authors={[ME, 'Aboud Yousef']}
      toast={() => {}}
      onOpenDraft={() => {}}
    />
  );
}

const record = (id: string, projectId: string, install: string) =>
  ({
    id,
    status: 'draft',
    projectId,
    author: ME,
    sf: { installScheduledDate: install },
    updatedAt: daysAgo(1),
  }) as unknown as PostRecord;

function row(id: string, name: string, over: Partial<BoardProject>, position: number): BoardProject {
  const base = emptyBoard();
  return {
    ...newProject(name, ME, base.labels, daysAgo(1)),
    id,
    coordinator: 'Aboud Yousef',
    statusId: 'status-working',
    updatedAt: daysAgo(1),
    position,
    ...over,
  };
}

/**
 * - mine1: I coordinate it (Design phase).
 * - partner1: Aboud coordinates, I am the SVT partner (in Pre-Design).
 * - stale1: nobody touched it for 30 days.
 * - overdue1: install date passed yesterday (linked post), touched recently.
 * - cancelled1: cancelled AND untouched for 30 days — never "needs attention".
 * - sched1 / sched2 / sched3: Schedule phase; installs in 10 days, 3 days, none.
 */
function presetBoard(): BoardState {
  const base = emptyBoard();
  return {
    ...base,
    projects: [
      row('mine1', 'Mine Customer', { coordinator: ME, phaseId: 'phase-design' }, 900),
      row('partner1', 'Partner Customer', { statusId: 'status-predesign', svtPartner: ME, preDesignStatusId: 'predesign-working' }, 800),
      row('stale1', 'Stale Customer', { updatedAt: daysAgo(30) }, 700),
      row('overdue1', 'Overdue Customer', {}, 600),
      row('cancelled1', 'Cancelled Customer', { statusId: 'status-cancelled', updatedAt: daysAgo(30) }, 500),
      row('sched1', 'Sched Later', { phaseId: 'phase-schedule' }, 400),
      row('sched2', 'Sched Sooner', { phaseId: 'phase-schedule' }, 300),
      row('sched3', 'Sched Undated', { phaseId: 'phase-schedule' }, 200),
    ],
  };
}
const RECORDS = [record('r1', 'overdue1', isoDay(-1)), record('r2', 'sched1', isoDay(10)), record('r3', 'sched2', isoDay(3))];

const views = () => screen.getByRole('group', { name: 'View' });
const preset = (name: string) => within(views()).getByRole('button', { name });
const lit = () => within(views()).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
/** Every row the board lists: the active table, then each section card (opened). */
const tableNames = () => [...document.querySelectorAll('.m-board-table tbody .m-cell-name-text')].map((e) => e.textContent);
function cardNames(cls: string): string[] {
  const card = document.querySelector(cls) as HTMLElement;
  const toggle = within(card).getAllByRole('button')[0];
  if (!card.querySelector('.m-done-list')) fireEvent.click(toggle);
  return [...card.querySelectorAll('.m-done-name')].map((e) => e.textContent ?? '');
}

describe('MobileBoard — view presets (Phase 2.3)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(cleanup);

  it('renders the web’s five presets as ONE group, "All active" lit on a clean slate', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    expect(within(views()).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'All active',
      'Mine',
      'Needs scheduling',
      'Scheduled',
      'Needs attention',
    ]);
    expect(lit()).toEqual(['All active']);
  });

  it('Mine = coordinator OR SVT partner (matchesPerson), as on the web', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Mine'));
    expect(lit()).toEqual(['Mine']);
    expect(tableNames()).toEqual(['Mine Customer']);
    expect(cardNames('.m-predesign')).toEqual(['Partner Customer']);
    // The "My projects" chip is the same filter — lit.
    expect(screen.getByRole('button', { name: 'My projects' }).className).toMatch(/\bon\b/);
  });

  it('Needs scheduling = the Design phase', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Needs scheduling'));
    expect(lit()).toEqual(['Needs scheduling']);
    expect(tableNames()).toEqual(['Mine Customer']);
  });

  it('Scheduled = the Schedule phase, soonest install first, undated LAST', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Scheduled'));
    expect(lit()).toEqual(['Scheduled']);
    expect(tableNames()).toEqual(['Sched Sooner', 'Sched Later', 'Sched Undated']);
    // The sort is visible and removable — never an invisible re-order.
    const chip = screen.getByRole('button', { name: /Soonest install first/ });
    fireEvent.click(chip);
    expect(tableNames()).toEqual(['Sched Later', 'Sched Sooner', 'Sched Undated']); // position order again
    expect(lit()).toEqual(['Scheduled']); // still the Scheduled filters
  });

  it('a preset WITHOUT a sort leaves the sort alone (the web’s rule), until the chip removes it', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Scheduled'));
    fireEvent.click(preset('All active'));
    expect(screen.getByRole('button', { name: /Soonest install first/ })).toBeTruthy();
    // Install-dated rows first (overdue1 yesterday, sched2, sched1), then the rest.
    expect(tableNames().slice(0, 3)).toEqual(['Overdue Customer', 'Sched Sooner', 'Sched Later']);
  });

  it('Needs attention = stale or overdue install, never cancelled (the web’s predicate)', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Needs attention'));
    expect(lit()).toEqual(['Needs attention']);
    expect(tableNames()).toEqual(['Stale Customer', 'Overdue Customer']);
    expect(cardNames('.m-scope')).toEqual([]); // the cancelled row is NOT flagged
  });

  it('Needs attention is never invisible: a chip shows it and removes it', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Needs attention'));
    const chip = screen.getByRole('button', { name: /Needs attention — remove this filter/ });
    fireEvent.click(chip);
    expect(screen.queryByRole('button', { name: /Needs attention — remove this filter/ })).toBeNull();
    expect(lit()).toEqual(['All active']);
    expect(tableNames()).toContain('Mine Customer');
  });

  it('"Clear filters" clears Needs attention too', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Needs attention'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(lit()).toEqual(['All active']);
  });

  it('exactly one preset is lit at a time', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    for (const name of ['Mine', 'Needs scheduling', 'Scheduled', 'Needs attention', 'All active']) {
      fireEvent.click(preset(name));
      expect(lit()).toEqual([name]);
    }
  });

  it('a manual filter that matches no preset lights nothing; a preset then resets it (clean slate)', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Status ▾' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter by status' })).getByRole('button', { name: /Working on it/ }));
    expect(lit()).toEqual([]);

    fireEvent.click(preset('Mine'));
    expect(lit()).toEqual(['Mine']);
    expect(screen.getByRole('button', { name: 'Status ▾' })).toBeTruthy(); // status filter gone
  });

  it('typing a search lights nothing (the web counts search too); a preset clears it', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'sched' } });
    expect(lit()).toEqual([]);
    fireEvent.click(preset('All active'));
    expect((screen.getByLabelText('Search projects') as HTMLInputElement).value).toBe('');
  });

  it('the existing chips keep working alongside the presets', () => {
    render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Design/Schedule ▾' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter by Design/Schedule' })).getByRole('button', { name: /Schedule/ }));
    // A Schedule-phase filter IS the Scheduled preset's filter set.
    expect(lit()).toEqual(['Scheduled']);
    expect(tableNames()).toEqual(['Sched Later', 'Sched Sooner', 'Sched Undated']); // no sort from a chip
  });

  it('remembers Needs attention and the sort across a remount, per username', () => {
    const { unmount } = render(<Harness board={presetBoard()} records={RECORDS} />);
    fireEvent.click(preset('Scheduled'));
    fireEvent.click(preset('Needs attention'));
    expect(loadMobileBoardPrefs('omar')).toMatchObject({ staleOnly: true, sort: 'installDate', phaseId: null });
    unmount();

    render(<Harness board={presetBoard()} records={RECORDS} />);
    expect(lit()).toEqual(['Needs attention']);
    expect(screen.getByRole('button', { name: /Soonest install first/ })).toBeTruthy();
    cleanup();

    render(<Harness board={presetBoard()} records={RECORDS} username="aboud" />);
    expect(lit()).toEqual(['All active']);
    expect(screen.queryByRole('button', { name: /Soonest install first/ })).toBeNull();
  });

  it('prefs stored before Phase 2.3 (no staleOnly / sort keys) load fine', () => {
    localStorage.setItem(
      `${MOBILE_PREFS_PREFIX}omar`,
      JSON.stringify({ mine: true, statusId: null, coordinator: null, phaseId: null, open: { review: true }, widths: {} }),
    );
    render(<Harness board={presetBoard()} records={RECORDS} />);
    expect(lit()).toEqual(['Mine']);
    expect(screen.queryByRole('button', { name: /Soonest install first/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Needs attention — remove/ })).toBeNull();
  });
});

describe('MobileBoard — Mine counts the Reviewer (Aboud 2026-12-20)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(cleanup);

  const reviewBoard = (): BoardState => ({
    ...emptyBoard(),
    projects: [
      row('c1', 'Coord Customer', { coordinator: ME, reviewer: '' }, 900),
      row('r1', 'Review Customer', { coordinator: 'Maria Jackson', reviewer: ME }, 800),
      row('b1', 'Both Customer', { coordinator: ME, reviewer: ME }, 700),
      row('o1', 'Other Customer', { coordinator: 'Maria Jackson', reviewer: 'Mohammad Refai' }, 600),
    ],
  });

  it('Mine shows rows I coordinate AND rows I review, once each; not unrelated rows', () => {
    render(<Harness board={reviewBoard()} records={[]} />);
    fireEvent.click(preset('Mine'));
    expect(tableNames()).toEqual(['Coord Customer', 'Review Customer', 'Both Customer']);
  });

  it('the "My projects" chip is the same filter', () => {
    render(<Harness board={reviewBoard()} records={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));
    expect(tableNames()).toEqual(['Coord Customer', 'Review Customer', 'Both Customer']);
  });

  it('the Person (coordinator) filter is unchanged — reviewing is not coordinating', () => {
    localStorage.setItem(
      `${MOBILE_PREFS_PREFIX}omar`,
      JSON.stringify({ mine: false, statusId: null, coordinator: ME, phaseId: null, open: {}, widths: {} }),
    );
    render(<Harness board={reviewBoard()} records={[]} />);
    expect(tableNames()).toEqual(['Coord Customer', 'Both Customer']);
  });
});

describe('MobileBoard — coordinator filter = matchesPerson (review M1)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(cleanup);

  it('filtering by a person finds the rows they coordinate AND the rows they are SVT partner on, as on the web', () => {
    // The remembered coordinator filter (same key the chip writes).
    localStorage.setItem(
      `${MOBILE_PREFS_PREFIX}omar`,
      JSON.stringify({ mine: false, statusId: null, coordinator: ME, phaseId: null, open: {}, widths: {} }),
    );
    render(<Harness board={presetBoard()} records={RECORDS} />);
    expect(tableNames()).toEqual(['Mine Customer']);
    // Partner Customer is coordinated by Aboud — Omar is its SVT partner.
    expect(cardNames('.m-predesign')).toEqual(['Partner Customer']);
  });
});
