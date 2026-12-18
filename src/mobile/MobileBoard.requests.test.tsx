// @vitest-environment jsdom
// Phase 2.2 (2026-12-18): open Slack requests are resolved ON the phone — the
// web's RequestsGateModal as a bottom sheet (the hard gate at "Ready to
// submit" / "Done"), the soft "Working on it" popup, and the amber chip's
// list from the row menu / detail sheet. Rendered through MobileBoard so the
// writes are seen going through the board's guard + commit path.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardLabel, BoardState, ProjectRequest } from '../board/types';
import type { Team } from '../types';
import { emptyBoard, newProject } from '../lib/board';
import MobileBoard from './MobileBoard';

const ME = 'Omar Rajab';
const T0 = '2026-12-01T10:00:00.000Z';

let toasts: string[] = [];
let lastBoard: BoardState | undefined;
let writes = 0;

function Harness({
  board: initial,
  isAdmin = true,
  username = 'omar',
  me = ME,
  team,
  loading,
}: {
  board: BoardState;
  isAdmin?: boolean;
  username?: string;
  me?: string;
  team?: Team;
  loading?: boolean;
}) {
  const [board, setBoard] = useState(initial);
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
      authors={[ME, 'Aboud Yousef']}
      toast={(t) => toasts.push(t)}
      onOpenDraft={() => {}}
      loading={loading}
    />
  );
}

const status = (id: string, name: string, over: Partial<BoardLabel> = {}): BoardLabel => ({
  id,
  columnKey: 'status',
  name,
  color: '#FDAB3D',
  sortOrder: 100,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: T0,
  ...over,
});

const req = (id: string, text: string, over: Partial<ProjectRequest> = {}): ProjectRequest => ({
  id,
  projectId: 'p1',
  text,
  addedBy: 'Aboud Yousef',
  addedAt: T0,
  updatedAt: T0,
  ...over,
});

/** "Ready to submit" carries a needs-a-note flag, so a gate sits BEHIND the requests gate. */
function boardWith(requests: ProjectRequest[], { readyNeedsNote = false } = {}): BoardState {
  const base = emptyBoard();
  const labels = [...base.labels, status('s-ready', 'Ready to submit', readyNeedsNote ? { requiresNote: true } : {})];
  const p = { ...newProject('Patrick Lingwall', ME, labels, T0), id: 'p1', coordinator: ME };
  const q = { ...newProject('Martha Ruiz', ME, labels, T0), id: 'p2', coordinator: ME };
  return { ...base, labels, projects: [p, q], requests };
}

const TWO = [req('q1', 'order the Cu SER wire for the BOS'), req('q2', 'call the utility about the meter')];

const pickStatus = (name: string, project = 'Patrick Lingwall') => {
  const row = screen.getByText(project).closest('tr')!;
  fireEvent.click(within(row).getAllByRole('cell')[2]);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name }));
};
const gateSheet = () => screen.getByRole('dialog', { name: 'Open Slack requests' });
const confirmBtn = () => within(gateSheet()).getByRole('button', { name: /^Resolve (it|all) and set/ });

