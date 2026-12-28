// @vitest-environment jsdom
// Phone draft view — read-only Implementation Plan block (Aboud 2026-12-29):
// present only when the draft has a plan; shows totals, the ordered task
// list and the per-day strips. Editing stays on desktop Compose by design.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeRecord } from '../lib/__fixtures__/makeRecord';
import { defaultSettings } from '../lib/storage';
import type { PostRecord } from '../types';
import MobileDrafts from './MobileDrafts';

vi.mock('../lib/api', () => ({ noteCheck: vi.fn() }));

function mount(rec: PostRecord) {
  render(
    <MobileDrafts
      drafts={[rec]}
      settings={defaultSettings()}
      ahjs={[]}
      openId={rec.id}
      onOpenConsumed={() => {}}
      markPostedById={() => {}}
      duplicateDraft={() => {}}
      deleteRecord={() => {}}
      toast={() => {}}
      stampNoteCheck={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('phone Implementation Plan block', () => {
  it('shows totals, tasks and day strips when the draft has a plan', () => {
    const rec = makeRecord({
      id: 'd1',
      implementationPlan: {
        items: [
          { id: '1', wolisId: 'mpu', label: 'MPU', cat: 'elec', hours: 4 },
          { id: '2', wolisId: 'fsu', label: 'FSU', cat: 'elec', hours: 3 },
          { id: '3', wolisId: 'trench', label: 'Trenching (per 40 ft)', cat: 'elec', hours: 3 },
        ],
      },
    });
    mount(rec);
    expect(screen.getByText('Implementation plan')).toBeTruthy();
    expect(screen.getByText(/10 h · 1.3 crew-days · 2 days/)).toBeTruthy();
    expect(screen.getByText('MPU')).toBeTruthy();
    expect(screen.getByText('Day 1')).toBeTruthy();
    expect(screen.getByText('Day 2')).toBeTruthy();
    expect(screen.getByText(/Planned on desktop Compose/)).toBeTruthy();
  });

  it('absent entirely when the draft has no plan', () => {
    mount(makeRecord({ id: 'd2' }));
    expect(screen.queryByText('Implementation plan')).toBeNull();
  });
});
