// @vitest-environment jsdom
// The Detail Library tab is admin-only: offered to an admin under Admin,
// never to a member; and it opens.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import * as api from './lib/detailApi';
import type { Session } from './types';
import { E_BOS } from './components/detailTestKit';

vi.mock('./lib/detailApi', async () => (await import('./components/detailTestKit')).detailApiMock());

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const MEMBER: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };

describe('Detail Library tab gating', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(api.listDetails).mockReset();
    vi.mocked(api.listDetails).mockResolvedValue([E_BOS]);
    vi.mocked(api.getDetailConfig).mockResolvedValue({ ai: 'live', dailyCap: 30, usedToday: 0 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/users')
          ? new Response(JSON.stringify({ users: [] }), { status: 200 })
          : new Response(JSON.stringify({ ok: true, hasKey: false }), { status: 200 }),
      ),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('an admin sees Admin › Detail Library and it renders the library', async () => {
    render(<App session={ADMIN} />);
    fireEvent.click(screen.getByRole('button', { name: 'Admin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Detail Library' }));
    expect(await screen.findByText('BOS wall with gutter box')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Detail Library' }).className).toContain('active');
  });

  it('a member never sees the tab, and nothing of it renders or is fetched', () => {
    render(<App session={MEMBER} />);
    expect(screen.queryByRole('button', { name: 'Detail Library' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Admin' })).toBeNull();
    expect(document.querySelector('.dlib')).toBeNull();
    expect(api.listDetails).not.toHaveBeenCalled();
  });
});
