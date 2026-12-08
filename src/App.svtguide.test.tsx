// @vitest-environment jsdom
// Stage D of the SVT/Pre-Design collab: SVT Guide is a static onboarding page,
// visible to every signed-in session (SVT reads it to learn the workflow, SOW
// reads it to know what SVT can and can't do) — not gated to admin or team.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const SOW_MEMBER: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };
const SVT_MEMBER: Session = {
  username: 'svtuser',
  displayName: 'Svt Person',
  role: 'member',
  team: 'svt',
};

describe('SVT Guide tab', () => {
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

  it('shows the SVT Guide main tab to an admin session', () => {
    render(<App session={ADMIN} />);
    expect(screen.getByRole('button', { name: 'SVT Guide' })).toBeTruthy();
  });

  it('shows the SVT Guide main tab to a plain SOW member (not admin, not SVT)', () => {
    render(<App session={SOW_MEMBER} />);
    expect(screen.getByRole('button', { name: 'SVT Guide' })).toBeTruthy();
    // Members never see Admin, confirming this tab is not riding that gate.
    expect(screen.queryByRole('button', { name: 'Admin' })).toBeNull();
  });

  it('shows the SVT Guide main tab to an SVT team member', () => {
    render(<App session={SVT_MEMBER} />);
    expect(screen.getByRole('button', { name: 'SVT Guide' })).toBeTruthy();
  });

  it('shows the SVT Guide main tab in the gateless test render (no session)', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: 'SVT Guide' })).toBeTruthy();
  });

  it('opens on click and renders the guide content, with no sub strip', () => {
    render(<App session={SOW_MEMBER} />);
    fireEvent.click(screen.getByRole('button', { name: 'SVT Guide' }));

    expect(screen.getByRole('button', { name: 'SVT Guide' }).className).toContain('active');
    expect(screen.getByRole('heading', { name: 'SVT Guide' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'What this is' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'How to pick up a project' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'While you work' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Handoff to the designer' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /What you can.t do here/ })).toBeTruthy();
    expect(screen.getByText(/SOW coordinator/)).toBeTruthy();

    // No sub-nav for this tab (it is a single static panel, like SOW Notes).
    expect(screen.queryByRole('button', { name: 'New Post' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'AHJ' })).toBeNull();
  });
});
