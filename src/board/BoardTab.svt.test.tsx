// @vitest-environment jsdom
// The SVT/Pre-Design collab on the board — stage C (Aboud 2026-12-07/08).
//
// Four things are pinned here, because none of them can be checked by eye on a
// 3,900-line table and all four are the kind of thing a later refactor breaks
// quietly:
//   1. the two new columns exist in the Pre-Design section and NOWHERE else,
//      and cannot be switched on elsewhere from the Columns menu;
//   2. "Pick up" — one click, on a free row, by an SVT member, and the pairing
//      is theirs;
//   3. the SVT gating matrix: what an svt session may edit on a row it is
//      paired on, on a row it is not, and in every other section;
//   4. an account with NO team is byte-for-byte unaffected — the no-migration
//      contract, which is the whole reason `undefined` reads as 'sow'.
//
// Everything here is CLIENT-SIDE scoping for an honest team, the same trust
// model as lib/columnPerms and the login itself. It decides what the UI offers.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BoardTab from './BoardTab';
import type { BoardLabel, BoardProject, BoardState } from './types';
import type { Team } from '../types';

vi.mock('../lib/api', () => ({ runSowBot: vi.fn() }));

// floating-ui's autoUpdate needs ResizeObserver, which jsdom lacks.
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const SARA = 'Sara Al Najjar'; // the SVT member
const OMAR = 'Omar Rajab'; // the SOW coordinator
const ROSTER = [SARA, OMAR, 'Aboud Yousef'];
const MEMBERS: never[] = [];
const RECORDS: never[] = [];

