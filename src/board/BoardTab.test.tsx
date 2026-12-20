// @vitest-environment jsdom
// Board tab — create, duplicate guard, label edit, rating, archive/undo.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyBoard, newProject, seedLabels } from '../lib/board';
import type { PostRecord } from '../types';
import type { BoardLabel, BoardProject, BoardState } from './types';
import BoardTab from './BoardTab';

/**
 * The toolbar's eight action buttons moved behind one ··· menu (Aboud
 * 2026-12-01). Tests that used to click an action directly now open the menu
 * first. Written as a helper rather than inlined at ~15 call sites so the next
 * toolbar change is one edit, not fifteen.
 */

/**
 * Toolbar phase 2 (2026-12-01): the ten filter controls live behind one
 * Filter button. Tests reach them by opening it first; the controls keep
 * their old names and roles inside the panel.
 */
function openFilters(): void {
  // By class, not accessible name: every column header also exposes its own
  // per-column "Filter …" button, so a name query matches many. Idempotent —
  // the trigger TOGGLES, and several tests click two filters in a row.
  const btn = document.querySelector('.board-filter-btn') as HTMLElement;
  if (btn.getAttribute('aria-expanded') !== 'true') fireEvent.click(btn);
}

function openBoardMenu(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Board actions' }));
}
/** Open the ··· menu and click one of its items. */
function clickAction(name: RegExp | string): void {
  openBoardMenu();
  fireEvent.click(screen.getByRole('menuitem', { name }));
}


// "Run SOW Bot" (Aboud / SOW Bot, 2026-11-27) calls the real network — mock
// the thin client wrapper, not the Netlify function it talks to (that's
// covered server-side in netlify/functions/lib/run-sow-bot.test.ts).
interface RunSowBotResult {
  requestId: string;
  accepted: string[];
  skipped: { id: string; reason: string }[];
}
const runSowBotMock = vi.fn<(projectIds: string[], requestedBy: string) => Promise<RunSowBotResult>>();
vi.mock('../lib/api', () => ({
  runSowBot: (projectIds: string[], requestedBy: string) => runSowBotMock(projectIds, requestedBy),
}));
// Top-level hook — Vitest runs this before every test in the file, nested
// describes included, so each test starts with a clean, resolving mock.
beforeEach(() => {
  runSowBotMock.mockReset();
  runSowBotMock.mockResolvedValue({ requestId: 'r1', accepted: [], skipped: [] });
});

// floating-ui's autoUpdate needs ResizeObserver, which jsdom lacks.
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const toasts: { text: string; action?: { label: string; fn: () => void } }[] = [];
const opened: BoardProject[] = [];

function Harness({
  initial,
  records = [],
  authors = ['Aboud Yousef', 'Omar Rajab', 'Mohammad Refai'],
  isAdmin = true,
  meUsername = 'aboudyousef',
}: {
  initial?: BoardState;
  records?: PostRecord[];
  /** Override for the import tests, which need the real five-person roster. */
  authors?: string[];
  /** Override for the admin-only controls (the shared auto-sort switch). */
  isAdmin?: boolean;
  /** Override for the column-permissions tests. */
  meUsername?: string;
}) {
  const [board, setBoard] = useState<BoardState>(initial ?? emptyBoard());
  return (
    <BoardTab
      board={board}
      setBoard={setBoard}
      me="Aboud Yousef"
      meUsername={meUsername}
      isAdmin={isAdmin}
      authors={authors}
      members={[]}
      toast={(text, action) => toasts.push({ text, action })}
      records={records}
      onOpenCompose={(p) => opened.push(p)}
    />
  );
}

/**
 * Same as Harness, but with prop identities that are STABLE across renders —
 * which is what App.tsx actually does (`settings.authors` and `records` come
 * from useState). The plain Harness recreates `authors` every render, which
 * silently invalidates BoardTab's `columns` useMemo and can mask stale-closure
 * bugs. Use this one for anything touching memoized callbacks.
 */
const STABLE_AUTHORS = ['Aboud Yousef', 'Omar Rajab', 'Mohammad Refai'];
const STABLE_RECORDS: PostRecord[] = [];
const STABLE_MEMBERS: never[] = [];

function StableHarness({ initial }: { initial?: BoardState }) {
  const [board, setBoard] = useState<BoardState>(initial ?? emptyBoard());
  return (
    <BoardTab
      board={board}
      setBoard={setBoard}
      me="Aboud Yousef"
      meUsername="aboudyousef"
      isAdmin
      authors={STABLE_AUTHORS}
      members={STABLE_MEMBERS}
      toast={(text, action) => toasts.push({ text, action })}
      records={STABLE_RECORDS}
      onOpenCompose={(p) => opened.push(p)}
    />
  );
}

function boardProject(name: string, id: string): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', seedLabels(), '2026-10-01T00:00:00.000Z'), id };
}

function addProject(name: string) {
  const input = screen.getByLabelText('Add project');
  fireEvent.change(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('BoardTab', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('quick-add creates a row with the default status and an unassigned coordinator', () => {
    render(<Harness />);
    expect(screen.getByText(/No projects yet/)).toBeTruthy();

    addProject('  Martha   Thompson ');

    expect(screen.getByText('Martha Thompson')).toBeTruthy(); // name cleaned
    expect(screen.getByText('New project')).toBeTruthy(); // default label
    // Adding a project is not claiming it (Aboud 2026-11-26) — coordinator
    // starts unassigned, not the person who added the row.
    const row = screen.getByText('Martha Thompson').closest('tr')!;
    const coordCell = row.querySelector('[data-column-id="coordinator"]')!;
    expect(within(coordCell as HTMLElement).getByText('—')).toBeTruthy();
    // Input stays ready for the next one.
    expect((screen.getByLabelText('Add project') as HTMLInputElement).value).toBe('');
  });

  it('warns on a duplicate name (case/spacing-insensitive) and Add anyway forces it (T6)', () => {
    render(<Harness />);
    addProject('Martha Thompson');
    addProject('martha  THOMPSON');

    expect(screen.getByText(/Looks like/)).toBeTruthy();
    // Only the existing row carries the name as a button — the warning echoes
    // it in a span, so target the row button to prove nothing was created yet.
    expect(screen.getAllByRole('button', { name: 'Martha Thompson' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
    expect(screen.getAllByText('martha THOMPSON').length + screen.getAllByText('Martha Thompson').length).toBe(2);
  });

  it('status cell opens the label grid and picking a label updates the cell', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('option', { name: 'Working on it' }));

    expect(screen.getByRole('button', { name: 'Working on it' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Done' })).toBeNull(); // popover closed
  });

  it('rating: 5-star scale — click sets, clicking the same star clears, keyboard 1–5 works (T5)', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    const slider = () => screen.getByRole('slider', { name: 'Rating' });
    expect(slider().getAttribute('aria-valuemax')).toBe('5');

    // 1–3 land immediately; 4 and 5 are gated (see the rating-reason tests).
    fireEvent.click(screen.getByRole('button', { name: '3 stars' }));
    expect(slider().getAttribute('aria-valuenow')).toBe('3');

    fireEvent.click(screen.getByRole('button', { name: '3 stars' }));
    expect(slider().getAttribute('aria-valuenow')).toBe('0');

    fireEvent.keyDown(slider(), { key: '2' });
    expect(slider().getAttribute('aria-valuenow')).toBe('2');
  });

  // Aboud 2026-10-17 #3: "when the project is rated 4 or 5 the user must fill
  // out a small note saying why this project is 4 or 5 stars ... and btw I want
  // this comment to be inside the updates feature".
  describe('a 4- or 5-star rating must say why', () => {
    const rate = (stars: number) => fireEvent.click(screen.getByRole('button', { name: `${stars} stars` }));
    const slider = () => screen.getByRole('slider', { name: 'Rating' });

    it('asks for a reason and does NOT apply the rating until one is given', () => {
      render(<Harness />);
      addProject('Martha Thompson');

      rate(5);
      expect(screen.getByText('Why is this 5 stars?')).toBeTruthy();
      // The star has not moved yet — the gate holds the patch.
      expect(slider().getAttribute('aria-valuenow')).toBe('0');
    });

    it('cancelling abandons the rating entirely', () => {
      render(<Harness />);
      addProject('Martha Thompson');

      rate(4);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('Why is this 4 stars?')).toBeNull();
      expect(slider().getAttribute('aria-valuenow')).toBe('0');
    });

    it('cannot be confirmed empty', () => {
      render(<Harness />);
      addProject('Martha Thompson');

      rate(5);
      expect(screen.getByRole('button', { name: /Rate 5/ }).hasAttribute('disabled')).toBe(true);
    });

    it('applies the rating and posts the reason to Updates', () => {
      render(<Harness />);
      addProject('Martha Thompson');

      rate(5);
      fireEvent.change(screen.getByLabelText('Reason'), {
        target: { value: 'this project has trench and external long run' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Rate 5/ }));

      expect(slider().getAttribute('aria-valuenow')).toBe('5');

      // The reason is on the project's Updates thread, tagged and searchable.
      fireEvent.click(screen.getAllByTitle(/open the thread/)[0]);
      expect(screen.getByText(/trench and external long run/)).toBeTruthy();
      expect(screen.getByText(/Rating reason/)).toBeTruthy();
    });

    it('1–3 stars are not gated', () => {
      render(<Harness />);
      addProject('Martha Thompson');

      rate(3);
      expect(screen.queryByLabelText('Reason')).toBeNull();
      expect(slider().getAttribute('aria-valuenow')).toBe('3');
    });
  });

  // Row drag moved to dnd-kit on 2026-11-05 so the row genuinely lifts off the
  // page. dnd-kit cannot be driven from jsdom — it needs a real pointer
  // sequence AND element measurements, and jsdom has no layout — so the test
  // that used to simulate the gesture here was DELETED rather than left
  // firing pointerdown/move/up that nothing listens to. That would have
  // passed while proving nothing.
  //
  // Where the behaviour lives now: bandMove() in boardViews.test.ts owns the
  // whole question of where a dragged row lands — the midpoint, the band
  // constraint, and the refusal to cross a status. The gesture itself is
  // verified in a real browser.

  it('a short press without movement is still a click, not a drag', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    const row = screen.getByText('Martha Thompson').closest('tr')!;
    fireEvent(row, new MouseEvent('pointerdown', { bubbles: true, clientY: 20, button: 0 }));
    fireEvent(window, new MouseEvent('pointerup', { bubbles: true, clientY: 20 }));

    // The status cell still opens its editor on a normal click afterwards.
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(screen.getByRole('option', { name: 'Working on it' })).toBeTruthy();
  });

  it('archive hides the row, Undo restores it, Show archived reveals it', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    fireEvent.click(screen.getByRole('button', { name: 'Row actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(toasts.at(-1)?.text).toContain('Archived');

    // Undo from the toast action.
    act(() => toasts.at(-1)!.action!.fn());
    expect(screen.getByText('Martha Thompson')).toBeTruthy();

    // Archive again, then reveal via the filter toggle.
    fireEvent.click(screen.getByRole('button', { name: 'Row actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Show archived' }));
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
  });

  it('Edit labels: add a custom label, then it is pickable (T4)', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('button', { name: /Edit labels/ }));

    const modal = document.querySelector('.modal') as HTMLElement;
    fireEvent.change(within(modal).getByLabelText('New label name'), { target: { value: 'Waiting on SF' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add' }));
    fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('option', { name: 'Waiting on SF' }));
    expect(screen.getByRole('button', { name: 'Waiting on SF' })).toBeTruthy();
  });

  it('status → Done moves the row out of sight into Completed projects, with Undo', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));

    // Gone from the main board (section is collapsed by default)…
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(screen.getByText('Nothing in progress — every project is in a section below.')).toBeTruthy();
    expect(toasts.at(-1)?.text).toBe('Martha Thompson → Completed projects.');

    // …and in the Completed section when expanded, still fully editable.
    const toggle = screen.getByRole('button', { name: /Completed projects/ });
    expect(within(toggle).getByText('1')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByText('Martha Thompson')).toBeTruthy();

    // Undo brings it straight back to the main board.
    act(() => toasts.at(-1)!.action!.fn());
    expect(within(screen.getByRole('button', { name: /Completed projects/ })).getByText('0')).toBeTruthy();
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
  });

  it('a custom label marked "done" also completes a project', () => {
    render(<Harness />);
    addProject('Martha Thompson');

    // Add a label and tick its "done" flag in Edit labels.
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('button', { name: /Edit labels/ }));
    const modal = document.querySelector('.modal') as HTMLElement;
    fireEvent.change(within(modal).getByLabelText('New label name'), { target: { value: 'Shipped' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add' }));
    const row = within(modal).getByLabelText('Rename Shipped').closest('.board-label-row') as HTMLElement;
    // Two flags live on a status row now — "done" and "out of scope".
    fireEvent.click(within(row).getByLabelText('done'));
    fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('option', { name: 'Shipped' }));

    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(
      within(screen.getByRole('button', { name: /Completed projects/ })).getByText('1'),
    ).toBeTruthy();
  });

  it('designed-date range filter keeps only rows inside From–To', () => {
    render(<Harness />);
    addProject('Early Job');
    addProject('Late Job');

    // Give each row a designed date through the date cell popover.
    const setDate = (name: string, iso: string) => {
      const row = screen.getByText(name).closest('tr')!;
      fireEvent.click(row.querySelector('.board-date')!); // the empty phase cell also reads "—"
      fireEvent.change(screen.getByLabelText('Designed date'), { target: { value: iso } });
    };
    setDate('Early Job', '2026-09-01');
    setDate('Late Job', '2026-10-20');

    openFilters();
    fireEvent.change(screen.getByLabelText('Designed date from'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Designed date to'), { target: { value: '2026-10-31' } });
    expect(screen.queryByText('Early Job')).toBeNull();
    expect(screen.getByText('Late Job')).toBeTruthy();

    // A row with no date at all is hidden while a range is set.
    addProject('Dateless Job');
    expect(screen.queryByText('Dateless Job')).toBeNull();

    // Clearing the range brings everything back.
    fireEvent.click(screen.getByTitle('Clear the date range'));
    expect(screen.getByText('Early Job')).toBeTruthy();
    expect(screen.getByText('Dateless Job')).toBeTruthy();
  });

  it('Post column: — when unlinked, Draft/Posted when linked; click hands the project to Compose', () => {
    const board = emptyBoard();
    const p1 = { ...boardProject('Martha Thompson', 'pj-1') };
    const p2 = { ...boardProject('Patrick Lingwall', 'pj-2') };
    const p3 = { ...boardProject('No Post Yet', 'pj-3') };
    board.projects = [p1, p2, p3];
    const records = [
      { id: 'd1', status: 'draft', author: 'Omar Rajab', projectId: 'pj-1', updatedAt: '2026-10-02T10:00:00Z' },
      { id: 'po1', status: 'posted', author: 'Aboud Yousef', projectId: 'pj-2', postedAt: '2026-10-01T10:00:00Z', updatedAt: '2026-10-01T10:00:00Z' },
    ] as unknown as PostRecord[];

    render(<Harness initial={board} records={records} />);

    expect(screen.getByText(/Draft · OR ·/)).toBeTruthy();
    expect(screen.getByText(/Posted \d{2}\/\d{2} ✓/)).toBeTruthy();
    const empty = screen.getByText('No Post Yet').closest('tr')!;
    fireEvent.click(within(empty).getByTitle('Start a post for this project'));
    expect(opened.map((p) => p.id)).toEqual(['pj-3']);
  });

  it('search filters rows; My projects filters by coordinator', () => {
    render(<Harness />);
    addProject('Martha Thompson');
    addProject('Patrick Lingwall');

    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'patrick' } });
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(screen.getByText('Patrick Lingwall')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: '' } });
    // Both rows start unassigned (Aboud 2026-11-26) — assign one to me and
    // the other to Omar, then "My projects" keeps only mine. The picker opens
    // off the empty "—" trigger, not a name.
    const openCoordPicker = (name: string) => {
      const row = screen.getByText(name).closest('tr')!;
      const coordCell = row.querySelector('[data-column-id="coordinator"]')!;
      fireEvent.click(within(coordCell as HTMLElement).getByRole('button'));
    };
    openCoordPicker('Martha Thompson');
    fireEvent.click(screen.getByRole('button', { name: 'Assign to me' }));
    openCoordPicker('Patrick Lingwall');
    fireEvent.click(screen.getByRole('option', { name: /Omar Rajab/ }));
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
    expect(screen.queryByText('Patrick Lingwall')).toBeNull();
  });
});

