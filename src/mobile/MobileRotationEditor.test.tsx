// @vitest-environment jsdom
// Phase 2.6: the admin day editor in the phone rotation sheet.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardState } from '../board/types';
import { emptyBoard } from '../lib/board';
import { DEFAULT_HOUR, liveOverrides, putOverride, type RotationConfig, type RotationOverride } from '../lib/rotation';
import MobileRotationStrip from './MobileRotationStrip';

const FIVE = ['Anas Yaghmour', 'Aboud Yousef', 'Yarob Alnabelsi', 'Omar Rajab', 'Hisham Refai'];
const ROSTER = [...FIVE, 'Lozi Extra'];
const CONFIG: RotationConfig = { order: FIVE, startDate: '2026-12-07', hour: DEFAULT_HOUR, updatedAt: '2026-12-09T08:00:00.000Z', updatedBy: 'Aboud Yousef' };
const TODAY = '2026-12-09'; // Wednesday; sheet shows 2026-12-07 .. 2026-12-18
const OLD: RotationOverride = { id: '2026-12-10', person: 'Hisham Refai', note: 'swap', updatedAt: '2026-12-08T00:00:00.000Z', updatedBy: 'Aboud Yousef' };

afterEach(cleanup);

function setup(admin: boolean, overrides: RotationOverride[] = []) {
  const writes: BoardState[] = [];
  function H() {
    const [board, setBoard] = useState<BoardState>({ ...emptyBoard(), rotation: CONFIG, rotationOverrides: overrides });
    return (
      <MobileRotationStrip
        rotation={board.rotation}
        overrides={liveOverrides(board.rotationOverrides)}
        today={TODAY}
        onSaveOverride={
          admin
            ? (row) => {
                const next = putOverride(board, row, 'Aboud Yousef', '2026-12-18T09:00:00.000Z');
                writes.push(next);
                setBoard(next);
              }
            : undefined
        }
        roster={admin ? ROSTER : undefined}
      />
    );
  }
  render(<H />);
  fireEvent.click(screen.getByTestId('m-rot-strip'));
  return writes;
}

const dayRow = (label: RegExp) => screen.getByRole('button', { name: label });

