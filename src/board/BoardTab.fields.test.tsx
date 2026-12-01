// @vitest-environment jsdom
// Team-defined board columns, end-to-end at the board level (Aboud 2026-12-01):
// add from the ＋ Column panel, edit a cell, remove (admin-only, tombstone),
// and the Columns-menu integration.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardField } from '../lib/boardFields';
import BoardTab from './BoardTab';
import type { BoardLabel, BoardProject, BoardState } from './types';

const label = (id: string, name: string): BoardLabel => ({
  id,
  columnKey: 'status',
  name,
  color: '#1f8f7a',
  sortOrder: 0,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: '2026-10-01T00:00:00Z',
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

const field = (over: Partial<BoardField> = {}): BoardField => ({
  id: 'f_roof1234',
  label: 'Roof material',
  type: 'text',
  createdBy: 'Aboud Yousef',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const base = (over: Partial<BoardState> = {}): BoardState => ({
  labels: [label('s1', 'Working on it')],
  projects: [project('a', 'Alpha Customer', { [('f_roof1234' as `f_${string}`)]: 'Tile' })],
  activity: [],
  updates: [],
  ...over,
});

/** Stateful wrapper so a setBoard round-trips into a re-render, like the app. */
function Harness({ initial, isAdmin = true, meUsername = 'aboudyousef' }: { initial: BoardState; isAdmin?: boolean; meUsername?: string }) {
  const [board, setBoard] = useState(initial);
  return (
    <BoardTab
      board={board}
      setBoard={setBoard}
      me="Aboud Yousef"
      meUsername={meUsername}
      members={[]}
      isAdmin={isAdmin}
      authors={['Aboud Yousef', 'Omar Rajab']}
      toast={vi.fn()}
      records={[]}
      onOpenCompose={vi.fn()}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(cleanup);

describe('the ＋ Column trigger', () => {
  it('is there for a signed-in member, admin or not', () => {
    render(<Harness initial={base()} isAdmin={false} />);
    expect(screen.getByRole('button', { name: '＋ Column' })).toBeTruthy();
  });

  it('is hidden for a signed-out viewer', () => {
    render(<Harness initial={base()} meUsername="" />);
    expect(screen.queryByRole('button', { name: '＋ Column' })).toBeNull();
  });
});

describe('adding a column', () => {
  it('Text type: name it, add it, and the header + cell appear', () => {
    render(<Harness initial={base({ projects: [project('a', 'Alpha Customer')] })} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ Column' }));
    fireEvent.click(screen.getByRole('option', { name: /Text/ }));
    fireEvent.change(screen.getByLabelText(/Column name/), { target: { value: 'Roof material' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }));
    // The new header is live immediately — no reload, no second click.
    expect(screen.getByText('Roof material')).toBeTruthy();
  });

  it('a Status column cannot be added without a single label, and the footer says why', () => {
    render(<Harness initial={base()} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ Column' }));
    // Scoped to the panel: the board itself also has a "Status" control.
    const panel = screen.getByRole('dialog', { name: 'Add a column' });
    fireEvent.click(within(panel).getByRole('option', { name: /Status/ }));
    fireEvent.change(screen.getByLabelText(/Column name/), { target: { value: 'Stage' } });
    const add = screen.getByRole('button', { name: 'Add column' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(screen.getByText(/at least one label/)).toBeTruthy();
    // Give it one label and the gate opens.
    fireEvent.change(screen.getByLabelText('Label 1'), { target: { value: 'Early' } });
    expect((screen.getByRole('button', { name: 'Add column' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('refuses a duplicate name', () => {
    render(<Harness initial={base({ fields: [field()] })} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ Column' }));
    fireEvent.click(screen.getByRole('option', { name: /Text/ }));
    fireEvent.change(screen.getByLabelText(/Column name/), { target: { value: ' roof MATERIAL ' } });
    expect(screen.getByText(/already a column/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add column' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the cell', () => {
  it('shows the stored value and commits an edit on Enter', () => {
    render(<Harness initial={base({ fields: [field()] })} />);
    const row = screen.getByText('Alpha Customer').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Tile' }));
    const input = within(row).getByLabelText('Roof material') as HTMLInputElement;
    expect(input.value).toBe('Tile');
    fireEvent.change(input, { target: { value: 'Shingle' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(within(row).getByRole('button', { name: 'Shingle' })).toBeTruthy();
  });

  it('a select cell offers the options and shows the picked label as a tag', () => {
    const sel = field({
      id: 'f_stage567',
      label: 'Stage',
      type: 'select',
      options: [
        { id: 'o1', label: 'Early', tone: 'amber' },
        { id: 'o2', label: 'Late', tone: 'green' },
      ],
    });
    render(<Harness initial={base({ fields: [sel], projects: [project('a', 'Alpha Customer')] })} />);
    const row = screen.getByText('Alpha Customer').closest('tr')!;
    // Several cells render '—' when empty (the date cell does too). Team
    // columns are appended after every built-in, so the LAST one is ours.
    const empties = within(row).getAllByRole('button', { name: '—' });
    fireEvent.click(empties[empties.length - 1]);
    fireEvent.click(screen.getByRole('option', { name: 'Early' }));
    expect(within(row).getByText('Early')).toBeTruthy();
  });
});

describe('removing a column', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: /Columns/ }));

  it('is admin-only: a member sees the toggle but no ✕', () => {
    render(<Harness initial={base({ fields: [field()] })} isAdmin={false} />);
    open();
    const menu = document.querySelector('.board-menu') as HTMLElement;
    expect(within(menu).getByText('Roof material')).toBeTruthy();
    expect(within(menu).queryByRole('button', { name: /Remove the Roof material column/ })).toBeNull();
  });

  it('an admin removes it and the header disappears — tombstone, not delete', () => {
    render(<Harness initial={base({ fields: [field()] })} />);
    expect(screen.getAllByText('Roof material').length).toBeGreaterThan(0);
    open();
    fireEvent.click(screen.getByRole('button', { name: /Remove the Roof material column/ }));
    // The header is gone from every table…
    expect(document.querySelector('th [title]')?.textContent).not.toBe('Roof material');
    expect(screen.queryAllByText('Roof material')).toHaveLength(0);
  });
});