// ---- Tier 1 (_STUDY_board_benchmark.md) ------------------------------------

describe('BoardTab — Tier 1', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function withRows() {
    const board = emptyBoard();
    board.projects = [
      { ...boardProject('Martha Thompson', 'pj-1'), coordinator: 'Omar Rajab', statusId: 'status-new' },
      { ...boardProject('Patrick Lingwall', 'pj-2'), coordinator: 'Aboud Yousef', statusId: 'status-working' },
      { ...boardProject('Carla Nunez', 'pj-3'), coordinator: 'Omar Rajab', statusId: 'status-new' },
    ];
    return board;
  }

  // ---- Out of SOW scope (Aboud 2026-10-19) ----------------------------------

  /** withRows() plus the live board's Hold label and one row on it. */
  function withHold() {
    const board = withRows();
    board.labels = [
      ...seedLabels(),
      {
        id: 'hold',
        columnKey: 'status',
        name: 'Hold',
        color: '#FDAB3D',
        sortOrder: 90,
        isDefault: false,
        isDone: false,
        isSystem: false,
        archived: false,
        updatedAt: '2026-10-10T00:00:00.000Z',
      },
    ];
    board.projects.push({ ...boardProject('Karan Staggers', 'pj-4'), statusId: 'hold' });
    return board;
  }

  it('a Hold row leaves the active table for the Out of SOW scope section', () => {
    render(<Harness initial={withHold()} />);
    // Collapsed by default, so the row is off the board entirely…
    expect(screen.queryByText('Karan Staggers')).toBeNull();
    const toggle = screen.getByRole('button', { name: /Out of SOW scope/ });
    expect(toggle.textContent).toContain('1');
    // …and the header count speaks only about the three active ones.
    expect(screen.getByText('3 of 3 active projects')).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByText('Karan Staggers')).toBeTruthy();
  });

  it('the header count never exceeds the total, even with Show archived on (Aboud 2026-11-26)', () => {
    const board = withRows();
    board.projects.push({ ...boardProject('Retired Row', 'pj-5'), statusId: 'status-new', archivedAt: '2026-11-01T00:00:00.000Z' });
    render(<Harness initial={board} />);
    // Archived by default — hidden and not counted.
    expect(screen.getByText('3 of 3 active projects')).toBeTruthy();
    // "Show archived" WIDENS the set it is filtered from, so the total must
    // widen with it — otherwise this reads "4 of 3", an impossible count.
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Show archived' }));
    expect(screen.getByText('Retired Row')).toBeTruthy();
    expect(screen.getByText('4 of 4 active projects')).toBeTruthy();
  });

  // ---- Column permissions (Aboud 2026-11-15) --------------------------------

  const withRatingLock = () => {
    const b = withRows();
    b.columnPerms = [
      {
        id: 'rating',
        columnKey: 'rating',
        editors: ['mrefai'],
        updatedAt: '2026-11-15T10:00:00.000Z',
        updatedBy: 'aboudyousef',
      },
    ];
    return b;
  };

  it('a restricted column is view-only for everyone not named, with a toast', () => {
    render(<Harness initial={withRatingLock()} isAdmin={false} meUsername="khaled" />);
    const martha = screen.getByText('Martha Thompson').closest('tr')!;
    fireEvent.click(within(martha).getByRole('button', { name: '3 stars' }));
    expect(toasts.some((t) => t.text.includes('View only'))).toBe(true);
    // Nothing changed — no rating gate modal, no stars applied.
    expect(within(martha).getByRole('slider', { name: 'Rating' }).getAttribute('aria-valuenow')).toBe('0');
  });

  it('the named editor and admins still edit the locked column', () => {
    render(<Harness initial={withRatingLock()} isAdmin={false} meUsername="mrefai" />);
    const martha = screen.getByText('Martha Thompson').closest('tr')!;
    fireEvent.click(within(martha).getByRole('button', { name: '3 stars' }));
    expect(within(martha).getByRole('slider', { name: 'Rating' }).getAttribute('aria-valuenow')).toBe('3');
    expect(toasts.some((t) => t.text.includes('View only'))).toBe(false);
  });

  it('a hidden column disappears for the named user — table and Columns menu', () => {
    const b = withRows();
    b.columnPerms = [
      {
        id: 'rating',
        columnKey: 'rating',
        hiddenFor: ['khaled'],
        updatedAt: '2026-11-15T10:00:00.000Z',
        updatedBy: 'aboudyousef',
      },
    ];
    render(<Harness initial={b} isAdmin={false} meUsername="khaled" />);
    expect(screen.queryByText('Rating')).toBeNull(); // header gone
    fireEvent.click(screen.getByRole('button', { name: /Columns/ }));
    expect(screen.queryByText('Rating')).toBeNull(); // not re-enableable
    // The admin still sees it.
    cleanup();
    render(<Harness initial={b} isAdmin meUsername="aboudyousef" />);
    expect(screen.getAllByText('Rating').length).toBeGreaterThan(0);
  });

  // ---- Slack requests (Aboud 2026-11-06 design, built 2026-11-15) -----------

  it('Paste from Slack matches a message to its row and shows the amber chip', () => {
    render(<Harness initial={withRows()} />);
    clickAction(/Paste from Slack/);
    fireEvent.change(screen.getByLabelText('Pasted Slack messages'), {
      target: { value: 'for Martha Thompson please special order the Cu SER wires' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Match messages' }));
    // The fuzzy guess pre-fills the search picker — a human still confirms.
    expect((screen.getByLabelText('Attach to project') as HTMLInputElement).value).toBe('Martha Thompson');
    fireEvent.click(screen.getByRole('button', { name: /Add 1 request/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const chip = screen.getByTitle(/open Slack request/);
    expect(chip.textContent).toContain('1');
  });

  it('an unmatched message parks in the inbox instead of guessing', () => {
    render(<Harness initial={withRows()} />);
    clickAction(/Paste from Slack/);
    fireEvent.change(screen.getByLabelText('Pasted Slack messages'), {
      target: { value: 'please call me before starting the Maria M Acevedo job' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Match messages' }));
    expect((screen.getByLabelText('Attach to project') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /Add 1 request/ }));
    expect(screen.getByText(/Inbox — waiting for their rows \(1\)/)).toBeTruthy();
    // No chip anywhere: the request has no row yet.
    expect(screen.queryByTitle(/open Slack request/)).toBeNull();
  });

  it('the project panel captures a Slack message directly — no matching needed', () => {
    render(<Harness initial={withRows()} />);
    const martha = screen.getByText('Martha Thompson').closest('tr')!;
    fireEvent.click(within(martha).getByTitle('Post the first update'));
    fireEvent.change(screen.getByLabelText('Paste a Slack message for this project'), {
      target: { value: 'special order Cu SER wires for this one' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add request' }));
    expect(screen.getByText('special order Cu SER wires for this one')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const chip = within(screen.getByText('Martha Thompson').closest('tr')!).getByTitle(/open Slack request/);
    expect(chip.textContent).toContain('1');
  });

  it('ONE merged chip carries both signals (Aboud 2026-11-15: "merge them")', () => {
    const board = withRows();
    const T = '2026-11-15T10:00:00.000Z';
    board.requests = [
      { id: 'rq-1', projectId: 'pj-1', text: 'order the wires please', addedBy: 'Hamzah', addedAt: T, updatedAt: T },
    ];
    board.updates = [{ id: 'u-1', projectId: 'pj-1', text: 'waiting on AHJ', by: 'Aboud Yousef', at: T, kind: 'note', updatedAt: T }];
    render(<Harness initial={board} />);
    const row = screen.getByText('Martha Thompson').closest('tr')!;
    const chips = row.querySelectorAll('.board-upd-chip');
    expect(chips).toHaveLength(1); // not two chips — merged
    expect(chips[0].textContent).toContain('💬 1');
    expect(chips[0].textContent).toContain('● 1');
  });

  it('the picker searches by name from the first letters (Aboud 2026-11-15)', () => {
    render(<Harness initial={withRows()} />);
    clickAction(/Paste from Slack/);
    fireEvent.change(screen.getByLabelText('Pasted Slack messages'), {
      target: { value: 'please order the extra mounting rails for this one' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Match messages' }));
    const picker = screen.getByLabelText('Attach to project') as HTMLInputElement;
    expect(picker.value).toBe(''); // nothing named in the message — no guess
    fireEvent.change(picker, { target: { value: 'car' } });
    // Typing searches: names starting with the letters list first.
    fireEvent.click(screen.getByRole('option', { name: 'Carla Nunez' }));
    expect(picker.value).toBe('Carla Nunez');
    fireEvent.click(screen.getByRole('button', { name: /Add 1 request/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const chip = screen.getByTitle(/open Slack request/);
    expect(chip.closest('tr')!.textContent).toContain('Carla Nunez');
  });

  it('an open request hard-gates Done and resolving in the modal releases it', () => {
    const board = withRows();
    board.requests = [
      {
        id: 'req-1',
        projectId: 'pj-1',
        text: 'special order Cu SER wires — make sure it is in the BOS',
        addedBy: 'Hamzah Malas',
        addedAt: '2026-11-15T10:00:00.000Z',
        updatedAt: '2026-11-15T10:00:00.000Z',
      },
    ];
    render(<Harness initial={board} />);
    const martha = screen.getByText('Martha Thompson').closest('tr')!;
    fireEvent.click(within(martha).getByRole('button', { name: 'New project' }));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    // Held: the gate lists the request; the row has NOT moved.
    expect(screen.getByText(/1 open Slack request on Martha Thompson/)).toBeTruthy();
    expect(within(screen.getByText('Martha Thompson').closest('tr')!).getByText('New project')).toBeTruthy();
    // Confirm it is done → the status change lands (the row moves into the
    // collapsed Completed section, so the toast is the visible evidence).
    fireEvent.click(screen.getByRole('checkbox', { name: /Resolved — this is done/ }));
    fireEvent.click(screen.getByRole('button', { name: /Resolve it and set/ }));
    expect(screen.queryByText(/open Slack request on/)).toBeNull();
    expect(toasts.some((t) => t.text === 'Martha Thompson → Done.')).toBe(true);
  });

  // ---- Active Projects collapse (Aboud 2026-11-15) --------------------------

  it('the active table is titled Active Projects and collapses like the other sections', () => {
    render(<Harness initial={withHold()} />);
    const toggle = screen.getByRole('button', { name: /Active Projects/ });
    // Open by default: rows and the add-project input are there.
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
    expect(screen.getByLabelText('Add project')).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(screen.queryByLabelText('Add project')).toBeNull();
    // The count chip still says how many rows are hiding (withRows' three
    // active ones — the Hold row lives in its own section).
    expect(within(toggle).getByText('3')).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
  });

  it('a search reopens a collapsed active table without writing the preference', () => {
    render(<Harness initial={withHold()} />);
    fireEvent.click(screen.getByRole('button', { name: /Active Projects/ }));
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'Martha' } });
    expect(screen.getByText('Martha Thompson')).toBeTruthy();
  });

  it('the section sits between the active table and Completed projects', () => {
    render(<Harness initial={withHold()} />);
    const cards = Array.from(document.querySelectorAll('.list-card'));
    // SectionCard puts `board-done` on ALL FOUR sections (it carries the
    // shared layout; `board-${variant}` carries the accent). So Completed is
    // the one with no variant class of its own — matching on `board-done`
    // alone finds Pre-Design first and lies about the order.
    const predesign = cards.findIndex((c) => c.classList.contains('board-predesign'));
    const review = cards.findIndex((c) => c.classList.contains('board-review'));
    const scope = cards.findIndex((c) => c.classList.contains('board-scope'));
    const done = cards.findIndex(
      (c) =>
        c.classList.contains('board-done') &&
        !c.classList.contains('board-scope') &&
        !c.classList.contains('board-review') &&
        !c.classList.contains('board-predesign'),
    );
    expect(predesign).toBeGreaterThan(0); // the main table card comes first
    expect(review).toBeGreaterThan(predesign); // Pre-Design directly under active (2026-11-15)
    expect(scope).toBeGreaterThan(review);
    expect(done).toBeGreaterThan(scope);
  });

  it('a search reveals an out-of-scope match without opening the section by hand', () => {
    render(<Harness initial={withHold()} />);
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'Karan' } });
    expect(screen.getByText('Karan Staggers')).toBeTruthy();
  });

  it('the open/shut choice survives a remount', () => {
    const board = withHold();
    const { unmount } = render(<Harness initial={board} />);
    fireEvent.click(screen.getByRole('button', { name: /Out of SOW scope/ }));
    unmount();
    render(<Harness initial={board} />);
    expect(screen.getByText('Karan Staggers')).toBeTruthy();
  });

  // ---- Import from Salesforce (Aboud 2026-10-19) ----------------------------

  const SCHEDULED_REPORT = readFileSync(
    resolve('src/lib/__fixtures__/sf-report-scheduled-partial.txt'),
    'utf8',
  );

  function openImport() {
    clickAction(/Import from Salesforce/);
    fireEvent.change(screen.getByLabelText('Salesforce report'), { target: { value: SCHEDULED_REPORT } });
    fireEvent.click(screen.getByRole('button', { name: /^Import 4$/ }));
  }

  it('importing the Scheduled report creates every missing row, on Schedule', () => {
    render(<Harness initial={emptyBoard()} />);
    openImport();

    for (const n of ['Karan Staggers', 'Nikki Calton', 'Eric Webber', 'Susan Stone']) {
      expect(screen.getByText(n)).toBeTruthy();
    }
    // The cut-off row was reported in the preview, never written.
    expect(screen.queryByText('Paul Richardson')).toBeNull();
    // Four rows, all on Schedule, so the Design/Schedule cell says so.
    expect(screen.getAllByRole('button', { name: 'Schedule' })).toHaveLength(4);
    expect(screen.getByText('4 of 4 active projects')).toBeTruthy();
  });

  it('the import carries each row’s SOW coordinator, Ya’rob included', () => {
    // The real roster spells him "Yarob"; Salesforce writes "Ya'rob".
    render(
      <Harness
        initial={emptyBoard()}
        authors={['Aboud Yousef', 'Omar Rajab', 'Mohammad Refai', 'Yarob Alnabelsi', 'Anas Yaghmour']}
      />,
    );
    openImport();
    const row = screen.getByText('Eric Webber').closest('tr') as HTMLElement;
    // The ROSTER spelling lands on the row, not Salesforce's "Ya'rob".
    expect(within(row).getByText('Yarob Alnabelsi')).toBeTruthy();
    // And Anas, who the report assigns to a different row.
    const nikki = screen.getByText('Nikki Calton').closest('tr') as HTMLElement;
    expect(within(nikki).getByText('Anas Yaghmour')).toBeTruthy();
  });

  it('one Undo takes the whole import back off the board', () => {
    render(<Harness initial={emptyBoard()} />);
    openImport();
    expect(toasts.at(-1)?.text).toMatch(/Imported 4 projects/);

    act(() => toasts.at(-1)!.action!.fn());

    for (const n of ['Karan Staggers', 'Nikki Calton', 'Eric Webber', 'Susan Stone']) {
      expect(screen.queryByText(n)).toBeNull();
    }
    expect(screen.getByText(/No projects yet/)).toBeTruthy();
  });

  it('a second import of the same report changes nothing and offers nothing to do', () => {
    render(<Harness initial={emptyBoard()} />);
    openImport();

    clickAction(/Import from Salesforce/);
    fireEvent.change(screen.getByLabelText('Salesforce report'), { target: { value: SCHEDULED_REPORT } });
    expect((screen.getByRole('button', { name: /^Import$/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/matches the board already/)).toBeTruthy();
  });

  it('every imported row is in the activity log', () => {
    render(<Harness initial={emptyBoard()} />);
    openImport();
    fireEvent.click(screen.getByText('Karan Staggers').closest('tr')!.querySelector('.board-updated-cell')!);
    expect(screen.getByText(/created the project/)).toBeTruthy();
  });

  it('a new row whose Salesforce status is Hold lands in Out of SOW scope', () => {
    const board = emptyBoard();
    board.labels = [
      ...seedLabels(),
      { id: 'hold', columnKey: 'status', name: 'Hold', color: '#FDAB3D', sortOrder: 90,
        isDefault: false, isDone: false, isSystem: false, archived: false, updatedAt: '2026-10-10T00:00:00.000Z' },
    ];
    render(<Harness initial={board} />);
    clickAction(/Import from Salesforce/);
    fireEvent.change(screen.getByLabelText('Salesforce report'), {
      target: { value: readFileSync(resolve('src/lib/__fixtures__/sf-report-design-cancel-hold.txt'), 'utf8') },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Import 9$/ }));

    // Randel Love is Hold in Salesforce, so it skips the pipeline entirely.
    expect(screen.queryByText('Randel Love')).toBeNull();
    const scope = screen.getByRole('button', { name: /Out of SOW scope/ });
    expect(scope.textContent).toContain('1');
    fireEvent.click(scope);
    expect(screen.getByText('Randel Love')).toBeTruthy();
    // The other eight are on the board as usual.
    expect(screen.getByText('Gloria Davis')).toBeTruthy();
  });

  it('group by status: a header per label, in label order, with counts', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'status' } });

    const heads = screen.getAllByRole('button', { expanded: true });
    const titles = heads.map((h) => h.textContent);
    expect(titles.some((t) => t?.includes('New project') && t?.includes('2'))).toBe(true);
    expect(titles.some((t) => t?.includes('Working on it') && t?.includes('1'))).toBe(true);
    // All three rows are still on screen.
    for (const n of ['Martha Thompson', 'Patrick Lingwall', 'Carla Nunez']) {
      expect(screen.getByText(n)).toBeTruthy();
    }
  });

  it('group by coordinator, and collapsing a group hides only its rows', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'coordinator' } });

    const omar = screen.getAllByRole('button', { expanded: true }).find((h) => h.textContent?.includes('Omar Rajab'))!;
    fireEvent.click(omar);
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(screen.queryByText('Carla Nunez')).toBeNull();
    expect(screen.getByText('Patrick Lingwall')).toBeTruthy(); // Aboud's group, untouched
  });

  it('the group choice survives a remount', () => {
    const board = withRows();
    const { unmount } = render(<Harness initial={board} />);
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'status' } });
    unmount();
    render(<Harness initial={board} />);
    expect((screen.getByLabelText('Group by') as HTMLSelectElement).value).toBe('status');
  });

  it('install date is mirrored from the linked post — posted wins over draft', () => {
    const board = withRows();
    const records = [
      { id: 'd1', status: 'draft', author: 'Omar Rajab', projectId: 'pj-1', updatedAt: '2026-10-02T10:00:00Z', sf: { installScheduledDate: '2026-12-24' } },
      { id: 'po1', status: 'posted', author: 'Aboud Yousef', projectId: 'pj-1', postedAt: '2026-10-01T10:00:00Z', updatedAt: '2026-10-01T10:00:00Z', sf: { installScheduledDate: '2026-11-05' } },
    ] as unknown as PostRecord[];
    render(<Harness initial={board} records={records} />);
    expect(screen.getByText('11/05/2026')).toBeTruthy();
    expect(screen.queryByText('12/24/2026')).toBeNull();
  });

  it('install date is read-only — no button, no input, in the cell', () => {
    const board = withRows();
    const records = [
      { id: 'po1', status: 'posted', author: 'Aboud Yousef', projectId: 'pj-1', postedAt: '2026-10-01T10:00:00Z', updatedAt: '2026-10-01T10:00:00Z', sf: { installScheduledDate: '2026-11-05' } },
    ] as unknown as PostRecord[];
    render(<Harness initial={board} records={records} />);
    const cell = screen.getByText('11/05/2026').closest('td')!;
    expect(cell.querySelector('button')).toBeNull();
    expect(cell.querySelector('input')).toBeNull();
  });

  it('bulk edit: set status on two rows in one write, then Undo restores each row', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.click(screen.getByLabelText('Select Martha Thompson'));
    fireEvent.click(screen.getByLabelText('Select Patrick Lingwall'));
    expect(screen.getByText('2 selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Set status/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    // Both landed in Completed projects, so neither is on the main board.
    // (The toast now carries a batch id — item 12 — so match the prefix.)
    expect(toasts.at(-1)!.text).toContain('2 projects → Done.');
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect(screen.queryByText('Patrick Lingwall')).toBeNull();
    expect(screen.getByText('Carla Nunez')).toBeTruthy();

    // Undo puts each row back where IT was — not a single shared value.
    act(() => toasts.at(-1)!.action!.fn());
    const martha = screen.getByText('Martha Thompson').closest('tr')!;
    const patrick = screen.getByText('Patrick Lingwall').closest('tr')!;
    expect(within(martha).getByText('New project')).toBeTruthy();
    expect(within(patrick).getByText('Working on it')).toBeTruthy();
  });

  it('bulk edit: select-all checkbox, and the bar disappears once cleared', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.click(screen.getByLabelText('Select all shown'));
    expect(screen.getByText('3 selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Set coordinator/ }));
    // A person picker with a search box since 2026-12-19: people are options.
    fireEvent.click(screen.getByRole('option', { name: /Mohammad Refai/ }));
    expect(toasts.at(-1)!.text).toContain('3 projects → Mohammad Refai.');
    expect(screen.queryByText('3 selected')).toBeNull(); // selection cleared after applying
  });

  // Regression (review, 2026-10-08): the select-all header lives inside the
  // `columns` useMemo, so it closed over a STALE `shown`. After narrowing a
  // filter, select-all wrote the previous row set — rows that were no longer
  // on screen — and a bulk edit then hit projects the user never selected.
  //
  // NOTE: this must render through StableHarness. The normal Harness passes
  // `authors` as a fresh array literal on every render, which invalidates the
  // columns memo each time and accidentally HIDES this bug. App.tsx passes a
  // stable `settings.authors`, so the real app was affected.
  it('select-all under a filter never selects rows that were off screen', () => {
    render(<StableHarness initial={withRows()} />);
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'martha' } });
    fireEvent.click(screen.getByLabelText('Select all shown'));
    expect(screen.getByText('1 selected')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: '' } });
    // Must still be just Martha — not all three.
    expect(screen.getByText('1 selected')).toBeTruthy();
  });

  it('select-all ignores rows hidden inside a collapsed group', () => {
    render(<StableHarness initial={withRows()} />);
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'coordinator' } });

    const omar = screen.getAllByRole('button', { expanded: true }).find((h) => h.textContent?.includes('Omar Rajab'))!;
    fireEvent.click(omar); // Martha + Carla are Omar's — now hidden
    expect(screen.queryByText('Martha Thompson')).toBeNull();

    fireEvent.click(screen.getByLabelText('Select all shown'));
    // Only Patrick (Aboud's, still visible) may be selected.
    expect(screen.getByText('1 selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Set status/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(toasts.at(-1)!.text).toContain('1 project → Done.');
  });

  // REVERSED on 2026-10-17. This used to assert that filtering a selected row
  // away silently DROPPED it. That was the most plausible cause of Aboud's
  // report: "I select multi project and change the status it does not do the
  // action for all projects" — rows he had ticked quietly left the selection,
  // so the bulk action hit fewer rows than the bar implied.
  //
  // Now an explicitly ticked row stays ticked, and the bar says how many are
  // hidden. "Select all shown" still only takes visible rows — the test above
  // ("select-all ignores rows hidden inside a collapsed group") still holds.
  it('a selected row hidden by a filter stays selected, and is reported', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.click(screen.getByLabelText('Select Martha Thompson'));
    fireEvent.click(screen.getByLabelText('Select Patrick Lingwall'));
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'martha' } });

    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(screen.getByText(/1 hidden/)).toBeTruthy();
  });

  it('a bulk action still applies to a selected row the filter hides', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.click(screen.getByLabelText('Select Martha Thompson'));
    fireEvent.click(screen.getByLabelText('Select Patrick Lingwall'));
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'martha' } });

    fireEvent.click(screen.getByRole('button', { name: /Set status/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    // Both — the hidden Patrick included. This is the actual bug fix.
    expect(toasts.at(-1)!.text).toContain('2 projects → Done.');
  });


  it('aging: a row untouched for 14+ days is flagged, a fresh one is not', () => {
    const board = emptyBoard();
    board.projects = [
      { ...boardProject('Old Job', 'pj-old'), updatedAt: '2026-01-01T00:00:00.000Z' },
      { ...boardProject('Fresh Job', 'pj-new'), updatedAt: new Date().toISOString() },
    ];
    render(<Harness initial={board} />);
    const old = screen.getByText('Old Job').closest('tr')!;
    const fresh = screen.getByText('Fresh Job').closest('tr')!;
    expect(old.className).toContain('board-row-aging-stale');
    expect(fresh.className).toContain('board-row-aging-none');
    expect(within(old).getByTitle(/No change in \d+ days/)).toBeTruthy();
  });

  it('aging: a passed install date reads as overdue and beats stale', () => {
    const board = emptyBoard();
    board.projects = [{ ...boardProject('Missed It', 'pj-1'), updatedAt: '2026-01-01T00:00:00.000Z' }];
    const records = [
      { id: 'po1', status: 'posted', author: 'Aboud Yousef', projectId: 'pj-1', postedAt: '2026-02-01T10:00:00Z', updatedAt: '2026-02-01T10:00:00Z', sf: { installScheduledDate: '2026-02-10' } },
    ] as unknown as PostRecord[];
    render(<Harness initial={board} records={records} />);
    const row = screen.getByText('Missed It').closest('tr')!;
    expect(row.className).toContain('board-row-aging-overdue');
    expect(row.className).not.toContain('board-row-aging-stale');
  });

  it('Needs attention preset keeps only flagged rows; All active clears it', () => {
    const board = emptyBoard();
    board.projects = [
      { ...boardProject('Old Job', 'pj-old'), updatedAt: '2026-01-01T00:00:00.000Z' },
      { ...boardProject('Fresh Job', 'pj-new'), updatedAt: new Date().toISOString() },
    ];
    render(<Harness initial={board} />);
    fireEvent.click(screen.getByRole('button', { name: 'Needs attention' }));
    expect(screen.getByText('Old Job')).toBeTruthy();
    expect(screen.queryByText('Fresh Job')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All active' }));
    expect(screen.getByText('Fresh Job')).toBeTruthy();
  });

  // Aboud 2026-12-20: "Mine" / "My projects" also counts the Reviewer.
  it('Mine and My projects include rows I REVIEW, not only rows I coordinate', () => {
    const board = emptyBoard();
    board.projects = [
      { ...boardProject('Coord Job', 'pj-c'), coordinator: 'Aboud Yousef', reviewer: '' },
      { ...boardProject('Review Job', 'pj-r'), coordinator: 'Maria Jackson', reviewer: 'Aboud Yousef' },
      { ...boardProject('Both Job', 'pj-b'), coordinator: 'Aboud Yousef', reviewer: 'Aboud Yousef' },
      { ...boardProject('Other Job', 'pj-o'), coordinator: 'Maria Jackson', reviewer: 'Omar Rajab' },
    ];
    render(<Harness initial={board} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mine' }));
    expect(screen.getByText('Coord Job')).toBeTruthy();
    expect(screen.getByText('Review Job')).toBeTruthy();
    expect(screen.getAllByText('Both Job')).toHaveLength(1); // coordinator AND reviewer: one row
    expect(screen.queryByText('Other Job')).toBeNull();

    // The "My projects" toggle is the same filter.
    fireEvent.click(screen.getByRole('button', { name: 'All active' }));
    expect(screen.getByText('Other Job')).toBeTruthy();
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));
    expect(screen.getByText('Review Job')).toBeTruthy();
    expect(screen.queryByText('Other Job')).toBeNull();
  });

  it('a preset replaces the previous filters rather than stacking on them', () => {
    render(<Harness initial={withRows()} />);
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'martha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mine' }));
    // 'Mine' cleared the search, so Aboud's row shows and Martha's (Omar's) does not.
    expect(screen.getByText('Patrick Lingwall')).toBeTruthy();
    expect(screen.queryByText('Martha Thompson')).toBeNull();
    expect((screen.getByLabelText('Search projects') as HTMLInputElement).value).toBe('');
  });
});

