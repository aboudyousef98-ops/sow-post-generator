// @vitest-environment jsdom
// Phase 2 review S2 (web side): the requests gate's confirm resolves from the
// LIVE requests (lib/requests.resolveOpenFromLive), not from the copies the
// modal captured when it opened — a request a teammate deleted or resolved
// meanwhile must stay as the teammate left it. The phone twin is
// mobile/MobileBoard.requestsLive.test.tsx.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyBoard, newProject } from '../lib/board';
import { deleteRequest, resolveRequest } from '../lib/requests';
import type { BoardLabel, BoardState, ProjectRequest } from './types';
import BoardTab from './BoardTab';

vi.mock('../lib/api', () => ({
  runSowBot: () => Promise.resolve({ requestId: 'r1', accepted: [], skipped: [] }),
}));

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const T0 = '2026-11-01T00:00:00.000Z';
const T1 = '2026-11-02T00:00:00.000Z';
const writes: BoardState[] = [];
const last = () => writes[writes.length - 1];
let teammate: (fn: (b: BoardState) => BoardState) => void = () => {};

function Harness({ initial }: { initial: BoardState }) {
  const [board, setBoard] = useState<BoardState>(initial);
  teammate = (fn) => setBoard((b) => fn(b));
  return (
    <BoardTab
      board={board}
      setBoard={(b) => {
        writes.push(b);
        setBoard(b);
      }}
      me="Aboud Yousef"
      meUsername="aboudyousef"
      isAdmin
      authors={['Aboud Yousef', 'Omar Rajab']}
      members={[]}
      toast={() => {}}
      records={[]}
      onOpenCompose={() => {}}
    />
  );
}

const ready: BoardLabel = {
  id: 's-ready',
  columnKey: 'status',
  name: 'Ready to submit',
  color: '#FDAB3D',
  sortOrder: 50,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: T0,
};

const req = (id: string, text: string): ProjectRequest => ({
  id,
  projectId: 'pm',
  text,
  addedBy: 'Omar Rajab',
  addedAt: T0,
  updatedAt: T0,
});

function board(): BoardState {
  const b = emptyBoard();
  b.labels = [...b.labels, ready];
  b.projects = [{ ...newProject('Martha Thompson', 'Aboud Yousef', b.labels, T0), id: 'pm' }];
  b.requests = [req('q1', 'order the Cu SER wire for the BOS'), req('q2', 'call the utility about the meter')];
  return b;
}

const mapReq = (b: BoardState, id: string, fn: (r: ProjectRequest) => ProjectRequest): BoardState => ({
  ...b,
  requests: (b.requests ?? []).map((r) => (r.id === id ? fn(r) : r)),
});

function openGateAndTickAll() {
  fireEvent.click(screen.getAllByRole('button', { name: 'New project' })[0]);
  fireEvent.click(screen.getByRole('option', { name: 'Ready to submit' }));
  const modal = screen.getByRole('dialog', { name: 'Open Slack requests' });
  for (const t of within(modal).getAllByLabelText('Resolved — this is done')) fireEvent.click(t);
}
const confirm = () =>
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Open Slack requests' })).getByRole('button', { name: /^Resolve (it|all) and set/ }),
  );

beforeEach(() => {
  localStorage.clear();
  writes.length = 0;
  vi.stubGlobal('ResizeObserver', RO);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BoardTab — requests gate resolves from the live requests (review S2)', () => {
  it('a request a teammate DELETED while the modal was open stays deleted; the other is resolved, the status lands', () => {
    render(<Harness initial={board()} />);
    openGateAndTickAll();
    act(() => teammate((b) => mapReq(b, 'q1', (r) => deleteRequest(r, 'Omar Rajab', T1))));
    confirm();

    const q1 = last().requests!.find((r) => r.id === 'q1')!;
    expect(q1.deleted).toEqual({ at: T1, by: 'Omar Rajab' });
    expect(q1.resolvedAt).toBeUndefined();
    expect(last().requests!.find((r) => r.id === 'q2')!.resolvedBy).toBe('Aboud Yousef');
    expect(last().projects.find((p) => p.id === 'pm')!.statusId).toBe('s-ready');
  });

  it('a request a teammate already RESOLVED keeps the teammate as resolver', () => {
    render(<Harness initial={board()} />);
    openGateAndTickAll();
    act(() => teammate((b) => mapReq(b, 'q2', (r) => resolveRequest(r, 'Omar Rajab', T1))));
    confirm();
    expect(last().requests!.find((r) => r.id === 'q2')).toMatchObject({ resolvedBy: 'Omar Rajab', resolvedAt: T1, updatedAt: T1 });
  });
});