const label = (id: string, name: string, columnKey: BoardLabel['columnKey'], over: Partial<BoardLabel> = {}): BoardLabel => ({
  id,
  columnKey,
  name,
  color: '#1f8f7a',
  sortOrder: 10,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const project = (id: string, name: string, over: Partial<BoardProject> = {}): BoardProject => ({
  id,
  name,
  coordinator: OMAR,
  statusId: 's-pre',
  phaseId: null,
  designedDate: null,
  rating: null,
  position: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: OMAR,
  updatedAt: '2026-12-01T00:00:00.000Z',
  updatedBy: OMAR,
  schemaVersion: 1,
  ...over,
});

/**
 * One row per section, so every table renders at once — the only honest way to
 * assert "this column is in Pre-Design and nowhere else".
 */
function boardState(): BoardState {
  return {
    labels: [
      label('s-work', 'Working on it', 'status', { sortOrder: 5 }),
      label('s-pre', 'Pre-Design', 'status', { predesign: true, sortOrder: 175 }),
      label('s-rev', 'Installation Review', 'status', { review: true, sortOrder: 180 }),
      label('s-hold', 'Hold', 'status', { outOfScope: true, sortOrder: 900 }),
      label('s-done', 'Done', 'status', { isDone: true, sortOrder: 990 }),
      label('pd-work', 'Working on it', 'predesign', { isDefault: true }),
      label('pd-done', 'Done', 'predesign', { sortOrder: 20 }),
    ],
    projects: [
      project('mine', 'Paired Customer', { svtPartner: SARA, preDesignStatusId: 'pd-work', flagReasons: ['kw15'] }),
      project('free', 'Unclaimed Customer', { preDesignStatusId: 'pd-work' }),
      project('theirs', 'Somebody Elses Customer', { svtPartner: 'Aboud Yousef' }),
      project('act', 'Active Customer', { statusId: 's-work' }),
      project('rev', 'Review Customer', { statusId: 's-rev' }),
      project('hold', 'Hold Customer', { statusId: 's-hold' }),
      project('fin', 'Done Customer', { statusId: 's-done' }),
    ],
    activity: [],
    updates: [],
  };
}

const toasts: string[] = [];

function Harness({ team, me = SARA, isAdmin = false }: { team?: Team; me?: string; isAdmin?: boolean }) {
  const [board, setBoard] = useState<BoardState>(boardState());
  return (
    <BoardTab
      board={board}
      setBoard={setBoard}
      me={me}
      meUsername="snajjar"
      isAdmin={isAdmin}
      team={team}
      authors={ROSTER}
      members={MEMBERS}
      toast={(text) => toasts.push(text)}
      records={RECORDS}
      onOpenCompose={vi.fn()}
    />
  );
}

/** Header texts of one section's table, found by its accent class. */
const headersOf = (selector: string) =>
  [...document.querySelectorAll(`${selector} thead tr:first-child th`)].map((th) =>
    th.textContent?.replace(/[↕↑↓▼\d]/g, '').trim(),
  );

/** One row, by the project name it shows. */
const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
/** One cell of one row, by column id — the data hook the body already renders. */
const cellOf = (name: string, columnId: string) =>
  rowOf(name).querySelector(`[data-column-id="${columnId}"]`) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  toasts.length = 0;
  vi.stubGlobal('ResizeObserver', RO);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ---- 1. column scoping ------------------------------------------------------

describe('the two new columns belong to Pre-Design alone', () => {
  it('both are in the Pre-Design section', () => {
    render(<Harness />);
    expect(headersOf('.board-predesign')).toContain('SVT partner');
    expect(headersOf('.board-predesign')).toContain('Flag reasons');
    // And so is the sub-status, whose recipe these follow.
    expect(headersOf('.board-predesign')).toContain('Pre-Design status');
  });

  it('neither is in the main Active table', () => {
    render(<Harness />);
    expect(headersOf('.board-table-main')).not.toContain('SVT partner');
    expect(headersOf('.board-table-main')).not.toContain('Flag reasons');
    // The columns the whole board shares are still there, so this is scoping
    // rather than the table having lost its headers.
    expect(headersOf('.board-table-main')).toContain('SOW coordinator');
    expect(headersOf('.board-table-main')).toContain('Reviewer');
  });

  it('neither is in Installation Review, Out of scope or Completed', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Out of SOW scope/ }));
    fireEvent.click(screen.getByRole('button', { name: /Completed projects/ }));

    for (const section of ['.board-review', '.board-scope', '.board-done:not(.board-scope):not(.board-review):not(.board-predesign)']) {
      expect(headersOf(section)).not.toContain('SVT partner');
      expect(headersOf(section)).not.toContain('Flag reasons');
    }
  });

  it('stays OFF the Columns ▾ menu — a toggle the section overrides is a lying checkbox', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Columns/ }));
    const menu = document.querySelector('.board-menu') as HTMLElement;

    expect(within(menu).queryByText('SVT partner')).toBeNull();
    expect(within(menu).queryByText('Flag reasons')).toBeNull();
    expect(within(menu).queryByText('Pre-Design status')).toBeNull();
    // Ordinary columns are still offered, so the filter is not just empty.
    expect(within(menu).getByText('Reviewer')).toBeTruthy();
  });

  it('the Pre-Design and Active tables still share ONE column layout', () => {
    render(<Harness />);
    const main = headersOf('.board-table-main');
    const pre = headersOf('.board-predesign');
    // Pre-Design is the Active set PLUS its own three.
    expect(pre.filter((h) => !['SVT partner', 'Flag reasons', 'Pre-Design status'].includes(h ?? ''))).toEqual(main);
  });
});

// ---- 2. what the columns show and write -------------------------------------

describe('the SVT partner column', () => {
  it('shows the paired name next to the coordinator — both owners on one row', () => {
    render(<Harness />);
    expect(within(cellOf('Paired Customer', 'coordinator')).getByText(OMAR)).toBeTruthy();
    expect(within(cellOf('Paired Customer', 'svtPartner')).getByText(SARA)).toBeTruthy();
  });

  it('an unclaimed row reads as the dash, not as a blank cell', () => {
    render(<Harness />);
    expect(within(cellOf('Unclaimed Customer', 'svtPartner')).getByText('—')).toBeTruthy();
  });

  it('a SOW coordinator pairs anyone from the roster', () => {
    render(<Harness me={OMAR} />);
    fireEvent.click(within(cellOf('Unclaimed Customer', 'svtPartner')).getByRole('button'));
    fireEvent.click(screen.getByRole('option', { name: new RegExp(SARA) }));

    expect(within(cellOf('Unclaimed Customer', 'svtPartner')).getByText(SARA)).toBeTruthy();
  });
});