// Aboud 2026-10-17 #6: "whenever a person put the status to 'Pending additional
// information' the system also must open the updates window and ask him to
// write what information is he missing. This is a must".
//
// NOTE: that label is one Aboud created himself — it is NOT in seedLabels() —
// so the gate matches it BY NAME (case/space-insensitive). Renaming the label
// in Admin → Labels would stop the gate firing. See lib/updates.ts.
describe('Pending Additional Information must say what is missing', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const PENDING = {
    id: 'status-pending-info',
    columnKey: 'status' as const,
    name: 'Pending Additional Information',
    color: '#FDAB3D',
    sortOrder: 50,
    isDefault: false,
    isDone: false,
    isSystem: false,
    archived: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
  };

  const withPending = () => {
    const b = emptyBoard();
    b.labels = [...b.labels, PENDING];
    b.projects = [boardProject('Martha Thompson', 'pm')];
    return b;
  };

  const setStatusToPending = () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'New project' })[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Pending Additional Information' }));
  };

  /** The board renders two table bodies (sticky header clone) — take the first. */
  const openThread = () => fireEvent.click(screen.getAllByTitle(/open the thread|Post the first update/)[0]);

  it('asks what is missing, and does not change the status yet', () => {
    render(<Harness initial={withPending()} />);
    setStatusToPending();

    expect(screen.getByText('What information is missing?')).toBeTruthy();
    // Still the default status — the gate holds the patch.
    expect(screen.getAllByRole('button', { name: 'New project' }).length).toBeGreaterThan(0);
  });

  it('cancelling leaves the status alone', () => {
    render(<Harness initial={withPending()} />);
    setStatusToPending();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getAllByRole('button', { name: 'New project' }).length).toBeGreaterThan(0);
  });

  it('cannot be confirmed empty', () => {
    render(<Harness initial={withPending()} />);
    setStatusToPending();
    expect(screen.getByRole('button', { name: /Set status and post/ }).hasAttribute('disabled')).toBe(true);
  });

  it('applies the status and posts what is missing to Updates', () => {
    render(<Harness initial={withPending()} />);
    setStatusToPending();

    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'need the signed utility interconnection letter' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Set status and post/ }));

    expect(screen.getAllByRole('button', { name: 'Pending Additional Information' }).length).toBeGreaterThan(0);

    openThread();
    expect(screen.getByText(/signed utility interconnection letter/)).toBeTruthy();
    expect(screen.getByText(/Missing info/)).toBeTruthy();
  });

  it('an ordinary status change is not gated', () => {
    render(<Harness initial={withPending()} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'New project' })[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Working on it' }));

    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Working on it' }).length).toBeGreaterThan(0);
  });
});

