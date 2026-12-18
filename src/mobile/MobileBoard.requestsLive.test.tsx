// @vitest-environment jsdom
// Phase 2 review S2: the requests gate's confirm resolves from the LIVE
// requests, never from the copies captured when the sheet opened. A request a
// teammate deleted, re-attached to another project or already resolved while
// the sheet was open must stay exactly as the teammate left it.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardLabel, BoardState, ProjectRequest } from '../board/types';
import { emptyBoard, newProject } from '../lib/board';
import { deleteRequest, resolveRequest, attachRequest, newRequest } from '../lib/requests';
import MobileBoard from './MobileBoard';

const ME = 'Omar Rajab';
const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-02T10:00:00.000Z';

let lastBoard: BoardState | undefined;
let teammate: (fn: (b: BoardState) => BoardState) => void = () => {};

function Harness({ board: initial }: { board: BoardState }) {
  const [board, setBoard] = useState(initial);
  // "Another device": a poll brings the teammate's change into the board prop.
  teammate = (fn) => setBoard((b) => fn(b));
  return (
    <MobileBoard
      board={board}
      setBoard={(b) => {
        lastBoard = b;
        setBoard(b);
      }}
      records={[]}
      me={ME}
      meUsername="omar"
      isAdmin
      authors={[ME, 'Aboud Yousef']}
      toast={() => {}}
      onOpenDraft={() => {}}
    />
  );
}

const ready: BoardLabel = {
  id: 's-ready',
  columnKey: 'status',
  name: 'Ready to submit',
  color: '#FDAB3D',
  sortOrder: 100,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: T0,
};

const req = (id: string, text: string): ProjectRequest => ({
  id,
  projectId: 'p1',
  text,
  addedBy: 'Aboud Yousef',
  addedAt: T0,
  updatedAt: T0,
});

function boardWith(requests: ProjectRequest[]): BoardState {
  const base = emptyBoard();
  const labels = [...base.labels, ready];
  const p = { ...newProject('Patrick Lingwall', ME, labels, T0), id: 'p1', coordinator: ME };
  const q = { ...newProject('Martha Ruiz', ME, labels, T0), id: 'p2', coordinator: ME };
  return { ...base, labels, projects: [p, q], requests };
}

const TWO = [req('q1', 'order the Cu SER wire for the BOS'), req('q2', 'call the utility about the meter')];

const gateSheet = () => screen.getByRole('dialog', { name: 'Open Slack requests' });

function openGateAndTickAll() {
  const row = screen.getByText('Patrick Lingwall').closest('tr')!;
  fireEvent.click(within(row).getAllByRole('cell')[2]);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name: 'Ready to submit' }));
  for (const t of within(gateSheet()).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
}

const confirm = () =>
  fireEvent.click(within(gateSheet()).getByRole('button', { name: /^Resolve (it|all) and set/ }));

const mapReq = (b: BoardState, id: string, fn: (r: ProjectRequest) => ProjectRequest): BoardState => ({
  ...b,
  requests: (b.requests ?? []).map((r) => (r.id === id ? fn(r) : r)),
});

describe('MobileBoard — the requests gate resolves from the live requests (review S2)', () => {
  beforeEach(() => {
    lastBoard = undefined;
    localStorage.clear();
  });
  afterEach(cleanup);

  it('a request a teammate DELETED while the sheet was open stays deleted', () => {
    render(<Harness board={boardWith(TWO)} />);
    openGateAndTickAll();
    act(() => teammate((b) => mapReq(b, 'q1', (r) => deleteRequest(r, 'Aboud Yousef', T1))));
    confirm();

    const q1 = lastBoard!.requests!.find((r) => r.id === 'q1')!;
    expect(q1.deleted).toEqual({ at: T1, by: 'Aboud Yousef' });
    expect(q1.updatedAt).toBe(T1);
    expect(q1.resolvedAt).toBeUndefined();
    expect(lastBoard!.requests!.find((r) => r.id === 'q2')!.resolvedBy).toBe(ME);
    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).toBe('s-ready');
  });

  it('a request a teammate RE-ATTACHED to another project stays there, unresolved', () => {
    render(<Harness board={boardWith(TWO)} />);
    openGateAndTickAll();
    act(() => teammate((b) => mapReq(b, 'q2', (r) => attachRequest(r, 'p2', T1))));
    confirm();

    const q2 = lastBoard!.requests!.find((r) => r.id === 'q2')!;
    expect(q2.projectId).toBe('p2');
    expect(q2.resolvedAt).toBeUndefined();
    expect(q2.updatedAt).toBe(T1);
    expect(lastBoard!.requests!.find((r) => r.id === 'q1')!.resolvedBy).toBe(ME);
  });

  it('a request a teammate already RESOLVED keeps the teammate as resolver', () => {
    render(<Harness board={boardWith(TWO)} />);
    openGateAndTickAll();
    act(() => teammate((b) => mapReq(b, 'q1', (r) => resolveRequest(r, 'Aboud Yousef', T1))));
    confirm();

    const q1 = lastBoard!.requests!.find((r) => r.id === 'q1')!;
    expect(q1).toMatchObject({ resolvedBy: 'Aboud Yousef', resolvedAt: T1, updatedAt: T1 });
    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).toBe('s-ready');
  });

  it('a NEW open request added meanwhile re-opens the gate with it — the status waits', () => {
    render(<Harness board={boardWith(TWO)} />);
    openGateAndTickAll();
    const fresh = { ...newRequest('send the panel photo to design', 'p1', 'Aboud Yousef', T1), id: 'q3' };
    act(() => teammate((b) => ({ ...b, requests: [...(b.requests ?? []), fresh] })));
    confirm();

    // q1 / q2 resolved, the status NOT landed, the gate back with only q3.
    expect(lastBoard!.requests!.filter((r) => r.resolvedBy === ME).map((r) => r.id).sort()).toEqual(['q1', 'q2']);
    expect(lastBoard!.projects.find((p) => p.id === 'p1')!.statusId).not.toBe('s-ready');
    const sheet = gateSheet();
    expect(within(sheet).getByText('1 open Slack request on Patrick Lingwall')).toBeTruthy();
    expect(within(sheet).getByText('send the panel photo to design')).toBeTruthy();
  });
});