describe('the Flag reasons column', () => {
  it('shows the WORDS for the stored ids, comma-separated', () => {
    render(<Harness />);
    expect(within(cellOf('Paired Customer', 'flagReasons')).getByText('≥15 kW')).toBeTruthy();
  });

  it('an empty cell is a dash, and ticking a reason writes the id', () => {
    render(<Harness me={OMAR} />);
    const cell = cellOf('Unclaimed Customer', 'flagReasons');
    expect(within(cell).getByText('—')).toBeTruthy();

    fireEvent.click(within(cell).getByRole('button'));
    fireEvent.click(screen.getByLabelText('Multi-story'));

    expect(within(cellOf('Unclaimed Customer', 'flagReasons')).getByText('Multi-story')).toBeTruthy();
  });

  it('is a MULTI-select: the popover stays open and reasons accumulate', () => {
    render(<Harness me={OMAR} />);
    fireEvent.click(within(cellOf('Unclaimed Customer', 'flagReasons')).getByRole('button'));
    fireEvent.click(screen.getByLabelText('Multi-story'));
    // Still open — reasons come in twos and threes.
    fireEvent.click(screen.getByLabelText('Complex electrical'));

    // In FLAG_REASONS display order, not the order they were ticked.
    expect(
      within(cellOf('Unclaimed Customer', 'flagReasons')).getByText('Multi-story, Complex electrical'),
    ).toBeTruthy();
  });

  it('unticking removes just that reason, and Clear empties the cell', () => {
    render(<Harness me={OMAR} />);
    const open = () => fireEvent.click(within(cellOf('Paired Customer', 'flagReasons')).getByRole('button'));
    open();
    fireEvent.click(screen.getByLabelText('≥15 kW'));
    expect(within(cellOf('Paired Customer', 'flagReasons')).getByText('—')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Multi-story'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(within(cellOf('Paired Customer', 'flagReasons')).getByText('—')).toBeTruthy();
  });
});

// ---- 3. "Pick up" -----------------------------------------------------------

describe('Pick up (an SVT member claiming a free row)', () => {
  it('a free Pre-Design row offers ONE click, not a roster picker', () => {
    render(<Harness team="svt" />);
    const cell = cellOf('Unclaimed Customer', 'svtPartner');

    expect(within(cell).getByRole('button', { name: 'Pick up' })).toBeTruthy();
  });

  it('clicking it pairs them, and the cell then reads like any other row', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Unclaimed Customer', 'svtPartner')).getByRole('button', { name: 'Pick up' }));

    const cell = cellOf('Unclaimed Customer', 'svtPartner');
    expect(within(cell).queryByRole('button', { name: 'Pick up' })).toBeNull();
    expect(within(cell).getByText(SARA)).toBeTruthy();
  });

  it('picking it up is what unlocks the row — the sub-status becomes editable', () => {
    render(<Harness team="svt" />);
    // Before: read-only, so there is no control to open.
    expect(within(cellOf('Unclaimed Customer', 'predesignStatus')).queryByRole('button')).toBeNull();

    fireEvent.click(within(cellOf('Unclaimed Customer', 'svtPartner')).getByRole('button', { name: 'Pick up' }));

    expect(within(cellOf('Unclaimed Customer', 'predesignStatus')).getByRole('button')).toBeTruthy();
  });

  it('their OWN row offers a picker narrowed to themselves plus Unassigned', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Paired Customer', 'svtPartner')).getByRole('button'));

    // Exactly the two values canSetPartner permits — a full roster here would
    // be a menu where every other name toasts a refusal.
    const list = screen.getByRole('listbox', { name: 'SVT partner' });
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining(SARA)]);
    expect(within(list).getByText('Unassigned')).toBeTruthy();
  });

  it('dropping their own claim puts the row back in the pool', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Paired Customer', 'svtPartner')).getByRole('button'));
    fireEvent.click(screen.getByText('Unassigned'));

    expect(within(cellOf('Paired Customer', 'svtPartner')).getByRole('button', { name: 'Pick up' })).toBeTruthy();
  });

  it('a row that is somebody ELSE’S offers nothing — no Pick up, no picker', () => {
    render(<Harness team="svt" />);
    const cell = cellOf('Somebody Elses Customer', 'svtPartner');

    expect(within(cell).queryByRole('button')).toBeNull();
    expect(within(cell).getByText('Aboud Yousef')).toBeTruthy();
  });

  it('no Pick up outside Pre-Design — there is no pairing to make there', () => {
    render(<Harness team="svt" />);
    // The column is not even rendered in the Active table, which IS the answer.
    expect(headersOf('.board-table-main')).not.toContain('SVT partner');
    expect(screen.queryAllByRole('button', { name: 'Pick up' })).toHaveLength(1); // only the free pre-design row
  });
});

