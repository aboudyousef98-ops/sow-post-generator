// @vitest-environment jsdom
// Phase 2.4 (2026-12-18): the pre-design analysis is editable on the phone —
// SVT partner (with the one-tap "Pick up"), Pre-Design status, Flag reasons —
// under the web's rules, in the web's order: archived → column permission →
// team rule (lib/teamPerms; the partner checked BY VALUE in the write funnel).
// Mirrors src/board/BoardTab.svt.test.tsx for the phone.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardProject, BoardState } from '../board/types';
import type { Team } from '../types';
import { emptyBoard, newProject } from '../lib/board';
import MobileBoard from './MobileBoard';

const OMAR = 'Omar Rajab';
const SARA = 'Sara Al Najjar';
const LAYLA = 'Layla Haddad';
const T0 = '2026-12-01T10:00:00.000Z';

let toasts: string[] = [];
let lastBoard: BoardState | undefined;
let writes = 0;
/** A teammate's write arriving (poll merge) while the phone is open. */
let teammate: (f: (b: BoardState) => BoardState) => void = () => {};

function Harness({
  board: initial,
  isAdmin = false,
  username = 'omar',
  me = OMAR,
  team,
}: {
  board: BoardState;
  isAdmin?: boolean;
  username?: string;
  me?: string;
  team?: Team;
}) {
  const [board, setBoard] = useState(initial);
  teammate = (f) => setBoard((b) => f(b));
  return (
    <MobileBoard
      board={board}
      setBoard={(b) => {
        writes += 1;
        lastBoard = b;
        setBoard(b);
      }}
      records={[]}
      me={me}
      meUsername={username}
      isAdmin={isAdmin}
      team={team}
      authors={[OMAR, 'Aboud Yousef', SARA, LAYLA]}
      toast={(t) => toasts.push(t)}
      onOpenDraft={() => {}}
    />
  );
}
const asSara = { team: 'svt' as Team, username: 'snajjar', me: SARA };

function pd(id: string, name: string, over: Partial<BoardProject> = {}): BoardProject {
  const base = emptyBoard();
  return {
    ...newProject(name, OMAR, base.labels, T0),
    id,
    coordinator: OMAR,
    statusId: 'status-predesign',
    preDesignStatusId: 'predesign-working',
    svtPartner: '',
    ...over,
  };
}

/** A free row, Sara's row, Layla's row, and an active row Sara is (stale-)paired on. */
function svtBoard(): BoardState {
  return {
    ...emptyBoard(),
    projects: [
      pd('free', 'Free Customer', { position: 4 }),
      pd('mine', 'Sara Customer', { svtPartner: SARA, position: 3 }),
      pd('other', 'Layla Customer', { svtPartner: LAYLA, position: 2 }),
      pd('act', 'Active Customer', { statusId: 'status-working', svtPartner: SARA, position: 1 }),
    ],
  };
}

