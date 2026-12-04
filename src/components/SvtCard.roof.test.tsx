// @vitest-environment jsdom
// Roof rating on the SVT pre-design card (Aboud 2026-12-04: "we need to sync
// the 'Roof rating' between the SVT and SOW compose boards … lets have it
// somewhere here", pointing at the Stories / Roof material / Power disconnect
// duration row).
//
// There is no sync layer to test, and that is the point: both cards bind to
// the SAME `installNotes.roofRating`, so the round-trip test below renders the
// two cards over ONE piece of state and checks each sees the other's edit. If
// anyone ever duplicates the value into a second key, that test is what fails.
//
// The dropdown options and the two warnings come from installNotes.ts
// (ROOF_OPTIONS / roofOptionLabel / roofRatingWarnings) so the SOW and SVT
// cards cannot word them differently.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyInstallNotes } from '../lib/installNotes';
import { blankRecord } from '../lib/record';
import { defaultSettings } from '../lib/storage';
import type { PolishKey, PostRecord, Settings } from '../types';
import InstallNotesCard from './InstallNotesCard';
import SvtCard from './SvtCard';

function Harness({ initial, onRecord }: { initial?: PostRecord; onRecord?: (r: PostRecord) => void }) {
  const [record, setRecord] = useState<PostRecord>(initial ?? blankRecord('Aboud Yousef', defaultSettings()));
  const [dropped, setDropped] = useState<Partial<Record<PolishKey, string[]>>>({});
  const [drift, setDrift] = useState<Partial<Record<PolishKey, { from: number; to: number }>>>({});
  const settings: Settings = defaultSettings();
  return (
    <SvtCard
      record={record}
      settings={settings}
      update={(updater) =>
        setRecord((r) => {
          const next = updater(r);
          onRecord?.(next);
          return next;
        })
      }
      onKeyDown={() => {}}
      dropped={dropped}
      drift={drift}
      onToggle={(key, usePolished) => setRecord((r) => ({ ...r, usePolished: { ...r.usePolished, [key]: usePolished } }))}
      onClearDropped={(key) => setDropped((d) => ({ ...d, [key]: undefined }))}
      onClearDrift={(key) => setDrift((d) => ({ ...d, [key]: undefined }))}
    />
  );
}

/**
 * Both cards over one record — the shape the shared field has to survive.
 * Scoped with data-testid because every control here exists twice by design.
 */
function BothCards({ initial }: { initial?: PostRecord }) {
  const [record, setRecord] = useState<PostRecord>(initial ?? blankRecord('Aboud Yousef', defaultSettings()));
  const settings: Settings = defaultSettings();
  const shared = {
    record,
    settings,
    update: (updater: (r: PostRecord) => PostRecord) => setRecord((r) => updater(r)),
    onKeyDown: () => {},
    dropped: {},
    drift: {},
    onToggle: () => {},
    onClearDropped: () => {},
    onClearDrift: () => {},
  };
  return (
    <div>
      <div data-testid="svt">
        <SvtCard {...shared} />
      </div>
      <div data-testid="sow">
        <InstallNotesCard {...shared} />
      </div>
    </div>
  );
}

const roofSelect = (testid: string) =>
  within(screen.getByTestId(testid)).getByLabelText(/^Roof rating/i) as HTMLSelectElement;

