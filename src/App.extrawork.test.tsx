// @vitest-environment jsdom
// Stage D+ of the SVT/Pre-Design collab (Aboud 2026-12-07/08): Extra Work is
// SOW-team-only. Owner's words: "SVT team and designers don't have extra
// work criteria, only the SOW team… designers don't need to see the extra
// work at all and the SVT don't need to see it." TEAM-based, not role-based —
// an svt/designer/lead admin still doesn't see it, same shape as
// canDeleteProject's svt-even-if-admin carve-out. See src/App.svtguide.test.tsx
// for the pattern this mirrors.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { Session } from './types';

const SOW_MEMBER: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };
const SOW_MEMBER_EXPLICIT: Session = {
  username: 'aboudyousef',
  displayName: 'Aboud Yousef',
  role: 'member',
  team: 'sow',
};
const SVT_MEMBER: Session = {
  username: 'svtuser',
  displayName: 'Svt Person',
  role: 'member',
  team: 'svt',
};
const SVT_ADMIN: Session = {
  username: 'svtadmin',
  displayName: 'Svt Admin',
  role: 'admin',
  team: 'svt',
};
const DESIGNER_MEMBER: Session = {
  username: 'designer1',
  displayName: 'Designer Person',
  role: 'member',
  team: 'designer',
};
const LEAD_MEMBER: Session = {
  username: 'lead1',
  displayName: 'Lead Person',
  role: 'member',
  team: 'lead',
};

describe('Extra Work tab — SOW-team only', () => {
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

  it('shows Extra Work to a plain SOW member (no team key — the no-migration default)', () => {
    render(<App session={SOW_MEMBER} />);
    expect(screen.getByRole('button', { name: 'Extra Work' })).toBeTruthy();
  });

  it('shows Extra Work to an explicit SOW-team member', () => {
    render(<App session={SOW_MEMBER_EXPLICIT} />);
    expect(screen.getByRole('button', { name: 'Extra Work' })).toBeTruthy();
  });

  it('shows Extra Work in the gateless test render (no session)', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: 'Extra Work' })).toBeTruthy();
  });

  it('hides Extra Work from an SVT team member', () => {
    render(<App session={SVT_MEMBER} />);
    expect(screen.queryByRole('button', { name: 'Extra Work' })).toBeNull();
  });

  it('hides Extra Work from a Designer team member', () => {
    render(<App session={DESIGNER_MEMBER} />);
    expect(screen.queryByRole('button', { name: 'Extra Work' })).toBeNull();
  });

  it('hides Extra Work from a Lead team member', () => {
    render(<App session={LEAD_MEMBER} />);
    expect(screen.queryByRole('button', { name: 'Extra Work' })).toBeNull();
  });

  it('hides Extra Work from an SVT admin — team wins over role, same as canDeleteProject', () => {
    render(<App session={SVT_ADMIN} />);
    expect(screen.queryByRole('button', { name: 'Extra Work' })).toBeNull();
    // Admin tab still shows — only Extra Work is team-gated.
    expect(screen.getByRole('button', { name: 'Admin' })).toBeTruthy();
  });
});
