// @vitest-environment jsdom
// Battery-location dropdown composer (Aboud 2026-12-03): the SOW-preferred
// and alternative location boxes became "North wall / South wall / … x
// Interior / Exterior" dropdowns that write canonical text into the same
// free-text fields the posts already read. Pins the write-through and the
// custom-text fallback for unparseable (older/free-form) drafts.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyInstallNotes } from '../lib/installNotes';
import { blankRecord } from '../lib/record';
import { defaultSettings } from '../lib/storage';
import type { PolishKey, PostRecord, Settings } from '../types';
import SvtCard from './SvtCard';

function Harness({ initial, onRecord }: { initial: PostRecord; onRecord?: (r: PostRecord) => void }) {
  const [record, setRecord] = useState<PostRecord>(initial);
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

describe('SvtCard — battery-location dropdowns', () => {
  afterEach(cleanup);

  it('picking North wall then Exterior writes the composed phrase into installNotes.batteryLocation', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: { ...emptyInstallNotes(), batteryLocation: '' },
      svt: { hoHasPreference: false },
    };
    let latest: PostRecord = initial;
    render(<Harness initial={initial} onRecord={(r) => (latest = r)} />);

    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'north' } });
    expect(latest.installNotes?.batteryLocation).toBe('on the north wall');

    fireEvent.change(screen.getByLabelText('Interior / Exterior'), { target: { value: 'exterior' } });
    expect(latest.installNotes?.batteryLocation).toBe('on the exterior of the north wall');
    expect(screen.getByText('Posts as: "Batteries will be installed on the exterior of the north wall."')).toBeTruthy();
  });

  it('a batteryLocation that does not parse (free text) renders the custom box, not a lying dropdown', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: { ...emptyInstallNotes(), batteryLocation: 'next to the meter' },
      svt: { hoHasPreference: false },
    };
    render(<Harness initial={initial} />);

    expect(screen.getByLabelText('Battery location (SOW preferred)')).toBeTruthy();
    expect(screen.queryByLabelText('Location')).toBeNull();
  });

  it('"Custom text…" reveals the free-text box and typing there is left alone', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: { ...emptyInstallNotes(), batteryLocation: '' },
      svt: { hoHasPreference: false },
    };
    render(<Harness initial={initial} />);

    fireEvent.change(screen.getByLabelText('Location'), { target: { value: '__custom__' } });
    expect(screen.getByLabelText('Battery location (SOW preferred)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use dropdowns' })).toBeTruthy();
  });

  it('"Use dropdowns" on a non-empty unparseable custom text clears both the text and the flag', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: { ...emptyInstallNotes(), batteryLocation: 'next to the meter' },
      svt: { hoHasPreference: false },
    };
    let latest: PostRecord = initial;
    render(<Harness initial={initial} onRecord={(r) => (latest = r)} />);

    fireEvent.click(screen.getByRole('button', { name: 'Use dropdowns' }));
    expect(latest.installNotes?.batteryLocation).toBe('');
    expect(screen.getByLabelText('Location')).toBeTruthy();
  });

  it('picking Garage for the alternative location writes svt.alt1Location', () => {
    const initial: PostRecord = {
      ...blankRecord('Aboud Yousef', defaultSettings()),
      installNotes: emptyInstallNotes(),
      // alt1Location stays empty; alt1Reason alone is enough to open the slot.
      svt: { alt1Reason: 'shorter run' },
    };
    let latest: PostRecord = initial;
    render(<Harness initial={initial} onRecord={(r) => (latest = r)} />);

    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'garage' } });
    expect(latest.svt?.alt1Location).toBe('in the garage');
  });
});