const predesignCard = () => document.querySelector('.m-predesign') as HTMLElement;
function openPredesign() {
  if (!predesignCard().querySelector('.m-done-list')) fireEvent.click(within(predesignCard()).getAllByRole('button')[0]);
}
/** Open a Pre-Design row's detail sheet from its card. */
function openDetail(name: string) {
  openPredesign();
  fireEvent.click(within(predesignCard()).getByRole('button', { name }));
  return screen.getByRole('dialog', { name: 'Project details' });
}
/** An active-table row's detail sheet, via its row menu. */
function openActiveDetail(name: string) {
  const row = screen.getByText(name).closest('tr')!;
  fireEvent.click(within(row).getAllByRole('cell')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Project details' }));
  return screen.getByRole('dialog', { name: 'Project details' });
}
const detail = () => screen.getByRole('dialog', { name: 'Project details' });
const rowFor = (label: string) =>
  [...detail().querySelectorAll('.m-detail-row')].find(
    (r) => r.querySelector('.m-detail-label')?.textContent === label,
  ) as HTMLElement | undefined;
const live = (id: string) => lastBoard!.projects.find((p) => p.id === id)!;

describe('MobileBoard — Pre-Design editing (Phase 2.4)', () => {
  beforeEach(() => {
    toasts = [];
    lastBoard = undefined;
    writes = 0;
    localStorage.clear();
  });
  afterEach(cleanup);

  // ---- a SOW member ---------------------------------------------------------

  describe('a SOW member (no team)', () => {
    it('sees the three Pre-Design rows on a Pre-Design row only', () => {
      render(<Harness board={svtBoard()} />);
      openDetail('Free Customer');
      for (const l of ['SVT partner', 'Pre-Design status', 'Flag reasons']) expect(rowFor(l)).toBeTruthy();
      fireEvent.click(document.querySelector('.m-scrim')!);

      openActiveDetail('Active Customer');
      for (const l of ['SVT partner', 'Pre-Design status', 'Flag reasons']) expect(rowFor(l)).toBeUndefined();
    });

    it('pairs anyone from the full roster, with an "svtPartner" activity entry', () => {
      render(<Harness board={svtBoard()} />);
      openDetail('Free Customer');
      fireEvent.click(rowFor('SVT partner')!);
      const sheet = screen.getByRole('dialog', { name: 'SVT partner' });
      for (const n of [OMAR, 'Aboud Yousef', SARA, LAYLA]) expect(within(sheet).getByRole('button', { name: new RegExp(n) })).toBeTruthy();
      fireEvent.click(within(sheet).getByRole('button', { name: new RegExp(LAYLA) }));

      expect(live('free').svtPartner).toBe(LAYLA);
      expect(lastBoard!.activity[0]).toMatchObject({ action: 'update', projectId: 'free', actor: OMAR });
      expect(Object.keys(lastBoard!.activity[0].changes!)).toEqual(['svtPartner']);
      expect(rowFor('SVT partner')!.textContent).toContain(LAYLA);
    });

    it('sets the Pre-Design status; tapping the current one clears it (the web’s LabelCell)', () => {
      render(<Harness board={svtBoard()} />);
      openDetail('Free Customer');
      fireEvent.click(rowFor('Pre-Design status')!);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Pre-Design status' })).getByRole('option', { name: 'Done' }));
      expect(live('free').preDesignStatusId).toBe('predesign-done');
      expect(lastBoard!.activity[0].changes).toMatchObject({ preDesignStatusId: { new: 'Done' } });

      fireEvent.click(rowFor('Pre-Design status')!);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Pre-Design status' })).getByRole('option', { name: 'Done' }));
      expect(live('free').preDesignStatusId).toBeNull();
    });

    it('ticks flag reasons one write at a time, appended; Clear empties them', () => {
      render(<Harness board={svtBoard()} />);
      openDetail('Free Customer');
      fireEvent.click(rowFor('Flag reasons')!);
      const sheet = () => screen.getByRole('dialog', { name: 'Flag reasons' });
      fireEvent.click(within(sheet()).getByLabelText('Multi-story'));
      fireEvent.click(within(sheet()).getByLabelText('≥15 kW'));
      expect(live('free').flagReasons).toEqual(['multi_story', 'kw15']);
      expect(writes).toBe(2);
      expect(lastBoard!.activity[0].changes).toMatchObject({ flagReasons: { new: expect.stringContaining('Multi-story') } });

      fireEvent.click(within(sheet()).getByLabelText('Multi-story'));
      expect(live('free').flagReasons).toEqual(['kw15']);
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Clear' }));
      expect(live('free').flagReasons).toEqual([]);
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Done' }));
      expect(rowFor('Flag reasons')!.textContent).toContain('—');
    });

    it('a member restricted on one column is refused THAT column, with the web’s words', () => {
      for (const [col, label] of [
        ['predesignStatus', 'Pre-Design status'],
        ['flagReasons', 'Flag reasons'],
        ['svtPartner', 'SVT partner'],
      ] as const) {
        toasts = [];
        writes = 0;
        const b = svtBoard();
        b.columnPerms = [{ id: col, columnKey: col, editors: ['someone-else'], updatedAt: T0, updatedBy: 'x' }];
        render(<Harness board={b} />);
        openDetail('Free Customer');
        expect(within(rowFor(label)!).getByText('View only')).toBeTruthy();
        fireEvent.click(rowFor(label)!);
        expect(toasts[0]).toMatch(/^View only — the .+ column is restricted to specific editors\. Ask an admin\.$/);
        expect(screen.queryByRole('dialog', { name: label })).toBeNull();
        expect(writes).toBe(0);
        // The other two stay editable.
        const others = ['Pre-Design status', 'Flag reasons', 'SVT partner'].filter((l) => l !== label);
        for (const o of others) expect(within(rowFor(o)!).queryByText('View only')).toBeNull();
        cleanup();
      }
    });

    it('an archived Pre-Design row is read-only — "Archived — restore it to edit."', () => {
      const b = svtBoard();
      b.projects[0] = { ...b.projects[0], archivedAt: T0 };
      render(<Harness board={b} />);
      fireEvent.click(screen.getByRole('button', { name: /^▸\s*Archived/ }));
      const card = document.querySelector('.m-archived') as HTMLElement;
      fireEvent.click(within(card).getByRole('button', { name: 'Free Customer' }));
      for (const l of ['SVT partner', 'Pre-Design status', 'Flag reasons']) {
        expect(within(rowFor(l)!).getByText('View only')).toBeTruthy();
        fireEvent.click(rowFor(l)!);
      }
      expect(toasts).toEqual(Array(3).fill('Archived — restore it to edit.'));
      expect(writes).toBe(0);
    });

    it('no Pick up for a non-SVT member — they get the picker', () => {
      render(<Harness board={svtBoard()} />);
      openPredesign();
      expect(within(predesignCard()).queryByRole('button', { name: /Pick up/ })).toBeNull();
    });
  });

  // ---- SVT, paired ----------------------------------------------------------

  describe('an SVT member on their OWN Pre-Design row', () => {
    it('sets the Pre-Design status and the flag reasons', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openDetail('Sara Customer');
      fireEvent.click(rowFor('Pre-Design status')!);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Pre-Design status' })).getByRole('option', { name: 'Pending Updates' }));
      expect(live('mine').preDesignStatusId).toBe('predesign-pending-updates');
      expect(lastBoard!.activity[0]).toMatchObject({ actor: SARA, action: 'update' });

      fireEvent.click(rowFor('Flag reasons')!);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Flag reasons' })).getByLabelText('SVT request'));
      expect(live('mine').flagReasons).toEqual(['svt_request']);
      expect(toasts).toEqual([]);
    });

    it('the partner picker is narrowed to their own name + Unassigned; Unassigned drops the claim', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openDetail('Sara Customer');
      fireEvent.click(rowFor('SVT partner')!);
      const sheet = screen.getByRole('dialog', { name: 'SVT partner' });
      // Back, her own name, Unassigned — and nobody else (no "Assign to me":
      // it already is her, as the web's PersonCell).
      expect(within(sheet).getAllByRole('button')).toHaveLength(3);
      expect(within(sheet).getByRole('button', { name: new RegExp(SARA) })).toBeTruthy();
      for (const n of [OMAR, LAYLA, 'Aboud Yousef', 'Assign to me']) {
        expect(within(sheet).queryByRole('button', { name: new RegExp(n) })).toBeNull();
      }
      fireEvent.click(within(sheet).getByRole('button', { name: 'Unassigned' }));
      expect(live('mine').svtPartner).toBe('');
      expect(lastBoard!.activity[0].changes).toMatchObject({ svtPartner: {} });
    });

    it('cannot reassign the row even from a stale picker — the write funnel checks the LIVE row by value', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openDetail('Sara Customer');
      fireEvent.click(rowFor('SVT partner')!);
      // A SOW coordinator hands the row to Layla while Sara's picker is open.
      act(() => teammate((b) => ({ ...b, projects: b.projects.map((p) => (p.id === 'mine' ? { ...p, svtPartner: LAYLA } : p)) })));
      const sheet = screen.getByRole('dialog', { name: 'SVT partner' });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Unassigned' }));
      expect(writes).toBe(0);
      expect(toasts).toEqual(['You can pick up a free Pre-Design project, or drop your own — not reassign someone else’s.']);
    });

    it('cannot change status, coordinator, reviewer, designed date, rating or team columns', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openDetail('Sara Customer');
      for (const l of ['Status', 'SOW coordinator', 'Reviewer', 'Designed date', 'Rating', 'Requested by']) {
        expect(within(rowFor(l)!).getByText('View only')).toBeTruthy();
        fireEvent.click(rowFor(l)!);
      }
      expect(writes).toBe(0);
      expect(toasts).toHaveLength(6);
      expect(toasts.every((t) => t === 'View only — SVT edits the Pre-Design analysis on projects you are paired on.')).toBe(true);
    });

    it('still no archive / delete / add for SVT', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      expect(screen.queryByPlaceholderText('Add project')).toBeNull();
      const row = screen.getByText('Active Customer').closest('tr')!;
      fireEvent.click(within(row).getAllByRole('cell')[0]);
      expect(screen.queryByText('Archive')).toBeNull();
      expect(screen.queryByText('Delete permanently')).toBeNull();
    });
  });

  // ---- SVT, unpaired --------------------------------------------------------

  describe('an SVT member on a row that is not theirs', () => {
    it('a FREE row offers one-tap Pick up on the card, which pairs them (logged)', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openPredesign();
      const pick = within(predesignCard()).getAllByRole('button', { name: /^Pick up/ });
      expect(pick).toHaveLength(1); // only the free row
      fireEvent.click(pick[0]);
      expect(live('free').svtPartner).toBe(SARA);
      expect(lastBoard!.activity[0]).toMatchObject({ action: 'update', actor: SARA, projectId: 'free' });
      expect(Object.keys(lastBoard!.activity[0].changes!)).toEqual(['svtPartner']);
      expect(within(predesignCard()).queryByRole('button', { name: /^Pick up/ })).toBeNull();
    });

    it('Pick up from the detail sheet, which then unlocks the sub-status', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openDetail('Free Customer');
      expect(within(rowFor('Pre-Design status')!).getByText('View only')).toBeTruthy();
      fireEvent.click(within(rowFor('SVT partner')!).getByRole('button', { name: 'Pick up' }));
      expect(live('free').svtPartner).toBe(SARA);
      expect(within(rowFor('Pre-Design status')!).queryByText('View only')).toBeNull();
      fireEvent.click(rowFor('Pre-Design status')!);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Pre-Design status' })).getByRole('option', { name: 'Done' }));
      expect(live('free').preDesignStatusId).toBe('predesign-done');
    });

    it('a row held by someone else is view-only: no Pick up, no picker, every field refused', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openDetail('Layla Customer');
      expect(within(rowFor('SVT partner')!).queryByRole('button', { name: 'Pick up' })).toBeNull();
      fireEvent.click(rowFor('SVT partner')!);
      expect(screen.queryByRole('dialog', { name: 'SVT partner' })).toBeNull();
      expect(toasts.pop()).toBe('You can pick up a free Pre-Design project, or drop your own — not reassign someone else’s.');
      for (const l of ['Pre-Design status', 'Flag reasons']) {
        fireEvent.click(rowFor(l)!);
        expect(toasts.pop()).toBe('View only — SVT edits the Pre-Design analysis on projects you are paired on.');
      }
      expect(writes).toBe(0);
    });

    it('on a row outside Pre-Design nothing is editable and no Pre-Design rows are offered', () => {
      render(<Harness board={svtBoard()} {...asSara} />);
      openActiveDetail('Active Customer');
      for (const l of ['SVT partner', 'Pre-Design status', 'Flag reasons']) expect(rowFor(l)).toBeUndefined();
      for (const l of ['Status', 'SOW coordinator', 'Rating']) {
        expect(within(rowFor(l)!).getByText('View only')).toBeTruthy();
      }
      expect(screen.queryByRole('button', { name: /^Pick up/ })).toBeNull();
    });
  });

  // ---- access ends by itself ------------------------------------------------

  it('when their row leaves Pre-Design, the SVT member’s access ends by itself', () => {
    render(<Harness board={svtBoard()} {...asSara} />);
    openDetail('Sara Customer');
    fireEvent.click(rowFor('Flag reasons')!);
    expect(screen.getByRole('dialog', { name: 'Flag reasons' })).toBeTruthy();

    // The SOW coordinator moves it on to Working on it.
    act(() => teammate((b) => ({ ...b, projects: b.projects.map((p) => (p.id === 'mine' ? { ...p, statusId: 'status-working' } : p)) })));

    // The open editor is gone; the sheet no longer offers the analysis …
    expect(screen.queryByRole('dialog', { name: 'Flag reasons' })).toBeNull();
    for (const l of ['SVT partner', 'Pre-Design status', 'Flag reasons']) expect(rowFor(l)).toBeUndefined();
    // … and nothing else on it is theirs either.
    fireEvent.click(rowFor('Status')!);
    expect(toasts.pop()).toBe('View only — SVT edits the Pre-Design analysis on projects you are paired on.');
    expect(writes).toBe(0);
    fireEvent.click(document.querySelector('.m-scrim')!);
    openPredesign();
    expect(within(predesignCard()).queryByRole('button', { name: 'Sara Customer' })).toBeNull();
  });

  it('an archived row of their own is read-only for SVT too, with no Pick up', () => {
    const b = svtBoard();
    b.projects[1] = { ...b.projects[1], archivedAt: T0 };
    b.projects[0] = { ...b.projects[0], archivedAt: T0 };
    render(<Harness board={b} {...asSara} />);
    fireEvent.click(screen.getByRole('button', { name: /^▸\s*Archived/ }));
    const card = document.querySelector('.m-archived') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Free Customer' }));
    expect(within(rowFor('SVT partner')!).queryByRole('button', { name: 'Pick up' })).toBeNull();
    fireEvent.click(rowFor('SVT partner')!);
    expect(toasts.pop()).toBe('Archived — restore it to edit.');
    fireEvent.click(document.querySelector('.m-scrim')!);
    fireEvent.click(within(card).getByRole('button', { name: 'Sara Customer' }));
    fireEvent.click(rowFor('Pre-Design status')!);
    expect(toasts.pop()).toBe('Archived — restore it to edit.');
    expect(writes).toBe(0);
  });
});