describe('phone rotation editor', () => {
  it('a member sees the plain read-only sheet: no buttons on days, no hint', () => {
    setup(false);
    const sheet = screen.getByRole('dialog', { name: 'Channel rotation' });
    expect(within(sheet).queryAllByRole('button', { name: /^Edit / })).toHaveLength(0);
    expect(screen.queryByTestId('m-rot-editor')).toBeNull();
    expect(sheet.querySelectorAll('.m-rot-day.editable')).toHaveLength(0);
    expect(sheet.textContent).not.toMatch(/swap|edit/i);
    fireEvent.click(screen.getAllByTestId('m-rot-day')[0]);
    expect(screen.queryByTestId('m-rot-editor')).toBeNull();
  });

  it('admin: tap a day, pick a person + note, Save writes the stamped override and nothing else', () => {
    const writes = setup(true);
    fireEvent.click(dayRow(/Edit Thursday 12\/10\/2026/));
    const ed = screen.getByTestId('m-rot-editor');
    fireEvent.change(within(ed).getByLabelText('Covered by'), { target: { value: 'Lozi Extra' } });
    fireEvent.change(within(ed).getByLabelText('Why (optional)'), { target: { value: '  Omar out  ' } });
    fireEvent.click(within(ed).getByRole('button', { name: 'Save' }));
    expect(writes).toHaveLength(1);
    const b = writes[0];
    expect(b.rotationOverrides).toEqual([
      { id: '2026-12-10', person: 'Lozi Extra', note: 'Omar out', updatedAt: '2026-12-18T09:00:00.000Z', updatedBy: 'Aboud Yousef' },
    ]);
    expect(b.rotation).toEqual(CONFIG);
    expect(b.projects).toEqual(emptyBoard().projects);
    // back to the list, row now shows the swap
    expect(screen.queryByTestId('m-rot-editor')).toBeNull();
    const row = screen.getAllByTestId('m-rot-day').find((li) => li.textContent?.includes('Lozi Extra'))!;
    expect(row.className).toContain('ovr');
  });

  it('offers the roster plus "no duty", and No duty saves person ""', () => {
    const writes = setup(true);
    fireEvent.click(dayRow(/Edit Friday 12\/11\/2026/));
    const sel = screen.getByLabelText('Covered by') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).toEqual(['', ...ROSTER]);
    fireEvent.change(sel, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(writes[0].rotationOverrides![0]).toMatchObject({ id: '2026-12-11', person: '' });
    expect(screen.getAllByTestId('m-rot-day').some((li) => li.textContent?.includes('no duty'))).toBe(true);
  });

  it('Save is disabled until something differs from today\'s answer', () => {
    setup(true);
    fireEvent.click(dayRow(/Edit Monday 12\/07\/2026/));
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why (optional)'), { target: { value: 'x' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('"Clear swap" appears only on an overridden day and writes a tombstone (row kept)', () => {
    const writes = setup(true, [OLD]);
    fireEvent.click(dayRow(/Edit Monday 12\/07\/2026/));
    expect(screen.queryByRole('button', { name: 'Clear swap' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(writes).toHaveLength(0);

    fireEvent.click(dayRow(/Edit Thursday 12\/10\/2026/));
    expect((screen.getByLabelText('Covered by') as HTMLSelectElement).value).toBe('Hisham Refai');
    expect((screen.getByLabelText('Why (optional)') as HTMLInputElement).value).toBe('swap');
    fireEvent.click(screen.getByRole('button', { name: 'Clear swap' }));
    expect(writes).toHaveLength(1);
    const rows = writes[0].rotationOverrides!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: '2026-12-10', person: 'Hisham Refai', note: 'swap', deletedAt: expect.any(String), updatedAt: '2026-12-18T09:00:00.000Z', updatedBy: 'Aboud Yousef' });
    expect(liveOverrides(rows)).toEqual([]);
    expect(screen.getAllByTestId('m-rot-day').every((li) => !li.className.includes('ovr'))).toBe(true);
  });

  it('only weekdays are offered (the sheet has no weekend rows to tap)', () => {
    setup(true);
    const labels = screen.getAllByRole('button', { name: /^Edit / }).map((b) => b.getAttribute('aria-label'));
    expect(labels).toHaveLength(10);
    expect(labels.some((l) => /Saturday|Sunday/.test(l ?? ''))).toBe(false);
  });
});


// ---- MobileApp wiring -------------------------------------------------------
import type { Session, Settings, PostRecord } from '../types';
import { defaultSettings } from '../lib/storage';
import MobileApp from './MobileApp';

describe('MobileApp rotation editor wiring', () => {
  const admin: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
  const member: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };
  let boards: BoardState[] = [];
  function App({ who }: { who: Session }) {
    const [board, setBoard] = useState<BoardState>({ ...emptyBoard(), rotation: { ...CONFIG, startDate: '2026-01-05' } });
    const [records, setRecords] = useState<PostRecord[]>([]);
    const [settings, setSettings] = useState<Settings>(defaultSettings());
    return (
      <MobileApp
        session={who}
        onLogout={() => {}}
        board={board}
        setBoard={(b) => {
          boards.push(b);
          setBoard(b);
        }}
        records={records}
        setRecords={setRecords}
        drafts={[]}
        settings={settings}
        setSettings={(u) => setSettings(typeof u === 'function' ? u(settings) : u)}
        ahjs={[]}
        setAhjs={() => {}}
        extraWork={{ entries: [] }}
        setExtraWork={() => {}}
        roster={ROSTER}
        markPostedById={() => {}}
        duplicateDraft={() => {}}
        deleteRecord={() => {}}
        sync="synced"
        cacheOk
        toast={() => {}}
      />
    );
  }

  it('admin can swap a day from the Board tab sheet; setBoard gets the stamped override', () => {
    boards = [];
    render(<App who={admin} />);
    fireEvent.click(screen.getByTestId('m-rot-strip'));
    fireEvent.click(screen.getAllByRole('button', { name: /^Edit / })[0]);
    fireEvent.change(screen.getByLabelText('Covered by'), { target: { value: 'Lozi Extra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(boards).toHaveLength(1);
    const rows = boards[0].rotationOverrides!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ person: 'Lozi Extra', updatedBy: 'Aboud Yousef' });
    expect(rows[0].updatedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(boards[0].rotation).toEqual({ ...CONFIG, startDate: '2026-01-05' });
  });

  it('a member gets the read-only sheet and can never write', () => {
    boards = [];
    render(<App who={member} />);
    fireEvent.click(screen.getByTestId('m-rot-strip'));
    expect(screen.queryAllByRole('button', { name: /^Edit / })).toHaveLength(0);
    fireEvent.click(screen.getAllByTestId('m-rot-day')[0]);
    expect(boards).toHaveLength(0);
  });
});
