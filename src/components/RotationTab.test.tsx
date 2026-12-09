// @vitest-environment jsdom
// Rotation tab — the SVT_SOW_Collab channel duty roster (_PLAN_rotation.md).
// The rule itself is tested in lib/rotation.test.ts; this file is about what
// the screen shows and who is allowed to change it.
//
// 2026-12-07 is a Monday, 2026-12-09 the Wednesday — `today` is injected so
// none of this depends on the wall clock.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyBoard } from '../lib/board';
import { DEFAULT_HOUR, type RotationConfig, type RotationOverride } from '../lib/rotation';
import type { BoardState } from '../board/types';
import type { Session } from '../types';
import RotationTab from './RotationTab';

const ROSTER = [
  'Aboud Yousef',
  'Omar Rajab',
  'Anas Yaghmour',
  'Yarob Alnabelsi',
  'Hisham Refai',
  'Khaled Mattar',
];

// The five Aboud named, resolved to display names in his order (2026-12-09).
const FIVE = ['Anas Yaghmour', 'Aboud Yousef', 'Yarob Alnabelsi', 'Omar Rajab', 'Hisham Refai'];

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const MEMBER: Session = { username: 'anas', displayName: 'Anas Yaghmour', role: 'member' };

function cfg(over: Partial<RotationConfig> = {}): RotationConfig {
  return {
    order: FIVE,
    startDate: '2026-12-07',
    hour: DEFAULT_HOUR,
    updatedAt: '2026-12-09T08:00:00.000Z',
    updatedBy: 'Aboud Yousef',
    ...over,
  };
}

function boardWith(rotation?: RotationConfig, rotationOverrides?: RotationOverride[]): BoardState {
  return { ...emptyBoard(), rotation, rotationOverrides };
}

function setup(opts: {
  board?: BoardState;
  session?: Session;
  roster?: string[];
  today?: string;
} = {}) {
  const saved: BoardState[] = [];
  render(
    <RotationTab
      board={opts.board ?? boardWith(cfg())}
      setBoard={(b) => saved.push(b)}
      session={opts.session ?? ADMIN}
      roster={opts.roster ?? ROSTER}
      toast={() => {}}
      today={opts.today ?? '2026-12-09'}
    />,
  );
  return saved;
}

afterEach(cleanup);

describe('RotationTab — who is on now', () => {
  it('names today\'s person and the one-hour window', () => {
    setup();
    const banner = screen.getByTestId('rot-now');
    // Wednesday of week 0 is the third name in the order.
    expect(banner.textContent).toContain('Yarob Alnabelsi');
    expect(banner.textContent).toContain('10:00–11:00');
  });

  it('says so in words at the weekend instead of rendering blank', () => {
    setup({ today: '2026-12-12' }); // Saturday
    expect(screen.getByTestId('rot-now').textContent).toMatch(/nobody|weekend/i);
  });

  it('shows who is on next, skipping the weekend', () => {
    setup({ today: '2026-12-11' }); // Friday → next is Monday
    // Monday of week 1 is the LAST name: everyone moved one day later, so the
    // person who had Friday in week 0 wraps round to Monday.
    expect(screen.getByTestId('rot-next').textContent).toContain('Hisham Refai');
  });
});

describe('RotationTab — the table', () => {
  it('lays out six weeks of weekdays and marks today', () => {
    setup();
    const rows = screen.getAllByTestId('rot-week');
    expect(rows).toHaveLength(6);
    expect(within(rows[0]).getAllByRole('cell')).toHaveLength(5);
    const todayCell = screen.getByTestId('rot-cell-2026-12-09');
    expect(todayCell.className).toMatch(/today/);
    expect(todayCell.textContent).toContain('Yarob Alnabelsi');
  });

  it('shows the overridden name and marks the cell, not the generated one', () => {
    const board = boardWith(cfg(), [
      {
        id: '2026-12-10',
        person: 'Khaled Mattar',
        note: 'Omar out sick',
        updatedAt: '2026-12-09T09:00:00.000Z',
        updatedBy: 'Aboud Yousef',
      },
    ]);
    setup({ board });
    const cell = screen.getByTestId('rot-cell-2026-12-10');
    expect(cell.textContent).toContain('Khaled Mattar');
    expect(cell.textContent).not.toContain('Omar Rajab');
    expect(cell.className).toMatch(/overridden/);
  });

  it('spells out a cleared day instead of showing a bare dash', () => {
    // "• —" is cryptic for a holiday. A day somebody deliberately cleared
    // should say so; an ordinary empty day keeps the quiet dash.
    const board = boardWith(cfg(), [
      {
        id: '2026-12-10',
        person: '',
        note: 'Christmas',
        updatedAt: '2026-12-09T09:00:00.000Z',
        updatedBy: 'Aboud Yousef',
      },
    ]);
    setup({ board });
    expect(screen.getByTestId('rot-cell-2026-12-10').textContent).toMatch(/no duty/i);
  });
});