describe('Phase 2 review fixes — M1 / M2 / M4', () => {
  beforeEach(() => {
    toasts = [];
    lastBoard = undefined;
    writes = 0;
    localStorage.clear();
  });
  afterEach(cleanup);

  it('M4: the SVT partner picker never lists their own name twice (no "Assign to me" for SVT)', () => {
    render(<Harness board={svtBoard()} {...asSara} />);
    openDetail('Sara Customer');
    fireEvent.click(rowFor('SVT partner')!);
    // A teammate drops her claim while the picker is open: the row is free, so
    // the old code added "Assign to me" on top of her own name.
    act(() =>
      teammate((b) => ({ ...b, projects: b.projects.map((p) => (p.id === 'mine' ? { ...p, svtPartner: '' } : p)) })),
    );
    const sheet = screen.getByRole('dialog', { name: 'SVT partner' });
    expect(within(sheet).queryByRole('button', { name: 'Assign to me' })).toBeNull();
    expect(within(sheet).getAllByRole('button', { name: new RegExp(SARA) })).toHaveLength(1);
  });

  it('M4: a non-SVT member still gets "Assign to me" when the row is not theirs', () => {
    render(<Harness board={svtBoard()} />);
    openDetail('Free Customer');
    fireEvent.click(rowFor('SVT partner')!);
    expect(within(screen.getByRole('dialog', { name: 'SVT partner' })).getByRole('button', { name: 'Assign to me' })).toBeTruthy();
  });

  it('M2: no "Pick up" on the Pre-Design card when the SVT partner column is hidden for this person', () => {
    const b = svtBoard();
    b.columnPerms = [{ id: 'svtPartner', columnKey: 'svtPartner', hiddenFor: ['snajjar'], updatedAt: T0, updatedBy: 'Aboud Yousef' }];
    render(<Harness board={b} {...asSara} />);
    openPredesign();
    expect(within(predesignCard()).queryByRole('button', { name: /^Pick up/ })).toBeNull();
    // …nor the partner's name next to the coordinator.
    expect(predesignCard().textContent).not.toContain(`+ ${SARA}`);
    // Hidden for someone else only → Pick up is back.
    cleanup();
    const c = svtBoard();
    c.columnPerms = [{ id: 'svtPartner', columnKey: 'svtPartner', hiddenFor: ['someoneelse'], updatedAt: T0, updatedBy: 'Aboud Yousef' }];
    render(<Harness board={c} {...asSara} />);
    openPredesign();
    expect(within(predesignCard()).getAllByRole('button', { name: /^Pick up/ }).length).toBeGreaterThan(0);
  });
});
