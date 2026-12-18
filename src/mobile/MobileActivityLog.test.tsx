// @vitest-environment jsdom
// Phone activity log body (parity item 1.5, 2026-12-18).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardActivity, BoardProject } from '../board/types';
import MobileActivityLog from './MobileActivityLog';

const project = { id: 'p1', name: 'Aaron Dorger' } as BoardProject;
const act = (i: number, o: Partial<BoardActivity> = {}): BoardActivity => ({
  id: `a${i}`,
  projectId: 'p1',
  actor: 'Omar Rajab',
  action: 'update-post',
  at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
  ...o,
});

afterEach(cleanup);

describe('MobileActivityLog', () => {
  it('lists this project only, newest first, with wording', () => {
    const activity = [
      act(1, { action: 'update', changes: { status: { old: 'Draft', new: 'Ready' } } }),
      act(3, { action: 'update', actor: 'Glenda', changes: { coordinator: { old: 'Omar', new: 'Martha' } } }),
      act(2, { projectId: 'other', actor: 'Stranger' }),
    ];
    const { container } = render(<MobileActivityLog project={project} board={{ activity }} />);
    expect(screen.queryByText('Stranger')).toBeNull();
    const rows = [...container.querySelectorAll('.m-act-row')];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Glenda');
    expect(rows[0].textContent).toMatch(/Martha/);
    expect(rows[0].textContent).toMatch(/Omar.*→.*Martha/);
    expect(rows[1].textContent).toMatch(/Draft.*→.*Ready/);
  });

  it('shows plain action wording', () => {
    render(<MobileActivityLog project={project} board={{ activity: [act(1)] }} />);
    expect(screen.getByText('posted an update')).toBeTruthy();
  });

  it('caps at 50 and Show older reveals the rest', () => {
    const activity = Array.from({ length: 70 }, (_, i) => act(i));
    const { container } = render(<MobileActivityLog project={project} board={{ activity }} />);
    expect(container.querySelectorAll('.m-act-row')).toHaveLength(50);
    fireEvent.click(screen.getByText(/Show older/));
    expect(container.querySelectorAll('.m-act-row')).toHaveLength(70);
    expect(screen.queryByText(/Show older/)).toBeNull();
  });

  it('empty state', () => {
    render(<MobileActivityLog project={project} board={{ activity: [] }} />);
    expect(screen.getByText('No recorded activity yet.')).toBeTruthy();
  });

  it('skeleton while loading', () => {
    const { container } = render(<MobileActivityLog loading project={project} board={{ activity: [act(1)] }} />);
    expect(screen.getByRole('status').textContent).toBe('Loading activity…');
    expect(container.querySelector('.skel-bone')).toBeTruthy();
    expect(screen.queryByText('posted an update')).toBeNull();
  });
});