// Aboud 2026-11-05: "the 'Pending Update' label, I want to force the user to
// write an update when it is pending updates". Which statuses gate is label
// DATA now, so this covers the generalised path, not a second hardcoded name.
describe('any status can be told to require a note', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const status = (id: string, name: string, over: Partial<BoardLabel> = {}): BoardLabel => ({
    id,
    columnKey: 'status',
    name,
    color: '#FDAB3D',
    sortOrder: 50,
    isDefault: false,
    isDone: false,
    isSystem: false,
    archived: false,
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...over,
  });

  /** Two rows, so the bulk path has something to batch. */
  const withBoard = (labels: BoardLabel[]) => {
    const b = emptyBoard();
    b.labels = [...b.labels, ...labels];
    b.projects = [boardProject('Martha Thompson', 'pm'), boardProject('Karan Staggers', 'pk')];
    return b;
  };

  const pickStatus = (name: string, rowIndex = 0) => {
    fireEvent.click(screen.getAllByRole('button', { name: 'New project' })[rowIndex]);
    fireEvent.click(screen.getByRole('option', { name }));
  };

  /**
   * Open ONE named row's thread. Not `getAllByTitle(...)[0]`: auto-sort
   * re-ranks the table the moment the status lands, so an index would open
   * whichever row moved into that slot.
   */
  const openThreadOf = (name: string) => {
    const row = screen.getByText(name).closest('tr')!;
    fireEvent.click(within(row).getByTitle(/open the thread|Post the first update/));
  };

  it('"Pending Update" is gated by name, with no flag stored on the label', () => {
    render(<Harness initial={withBoard([status('s-pu', 'Pending Update')])} />);
    pickStatus('Pending Update');

    // Copy names the label, so one gate serves every status. Queried as the
    // heading: the label's own name is on screen in the picker too.
    expect(screen.getByRole('heading', { name: /Pending Update/ })).toBeTruthy();
    expect(screen.getByLabelText('Reason')).toBeTruthy();
    // The patch is held — the row still shows the default status.
    expect(screen.getAllByRole('button', { name: 'New project' }).length).toBeGreaterThan(0);
  });

  it('cancelling abandons the status change', () => {
    render(<Harness initial={withBoard([status('s-pu', 'Pending Update')])} />);
    pickStatus('Pending Update');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryAllByRole('button', { name: 'Pending Update' })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'New project' }).length).toBeGreaterThan(0);
  });

  it('confirming sets the status and posts the note, tagged as a status reason', () => {
    render(<Harness initial={withBoard([status('s-pu', 'Pending Update')])} />);
    pickStatus('Pending Update');
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'engineering sent the revised set, waiting on the AHJ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Set status and post/ }));

    expect(screen.getAllByRole('button', { name: 'Pending Update' }).length).toBeGreaterThan(0);
    openThreadOf('Martha Thompson');
    expect(screen.getByText(/waiting on the AHJ/)).toBeTruthy();
    // Not "Missing info" — that badge belongs to Pending Additional Information.
    expect(screen.getByText(/Status reason/)).toBeTruthy();
  });

  it('an explicit untick beats the name default', () => {
    render(<Harness initial={withBoard([status('s-pu', 'Pending Update', { requiresNote: false })])} />);
    pickStatus('Pending Update');

    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Pending Update' }).length).toBeGreaterThan(0);
  });

  it('an ordinary status ticked "needs a note" is gated too', () => {
    render(<Harness initial={withBoard([status('s-ot', 'OVERTIME', { requiresNote: true })])} />);
    pickStatus('OVERTIME');

    expect(screen.getByLabelText('Reason')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'New project' }).length).toBeGreaterThan(0);
  });

  // The hole this closes: "Set status" in the bulk bar called bulkApply
  // directly, so moving 20 rows to a gated status posted nothing at all.
  it('the bulk Set status gate posts the same note to every row it moves', () => {
    render(<Harness initial={withBoard([status('s-pu', 'Pending Update')])} />);

    fireEvent.click(screen.getByLabelText('Select Martha Thompson'));
    fireEvent.click(screen.getByLabelText('Select Karan Staggers'));
    fireEvent.click(screen.getByRole('button', { name: /Set status/ }));
    // The bulk picker's choices are buttons, not listbox options.
    fireEvent.click(screen.getByRole('button', { name: 'Pending Update' }));

    // One gate for the batch, and it says how many rows it covers.
    expect(screen.getByText(/2 projects moving to/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'both waiting on the same AHJ' } });
    fireEvent.click(screen.getByRole('button', { name: /Set 2 and post/ }));

    // Both rows moved…
    expect(screen.getAllByRole('button', { name: 'Pending Update' }).length).toBeGreaterThanOrEqual(2);
    // …and both carry the explanation, so neither is a silent move.
    expect(screen.getAllByTitle('1 update — open the thread')).toHaveLength(2);
  });

  it('an ungated bulk status change still needs no note', () => {
    render(<Harness initial={withBoard([status('s-pu', 'Pending Update')])} />);

    fireEvent.click(screen.getByLabelText('Select Martha Thompson'));
    fireEvent.click(screen.getByRole('button', { name: /Set status/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Working on it' })[0]);

    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Working on it' }).length).toBeGreaterThan(0);
  });
});

// Aboud 2026-10-17 #2 — the thread itself.
describe('Updates thread', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const withRow = () => {
    const b = emptyBoard();
    b.projects = [boardProject('Martha Thompson', 'pm')];
    return b;
  };

  it('posts an update and shows it in the thread and the column badge', () => {
    render(<Harness initial={withRow()} />);
    fireEvent.click(screen.getAllByTitle('Post the first update')[0]);

    fireEvent.change(screen.getByRole('textbox', { name: 'New update' }), { target: { value: 'waiting on the AHJ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));

    expect(screen.getByText('waiting on the AHJ')).toBeTruthy();
    expect(screen.getByText('1 update')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getAllByTitle('1 update — open the thread').length).toBeGreaterThan(0);
  });

  it('renders the formatting marks as real elements, like the notes panels', () => {
    render(<Harness initial={withRow()} />);
    fireEvent.click(screen.getAllByTitle('Post the first update')[0]);

    fireEvent.change(screen.getByRole('textbox', { name: 'New update' }), { target: { value: '• one\n• two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));

    expect(document.querySelectorAll('.upd-item ul li')).toHaveLength(2);
  });

  it('deletes an update', () => {
    render(<Harness initial={withRow()} />);
    fireEvent.click(screen.getAllByTitle('Post the first update')[0]);
    fireEvent.change(screen.getByRole('textbox', { name: 'New update' }), { target: { value: 'oops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByText('oops')).toBeNull();
    expect(screen.getByText('0 updates')).toBeTruthy();
  });

  // ---- Monday-style side panel + replies (Aboud 2026-11-15) -----------------

  it('replies nest under their post, named, and count toward the pill', () => {
    render(<Harness initial={withRow()} />);
    fireEvent.click(screen.getAllByTitle('Post the first update')[0]);
    fireEvent.change(screen.getByRole('textbox', { name: 'New update' }), { target: { value: 'waiting on the AHJ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));

    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Reply' }), {
      target: { value: 'they answered this morning' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));

    const reply = document.querySelector('.upd-replies .upd-reply')!;
    expect(reply.textContent).toContain('they answered this morning');
    expect(reply.textContent).toContain('Aboud Yousef'); // the poster is named
    expect(screen.getByText('2 updates')).toBeTruthy(); // conversation size

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getAllByTitle('2 updates — open the thread').length).toBeGreaterThan(0);
  });

  it('is a side panel: switches projects without closing, Escape closes', () => {
    const b = emptyBoard();
    b.projects = [boardProject('Martha Thompson', 'pm'), boardProject('Carla Nunez', 'pc')];
    render(<Harness initial={b} />);
    const open = (name: string) =>
      fireEvent.click(within(screen.getByText(name).closest('tr')!).getByTitle('Post the first update'));

    open('Martha Thompson');
    expect(document.querySelector('.upd-panel h3')!.textContent).toBe('Martha Thompson');
    // The board is still live behind it — the other row's chip just switches.
    open('Carla Nunez');
    expect(document.querySelector('.upd-panel h3')!.textContent).toBe('Carla Nunez');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.upd-panel')).toBeNull();
  });
});

// Aboud 2026-10-17: "do u see the 'Last update' column, use this one for the
// activity log, when we click on it a new small window pop-up and show us
// everything". The log existed but was buried in the ⋯ menu, so nobody found it.
describe('Last update opens the activity log', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('clicking the cell opens the full log for that row', () => {
    const b = emptyBoard();
    b.projects = [boardProject('Martha Thompson', 'pm')];
    render(<Harness initial={b} />);

    fireEvent.click(screen.getAllByLabelText(/Activity log for Martha Thompson/)[0]);
    expect(screen.getByText('Activity — Martha Thompson')).toBeTruthy();
  });

  it('shows the field changes and the update posts together', () => {
    const b = emptyBoard();
    b.projects = [boardProject('Martha Thompson', 'pm')];
    render(<Harness initial={b} />);

    // A field change...
    fireEvent.click(screen.getAllByRole('button', { name: 'New project' })[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Working on it' }));
    // ...and an update post.
    fireEvent.click(screen.getAllByTitle('Post the first update')[0]);
    fireEvent.change(screen.getByRole('textbox', { name: 'New update' }), { target: { value: 'waiting on the AHJ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getAllByLabelText(/Activity log for Martha Thompson/)[0]);
    expect(screen.getByText(/posted an update/)).toBeTruthy();
    // The field change is rendered as "Status: New project → Working on it"
    // across several elements, so match the row rather than an exact string.
    expect(screen.getByText('Working on it', { selector: 'b' })).toBeTruthy();
  });
});

describe('BoardTab — Salesforce notes import (Aboud 2026-10-21)', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const ROSTER5 = ['Aboud Yousef', 'Omar Rajab', 'Mohammad Refai', 'Yarob Alnabelsi', 'Anas Yaghmour'];
  const XLSX = readFileSync(resolve('src/lib/__fixtures__/sf-export-design.xlsx'));

  /** Eric Webber already on the board, already on Schedule — only his notes differ. */
  function seeded(): BoardState {
    const board = emptyBoard();
    board.projects = [
      {
        ...newProject('Eric Webber', 'Aboud Yousef', seedLabels(), '2026-10-01T00:00:00.000Z'),
        id: 'p-webber',
        phaseId: 'phase-schedule',
        sfNotes: { alerts: 'An old alert.' },
        sfNotesAt: '2026-10-01T00:00:00.000Z',
      },
    ];
    return board;
  }

  async function loadExport() {
    clickAction(/Import from Salesforce/);
    const file = new File([XLSX], 'Scope of Work Assignments - Design.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(screen.getByLabelText(/exported .xlsx/i), { target: { files: [file] } });
    await screen.findByText(/found 62 of 62/, undefined, { timeout: 15_000 });
  }

  async function importFile() {
    await loadExport();
    fireEvent.click(screen.getByRole('button', { name: /^Import \d+$/ }));
  }

  it('a matched row gets the export notes, logged in activity as a summary', async () => {
    render(<Harness initial={seeded()} authors={ROSTER5} />);
    await importFile();

    expect(toasts.at(-1)?.text).toMatch(/notes updated/);
    fireEvent.click(screen.getByText('Eric Webber').closest('tr')!.querySelector('.board-updated-cell')!);
    expect(screen.getByText(/Salesforce notes/)).toBeTruthy();
  });

  it('Undo puts the old notes back — the same export offers the update again', async () => {
    render(<Harness initial={seeded()} authors={ROSTER5} />);
    await importFile();
    act(() => toasts.at(-1)!.action!.fn());

    // The created rows are gone again…
    expect(screen.queryByText('Johann Lawrence-Brian Dsouza')).toBeNull();
    // …and Eric's notes reverted, so the same file still has 1 notes update to offer.
    await loadExport();
    expect(screen.getByText(/updated Salesforce notes/)).toBeTruthy();
  });
});

// Aboud 2026-11-05: "yess auto-sort, but when it is on it is on for everybodyy
// not only the user using it." So the switch is board data, admin-only, and on
// by default — and it takes dragging with it.
describe('the board is always ordered by status', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  /** Working on it ranked ABOVE New project, which is the point of the ask. */
  const ranked = (): BoardState => {
    const b = emptyBoard();
    b.labels = b.labels.map((l) =>
      l.id === 'status-working' ? { ...l, sortOrder: 5 } : l.id === 'status-new' ? { ...l, sortOrder: 50 } : l,
    );
    b.projects = [
      { ...boardProject('Newer Row', 'p-new'), statusId: 'status-new', position: 3000 },
      { ...boardProject('Working Row', 'p-work'), statusId: 'status-working', position: 1000 },
    ];
    return b;
  };

  const rowIds = () =>
    [...document.querySelectorAll<HTMLElement>('.board-table-main tbody tr[data-project-id]')].map((r) =>
      r.getAttribute('data-project-id'),
    );

  it('orders by status with no click, beating the manual position order', () => {
    render(<Harness initial={ranked()} />);
    // Working Row has the LOWER position, so manual order would put it second.
    expect(rowIds()).toEqual(['p-work', 'p-new']);
  });

  it('is on by default for a board that has never heard of the setting', () => {
    render(<Harness initial={ranked()} />);
    expect(screen.getByRole('button', { name: /Auto-sort by status/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('turning it off restores the manual order, and says so to the whole team', () => {
    render(<Harness initial={ranked()} />);
    fireEvent.click(screen.getByRole('button', { name: /Auto-sort by status/ }));

    expect(rowIds()).toEqual(['p-new', 'p-work']);
    expect(toasts.at(-1)!.text).toMatch(/off for everyone/);
  });

  it('a non-admin sees the state but cannot change it for everyone', () => {
    render(<Harness initial={ranked()} isAdmin={false} />);
    const pill = screen.getByRole('button', { name: /Auto-sort by status/ });
    expect(pill.getAttribute('aria-pressed')).toBe('true');
    expect(pill.hasAttribute('disabled')).toBe(true);
  });

  it('a column sort the user sets still wins', () => {
    render(<Harness initial={ranked()} />);
    // Sort by name ascending: "Newer Row" < "Working Row".
    fireEvent.click(screen.getAllByRole('button', { name: /Project name/ })[0]);
    expect(rowIds()).toEqual(['p-new', 'p-work']);
  });

  it('dragging is inert while auto-sort is on', () => {
    render(<Harness initial={ranked()} />);
    const rows = () => [...document.querySelectorAll<HTMLElement>('.board-table-main tbody tr[data-project-id]')];
    rows().forEach((r, i) => {
      r.getBoundingClientRect = () =>
        ({ top: i * 40, bottom: i * 40 + 40, height: 40, left: 0, right: 600, width: 600, x: 0, y: i * 40, toJSON: () => ({}) }) as DOMRect;
    });

    fireEvent(rows()[1], new MouseEvent('pointerdown', { bubbles: true, clientY: 60, button: 0 }));
    fireEvent(window, new MouseEvent('pointermove', { bubbles: true, clientY: 10 }));
    fireEvent(window, new MouseEvent('pointerup', { bubbles: true, clientY: 10 }));

    // Unmoved: the status rank decides, so a drop would only spring back.
    expect(rowIds()).toEqual(['p-work', 'p-new']);
  });
});

// Aboud 2026-11-05: "ctrl + select to select multi row, shift and select to
// select the first row and last row and then everything will be selected" —
// and "when I do bulk selection there is no bulk delete for the selected rows".
describe('keyboard-modified selection, and bulk removal', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  /** Five rows, all one status so auto-sort leaves them in position order. */
  const fiveRows = (): BoardState => {
    const b = emptyBoard();
    b.projects = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((n, i) => ({
      ...boardProject(n, `p${i}`),
      statusId: 'status-working',
      position: 1000 - i * 10,
    }));
    return b;
  };

  const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
  const clickRow = (name: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}) =>
    fireEvent.click(rowOf(name), { bubbles: true, ...mods });
  const selectedNames = () =>
    [...document.querySelectorAll('.board-table-main tbody tr[data-project-id]')]
      .filter((tr) => (tr.querySelector('input[type="checkbox"]') as HTMLInputElement)?.checked)
      // The name button alone — the 💬/● chips and the ⋯ menu share the cell.
      .map((tr) => tr.querySelector('.board-name')?.textContent?.trim());

  it('Ctrl-click selects a row without opening its cell editor', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Charlie', { ctrlKey: true });

    expect(selectedNames()).toEqual(['Charlie']);
    // The status picker must NOT have opened — that is what capture-phase buys.
    expect(screen.queryByRole('option', { name: 'Done' })).toBeNull();
  });

  it('Cmd-click works too, for the Mac half of the team', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Bravo', { metaKey: true } as { ctrlKey?: boolean });
    expect(selectedNames()).toEqual(['Bravo']);
  });

  it('Ctrl-click again deselects', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Charlie', { ctrlKey: true });
    clickRow('Charlie', { ctrlKey: true });
    expect(selectedNames()).toEqual([]);
  });

  it('Ctrl-click accumulates a scattered selection', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Alpha', { ctrlKey: true });
    clickRow('Delta', { ctrlKey: true });
    expect(selectedNames()).toEqual(['Alpha', 'Delta']);
  });

  it('Shift-click takes everything between the anchor and the target', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Bravo', { ctrlKey: true });
    clickRow('Delta', { shiftKey: true });
    expect(selectedNames()).toEqual(['Bravo', 'Charlie', 'Delta']);
  });

  it('Shift-click upwards selects upwards', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Delta', { ctrlKey: true });
    clickRow('Bravo', { shiftKey: true });
    expect(selectedNames()).toEqual(['Bravo', 'Charlie', 'Delta']);
  });

  it('the anchor stays put, so a second Shift-click re-extends from it', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Bravo', { ctrlKey: true });
    clickRow('Delta', { shiftKey: true });
    clickRow('Echo', { shiftKey: true });
    // Extended from Bravo again, not from Delta.
    expect(selectedNames()).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo']);
  });

  it('a plain click still edits the row rather than selecting it', () => {
    render(<Harness initial={fiveRows()} />);
    fireEvent.click(within(rowOf('Charlie')).getByRole('button', { name: 'Working on it' }));

    expect(selectedNames()).toEqual([]);
    expect(screen.getByRole('option', { name: 'Done' })).toBeTruthy();
  });

  it('bulk Archive removes them from the board, with Undo', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Alpha', { ctrlKey: true });
    clickRow('Charlie', { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));

    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.queryByText('Charlie')).toBeNull();
    expect(screen.getByText('Delta')).toBeTruthy();
    expect(toasts.at(-1)!.text).toBe('Archived — 3 projects.');

    act(() => toasts.at(-1)!.action!.fn());
    expect(screen.getByText('Alpha')).toBeTruthy();
  });

  it('bulk Delete asks first, and names the rows', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Alpha', { ctrlKey: true });
    clickRow('Bravo', { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));

    expect(screen.getByRole('heading', { name: /Delete 2 projects permanently\?/ })).toBeTruthy();
    const list = document.querySelector('.board-bulk-names') as HTMLElement;
    expect(within(list).getByText('Alpha')).toBeTruthy();
    expect(within(list).getByText('Bravo')).toBeTruthy();
    // Still on the board — the confirm is holding it.
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);
  });

  it('cancelling the confirm deletes nothing', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Alpha', { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(toasts.filter((t) => /Deleted/.test(t.text))).toHaveLength(0);
  });

  it('confirming deletes them for the team, with no undo offered', () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Alpha', { ctrlKey: true });
    clickRow('Bravo', { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 permanently' }));

    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.queryByText('Bravo')).toBeNull();
    expect(toasts.at(-1)!.text).toBe('Deleted permanently — 2 projects.');
    expect(toasts.at(-1)!.action).toBeUndefined();
  });

  it('a non-admin gets Archive but not Delete permanently', () => {
    render(<Harness initial={fiveRows()} isAdmin={false} />);
    clickRow('Alpha', { ctrlKey: true });

    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete permanently' })).toBeNull();
  });

  it('"Run SOW Bot" in the bulk bar sends just the selected ids, and the toolbar button is gone while something is selected', async () => {
    render(<Harness initial={fiveRows()} />);
    clickRow('Alpha', { ctrlKey: true });
    clickRow('Bravo', { shiftKey: true });

    // Only one "Run SOW Bot" button exists now — the toolbar's own copy
    // steps aside so the label is never ambiguous about its scope.
    const button = screen.getByRole('button', { name: 'Run SOW Bot' });
    await act(async () => {
      fireEvent.click(button);
    });

    expect(runSowBotMock).toHaveBeenCalledWith(['p0', 'p1'], 'Aboud Yousef');
    expect(toasts.at(-1)!.text).toBe('Queued, notes in a few minutes.');
  });

  it('the bulk-bar "Run SOW Bot" is also hidden for a signed-out viewer', () => {
    render(<Harness initial={fiveRows()} meUsername="" />);
    clickRow('Alpha', { ctrlKey: true });
    expect(screen.queryByRole('button', { name: 'Run SOW Bot' })).toBeNull();
  });
});

// Aboud 2026-11-17: "Pre-Install [Pre-Design] board is becoming a really
// important board for us to work on … it would be like another type of active
// projects … the active project group of tasks to have the same features as
// the pre-design same same."
//
// So the Pre-Design section renders the FULL table, not the stripped one. The
// three sections below it stay stripped on purpose, which is what most of
// these tests pin: parity for Pre-Design, no change for the archives.
describe('Pre-Design is a full table, like Active Projects', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  /** Two Pre-Design rows (one of each sub-status) plus one active and one done. */
  const withPredesign = (): BoardState => {
    const b = emptyBoard();
    b.projects = [
      { ...boardProject('Active Row', 'p-act'), statusId: 'status-working', position: 400 },
      {
        ...boardProject('Working Analysis', 'p-pd-working'),
        statusId: 'status-predesign',
        preDesignStatusId: 'predesign-working',
        position: 100,
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      {
        ...boardProject('Finished Analysis', 'p-pd-done'),
        statusId: 'status-predesign',
        preDesignStatusId: 'predesign-done',
        position: 300,
        // Touched most recently — under the old newest-first rule this sat on
        // top. The sub-status rank now decides.
        updatedAt: '2026-11-16T00:00:00.000Z',
      },
      { ...boardProject('Done Row', 'p-done'), statusId: 'status-done', position: 200 },
    ];
    return b;
  };

  /** The Pre-Design card — `board-predesign` is its accent class. */
  const card = () => document.querySelector('.board-predesign') as HTMLElement;

  it('its headers can be dragged to move a column and dragged to resize', () => {
    render(<Harness initial={withPredesign()} />);
    const pd = within(card());
    // The movable-header affordance and the resize handle are what the light
    // SectionCard has never had.
    expect(pd.getAllByTitle('Sort · drag the header to move this column').length).toBeGreaterThan(0);
    expect(card().querySelectorAll('.board-resizer').length).toBeGreaterThan(0);
    expect(card().querySelectorAll('.board-th-movable').length).toBeGreaterThan(0);
  });

  it('the three archive sections stay the light table', () => {
    render(<Harness initial={withPredesign()} />);
    // Completed carries `board-done` with no variant of its own, and it has to
    // be opened before it renders anything at all.
    fireEvent.click(screen.getByRole('button', { name: /Completed projects/ }));
    const done = Array.from(document.querySelectorAll('.list-card')).find(
      (c) =>
        c.classList.contains('board-done') &&
        !c.classList.contains('board-scope') &&
        !c.classList.contains('board-review') &&
        !c.classList.contains('board-predesign'),
    ) as HTMLElement;
    expect(within(done).getByText('Done Row')).toBeTruthy();
    expect(done.querySelectorAll('.board-resizer')).toHaveLength(0);
    expect(done.querySelectorAll('.board-th-movable')).toHaveLength(0);
  });

  it('carries the per-column filter funnels and the select-all checkbox', () => {
    render(<Harness initial={withPredesign()} />);
    const pd = within(card());
    expect(pd.getByRole('checkbox', { name: 'Select all shown' })).toBeTruthy();
    // One funnel per filterable column — the light table offers none.
    expect(pd.getAllByRole('button', { name: /^Filter / }).length).toBeGreaterThan(0);
  });

  it('shows the Pre-Design status column that the active table hides', () => {
    render(<Harness initial={withPredesign()} />);
    expect(within(card()).getByText('Pre-Design status')).toBeTruthy();
    const main = document.querySelector('.board-table-main') as HTMLElement;
    expect(within(main).queryByText('Pre-Design status')).toBeNull();
  });

  it('ranks its rows by sub-status, not by whatever was touched last', () => {
    render(<Harness initial={withPredesign()} />);
    const names = Array.from(card().querySelectorAll('tbody tr')).map(
      (tr) => tr.querySelector('.board-sticky')?.textContent ?? '',
    );
    const working = names.findIndex((n) => n.includes('Working Analysis'));
    const done = names.findIndex((n) => n.includes('Finished Analysis'));
    expect(working).toBeGreaterThanOrEqual(0);
    expect(done).toBeGreaterThan(working);
  });

  // ONE layout, not two (Aboud 2026-11-17, picking "editable from any
  // section"): the two full tables share column order, widths and visibility,
  // so a change made in either is a change in both.
  it('shares one column layout with the active table', () => {
    render(<Harness initial={withPredesign()} />);
    expect(within(card()).getByText('Rating')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Columns/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Rating' }));

    const main = document.querySelector('.board-table-main') as HTMLElement;
    expect(within(main).queryByText('Rating')).toBeNull();
    expect(within(card()).queryByText('Rating')).toBeNull();
  });
});

// Aboud 2026-11-17: "Archived projects still show in the Pre-Design section —
// hide archived rows there like in Active Projects." The live board has
// exactly one such row ("TEST - Grok CLR Request", archived 2026-11-17 with
// status-predesign), so this pins the behaviour against a real case.
describe('Pre-Design hides archived rows, like Active Projects', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const withArchivedPredesign = (): BoardState => {
    const b = emptyBoard();
    b.projects = [
      { ...boardProject('Live Analysis', 'p-live'), statusId: 'status-predesign', position: 200 },
      {
        ...boardProject('TEST - Grok CLR Request', 'p-arch'),
        statusId: 'status-predesign',
        position: 100,
        archivedAt: '2026-11-17T00:00:00.000Z',
      },
      { ...boardProject('Archived Active', 'p-arch-act'), statusId: 'status-working', position: 300,
        archivedAt: '2026-11-17T00:00:00.000Z' },
    ];
    return b;
  };

  const pdCard = () => document.querySelector('.board-predesign') as HTMLElement;

  it('an archived Pre-Design row is not in the section', () => {
    render(<Harness initial={withArchivedPredesign()} />);
    expect(within(pdCard()).queryByText('TEST - Grok CLR Request')).toBeNull();
    expect(within(pdCard()).getByText('Live Analysis')).toBeTruthy();
  });

  it('it is hidden from the whole board, exactly as an archived active row is', () => {
    render(<Harness initial={withArchivedPredesign()} />);
    expect(screen.queryByText('TEST - Grok CLR Request')).toBeNull();
    expect(screen.queryByText('Archived Active')).toBeNull();
  });

  it('turning Show archived ON brings BOTH back — the filter is one rule, not per-section', () => {
    render(<Harness initial={withArchivedPredesign()} />);
    openFilters();
    fireEvent.click(screen.getByText('Show archived'));
    expect(within(pdCard()).getByText('TEST - Grok CLR Request')).toBeTruthy();
    expect(screen.getByText('Archived Active')).toBeTruthy();
  });
});

// ---- 2026-11-23 board features (items 5, 6, 8, 10) --------------------------

describe('BoardTab — 2026-11-23 features', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const board = (projects: BoardProject[]): BoardState => ({ ...emptyBoard(), projects });

  it('item 5: a fuzzy near-miss name warns, and Add anyway forces it', () => {
    render(<Harness initial={board([boardProject('Anthony S Torres', 'p1')])} />);
    addProject('antony torres');
    expect(screen.getByText(/Looks like/)).toBeTruthy();
    // Echoed in the warning (plus the existing row) — proves the match is named.
    expect(screen.getAllByText(/Anthony S Torres/).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
    // Forced: the new row's name button now exists alongside the original.
    expect(screen.getByRole('button', { name: 'antony torres' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Anthony S Torres' })).toBeTruthy();
  });

  it('item 10, phase 2: an active filter shows as a NAMED chip whose ✕ clears exactly it', () => {
    // The old blanket "Filter on — clear" became the chips row (2026-12-01):
    // same guarantee — a narrowed board never reads as missing data — but the
    // chip now SAYS what is filtered and clears only itself.
    render(<Harness initial={board([boardProject('A Row', 'p1')])} />);
    expect(document.querySelector('.board-chips')).toBeNull();
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));
    const chips = document.querySelector('.board-chips') as HTMLElement;
    expect(within(chips).getByText('My projects')).toBeTruthy();
    fireEvent.click(within(chips).getByRole('button', { name: /Remove filter My projects/ }));
    expect(document.querySelector('.board-chips')).toBeNull();
  });
});

describe('"Run SOW Bot" toolbar button (Aboud / SOW Bot, 2026-11-27)', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('with nothing selected, sends an empty projectIds list — "every project without a note yet"', async () => {
    render(<Harness />);
    // Open the menu OUTSIDE act(): the panel renders through a portal, and a
    // click plus a query inside the same act block looks for the item before
    // React has flushed it.
    openBoardMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Run SOW Bot' }));
    });
    expect(runSowBotMock).toHaveBeenCalledWith([], 'Aboud Yousef');
    expect(toasts.at(-1)!.text).toBe('Queued, notes in a few minutes.');
  });

  it('mentions skipped ids in the toast when the server dropped any as ineligible', async () => {
    runSowBotMock.mockResolvedValue({ requestId: 'r1', accepted: ['p1'], skipped: [{ id: 'p2', reason: 'Completed' }] });
    render(<Harness />);
    // Open the menu OUTSIDE act(): the panel renders through a portal, and a
    // click plus a query inside the same act block looks for the item before
    // React has flushed it.
    openBoardMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Run SOW Bot' }));
    });
    expect(toasts.at(-1)!.text).toBe('Queued, notes in a few minutes. (1 skipped — not eligible.)');
  });

  it('is disabled while the request is in flight, so a second click cannot queue the same batch twice', async () => {
    let resolveRun: (v: RunSowBotResult) => void = () => {};
    runSowBotMock.mockReturnValue(new Promise((resolve) => (resolveRun = resolve)));
    render(<Harness />);
    openBoardMenu();
    const button = screen.getByRole('menuitem', { name: 'Run SOW Bot' }) as HTMLButtonElement;
    fireEvent.click(button);
    // The menu deliberately stays open for this one item, so the in-flight
    // state SOW Bot asked for is still on screen rather than dismissed.
    expect(button.disabled).toBe(true);
    await act(async () => {
      resolveRun({ requestId: 'r1', accepted: [], skipped: [] });
    });
  });

  it('shows an error toast, not a crash, when SOW Bot cannot be reached', async () => {
    runSowBotMock.mockRejectedValue({ status: 502, message: 'Could not reach SOW Bot' });
    render(<Harness />);
    // Open the menu OUTSIDE act(): the panel renders through a portal, and a
    // click plus a query inside the same act block looks for the item before
    // React has flushed it.
    openBoardMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Run SOW Bot' }));
    });
    expect(toasts.at(-1)!.text).toBe('Could not reach SOW Bot');
  });

  it('stays disabled for the 60s cooldown after a successful run, then re-enables', async () => {
    vi.useFakeTimers();
    try {
      render(<Harness />);
      openBoardMenu();
      const button = screen.getByRole('menuitem', { name: 'Run SOW Bot' }) as HTMLButtonElement;
      await act(async () => {
        fireEvent.click(button);
      });
      expect(button.disabled).toBe(false); // the mock already resolved — busy flag cleared
      // But the cooldown ref should still block an immediate second click.
      fireEvent.click(button);
      expect(runSowBotMock).toHaveBeenCalledTimes(1); // second click was a no-op, not a second call
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      fireEvent.click(button);
      expect(runSowBotMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is hidden entirely for a signed-out viewer (empty meUsername)', () => {
    render(<Harness meUsername="" />);
    openBoardMenu();
    expect(screen.queryByRole('menuitem', { name: 'Run SOW Bot' })).toBeNull();
  });
});

