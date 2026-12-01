// @vitest-environment jsdom
// The change log's author column (Aboud 2026-12-01) — the third surface the
// SOW Bot avatar had to reach. No test file existed for this modal before.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ActivityModal from './ActivityModal';
import type { BoardActivity, BoardProject } from './types';

const project = {
  id: 'p1',
  name: 'Aaron Dorger',
  coordinator: '',
  statusId: null,
  phaseId: null,
  designedDate: null,
  rating: null,
  position: 1,
  createdAt: '2026-11-30T08:00:00.000Z',
  createdBy: 'SOW Bot - Aboud',
  updatedAt: '2026-12-01T08:00:00.000Z',
  updatedBy: 'SOW Bot - Aboud',
  schemaVersion: 1,
} as BoardProject;

const act = (id: string, actor: string): BoardActivity => ({
  id,
  projectId: 'p1',
  actor,
  action: 'update',
  changes: { rating: { old: '—', new: '4 stars' } },
  at: '2026-12-01T09:00:00.000Z',
});

afterEach(cleanup);

describe('ActivityModal author avatars', () => {
  it('gives the bot its face and everyone else their initials', () => {
    const { container } = render(
      <ActivityModal
        project={project}
        activity={[act('a1', 'SOW Bot - Aboud'), act('a2', 'Omar Rajab')]}
        onClose={vi.fn()}
      />,
    );
    expect(container.querySelectorAll('.sb-avatar')).toHaveLength(1);
    const avatar = container.querySelector('.sb-avatar') as HTMLElement;
    expect(avatar.getAttribute('title')).toBe('SOW Bot · SOW helper');

    const bubbles = [...container.querySelectorAll('.act-avatar')].map((e) => e.textContent);
    expect(bubbles).toEqual(['OR']);
    // Both authors are still named in the row text.
    expect(screen.getByText('SOW Bot - Aboud')).toBeTruthy();
    expect(screen.getByText('Omar Rajab')).toBeTruthy();
  });

  it('an unknown actor keeps the ordinary bubble, not the bot face', () => {
    const { container } = render(
      <ActivityModal project={project} activity={[act('a3', '')]} onClose={vi.fn()} />,
    );
    expect(container.querySelector('.sb-avatar')).toBeNull();
    expect(container.querySelector('.act-avatar')).toBeTruthy();
  });
});
