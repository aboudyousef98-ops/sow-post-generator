// @vitest-environment jsdom
// Phase 9: tab/sub-tab navigation, session identity, and the admin-only area.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const MEMBER: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };

describe('Phase 9 navigation and sessions', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/users')) {
          return new Response(JSON.stringify({ users: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, hasKey: false }), { status: 200 });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // The AHJ tab became "Requirements" with a sub-tab per kind on 2026-10-08
  // (AHJ / Utility / Solrite-Funding), and SOW Notes became its own main tab.
  it('shows main tabs with Compose sub-tabs, and Requirements has a sub strip per kind', () => {
    render(<App session={ADMIN} />);

    // Main strip. Signed in, the app lands on the Board (project-board Q6).
    expect(screen.getByRole('button', { name: 'Board' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Board' }).className).toContain('active');
    expect(screen.getByRole('button', { name: 'Requirements' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'SOW Notes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Admin' })).toBeTruthy();
    // Compose sub strip.
    fireEvent.click(screen.getByRole('button', { name: 'Compose' }));
    expect(screen.getByRole('button', { name: 'New Post' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Drafts/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^History/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Requirements' }));
    expect(screen.queryByRole('button', { name: 'New Post' })).toBeNull();
    expect(screen.getByRole('button', { name: 'AHJ' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Utility' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Solrite / Funding' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'AHJ Requirements' })).toBeTruthy();
  });

  it('each Requirements sub-tab is its own board, and SOW Notes is separate', () => {
    render(<App session={ADMIN} />);
    fireEvent.click(screen.getByRole('button', { name: 'Requirements' }));

    fireEvent.click(screen.getByRole('button', { name: 'Utility' }));
    expect(screen.getByRole('heading', { name: 'Utility Requirements' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '+ Add Utility' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Solrite / Funding' }));
    expect(screen.getByRole('heading', { name: 'Solrite / Funding Requirements' })).toBeTruthy();

    // SOW Notes is a main tab, not a Requirements sub-tab.
    fireEvent.click(screen.getByRole('button', { name: 'SOW Notes' }));
    expect(screen.getByRole('heading', { name: 'SOW General Notes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Solrite / Funding' })).toBeNull();
  });

  // Aboud 2026-10-08: "we dont need to divide them into categories, we just
  // need one general notes panel".
  it('SOW Notes is ONE panel — no board picker, no "+ Add" anything', () => {
    render(<App session={ADMIN} />);
    fireEvent.click(screen.getByRole('button', { name: 'SOW Notes' }));

    expect(screen.getByLabelText('New note')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add note' })).toBeTruthy();
    // None of the per-board machinery belongs here.
    expect(document.querySelector('.ahj-sidebar')).toBeNull();
    expect(screen.queryByRole('button', { name: /^\+ Add/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Move .* to Trash/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Rename/ })).toBeNull();
  });

  it('SOW Notes: adding a note shows it, and Export PDF unlocks', () => {
    render(<App session={ADMIN} />);
    fireEvent.click(screen.getByRole('button', { name: 'SOW Notes' }));
    expect((screen.getByRole('button', { name: 'Export PDF' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('New note'), {
      target: { value: 'Always Title Case customer names.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));

    expect(screen.getByText('Always Title Case customer names.')).toBeTruthy();
    expect(screen.getByText('Notes (1)')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export PDF' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a member does not see the Admin tab at all', () => {
    render(<App session={MEMBER} />);
    expect(screen.queryByRole('button', { name: 'Admin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    // Insights is an admin sub-tab (2026-12-03) and rides the same gate: no
    // button, and nothing of the deck rendered anywhere.
    expect(screen.queryByRole('button', { name: 'Insights' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'SOW Insights' })).toBeNull();
    expect(document.querySelector('.insightsRoot')).toBeNull();
  });

  it('Admin opens on Settings, and the Users sub-tab loads the roster screen', async () => {
    render(<App session={ADMIN} />);

    fireEvent.click(screen.getByRole('button', { name: 'Admin' }));
    expect(screen.getByRole('button', { name: 'Settings' }).className).toContain('active');

    fireEvent.click(screen.getByRole('button', { name: 'Users' }));
    await waitFor(() => expect(screen.getByText('Team members')).toBeTruthy());
    expect(screen.getByText('Add a team member')).toBeTruthy();
    // Members cannot change their own password in-app (plan §8, decision 3):
    // only an admin's reset exists.
    expect(screen.queryByText('Change my password')).toBeNull();
  });

  it('Admin › Insights renders the analytics deck off the in-memory board', async () => {
    render(<App session={ADMIN} />);

    fireEvent.click(screen.getByRole('button', { name: 'Admin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insights' }));

    // An empty board with the first pull still in flight shows the skeleton;
    // the deck follows once the sync round trip has reported.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'SOW Insights' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('ADMIN ONLY')).toBeTruthy();
    // Wide page cap, like the Board — this is a grid, not a reading column.
    expect(document.querySelector('main.page-wide')).toBeTruthy();
  });

  it('signed in: the author is the session name, fixed — no picker — and Log out works', () => {
    const onLogout = vi.fn();
    render(<App session={MEMBER} onLogout={onLogout} />);

    expect(screen.getByTitle('Posting as').textContent).toBe('Omar Rajab');
    expect(screen.queryByLabelText('Posting as')).toBeNull(); // the <select> is gone

    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(onLogout).toHaveBeenCalled();
  });

  it('a new post is stamped with the signed-in user, not a picked name', async () => {
    render(<App session={MEMBER} />);

    fireEvent.click(screen.getByRole('button', { name: 'Compose' })); // app lands on Board now
    fireEvent.change(screen.getByLabelText(/Customer name/i), { target: { value: 'Stamp Check' } });
    await waitFor(
      () => expect(JSON.parse(localStorage.getItem('sowpost.records') ?? '[]')).toHaveLength(1),
      { timeout: 2000 },
    );
    expect(JSON.parse(localStorage.getItem('sowpost.records')!)[0].author).toBe('Omar Rajab');
  });

  it('without a session (tests, dev) the old author picker is still there', () => {
    render(<App />);
    expect(screen.getByLabelText('Posting as')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
  });

  it('customer name is forced to Title Case as you type (ANTHONY STEREFF → Anthony Stereff)', () => {
    render(<App session={MEMBER} />);
    fireEvent.click(screen.getByRole('button', { name: 'Compose' })); // app lands on Board now
    const input = screen.getByLabelText(/Customer name/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ANTHONY STEREFF' } });
    expect(input.value).toBe('Anthony Stereff');
  });
});