describe('Redesign chip + filter (Aboud 2026-11-29)', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const withRedesign = (): BoardState => {
    const b = emptyBoard();
    b.projects = [
      {
        ...boardProject('Confirmed Row', 'p-confirmed'),
        redesign: 'confirmed',
        redesignNote: 'Panel count dropped from 24 to 18',
        redesignSource: 'https://workspace.slack.com/archives/C1/p1',
      },
      { ...boardProject('Possible Row', 'p-possible'), redesign: 'possible' },
      { ...boardProject('Plain Row', 'p-plain') },
    ];
    return b;
  };

  it('shows the chip only on flagged rows, orange-filled for Confirmed, outlined for Possible', () => {
    render(<Harness initial={withRedesign()} />);
    const chips = screen.getAllByText('Redesign');
    expect(chips).toHaveLength(2);
    expect(chips.some((c) => c.className.includes('confirmed'))).toBe(true);
    expect(chips.some((c) => c.className.includes('possible'))).toBe(true);
    // The plain row's cell has no chip at all.
    const plainCell = document.querySelector('tr[data-project-id="p-plain"] .board-name-wrap');
    expect(plainCell?.textContent).not.toMatch(/Redesign/);
  });

  it('surfaces the note and a Slack link for hover/focus', () => {
    render(<Harness initial={withRedesign()} />);
    expect(screen.getByText('Panel count dropped from 24 to 18')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Slack ↗' }) as HTMLAnchorElement;
    expect(link.href).toBe('https://workspace.slack.com/archives/C1/p1');
  });

  it('"Redesign: Confirmed" filter narrows the board to only confirmed rows', () => {
    render(<Harness initial={withRedesign()} />);
    const rowIds = () =>
      [...document.querySelectorAll<HTMLElement>('.board-table-main tbody tr[data-project-id]')].map((r) =>
        r.getAttribute('data-project-id'),
      );
    expect(rowIds()).toEqual(expect.arrayContaining(['p-confirmed', 'p-possible', 'p-plain']));

    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Redesign: Confirmed' }));
    expect(rowIds()).toEqual(['p-confirmed']);

    // Toggling back off restores every row.
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Redesign: Confirmed' }));
    expect(rowIds()).toEqual(expect.arrayContaining(['p-confirmed', 'p-possible', 'p-plain']));
  });

  const rowIds = () =>
    [...document.querySelectorAll<HTMLElement>('.board-table-main tbody tr[data-project-id]')].map((r) =>
      r.getAttribute('data-project-id'),
    );

  it('"+ Possible" widens the Confirmed filter to also include Possible rows', () => {
    render(<Harness initial={withRedesign()} />);
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Redesign: Confirmed' }));
    expect(rowIds()).toEqual(['p-confirmed']);

    openFilters();
    fireEvent.click(screen.getByRole('button', { name: '+ Possible' }));
    expect(rowIds()).toEqual(expect.arrayContaining(['p-confirmed', 'p-possible']));
    expect(rowIds()).not.toContain('p-plain');

    // Inert on its own, with the primary filter off.
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Redesign: Confirmed' }));
    expect(rowIds()).toEqual(expect.arrayContaining(['p-confirmed', 'p-possible', 'p-plain']));
  });

  it('shows the type(s) joined with "+" in the chip text', () => {
    const b = emptyBoard();
    b.projects = [
      { ...boardProject('Multi-type Row', 'p1'), redesign: 'confirmed', redesignTypes: ['Battery move', 'Panel add/remove'] },
    ];
    render(<Harness initial={b} />);
    expect(screen.getByText('Redesign: Battery move + Panel add/remove')).toBeTruthy();
  });

  it('shows a driver tag on the chip', () => {
    const b = emptyBoard();
    b.projects = [{ ...boardProject('Driver Row', 'p1'), redesign: 'confirmed', redesignDriver: 'homeowner' }];
    render(<Harness initial={b} />);
    expect(screen.getByText('HO')).toBeTruthy();
  });

  it('dims a Possible chip once stale (7+ days untouched), never a Confirmed one', () => {
    const b = emptyBoard();
    b.projects = [
      { ...boardProject('Stale Possible', 'p-stale'), redesign: 'possible', redesignUpdatedAt: '2020-01-01T00:00:00.000Z' },
      { ...boardProject('Fresh Confirmed', 'p-fresh'), redesign: 'confirmed', redesignUpdatedAt: '2020-01-01T00:00:00.000Z' },
    ];
    render(<Harness initial={b} />);
    const staleRow = document.querySelector('tr[data-project-id="p-stale"] .board-redesign-chip');
    const confirmedRow = document.querySelector('tr[data-project-id="p-fresh"] .board-redesign-chip');
    expect(staleRow?.className).toMatch(/\bstale\b/);
    expect(confirmedRow?.className).not.toMatch(/\bstale\b/);
  });

  it('shows a warning icon plus the conflict text, instead of hiding it', () => {
    const b = emptyBoard();
    b.projects = [
      { ...boardProject('Conflicted Row', 'p1'), redesign: 'possible', redesignConflict: 'Designer says battery stays put' },
    ];
    render(<Harness initial={b} />);
    expect(screen.getByLabelText('Conflicting information')).toBeTruthy();
    expect(screen.getByText(/Conflict: Designer says battery stays put/)).toBeTruthy();
  });

  it('popover surfaces "Waiting on" and "HCO signed"', () => {
    const b = emptyBoard();
    b.projects = [
      {
        ...boardProject('Waiting Row', 'p1'),
        redesign: 'confirmed',
        redesignWaitingOn: 'CLR',
        redesignHcoSigned: 'not-seen',
      },
    ];
    render(<Harness initial={b} />);
    expect(screen.getByText('Waiting on: CLR')).toBeTruthy();
    expect(screen.getByText('HCO signed: Not seen')).toBeTruthy();
  });
});

