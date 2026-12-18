// @vitest-environment jsdom
// The mobile duty strip. Deliberately NOT a seventh tab: the tabbar already
// carries five buttons plus the bell, and at 390px a seventh `flex: 1` slot
// leaves ~49px per label where bold 14px "Drafts" needs ~48px. So the glance
// lives above the board and the fortnight opens in a sheet.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_HOUR, type RotationConfig } from '../lib/rotation';
import MobileRotationStrip from './MobileRotationStrip';

const FIVE = ['Anas Yaghmour', 'Aboud Yousef', 'Yarob Alnabelsi', 'Omar Rajab', 'Hisham Refai'];

const CONFIG: RotationConfig = {
  order: FIVE,
  startDate: '2026-12-07',
  hour: DEFAULT_HOUR,
  updatedAt: '2026-12-09T08:00:00.000Z',
  updatedBy: 'Aboud Yousef',
};

afterEach(cleanup);

describe('MobileRotationStrip', () => {
  it('shows today\'s person and the hour on one line', () => {
    render(<MobileRotationStrip rotation={CONFIG} overrides={[]} today="2026-12-09" />);
    const strip = screen.getByTestId('m-rot-strip');
    expect(strip.textContent).toContain('Yarob Alnabelsi');
    expect(strip.textContent).toContain('10:00–11:00');
  });

  it('renders nothing at all when no rotation is set up', () => {
    const { container } = render(
      <MobileRotationStrip rotation={undefined} overrides={[]} today="2026-12-09" />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('says nobody is on at the weekend rather than going blank', () => {
    render(<MobileRotationStrip rotation={CONFIG} overrides={[]} today="2026-12-12" />);
    expect(screen.getByTestId('m-rot-strip').textContent).toMatch(/nobody/i);
  });

  it('opens a fortnight in a sheet when tapped, and closes again', () => {
    render(<MobileRotationStrip rotation={CONFIG} overrides={[]} today="2026-12-09" />);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('m-rot-strip'));

    const sheet = screen.getByRole('dialog');
    expect(sheet.textContent).toContain('Anas Yaghmour'); // Mon of this week
    expect(screen.getAllByTestId('m-rot-day')).toHaveLength(10); // two weeks of weekdays
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // "Open Rotation" on the duty toast (2026-12-18): App bumps a counter.
  it('opens the sheet when the open signal increases, again after a close', () => {
    const { rerender } = render(
      <MobileRotationStrip rotation={CONFIG} overrides={[]} today="2026-12-09" openSignal={0} />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<MobileRotationStrip rotation={CONFIG} overrides={[]} today="2026-12-09" openSignal={1} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<MobileRotationStrip rotation={CONFIG} overrides={[]} today="2026-12-09" openSignal={2} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('marks the overridden day in the sheet', () => {
    render(
      <MobileRotationStrip
        rotation={CONFIG}
        overrides={[
          {
            id: '2026-12-10',
            person: 'Khaled Mattar',
            note: 'Omar out sick',
            updatedAt: '2026-12-09T09:00:00.000Z',
            updatedBy: 'Aboud Yousef',
          },
        ]}
        today="2026-12-09"
      />,
    );
    fireEvent.click(screen.getByTestId('m-rot-strip'));
    const rows = screen.getAllByTestId('m-rot-day');
    const thursday = rows.find((r) => r.textContent?.includes('Khaled Mattar'));
    expect(thursday).toBeTruthy();
    expect(thursday?.textContent).toContain('Omar out sick');
  });
});