// ---- 4. the SVT gating matrix ----------------------------------------------

describe('an svt session: the row it is paired on', () => {
  it('edits the three whitelisted fields and nothing else', () => {
    render(<Harness team="svt" />);
    // Allowed — each renders its control.
    expect(within(cellOf('Paired Customer', 'predesignStatus')).getByRole('button')).toBeTruthy();
    expect(within(cellOf('Paired Customer', 'flagReasons')).getByRole('button')).toBeTruthy();
    expect(within(cellOf('Paired Customer', 'svtPartner')).getByRole('button')).toBeTruthy();
    // Refused — no control at all, so nothing to click and then be told no.
    expect(within(cellOf('Paired Customer', 'status')).queryByRole('button')).toBeNull();
    expect(within(cellOf('Paired Customer', 'coordinator')).queryByRole('button')).toBeNull();
    expect(within(cellOf('Paired Customer', 'phase')).queryByRole('button')).toBeNull();
    expect(within(cellOf('Paired Customer', 'designedDate')).queryByRole('button')).toBeNull();
    expect(within(cellOf('Paired Customer', 'rating')).queryAllByRole('button')).toHaveLength(0);
  });

  it('cannot rename the project, even on its own row', () => {
    render(<Harness team="svt" />);
    expect(screen.queryByRole('button', { name: 'Paired Customer' })).toBeNull();
    expect(screen.getByText('Paired Customer')).toBeTruthy(); // still readable
  });

  it('does not get the team’s label editor with the sub-status picker', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Paired Customer', 'predesignStatus')).getByRole('button'));

    expect(screen.getByRole('listbox', { name: 'predesign' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit labels/ })).toBeNull();
  });

  it('sets its own Pre-Design sub-status — the thing it is there to do', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Paired Customer', 'predesignStatus')).getByRole('button'));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));

    expect(within(cellOf('Paired Customer', 'predesignStatus')).getByText('Done')).toBeTruthy();
  });

  it('sets its own flag reasons', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Paired Customer', 'flagReasons')).getByRole('button'));
    fireEvent.click(screen.getByLabelText('Detached structure'));

    expect(within(cellOf('Paired Customer', 'flagReasons')).getByText('≥15 kW, Detached structure')).toBeTruthy();
  });
});

describe('an svt session: everything it is NOT paired on', () => {
  it('reads every other Pre-Design row without a single editable cell', () => {
    render(<Harness team="svt" />);
    for (const col of ['predesignStatus', 'flagReasons', 'status', 'coordinator']) {
      expect(within(cellOf('Somebody Elses Customer', col)).queryByRole('button')).toBeNull();
    }
  });

  it('reads the Active table — visible, and nothing editable', () => {
    render(<Harness team="svt" />);
    expect(screen.getByText('Active Customer')).toBeTruthy();
    for (const col of ['status', 'coordinator', 'phase', 'designedDate']) {
      expect(within(cellOf('Active Customer', col)).queryByRole('button')).toBeNull();
    }
  });

  it('reads the other three sections too — all sections visible, none editable', () => {
    render(<Harness team="svt" />);
    fireEvent.click(screen.getByRole('button', { name: /Out of SOW scope/ }));
    fireEvent.click(screen.getByRole('button', { name: /Completed projects/ }));

    for (const name of ['Review Customer', 'Hold Customer', 'Done Customer']) {
      expect(screen.getByText(name)).toBeTruthy();
      expect(within(cellOf(name, 'status')).queryByRole('button')).toBeNull();
    }
  });
});