describe('RotationTab — setting it up', () => {
  it('offers an admin the five names Aboud asked for, resolved to accounts', () => {
    const saved = setup({ board: boardWith(undefined) });
    fireEvent.click(screen.getByRole('button', { name: /start the rotation/i }));
    expect(saved).toHaveLength(1);
    expect(saved[0].rotation?.order).toEqual(FIVE);
    expect(saved[0].rotation?.hour).toBe(DEFAULT_HOUR);
    expect(saved[0].rotation?.updatedBy).toBe('Aboud Yousef');
  });

  it('normalises a mid-week start date to its Monday when saving', () => {
    const saved = setup({ board: boardWith(undefined), today: '2026-12-09' });
    fireEvent.click(screen.getByRole('button', { name: /start the rotation/i }));
    expect(saved[0].rotation?.startDate).toBe('2026-12-07');
  });

  it('tells a non-admin it is not set up, without offering the button', () => {
    setup({ board: boardWith(undefined), session: MEMBER });
    expect(screen.getByTestId('rot-empty').textContent).toMatch(/not set up|no rotation/i);
    expect(screen.queryByRole('button', { name: /start the rotation/i })).toBeNull();
  });

  it('skeletons the setup screen until the account roster arrives', () => {
    setup({ board: boardWith(undefined), roster: [] });
    expect(screen.getByRole('status').textContent).toMatch(/loading/i);
    expect(screen.queryByRole('button', { name: /start the rotation/i })).toBeNull();
  });
});

describe('RotationTab — permissions', () => {
  it('gives a non-admin no editing controls at all', () => {
    setup({ session: MEMBER });
    expect(screen.queryByTestId('rot-editor')).toBeNull();
    expect(screen.queryByRole('button', { name: /add an override|save/i })).toBeNull();
    // ...but they still see the schedule, which is the point of the tab.
    expect(screen.getByTestId('rot-now')).toBeTruthy();
    expect(screen.getAllByTestId('rot-week')).toHaveLength(6);
  });

  it('lets an admin reorder the roster, which moves everyone one slot', () => {
    const saved = setup();
    fireEvent.click(screen.getByRole('button', { name: /move Aboud Yousef up/i }));
    expect(saved[0].rotation?.order).toEqual([
      'Aboud Yousef',
      'Anas Yaghmour',
      'Yarob Alnabelsi',
      'Omar Rajab',
      'Hisham Refai',
    ]);
  });

  it('states the live consequence of the roster size', () => {
    setup();
    // Five people is the never-off cycle; the editor says so rather than
    // leaving it to be rediscovered from the table.
    expect(screen.getByTestId('rot-editor').textContent).toMatch(/never off|every week/i);
  });
});

describe('RotationTab — copy for Slack', () => {
  const copied: string[] = [];
  const writeText = vi.fn(async (text: string) => {
    copied.push(text);
  });

  beforeEach(() => {
    copied.length = 0;
    writeText.mockClear();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('copies the schedule in the Mardi .txt format', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /copy/i }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = copied[0];
    expect(text).toContain('2026-12-07: Anas Yaghmour');
    expect(text).toContain('2026-12-09: Yarob Alnabelsi');
    // Blank line between weeks, like the files it replaces.
    expect(text).toContain('2026-12-11: Hisham Refai\n\n2026-12-14: Hisham Refai');
  });
});