describe('MobileBoard — the Slack-requests hard gate (Phase 2.2)', () => {
  beforeEach(() => {
    toasts = [];
    lastBoard = undefined;
    writes = 0;
    localStorage.clear();
  });
  afterEach(cleanup);

  it('moving to "Ready to submit" with open requests opens the sheet — nothing is written yet', () => {
    render(<Harness board={boardWith(TWO)} />);
    pickStatus('Ready to submit');

    const sheet = gateSheet();
    expect(within(sheet).getByText('2 open Slack requests on Patrick Lingwall')).toBeTruthy();
    expect(within(sheet).getByText('order the Cu SER wire for the BOS')).toBeTruthy();
    expect(within(sheet).getByText('call the utility about the meter')).toBeTruthy();
    expect(within(sheet).getAllByLabelText('Resolved — this is done')).toHaveLength(2);
    // The web's words for the button and the explanation.
    expect(within(sheet).getByRole('button', { name: 'Resolve all and set “Ready to submit”' })).toBeTruthy();
    expect(within(sheet).getByText(/Confirm each one is actually DONE/)).toBeTruthy();
    expect(writes).toBe(0);
  });

  it('moving to "Done" is gated too (a done label)', () => {
    render(<Harness board={boardWith([TWO[0]])} />);
    pickStatus('Done');
    expect(within(gateSheet()).getByRole('button', { name: 'Resolve it and set “Done”' })).toBeTruthy();
    expect(writes).toBe(0);
  });

  it('the confirm button stays disabled until EVERY request is ticked', () => {
    render(<Harness board={boardWith(TWO)} />);
    pickStatus('Ready to submit');
    const ticks = within(gateSheet()).getAllByLabelText('Resolved — this is done');

    expect((confirmBtn() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ticks[0]);
    expect((confirmBtn() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ticks[1]);
    expect((confirmBtn() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ticks[0]); // untick again
    expect((confirmBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('confirm writes resolvedBy/resolvedAt on every request, then lands the status', () => {
    render(<Harness board={boardWith(TWO)} />);
    pickStatus('Ready to submit');
    for (const t of within(gateSheet()).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
    fireEvent.click(confirmBtn());

    const reqs = lastBoard!.requests!;
    expect(reqs).toHaveLength(2);
    for (const r of reqs) {
      expect(r.resolvedBy).toBe(ME);
      expect(r.resolvedAt).toBeTruthy();
      expect(r.updatedAt).toBe(r.resolvedAt);
    }
    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).toBe('s-ready');
    // Two writes: the resolutions (no activity entry — the web's putRequests
    // writes none), then the status change with its own 'update' entry.
    expect(writes).toBe(2);
    expect(lastBoard!.activity.map((a) => a.action)).toEqual(['update']);
    expect(toasts).toContain('Patrick Lingwall → Ready to submit.');
    expect(screen.queryByRole('dialog', { name: 'Open Slack requests' })).toBeNull();
  });

  it('a "needs a note" status behind it still asks for its note — the status waits for it', () => {
    render(<Harness board={boardWith(TWO, { readyNeedsNote: true })} />);
    pickStatus('Ready to submit');
    for (const t of within(gateSheet()).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
    fireEvent.click(confirmBtn());

    // Resolutions are written; the status is HELD behind the note gate.
    expect(lastBoard!.requests!.every((r) => r.resolvedBy === ME)).toBe(true);
    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).not.toBe('s-ready');
    expect(toasts.some((t) => /→ Ready to submit/.test(t))).toBe(false);
    const note = screen.getByRole('dialog', { name: 'What is the update for “Ready to submit”?' });
    fireEvent.change(within(note).getByLabelText('Reason'), { target: { value: 'wire ordered, utility called' } });
    fireEvent.click(within(note).getByRole('button', { name: 'Set status and post' }));

    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).toBe('s-ready');
    expect(lastBoard!.updates).toMatchObject([{ text: 'wire ordered, utility called' }]);
  });

  it('cancel (and dismissing the sheet) writes nothing', () => {
    render(<Harness board={boardWith(TWO)} />);
    pickStatus('Ready to submit');
    for (const t of within(gateSheet()).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
    fireEvent.click(within(gateSheet()).getByRole('button', { name: 'Cancel' }));
    expect(writes).toBe(0);
    expect(screen.queryByRole('dialog', { name: 'Open Slack requests' })).toBeNull();

    pickStatus('Ready to submit');
    fireEvent.click(document.querySelector('.m-scrim')!);
    expect(writes).toBe(0);
  });

  it('re-opening after a cancel starts with nothing ticked', () => {
    render(<Harness board={boardWith(TWO)} />);
    pickStatus('Ready to submit');
    for (const t of within(gateSheet()).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
    fireEvent.click(within(gateSheet()).getByRole('button', { name: 'Cancel' }));
    pickStatus('Ready to submit');
    expect((confirmBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('resolved, deleted and other rows’ requests do not gate', () => {
    render(
      <Harness
        board={boardWith([
          req('a', 'already done', { resolvedAt: T0, resolvedBy: 'Aboud Yousef' }),
          req('b', 'deleted one', { deleted: { at: T0, by: 'x' } }),
          req('c', 'for the other row', { projectId: 'p2' }),
        ])}
      />,
    );
    pickStatus('Ready to submit');
    expect(screen.queryByRole('dialog', { name: 'Open Slack requests' })).toBeNull();
    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).toBe('s-ready');
  });

  it('a member without the Status column permission never sees the requests — refused first', () => {
    const b = boardWith(TWO);
    b.columnPerms = [{ id: 'status', columnKey: 'status', editors: ['someone-else'], updatedAt: T0, updatedBy: 'x' }];
    render(<Harness board={b} isAdmin={false} />);
    pickStatus('Ready to submit');
    expect(screen.queryByRole('dialog', { name: 'Open Slack requests' })).toBeNull();
    expect(toasts.some((t) => /the Status column is restricted/.test(t))).toBe(true);
    expect(writes).toBe(0);
  });

  it('an SVT session never sees the requests — the status change is refused first', () => {
    render(<Harness board={boardWith(TWO)} isAdmin={false} team="svt" username="sara" me="Sara Al Najjar" />);
    pickStatus('Ready to submit');
    expect(screen.queryByRole('dialog', { name: 'Open Slack requests' })).toBeNull();
    expect(toasts.some((t) => /SVT edits the Pre-Design analysis on projects you are paired on/.test(t))).toBe(true);
    expect(writes).toBe(0);
  });

  it('the old "resolve them on the desktop board" refusal is gone', () => {
    render(<Harness board={boardWith(TWO)} />);
    pickStatus('Ready to submit');
    expect(toasts.some((t) => /desktop board first/.test(t))).toBe(false);
  });
});

describe('MobileBoard — the Slack requests list (soft trigger, amber chip) (Phase 2.2)', () => {
  beforeEach(() => {
    toasts = [];
    lastBoard = undefined;
    writes = 0;
    localStorage.clear();
  });
  afterEach(cleanup);

  const listSheet = () => screen.getByRole('dialog', { name: 'Slack requests' });

  it('moving to "Working on it" with open requests lands the change AND shows them once', () => {
    const b = boardWith(TWO);
    b.projects[0] = { ...b.projects[0], statusId: 'status-new' };
    render(<Harness board={b} />);
    pickStatus('Working on it');

    expect(lastBoard!.projects[0].statusId).toBe('status-working');
    const sheet = listSheet();
    expect(within(sheet).getByText('order the Cu SER wire for the BOS')).toBeTruthy();
    expect(within(sheet).getAllByRole('button', { name: 'Mark resolved' })).toHaveLength(2);
  });

  it('moving to "Working on it" with NO open requests shows nothing extra', () => {
    render(<Harness board={boardWith([])} />);
    pickStatus('Working on it');
    expect(lastBoard!.projects[0].statusId).toBe('status-working');
    expect(screen.queryByRole('dialog', { name: 'Slack requests' })).toBeNull();
  });

  it('the name cell carries the amber count, and the row menu says how many are open', () => {
    render(<Harness board={boardWith(TWO)} />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    expect(within(row).getByText('● 2')).toBeTruthy();
    // The other row has none — no dot.
    expect(within(screen.getByText('Martha Ruiz').closest('tr')!).queryByText(/●/)).toBeNull();

    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Slack requests (2 open)' }));
    expect(within(listSheet()).getByText('call the utility about the meter')).toBeTruthy();
  });

  it('Mark resolved writes that ONE request (resolvedBy me), no activity, and moves it to resolved', () => {
    render(<Harness board={boardWith(TWO)} />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Slack requests (2 open)' }));
    fireEvent.click(within(listSheet()).getAllByRole('button', { name: 'Mark resolved' })[0]);

    const r1 = lastBoard!.requests!.find((r) => r.id === 'q1')!;
    const r2 = lastBoard!.requests!.find((r) => r.id === 'q2')!;
    expect(r1).toMatchObject({ resolvedBy: ME });
    expect(r2.resolvedAt).toBeUndefined();
    expect(lastBoard!.activity).toEqual([]);
    expect(within(listSheet()).getByText(`✓ resolved by ${ME}`)).toBeTruthy();
    expect(within(listSheet()).getAllByRole('button', { name: 'Mark resolved' })).toHaveLength(1);
  });

  it('the detail sheet has a Slack requests row with the open count, which opens the list', () => {
    render(<Harness board={boardWith(TWO)} />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Project details' }));
    const detail = screen.getByRole('dialog', { name: 'Project details' });
    const reqRow = within(detail).getByText('Slack requests').closest('button')!;
    expect(within(reqRow).getByText('● 2 open')).toBeTruthy();
    fireEvent.click(reqRow);
    expect(listSheet()).toBeTruthy();
  });

  it('a row with no requests says so', () => {
    render(<Harness board={boardWith([])} />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Slack requests' }));
    expect(within(listSheet()).getByText('No Slack requests on this project.')).toBeTruthy();
  });

  it('an SVT session may resolve from the list — the web panel does not gate resolving either', () => {
    render(<Harness board={boardWith(TWO)} isAdmin={false} team="svt" username="sara" me="Sara Al Najjar" />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Slack requests (2 open)' }));
    fireEvent.click(within(listSheet()).getAllByRole('button', { name: 'Mark resolved' })[0]);
    expect(lastBoard!.requests!.find((r) => r.id === 'q1')!.resolvedBy).toBe('Sara Al Najjar');
  });

  it('there is no Slack capture on the phone (Paste from Slack / Add request stay on the desktop)', () => {
    render(<Harness board={boardWith(TWO)} />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Slack requests (2 open)' }));
    expect(within(listSheet()).queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(/Paste from Slack/)).toBeNull();
  });

  it('while the board is loading, the list shows its skeleton with a status message', () => {
    render(<Harness board={boardWith(TWO)} loading />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Slack requests (2 open)' }));
    const s = listSheet();
    expect(within(s).getByRole('status').textContent).toBe('Loading Slack requests…');
    expect(s.querySelectorAll('.skel-bone').length).toBeGreaterThan(0);
    expect(within(s).queryByText('order the Cu SER wire for the BOS')).toBeNull();
  });
});