describe('SvtCard — roof rating (Aboud 2026-12-04)', () => {
  afterEach(cleanup);

  it('renders the 10 → 1 dropdown with the Roof Rating System band labels', () => {
    render(<Harness />);
    const sel = screen.getByLabelText(/^Roof rating/i) as HTMLSelectElement;

    // 10 ratings + the blank "—".
    expect(sel.options.length).toBe(11);
    // Highest first, same order as the SOW card.
    expect(Array.from(sel.options).map((o) => o.value)).toEqual([
      '',
      '10',
      '9',
      '8',
      '7',
      '6',
      '5',
      '4',
      '3',
      '2',
      '1',
    ]);
    // One label per band, so a surveyor picks the outcome, not a bare number.
    expect(screen.getByRole('option', { name: '10 — Prime' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '8 — Good' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '5 — Conditional' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '3 — Poor' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '1 — Unviable' })).toBeTruthy();
  });

  it('picking a rating writes installNotes.roofRating — the field the SOW post already reads', () => {
    let latest: PostRecord | undefined;
    render(<Harness onRecord={(r) => (latest = r)} />);

    fireEvent.change(screen.getByLabelText(/^Roof rating/i), { target: { value: '8' } });
    expect(latest?.installNotes?.roofRating).toBe(8);
    expect((screen.getByLabelText(/^Roof rating/i) as HTMLSelectElement).value).toBe('8');
  });

  it('returning to "—" clears it back to undefined (no 0, no empty string in the record)', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: { ...emptyInstallNotes(), roofRating: 7 },
    };
    let latest: PostRecord | undefined;
    render(<Harness initial={initial} onRecord={(r) => (latest = r)} />);

    expect((screen.getByLabelText(/^Roof rating/i) as HTMLSelectElement).value).toBe('7');
    fireEvent.change(screen.getByLabelText(/^Roof rating/i), { target: { value: '' } });
    expect(latest?.installNotes?.roofRating).toBeUndefined();
  });

  it('an Unviable roof (1–2) warns "do not install" on the pre-design card too', () => {
    render(<Harness />);
    expect(screen.queryByText(/do not install/i)).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Roof rating/i), { target: { value: '2' } });
    expect(screen.getByText('Roof rated 2/10 (Unviable) — do not install.')).toBeTruthy();
  });

  it('a Poor roof (3–4) on a project that already has an install date alerts the team', () => {
    const base = blankRecord('Aboud Yousef', defaultSettings());
    const initial: PostRecord = { ...base, sf: { ...base.sf, installScheduledDate: '2026-10-07' } };
    render(<Harness initial={initial} />);

    fireEvent.change(screen.getByLabelText(/^Roof rating/i), { target: { value: '3' } });
    expect(
      screen.getByText(
        'Roof rated 3/10 (Poor) and this project already has an installation date (10/07/2026) — alert the team.',
      ),
    ).toBeTruthy();
  });

  it('a Poor roof with NO install date stays quiet (the warning is about the booking, not the rating)', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText(/^Roof rating/i), { target: { value: '4' } });
    expect(screen.queryByText(/alert the team/i)).toBeNull();
    expect(screen.queryByText(/do not install/i)).toBeNull();
  });
});

describe('Roof rating is ONE field, not two (shared-state round trip)', () => {
  afterEach(cleanup);

  it('setting it on the SVT card shows it on the SOW card', () => {
    render(<BothCards />);
    expect(roofSelect('sow').value).toBe('');

    fireEvent.change(roofSelect('svt'), { target: { value: '9' } });
    expect(roofSelect('sow').value).toBe('9');
  });

  it('setting it on the SOW card shows it on the SVT card', () => {
    render(<BothCards />);
    expect(roofSelect('svt').value).toBe('');

    fireEvent.change(roofSelect('sow'), { target: { value: '4' } });
    expect(roofSelect('svt').value).toBe('4');
  });

  it('clearing it on one card clears it on the other', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: { ...emptyInstallNotes(), roofRating: 6 },
    };
    render(<BothCards initial={initial} />);
    expect(roofSelect('svt').value).toBe('6');
    expect(roofSelect('sow').value).toBe('6');

    fireEvent.change(roofSelect('sow'), { target: { value: '' } });
    expect(roofSelect('svt').value).toBe('');
  });

  it('an Unviable rating set on the SOW card warns on both cards', () => {
    render(<BothCards />);
    fireEvent.change(roofSelect('svt'), { target: { value: '1' } });

    const svt = within(screen.getByTestId('svt'));
    const sow = within(screen.getByTestId('sow'));
    expect(svt.getByText('Roof rated 1/10 (Unviable) — do not install.')).toBeTruthy();
    expect(sow.getByText('Roof rated 1/10 (Unviable) — do not install.')).toBeTruthy();
  });
});
