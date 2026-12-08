// @vitest-environment jsdom
// The reason prompt (Aboud 2026-12-09): a status that requires a reason asks
// for a REQUIRED reason and an OPTIONAL "waiting on", and writes the status,
// the reason note, waitingOn and waitingSince in ONE board write — which one
// undo then takes back whole. Desktop cell, bulk bar, and the modal itself;
// the phone sheet is covered in mobile/MobileApp.test.tsx.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyBoard, newProject } from '../lib/board';
import type { BoardLabel, BoardState } from './types';
import BoardTab from './BoardTab';
import RequireNoteModal from './RequireNoteModal';

vi.mock('../lib/api', () => ({
  runSowBot: () => Promise.resolve({ requestId: 'r1', accepted: [], skipped: [] }),
}));

// floating-ui's autoUpdate needs ResizeObserver, which jsdom lacks.
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const toasts: { text: string; action?: { label: string; fn: () => void } }[] = [];
const writes: BoardState[] = [];
const last = () => writes[writes.length - 1];

const AUTHORS = ['Aboud Yousef', 'Omar Rajab', 'Mohammad Refai'];
const MEMBERS: never[] = [];
const RECORDS: never[] = [];

function Harness({ initial }: { initial: BoardState }) {
  const [board, setBoard] = useState<BoardState>(initial);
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
      authors={AUTHORS}
      members={MEMBERS}
      toast={(text, action) => toasts.push({ text, action })}
      records={RECORDS}
      onOpenCompose={() => {}}
    />
  );
}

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

/** `rows: 1` for the cell tests (no guessing which row is on top), 2 for bulk. */
const withBoard = (labels: BoardLabel[], rows: 1 | 2 = 1): BoardState => {
  const b = emptyBoard();
  b.labels = [...b.labels, ...labels];
  b.projects = [
    { ...newProject('Martha Thompson', 'Aboud Yousef', b.labels, '2026-10-01T00:00:00.000Z'), id: 'pm' },
    { ...newProject('Karan Staggers', 'Aboud Yousef', b.labels, '2026-10-01T00:00:01.000Z'), id: 'pk' },
  ].slice(0, rows);
  return b;
};

const pickStatus = (name: string, from = 'New project') => {
  fireEvent.click(screen.getAllByRole('button', { name: from })[0]);
  fireEvent.click(screen.getByRole('option', { name }));
};
const typeReason = (value: string) => fireEvent.change(screen.getByLabelText('Reason'), { target: { value } });
const confirmButton = () => screen.getByRole('button', { name: /Set status and post/ }) as HTMLButtonElement;
const ctrlZ = () => fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
const row = (id: string) => last().projects.find((p) => p.id === id)!;