describe('an svt session: the board-level write surfaces are hidden', () => {
  it('no + New project button and no add row', () => {
    render(<Harness team="svt" />);
    expect(screen.queryByRole('button', { name: '+ New project' })).toBeNull();
    expect(screen.queryByLabelText('Add project')).toBeNull();
  });

  it('no Archive and no Delete in the row menu', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(rowOf('Paired Customer')).getByRole('button', { name: 'Row actions' }));

    expect(screen.queryByRole('menuitem', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete permanently' })).toBeNull();
    // The read items are still there — this is scoping, not a gutted menu.
    expect(screen.getByRole('menuitem', { name: 'Updates' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'View activity' })).toBeTruthy();
  });

  it('no row checkboxes, so the bulk bar cannot be reached', () => {
    render(<Harness team="svt" />);
    expect(screen.queryByLabelText('Select all shown')).toBeNull();
    expect(screen.queryByLabelText('Select Paired Customer')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('no Automations, no Import, no Paste from Slack, no Run SOW Bot', () => {
    render(<Harness team="svt" />);
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }));

    for (const item of ['Automations', /Import from Salesforce/, /Paste from Slack/, /Run SOW Bot/]) {
      expect(screen.queryByRole('menuitem', { name: item })).toBeNull();
    }
    // Reading the board is still offered, and so is taking a copy away.
    expect(screen.getByRole('menuitem', { name: /Ask the board/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Export board/ })).toBeTruthy();
  });

  it('no Permissions, even for an svt account somebody ticked admin on', () => {
    render(<Harness team="svt" isAdmin />);
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }));

    expect(screen.queryByRole('menuitem', { name: /Permissions/ })).toBeNull();
    // Same reasoning as canDeleteProject: a guest team does not administer
    // the SOW board, whatever role flag is on the account.
    fireEvent.click(within(rowOf('Paired Customer')).getByRole('button', { name: 'Row actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete permanently' })).toBeNull();
  });

  it('no ＋ Column — a team-wide column is not a guest’s to add', () => {
    render(<Harness team="svt" />);
    expect(screen.queryByRole('button', { name: /Column$/ })).toBeNull();
  });
});

describe('the write-side backstop under every editor', () => {
  // The gate sits at applyPatch, the single source of mutation — so paths
  // that have no cell of their own (the project panel, Ctrl+Z, the
  // activity-log revert, anything added later) inherit it by construction
  // rather than by somebody remembering. Panel fields are the one write
  // surface an svt session can still physically reach.
  it('refuses a field the SVT whitelist does not cover, and SAYS SO', () => {
    render(<Harness team="svt" />);
    // The 💬 chip beside the name — found by class, since its accessible name
    // is the glyph plus a count.
    fireEvent.click(rowOf('Paired Customer').querySelector('.board-upd-chip') as HTMLElement);

    const src = screen.getByLabelText('Source link');
    fireEvent.change(src, { target: { value: 'https://slack.com/x' } });
    fireEvent.blur(src);

    expect(toasts.some((t) => /View only — SVT edits the Pre-Design analysis/.test(t))).toBe(true);
  });

  it('an svt member may still POST an update — notes are not gated', () => {
    render(<Harness team="svt" />);
    // The 💬 chip beside the name — found by class, since its accessible name
    // is the glyph plus a count.
    fireEvent.click(rowOf('Paired Customer').querySelector('.board-upd-chip') as HTMLElement);

    const box = screen.getByLabelText('New update');
    fireEvent.change(box, { target: { value: 'Survey photos are in.' } });
    // Scoped to the panel: the board rows carry their own "Post" cells.
    const panel = screen.getByTestId('updates-panel');
    fireEvent.click(within(panel).getByRole('button', { name: /^Post update/ }));

    expect(within(panel).getByText('Survey photos are in.')).toBeTruthy();
  });

  it('Ctrl+Z puts a pick-up back — svtPartner is on the undo whitelist', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Unclaimed Customer', 'svtPartner')).getByRole('button', { name: 'Pick up' }));
    expect(within(cellOf('Unclaimed Customer', 'svtPartner')).getByText(SARA)).toBeTruthy();

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });

    expect(
      within(cellOf('Unclaimed Customer', 'svtPartner')).getByRole('button', { name: 'Pick up' }),
    ).toBeTruthy();
  });

  it('Ctrl+Z does NOT undo flag reasons — labels are not a route back to ids', () => {
    render(<Harness team="svt" />);
    fireEvent.click(within(cellOf('Paired Customer', 'flagReasons')).getByRole('button'));
    fireEvent.click(screen.getByLabelText('Multi-story'));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });

    // Still there, and the shortcut said what happened rather than nothing.
    expect(within(cellOf('Paired Customer', 'flagReasons')).getByText('≥15 kW, Multi-story')).toBeTruthy();
    expect(toasts.some((t) => /Nothing to undo/.test(t))).toBe(true);
  });
});

