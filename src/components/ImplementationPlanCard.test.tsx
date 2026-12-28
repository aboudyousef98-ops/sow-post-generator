// @vitest-environment jsdom
// Implementation Plan card (Aboud 2026-12-29): checklist → snapshot rows →
// reorder/hours → day-clock timeline → SOW package print. The catalog comes
// from team settings; plan rows snapshot it (catalog edits never rewrite a
// plan). The print report reuses the post's own note-line builders.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyInstallNotes } from '../lib/installNotes';
import { defaultSettings } from '../lib/storage';
import { makeRecord } from '../lib/__fixtures__/makeRecord';
import type { PostRecord, Settings } from '../types';
import ImplementationPlanCard from './ImplementationPlanCard';

let latest: PostRecord | undefined;

function Harness({ initial, settings }: { initial: PostRecord; settings?: Settings }) {
  const [record, setRecord] = useState(initial);
  return (
    <ImplementationPlanCard
      record={record}
      settings={settings ?? defaultSettings()}
      update={(u) => {
        setRecord((r) => {
          latest = u(r);
          return latest;
        });
      }}
    />
  );
}

const baseRecord = () =>
  makeRecord({
    installNotes: {
      ...emptyInstallNotes(),
      walls: 2,
      orientations: ['South-West', 'North-West', '', ''],
      stories: 1,
      services: ['FSU'],
      roofRating: 8,
      roofMaterial: 'shingle',
      batteryLocation: 'Exterior south-west wall of the garage',
      serviceRun: 'External run to the attic.',
    },
  });

const expand = () => fireEvent.click(screen.getByRole('button', { name: 'Expand the implementation plan' }));

beforeEach(() => {
  latest = undefined;
});
afterEach(cleanup);

describe('ImplementationPlanCard', () => {
  it('is collapsed by default and expands with the toggle', () => {
    render(<Harness initial={baseRecord()} />);
    expect(screen.queryByText('WOLIS checklist')).toBeNull();
    expand();
    expect(screen.getByText('WOLIS checklist')).toBeTruthy();
  });

  it('ticking a catalog item adds a SNAPSHOT row (label, cat, hours copied in)', () => {
    render(<Harness initial={baseRecord()} />);
    expand();
    fireEvent.click(screen.getByRole('checkbox', { name: /MPU/ }));
    const items = latest?.implementationPlan?.items ?? [];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ wolisId: 'mpu', label: 'MPU', cat: 'elec', hours: 4 });
    expect(items[0].id).toBeTruthy();
  });

  it('unticking removes the row; the × button removes a single task', () => {
    render(<Harness initial={baseRecord()} />);
    expand();
    fireEvent.click(screen.getByRole('checkbox', { name: /MPU/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Derate/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /MPU/ })); // untick
    expect(latest?.implementationPlan?.items?.map((i) => i.label)).toEqual(['Derate']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Derate' }));
    expect(latest?.implementationPlan?.items).toEqual([]);
  });

  it('editing hours changes only this plan row, and reorder respects bounds', () => {
    render(<Harness initial={baseRecord()} />);
    expand();
    fireEvent.click(screen.getByRole('checkbox', { name: /MPU/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Derate/ }));
    const hours = screen.getByLabelText('Assumed hours for MPU') as HTMLInputElement;
    fireEvent.change(hours, { target: { value: '5' } });
    expect(latest?.implementationPlan?.items?.[0]).toMatchObject({ label: 'MPU', hours: 5 });
    // The catalog default is untouched (snapshot rule).
    expect(defaultSettings().wolis?.find((w) => w.id === 'mpu')?.hours).toBe(4);

    fireEvent.click(screen.getByRole('button', { name: 'Move Derate up' }));
    expect(latest?.implementationPlan?.items?.map((i) => i.label)).toEqual(['Derate', 'MPU']);
    // Already first — up is a no-op.
    fireEvent.click(screen.getByRole('button', { name: 'Move Derate up' }));
    expect(latest?.implementationPlan?.items?.map((i) => i.label)).toEqual(['Derate', 'MPU']);
  });

  it('the timeline splits a long plan across days and the summary shows totals', () => {
    render(<Harness initial={baseRecord()} />);
    expand();
    // MPU 4h + FSU 3h + Trenching 3h = 10h on an 8h day → 2 days.
    for (const name of [/MPU/, /FSU/, /Trenching/]) {
      fireEvent.click(screen.getByRole('checkbox', { name }));
    }
    expect(screen.getByText('Day 1')).toBeTruthy();
    expect(screen.getByText('Day 2')).toBeTruthy();
    expect(screen.getByText(/3 tasks · 10 h · 2 days/)).toBeTruthy();
    expect(screen.getByText('Total est. on-site')).toBeTruthy();
  });

  it('an empty catalog shows the Settings hint instead of a checklist', () => {
    render(<Harness initial={baseRecord()} settings={{ ...defaultSettings(), wolis: [] }} />);
    expand();
    expect(screen.getByText(/catalog is empty/)).toBeTruthy();
  });

  it('Export PDF renders the print report from the post note builders', () => {
    const printSpy = vi.fn();
    vi.stubGlobal('print', printSpy);
    render(<Harness initial={baseRecord()} />);
    expand();
    fireEvent.click(screen.getByRole('checkbox', { name: /MPU/ }));
    fireEvent.click(screen.getByRole('button', { name: /Export PDF/ }));
    expect(printSpy).toHaveBeenCalled();
    expect(document.body.classList.contains('plan-printing')).toBe(true);
    const report = document.querySelector('.plan-print')!;
    expect(report).toBeTruthy();
    // The record's own generated sections — same builders as the Slack post.
    expect(within(report as HTMLElement).getByText('Installation notes')).toBeTruthy();
    expect(within(report as HTMLElement).getByText(/This project requires an FSU/)).toBeTruthy();
    expect(within(report as HTMLElement).getByText('Implementation plan')).toBeTruthy();
    expect(within(report as HTMLElement).getByText('Total — 2-person crew')).toBeTruthy();
    // afterprint cleans up.
    fireEvent(window, new Event('afterprint'));
    expect(document.body.classList.contains('plan-printing')).toBe(false);
    vi.unstubAllGlobals();
  });
});