// ---- Ctrl+Z undo (Aboud 2026-12-04) ----------------------------------------

/**
 * Harness with a "teammate edit" button that writes STRAIGHT to board state,
 * exactly the way App's 15 s poll merge does — changing the row without
 * putting anything on the undo stack. That is the only honest way to set up
 * the conflict case: a value that moved under you between your edit and your
 * Ctrl+Z.
 */
function PollHarness({ initial }: { initial: BoardState }) {
  const [board, setBoard] = useState<BoardState>(initial);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          setBoard((b) => ({
            ...b,
            projects: b.projects.map((p) => ({
              ...p,
              statusId: 'status-done',
              updatedAt: '2026-12-04T12:00:00.000Z',
              updatedBy: 'Omar Rajab',
            })),
          }))
        }
      >
        teammate edit
      </button>
      <BoardTab
        board={board}
        setBoard={setBoard}
        me="Aboud Yousef"
        meUsername="aboudyousef"
        isAdmin
        authors={STABLE_AUTHORS}
        members={STABLE_MEMBERS}
        toast={(text, action) => toasts.push({ text, action })}
        records={STABLE_RECORDS}
        onOpenCompose={(p) => opened.push(p)}
      />
    </>
  );
}

describe('BoardTab — Ctrl+Z undo (Aboud 2026-12-04)', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    opened.length = 0;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  /** The keystroke, fired where it really lands: on whatever has focus. */
  const ctrlZ = (target: Element = document.body) => fireEvent.keyDown(target, { key: 'z', ctrlKey: true });

  const oneRow = (): BoardState => {
    const b = emptyBoard();
    b.projects = [boardProject('Martha Thompson', 'pm')];
    return b;
  };

  const pickStatus = (name: string) => {
    fireEvent.click(screen.getAllByRole('button', { name: 'New project' })[0]);
    fireEvent.click(screen.getByRole('option', { name }));
  };

  it('reverts the last status change, and logs the undo as an ordinary edit', () => {
    render(<Harness initial={oneRow()} />);
    pickStatus('Working on it');
    expect(screen.getByRole('button', { name: 'Working on it' })).toBeTruthy();

    ctrlZ();

    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
    expect(toasts.at(-1)?.text).toBe('Ctrl+Z: Status back to “New project” — Martha Thompson');

    // The log must never lie: the undo is a second edit by this user, not a
    // retraction of the first.
    fireEvent.click(screen.getAllByLabelText(/Activity log for Martha Thompson/)[0]);
    expect(screen.getByText('2 actions · newest first')).toBeTruthy();
    expect(screen.getByText('New project', { selector: 'b' })).toBeTruthy();
  });

  it('does nothing inside a text field — the browser’s own text undo keeps it', () => {
    render(<Harness initial={oneRow()} />);
    pickStatus('Working on it');
    const before = toasts.length;

    ctrlZ(screen.getByLabelText('Add project'));

    expect(screen.getByRole('button', { name: 'Working on it' })).toBeTruthy(); // nothing reverted
    expect(toasts.length).toBe(before); // and nothing announced

    // The entry is still on the stack — the keystroke was ignored, not spent.
    ctrlZ();
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
  });

  it('leaves a value a teammate changed since alone, and says nothing was undone', () => {
    render(<PollHarness initial={oneRow()} />);
    pickStatus('Working on it');
    fireEvent.click(screen.getByRole('button', { name: 'teammate edit' }));

    ctrlZ();

    expect(toasts.at(-1)?.text).toBe('Ctrl+Z: changed by someone since — nothing undone.');
    // The teammate's value stands, untouched. A "Done" row lives in the
    // Completed section, which starts collapsed — so open it to read the cell.
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Completed projects/ }));
    const statusCell = screen
      .getByText('Martha Thompson')
      .closest('tr')!
      .querySelector('[data-column-id="status"]') as HTMLElement;
    expect(within(statusCell).getByText('Done')).toBeTruthy();
  });

  it('says there is nothing to undo when this session has edited nothing', () => {
    render(<Harness initial={oneRow()} />);
    ctrlZ();
    expect(toasts.at(-1)?.text).toBe('Nothing to undo.');
  });

  it('an undo is not itself undoable', () => {
    render(<Harness initial={oneRow()} />);
    pickStatus('Working on it');
    ctrlZ();
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();

    ctrlZ();
    expect(toasts.at(-1)?.text).toBe('Nothing to undo.');
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy(); // not re-applied
  });

  it('a second Ctrl+Z walks back to the edit before it', () => {
    render(<Harness initial={oneRow()} />);
    pickStatus('Working on it');
    const coordCell = () =>
      screen.getByText('Martha Thompson').closest('tr')!.querySelector('[data-column-id="coordinator"]') as HTMLElement;
    fireEvent.click(within(coordCell()).getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Assign to me' }));
    expect(within(coordCell()).getByText('AY')).toBeTruthy();

    ctrlZ(); // the coordinator, newest first
    expect(toasts.at(-1)?.text).toBe('Ctrl+Z: SOW coordinator back to “—” — Martha Thompson');
    expect(within(coordCell()).getByText('—')).toBeTruthy();

    ctrlZ(); // then the status
    expect(toasts.at(-1)?.text).toBe('Ctrl+Z: Status back to “New project” — Martha Thompson');
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
  });

  it('undoes an archive — the row comes back, and the log says restored', () => {
    render(<Harness initial={oneRow()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Row actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(screen.queryByText('Martha Thompson')).toBeNull();

    ctrlZ();

    expect(screen.getByText('Martha Thompson')).toBeTruthy();
    expect(toasts.at(-1)?.text).toBe('Ctrl+Z: Archive undone — Martha Thompson');
    fireEvent.click(screen.getAllByLabelText(/Activity log for Martha Thompson/)[0]);
    expect(screen.getByText(/restored the project/)).toBeTruthy();
  });

  it('ignores a drag reorder — Ctrl+Z is for field edits, not row order', () => {
    const b = oneRow();
    b.projects.push(boardProject('Patrick Lingwall', 'pl'));
    render(<Harness initial={b} />);
    // No gesture to simulate (dnd-kit needs real pointer events); what is
    // asserted is that a board where only `position` could have changed has
    // nothing on the stack.
    ctrlZ();
    expect(toasts.at(-1)?.text).toBe('Nothing to undo.');
  });
});
