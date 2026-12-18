// @vitest-environment jsdom
// The phone board runs the team's automation rules through the same
// lib/boardEdit path as the desktop (Phase 0 item 0.10, 2026-12-18), and lists
// the Installation Review section (item 0.3). Rendered on its own rather than
// inside MobileApp: these pin the board's glue, not the shell's.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutomationRule, BoardLabel, BoardState } from '../board/types';
import { ACTOR, newRule } from '../lib/automations';
import { emptyBoard, newProject } from '../lib/board';
import MobileBoard from './MobileBoard';

const ME = 'Omar Rajab';
const T0 = '2026-12-01T10:00:00.000Z';

const toasts: string[] = [];
let lastBoard: BoardState | undefined;

function Harness({ board: initial, isAdmin = true }: { board: BoardState; isAdmin?: boolean }) {
  const [board, setBoard] = useState(initial);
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
      isAdmin={isAdmin}
      authors={[ME, 'Aboud Yousef']}
      toast={(t) => toasts.push(t)}
      onOpenDraft={() => {}}
    />
  );
}

const status = (id: string, name: string): BoardLabel => ({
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
});

const rule = (over: Partial<AutomationRule>): AutomationRule => ({
  ...newRule('Aboud Yousef', T0),
  id: over.id ?? 'r1',
  ...over,
});

function boardWith(rules: AutomationRule[], extraLabels: BoardLabel[] = []): BoardState {
  const base = emptyBoard();
  const labels = [...base.labels, status('s-installed', 'Installed'), status('s-review', 'Installation Review'), ...extraLabels];
  const p = { ...newProject('Patrick Lingwall', 'Aboud Yousef', labels, T0), id: 'p1' };
  return { ...base, labels, projects: [p], automations: rules };
}

const pickStatus = (name: string) => {
  const row = screen.getByText('Patrick Lingwall').closest('tr')!;
  fireEvent.click(within(row).getAllByRole('cell')[2]);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name }));
};

describe('MobileBoard — the team’s automations run on a phone too', () => {
  beforeEach(() => {
    toasts.length = 0;
    lastBoard = undefined;
    localStorage.clear();
  });
  afterEach(cleanup);

  it('a status change applies the rule follow-up and posts the rule update, in one write', () => {
    render(
      <Harness
        board={boardWith([
          rule({ id: 'phase', trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'set-phase', phaseId: 'phase-schedule' } }),
          rule({ id: 'post', trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'post-update', text: 'Book the inspection' } }),
        ])}
      />,
    );
    pickStatus('Installed');

    const p = lastBoard!.projects[0];
    expect(p).toMatchObject({ statusId: 's-installed', phaseId: 'phase-schedule' });
    expect(lastBoard!.updates).toMatchObject([{ projectId: 'p1', text: 'Book the inspection', by: ME }]);
    expect(lastBoard!.activity.map((a) => a.action)).toEqual(['update', 'update-post']);
  });

  it('a "require an update first" rule opens the gate; nothing is written until it is confirmed', () => {
    render(
      <Harness
        board={boardWith([
          rule({ id: 'gate', trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'require-note' } }),
          rule({ id: 'me', trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'set-reviewer', person: ACTOR } }),
        ])}
      />,
    );
    pickStatus('Installed');

    expect(lastBoard).toBeUndefined();
    const sheet = screen.getByRole('dialog', { name: 'This change needs an update' });
    // Says which rule, in the rule list's own words.
    expect(within(sheet).getByText(/When a project moves to “Installed” → ask for an update first/)).toBeTruthy();
    // A rule gate is not a "needs a note" status: no "waiting on" — as desktop.
    expect(within(sheet).queryByLabelText('Waiting on')).toBeNull();

    fireEvent.change(within(sheet).getByLabelText('Reason'), { target: { value: 'installed and photographed today' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save and post' }));

    const p = lastBoard!.projects[0];
    expect(p).toMatchObject({ statusId: 's-installed', reviewer: ME });
    expect(p.waitingSince).toBeUndefined();
    expect(lastBoard!.updates).toMatchObject([{ text: 'installed and photographed today', kind: 'status' }]);
    expect(lastBoard!.activity.map((a) => a.action)).toEqual(['update', 'update-post']);
  });

  it('dismissing the rule gate abandons the change', () => {
    render(
      <Harness
        board={boardWith([rule({ trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'require-note' } })])}
      />,
    );
    pickStatus('Installed');
    fireEvent.click(document.querySelector('.m-scrim')!);
    expect(lastBoard).toBeUndefined();
  });

  it('the column guard runs BEFORE the gate — no reason is asked for a change that would be refused', () => {
    const b = boardWith([rule({ trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'require-note' } })]);
    b.columnPerms = [{ id: 'status', columnKey: 'status', editors: ['someone-else'], updatedAt: T0, updatedBy: 'x' }];
    render(<Harness board={b} isAdmin={false} />);
    pickStatus('Installed');
    expect(screen.queryByRole('dialog', { name: 'This change needs an update' })).toBeNull();
    expect(lastBoard).toBeUndefined();
    expect(toasts.some((t) => /View only — the Status column/.test(t))).toBe(true);
  });

  it('adding a project fires "when a project is added" rules', () => {
    const b = boardWith([
      rule({ id: 'mine', trigger: { kind: 'project-created' }, action: { kind: 'set-coordinator', person: ACTOR } }),
      rule({ id: 'hi', trigger: { kind: 'project-created' }, action: { kind: 'post-update', text: 'Welcome aboard' } }),
    ]);
    render(<Harness board={b} />);
    const input = screen.getByPlaceholderText('Add project');
    fireEvent.change(input, { target: { value: 'New Customer' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const added = lastBoard!.projects.find((p) => p.name === 'New Customer')!;
    expect(added.coordinator).toBe(ME);
    expect(lastBoard!.updates).toMatchObject([{ projectId: added.id, text: 'Welcome aboard' }]);
    expect(lastBoard!.activity.map((a) => a.action)).toEqual(['create', 'update-post']);
  });
});

describe('MobileBoard — Installation Review section', () => {
  afterEach(cleanup);

  it('lists a review project under its own heading, not in Active', () => {
    const b = boardWith([]);
    b.projects = [
      { ...b.projects[0], statusId: 's-review', coordinator: 'Aboud Yousef' },
      { ...newProject('Active Customer', ME, b.labels, T0), id: 'a1' },
    ];
    render(<Harness board={b} />);

    // Not a table row.
    const table = document.querySelector('.m-board-table') as HTMLElement;
    expect(within(table).queryByText('Patrick Lingwall')).toBeNull();
    expect(within(table).getByText('Active Customer')).toBeTruthy();
    expect(screen.getByText('1 active')).toBeTruthy();

    // Open by default, as on the desktop, with a count.
    const toggle = screen.getByRole('button', { name: /Installation Review/ });
    expect(toggle.textContent).toMatch(/Installation Review\s*1/);
    const card = toggle.closest('.m-card') as HTMLElement;
    expect(within(card).getByText('Patrick Lingwall')).toBeTruthy();

    // Desktop order: Pre-Design, Installation Review, Out of SOW scope, Completed.
    const headings = [...document.querySelectorAll('.m-done-toggle')].map((el) => el.textContent?.replace(/[▸\d]/g, '').trim());
    expect(headings).toEqual(['Pre-Design', 'Installation Review', 'Out of SOW scope', 'Completed projects']);

    fireEvent.click(toggle);
    expect(within(card).queryByText('Patrick Lingwall')).toBeNull();
  });
});
