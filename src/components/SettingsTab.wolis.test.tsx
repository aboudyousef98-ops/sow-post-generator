// @vitest-environment jsdom
// Settings → WOLIS catalog (Aboud 2026-12-29): the catalog is team-settings
// data managed here — add / edit hours / regrade / move category / reorder /
// remove with Undo. The section lives under the admin-only Admin tab; only
// admins can push team settings, so no extra gating in the component.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STARTER_WOLIS } from '../lib/implementationPlan';
import { defaultSettings } from '../lib/storage';
import type { PostRecord, Settings } from '../types';
import SettingsTab from './SettingsTab';

const toasts: { text: string; action?: { label: string; fn: () => void } }[] = [];
let latestSettings: Settings | undefined;

function Harness() {
  const [settings, setSettings] = useState(defaultSettings());
  return (
    <SettingsTab
      settings={settings}
      setSettings={(update) => {
        const s = typeof update === 'function' ? update(latestSettings ?? settings) : update;
        latestSettings = s;
        setSettings(s);
      }}
      records={[] as PostRecord[]}
      setRecords={() => {}}
      ahjs={[]}
      setAhjs={() => {}}
      toast={(text, action) => toasts.push({ text, action })}
    />
  );
}

beforeEach(() => {
  toasts.length = 0;
  latestSettings = undefined;
});
afterEach(cleanup);

const wolisSection = () => {
  const heading = screen.getByRole('heading', { name: 'WOLIS catalog' });
  return heading.closest('section')!;
};

const itemRow = (name: string) => {
  const input = within(wolisSection()).getByDisplayValue(name);
  return input.closest('.sv2-wolis-row') as HTMLElement;
};

describe('Settings — WOLIS catalog', () => {
  it('renders the four category groups with the starter items', () => {
    render(<Harness />);
    const sec = wolisSection();
    // Each category name appears as a group header (and again inside every
    // row's Category select) — assert the headers exist.
    for (const label of ['Site & staging', 'Mounting', 'Electrical', 'Inspection & closeout']) {
      const headers = within(sec)
        .getAllByText(label)
        .filter((el) => el.closest('.sv2-wolis-cat'));
      expect(headers).toHaveLength(1);
    }
    expect(within(sec).getByDisplayValue('MPU')).toBeTruthy();
    expect(within(sec).getByDisplayValue('Trenching (per 40 ft)')).toBeTruthy();
  });

  it('editing hours updates the team catalog', () => {
    render(<Harness />);
    const row = itemRow('MPU');
    const hours = within(row).getByLabelText('Assumed hours') as HTMLInputElement;
    fireEvent.change(hours, { target: { value: '5.5' } });
    expect(latestSettings?.wolis?.find((w) => w.id === 'mpu')?.hours).toBe(5.5);
  });

  it('moving an item to another category updates it in place', () => {
    render(<Harness />);
    const row = itemRow('Unloading & staging');
    const cat = within(row).getByLabelText('Category') as HTMLSelectElement;
    fireEvent.change(cat, { target: { value: 'close' } });
    expect(latestSettings?.wolis?.find((w) => w.id === 'unload')?.cat).toBe('close');
  });

  it('adding an item appends it to the chosen category with defaults', () => {
    render(<Harness />);
    const sec = wolisSection();
    const addBtns = within(sec).getAllByRole('button', { name: '+ Add item' });
    fireEvent.click(addBtns[2]); // Electrical group (site, mount, elec, close order)
    const input = within(sec).getByPlaceholderText('WOLIS item name, Enter to add');
    fireEvent.change(input, { target: { value: 'Consumption monitoring CTs' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const added = latestSettings?.wolis?.find((w) => w.name === 'Consumption monitoring CTs');
    expect(added).toBeTruthy();
    expect(added?.cat).toBe('elec');
    expect(added?.hours).toBe(1);
    expect(added?.diff).toBe('M');
    expect(added?.id).not.toBe('');
  });

  it('remove is undoable via the toast', () => {
    render(<Harness />);
    const row = itemRow('Derate');
    fireEvent.click(within(row).getByRole('button', { name: 'Remove Derate' }));
    expect(latestSettings?.wolis?.some((w) => w.id === 'derate')).toBe(false);
    const undo = toasts.find((t) => t.action?.label === 'Undo');
    expect(undo).toBeTruthy();
    undo!.action!.fn();
    expect(latestSettings?.wolis?.some((w) => w.id === 'derate')).toBe(true);
  });

  it('reorders within a category with the arrow buttons', () => {
    render(<Harness />);
    const row = itemRow('Site protection & prep'); // second of two site items
    fireEvent.click(within(row).getByRole('button', { name: 'Move Site protection & prep up' }));
    const siteIds = (latestSettings?.wolis ?? STARTER_WOLIS).filter((w) => w.cat === 'site').map((w) => w.id);
    expect(siteIds).toEqual(['protect', 'unload']);
  });
});