// ---- 5. every other team is untouched --------------------------------------

describe('no team at all — the no-migration contract', () => {
  it('edits everything, exactly as before teams existed', () => {
    render(<Harness me={OMAR} />);
    expect(within(cellOf('Paired Customer', 'status')).getByRole('button')).toBeTruthy();
    expect(within(cellOf('Paired Customer', 'coordinator')).getByRole('button')).toBeTruthy();
    expect(within(cellOf('Somebody Elses Customer', 'predesignStatus')).getByRole('button')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Paired Customer' })).toBeTruthy(); // renameable
  });

  it('keeps every write surface: add row, checkboxes, menu, row actions', () => {
    render(<Harness me={OMAR} />);
    expect(screen.getByLabelText('Add project')).toBeTruthy();
    // getAll: the Active and Pre-Design tables each have their own header
    // checkbox (two full tables, one shared column layout).
    expect(screen.getAllByLabelText('Select all shown').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Select Paired Customer')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }));
    expect(screen.getByRole('menuitem', { name: 'Automations' })).toBeTruthy();
  });

  it("'sow', 'designer' and 'lead' are all treated as today", () => {
    for (const team of ['sow', 'designer', 'lead'] as Team[]) {
      render(<Harness me={OMAR} team={team} />);
      expect(within(cellOf('Paired Customer', 'status')).getByRole('button')).toBeTruthy();
      expect(screen.getByLabelText('Add project')).toBeTruthy();
      cleanup();
    }
  });
});

// ---- 6. the people filters --------------------------------------------------

describe('the people filters cover both halves of a pair', () => {
  const openFilters = () => {
    const btn = document.querySelector('.board-filter-btn') as HTMLElement;
    if (btn.getAttribute('aria-expanded') !== 'true') fireEvent.click(btn);
  };

  it('"My projects" shows an SVT member their paired rows', () => {
    render(<Harness team="svt" />);
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));

    expect(screen.getByText('Paired Customer')).toBeTruthy();
    // Omar's rows and the free row are not Sara's.
    expect(screen.queryByText('Active Customer')).toBeNull();
    expect(screen.queryByText('Unclaimed Customer')).toBeNull();
  });

  it('"My projects" still means "I coordinate it" for a SOW coordinator', () => {
    render(<Harness me={OMAR} />);
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));

    expect(screen.getByText('Active Customer')).toBeTruthy();
    expect(screen.getByText('Paired Customer')).toBeTruthy(); // Omar coordinates it
  });

  it('ONE Person control, not two — and it matches the SVT partner', () => {
    render(<Harness me={OMAR} />);
    openFilters();
    // Extended, not twinned: there is no second "SVT partner" filter.
    expect(screen.getByRole('button', { name: /^Person/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Coordinator/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Person/ }));
    fireEvent.click(screen.getByLabelText(SARA));

    // Sara coordinates nothing — she is only ever a partner. Before the
    // filter was widened this selection returned an empty board.
    expect(screen.getByText('Paired Customer')).toBeTruthy();
    expect(screen.queryByText('Active Customer')).toBeNull();
  });

  it('picking EITHER name shows the pair — which is what a "pair view" would be', () => {
    render(<Harness me={OMAR} />);
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: /^Person/ }));
    fireEvent.click(screen.getByLabelText(OMAR));

    expect(screen.getByText('Paired Customer')).toBeTruthy();
    expect(screen.getByText('Active Customer')).toBeTruthy();
  });

  it('the chip says Person, and clears just itself', () => {
    render(<Harness me={OMAR} />);
    openFilters();
    fireEvent.click(screen.getByRole('button', { name: /^Person/ }));
    fireEvent.click(screen.getByLabelText(SARA));

    expect(screen.getByText(`Person: ${SARA}`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Remove filter Person: ${SARA}` }));
    expect(screen.getByText('Active Customer')).toBeTruthy();
  });
});