beforeEach(() => {
  localStorage.clear();
  toasts.length = 0;
  writes.length = 0;
  vi.stubGlobal('ResizeObserver', RO);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RequireNoteModal — the prompt itself', () => {
  const gate = { title: 'Why?', prompt: 'Say why. Project', placeholder: 'e.g. …', confirmLabel: 'Set status and post' };

  it('the reason is required: empty, punctuation-only and too-short answers keep the button disabled', () => {
    const onConfirm = vi.fn();
    render(<RequireNoteModal gate={gate} projectName="Martha" waiting={{ people: AUTHORS }} onConfirm={onConfirm} onCancel={() => {}} />);
    expect(confirmButton().disabled).toBe(true);
    for (const weak of ['   ', '.....', '?!?! -- ...', 'ok', 'n/a.', 'a b c d']) {
      typeReason(weak);
      expect(confirmButton().disabled, weak).toBe(true);
    }
    // A weak answer says what is missing instead of silently refusing.
    expect(screen.getByText(/needs at least 5 letters or numbers/)).toBeTruthy();
    // Ctrl+Enter cannot slip past the disabled button either.
    fireEvent.keyDown(screen.getByLabelText('Reason'), { key: 'Enter', ctrlKey: true });
    expect(onConfirm).not.toHaveBeenCalled();

    typeReason('  AHJ wants a revised plan set  ');
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith('AHJ wants a revised plan set', '');
  });

  it('"waiting on" is optional, offers the roster, and takes free text', () => {
    const onConfirm = vi.fn();
    render(<RequireNoteModal gate={gate} projectName="Martha" waiting={{ people: AUTHORS }} onConfirm={onConfirm} onCancel={() => {}} />);
    const box = screen.getByLabelText('Waiting on') as HTMLInputElement;
    const offered = [...document.querySelectorAll(`datalist#${CSS.escape(box.getAttribute('list')!)} option`)].map((o) =>
      o.getAttribute('value'),
    );
    expect(offered).toEqual(AUTHORS);
    typeReason('customer has not sent the utility letter');
    fireEvent.change(box, { target: { value: '  the customer ' } });
    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith('customer has not sent the utility letter', 'the customer');
  });

  it('a gate that is not a status gate does not ask "waiting on"', () => {
    const onConfirm = vi.fn();
    render(<RequireNoteModal gate={gate} projectName="Martha" onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.queryByLabelText('Waiting on')).toBeNull();
    typeReason('trench and a long external run');
    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith('trench and a long external run', undefined);
  });

  it('Cancel and Escape both abandon the prompt', () => {
    const onCancel = vi.fn();
    render(<RequireNoteModal gate={gate} projectName="Martha" waiting={{ people: [] }} onConfirm={() => {}} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(screen.getByLabelText('Reason'), { key: 'Escape' });
    fireEvent.keyDown(screen.getByLabelText('Waiting on'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(3);
  });
});

describe('desktop status cell', () => {
  it('which statuses prompt: every "Pending…" name and "Check with design team" by default, a tick or un-tick wins', () => {
    render(
      <Harness
        initial={withBoard([
          status('s-pp', 'Pending Permit'),
          status('s-cd', 'check with design team'),
          status('s-off', 'Pending Review', { requiresNote: false }),
          status('s-on', 'OVERTIME', { requiresNote: true }),
        ])}
      />,
    );
    for (const name of ['Pending Permit', 'check with design team', 'OVERTIME']) {
      pickStatus(name);
      expect(screen.getByLabelText('Reason'), name).toBeTruthy();
      expect(screen.getByLabelText('Waiting on'), name).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    }
    expect(writes).toHaveLength(0);
    // Un-ticked: no prompt, the status just lands.
    pickStatus('Pending Review');
    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(row('pm').statusId).toBe('s-off');
  });

  it('Cancel leaves the status exactly as it was — nothing is written', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')])} />);
    pickStatus('Pending Permit');
    typeReason('waiting on the city to issue it');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(writes).toHaveLength(0);
    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Pending Permit' })).toHaveLength(0);
  });

  it('confirming writes status + reason note + waitingOn + waitingSince in ONE write', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')])} />);
    pickStatus('Pending Permit');
    expect(confirmButton().disabled).toBe(true);
    typeReason('waiting on the city to issue it');
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: 'Omar Rajab' } });
    fireEvent.click(confirmButton());

    expect(writes).toHaveLength(1);
    const p = row('pm');
    expect(p.statusId).toBe('s-pp');
    expect(p.waitingOn).toBe('Omar Rajab');
    expect(p.waitingSince).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(last().updates).toMatchObject([
      { projectId: 'pm', text: 'waiting on the city to issue it', by: 'Aboud Yousef', kind: 'status' },
    ]);
    // One field entry (status + who it waits on; the timestamp rides along) and the post.
    const mine = last().activity.filter((a) => a.projectId === 'pm');
    expect(mine.map((a) => a.action).sort()).toEqual(['update', 'update-post']);
    expect(mine.find((a) => a.action === 'update')!.changes).toEqual({
      statusId: { old: 'New project', new: 'Pending Permit' },
      waitingOn: { old: '—', new: 'Omar Rajab' },
    });
  });

  it('leaving "waiting on" blank still stamps waitingSince, with no waitingOn', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')])} />);
    pickStatus('Pending Permit');
    typeReason('waiting on the city to issue it');
    fireEvent.click(confirmButton());
    expect(row('pm').waitingOn).toBeUndefined();
    expect(row('pm').waitingSince).toBeTruthy();
  });

  it('Ctrl+Z takes all of it back together: status, wait fields, and the reason note', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')])} />);
    pickStatus('Pending Permit');
    typeReason('waiting on the city to issue it');
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: 'the city' } });
    fireEvent.click(confirmButton());
    const noteId = last().updates![0].id;

    ctrlZ();

    expect(writes).toHaveLength(2);
    const p = row('pm');
    expect(p.statusId).not.toBe('s-pp');
    expect(p.waitingOn).toBeUndefined();
    expect(p.waitingSince).toBeUndefined();
    expect(last().updates!.find((u) => u.id === noteId)!.deleted).toMatchObject({ by: 'Aboud Yousef' });
    expect(toasts.at(-1)?.text).toBe('Ctrl+Z: Status back to “New project” — Martha Thompson');
    expect(last().activity.some((a) => a.action === 'update-delete' && a.projectId === 'pm')).toBe(true);
  });

  it('moving on to a status that needs no reason clears the wait in the same write', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')])} />);
    pickStatus('Pending Permit');
    typeReason('waiting on the city to issue it');
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: 'the city' } });
    fireEvent.click(confirmButton());

    pickStatus('Working on it', 'Pending Permit');

    expect(writes).toHaveLength(2);
    const p = row('pm');
    expect(p.waitingOn).toBeUndefined();
    expect(p.waitingSince).toBeUndefined();
    // The reason note stays — the wait is over, the record of it is not.
    expect(last().updates!.filter((u) => !u.deleted)).toHaveLength(1);
  });
});

