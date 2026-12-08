// @vitest-environment jsdom
// SVT Guide is a static onboarding page for SVT TEAM SESSIONS ONLY.
// It shipped visible-to-everyone in Stage D; Aboud rejected the tab on sight
// as SOW/admin (2026-12-08: "i dont want this") — the guide exists for the
// people being onboarded, nobody else gets a nav slot for it.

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
const SVT_ADMIN: Session = { ...SVT_MEMBER, username: 'svtadmin', role: 'admin' };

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

  it('hides the SVT Guide tab from an admin session (team sow)', () => {
    render(<App session={ADMIN} />);
    expect(screen.queryByRole('button', { name: 'SVT Guide' })).toBeNull();
  });

  it('hides the SVT Guide tab from a plain SOW member', () => {
    render(<App session={SOW_MEMBER} />);
    expect(screen.queryByRole('button', { name: 'SVT Guide' })).toBeNull();
  });

  it('shows the SVT Guide tab to an SVT team member', () => {
    render(<App session={SVT_MEMBER} />);
    expect(screen.getByRole('button', { name: 'SVT Guide' })).toBeTruthy();
  });

  it('shows the SVT Guide tab to an SVT admin (team gates, role does not)', () => {
    render(<App session={SVT_ADMIN} />);
    expect(screen.getByRole('button', { name: 'SVT Guide' })).toBeTruthy();
    // Role still grants Admin — only the guide rides the team gate.
    expect(screen.getByRole('button', { name: 'Admin' })).toBeTruthy();
  });

  it('hides the SVT Guide tab in the gateless test render (no session)', () => {
    render(<App />);
    expect(screen.queryByRole('button', { name: 'SVT Guide' })).toBeNull();
  });

  it('opens on click for an SVT session and renders the guide, with no sub strip', () => {
    render(<App session={SVT_MEMBER} />);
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