describe('bulk Set status', () => {
  const selectBoth = () => {
    fireEvent.click(screen.getByLabelText('Select Martha Thompson'));
    fireEvent.click(screen.getByLabelText('Select Karan Staggers'));
    fireEvent.click(screen.getByRole('button', { name: /Set status/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Pending Permit' }));
  };

  it('ONE prompt applies the same reason and "waiting on" to every selected row, in one write', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')], 2)} />);
    selectBoth();

    expect(screen.getAllByLabelText('Reason')).toHaveLength(1);
    const go = screen.getByRole('button', { name: /Set 2 and post/ }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    typeReason('...');
    expect(go.disabled).toBe(true);
    typeReason('both waiting on the same AHJ');
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: 'the AHJ' } });
    fireEvent.click(go);

    expect(writes).toHaveLength(1);
    for (const id of ['pm', 'pk']) {
      expect(row(id)).toMatchObject({ statusId: 's-pp', waitingOn: 'the AHJ' });
      expect(row(id).waitingSince).toBeTruthy();
    }
    expect(row('pm').waitingSince).toBe(row('pk').waitingSince);
    expect(last().updates!.map((u) => [u.projectId, u.text, u.kind]).sort()).toEqual([
      ['pk', 'both waiting on the same AHJ', 'status'],
      ['pm', 'both waiting on the same AHJ', 'status'],
    ]);
  });

  it('cancelling the bulk prompt moves nothing', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')], 2)} />);
    selectBoth();
    typeReason('both waiting on the same AHJ');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(writes).toHaveLength(0);
  });

  it('the toast Undo puts every row back whole: status, wait fields, and the notes withdrawn', () => {
    render(<Harness initial={withBoard([status('s-pp', 'Pending Permit')], 2)} />);
    selectBoth();
    typeReason('both waiting on the same AHJ');
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: 'the AHJ' } });
    fireEvent.click(screen.getByRole('button', { name: /Set 2 and post/ }));

    act(() => toasts.at(-1)!.action!.fn());

    expect(writes).toHaveLength(2);
    for (const id of ['pm', 'pk']) {
      expect(row(id).statusId).not.toBe('s-pp');
      expect(row(id).waitingOn).toBeUndefined();
      expect(row(id).waitingSince).toBeUndefined();
    }
    expect(last().updates!.every((u) => !!u.deleted)).toBe(true);
  });
});
