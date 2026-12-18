// @vitest-environment jsdom
// Settings v2 (design handoff 2026-10-06): roster avatar chips with inline
// "+ Add" (Enter adds, × removes with Undo), region-lead pill pickers drawn
// from fixedTags ∪ authors ∪ designers, live Slack phrase preview, and a
// two-step inline "Clear all" confirm. Settings shape unchanged.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../lib/storage';
import { normaliseTeam } from '../lib/teamSettings';
import { TeamSettingsSyncContext, type TeamSettingsSync } from '../lib/teamSettingsSync';
import { makeRecord } from '../lib/__fixtures__/makeRecord';
import type { PostRecord, Settings } from '../types';
import SettingsTab from './SettingsTab';

const toasts: { text: string; action?: { label: string; fn: () => void } }[] = [];
let latestSettings: Settings | undefined;
let latestRecords: PostRecord[] | undefined;

function Harness({ records = [] as PostRecord[] }) {
  const [settings, setSettings] = useState(defaultSettings());
  const [recs, setRecs] = useState<PostRecord[]>(records);
  return (
    <SettingsTab
      settings={settings}
      setSettings={(update) => {
        // Like App: an updater gets what is on screen NOW.
        const s = typeof update === 'function' ? update(latestSettings ?? settings) : update;
        latestSettings = s;
        setSettings(s);
      }}
      records={recs}
      setRecords={(r) => {
        latestRecords = r;
        setRecs(r);
      }}
      ahjs={[]}
      setAhjs={() => {}}
      toast={(text, action) => toasts.push({ text, action })}
    />
  );
}

function rosterRow(label: RegExp | string) {
  return screen.getByText(label).closest('.sv2-roster-row') as HTMLElement;
}

describe('SettingsTab v2', () => {
  beforeEach(() => {
    toasts.length = 0;
    latestSettings = undefined;
    latestRecords = undefined;
  });
  afterEach(cleanup);

  it('renders roster chips and adds a name via + Add (Enter commits)', () => {
    render(<Harness />);
    const row = rosterRow('Authors (Posting as)');
    expect(within(row).getByText('Aboud Yousef')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: '+ Add' }));
    const input = within(row).getByPlaceholderText(/Enter to add/);
    fireEvent.change(input, { target: { value: 'New Person' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(latestSettings?.authors).toContain('New Person');
  });

  it('blocks case-insensitive duplicates with a toast', () => {
    render(<Harness />);
    const row = rosterRow('Authors (Posting as)');
    fireEvent.click(within(row).getByRole('button', { name: '+ Add' }));
    const input = within(row).getByPlaceholderText(/Enter to add/);
    fireEvent.change(input, { target: { value: 'aboud yousef' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(latestSettings).toBeUndefined();
    expect(toasts[0].text).toMatch(/already on the list/);
  });

  it('removes a chip with Undo restoring it', () => {
    render(<Harness />);
    const row = rosterRow('Fixed tags');
    const chip = within(row).getByText('Tarek Abu Hseini').closest('.sv2-chip') as HTMLElement;
    fireEvent.click(within(chip).getByRole('button', { name: 'Remove' }));
    expect(latestSettings?.fixedTags).not.toContain('Tarek Abu Hseini');
    const undo = toasts.find((t) => t.action)!;
    undo.action!.fn();
    expect(latestSettings?.fixedTags).toContain('Tarek Abu Hseini');
  });

  // Review fix 2026-12-18: Undo used to put back the WHOLE settings object
  // from the moment of the remove — reverting (and pushing to the team)
  // anything changed during the 5 s the toast is up.
  it('Undo after removing a name restores only that roster, not everything changed since', () => {
    render(<Harness />);
    const row = rosterRow('Fixed tags');
    const chip = within(row).getByText('Tarek Abu Hseini').closest('.sv2-chip') as HTMLElement;
    fireEvent.click(within(chip).getByRole('button', { name: 'Remove' }));
    const hou = screen.getByText('HOU').closest('.sv2-lead') as HTMLElement;
    fireEvent.click(within(hou).getByRole('button', { name: 'Omar Rajab' }));
    expect(latestSettings?.regionLead.HOU).toBe('Omar Rajab');
    toasts.find((t) => t.action)!.action!.fn();
    expect(latestSettings?.fixedTags).toContain('Tarek Abu Hseini');
    expect(latestSettings?.regionLead.HOU).toBe('Omar Rajab');
  });

  it('region lead pills: pick a lead, clear with No lead', () => {
    render(<Harness />);
    const hou = screen.getByText('HOU').closest('.sv2-lead') as HTMLElement;
    fireEvent.click(within(hou).getByRole('button', { name: 'Omar Rajab' }));
    expect(latestSettings?.regionLead.HOU).toBe('Omar Rajab');
    fireEvent.click(within(hou).getByRole('button', { name: 'No lead' }));
    expect(latestSettings?.regionLead.HOU).toBeNull();
  });

  it('phrase edits show in the live Slack preview', () => {
    render(<Harness />);
    const input = screen.getByLabelText(/Site Survey Feedback/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Roof is fine.' } });
    const preview = screen.getByText('How it reads in Slack').parentElement as HTMLElement;
    expect(within(preview).getByText(/Roof is fine\./)).toBeTruthy();
  });

  it('Clear all is a two-step inline confirm that tombstones every record', () => {
    const records = [makeRecord({ id: 'r1' }), makeRecord({ id: 'r2' })];
    render(<Harness records={records} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all…' }));
    const warning = screen.getByText(/Really clear/).closest('.sv2-armed') as HTMLElement;
    expect(within(warning).getByText('2')).toBeTruthy(); // record count in the warning
    fireEvent.click(screen.getByRole('button', { name: 'Yes, clear' }));
    expect(latestRecords?.every((r) => r.deletedAt)).toBe(true);
  });

  it('Reset settings keeps lastAuthor and offers Undo', () => {
    render(<Harness />);
    const row = rosterRow('Authors (Posting as)');
    fireEvent.click(within(row).getByRole('button', { name: '+ Add' }));
    const input = within(row).getByPlaceholderText(/Enter to add/);
    fireEvent.change(input, { target: { value: 'Temp Person' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    // Two steps since 2026-12-18 — the reset is for the whole team now.
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByText(/Reset the team's settings for everyone\?/)).toBeTruthy();
    expect(latestSettings?.authors).toContain('Temp Person');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, reset' }));
    expect(latestSettings?.authors).toEqual(defaultSettings().authors);
    const undo = toasts.filter((t) => t.action).pop()!;
    undo.action!.fn();
    expect(latestSettings?.authors).toContain('Temp Person');
  });

  // Wording (Phase 1.1, 2026-12-18): settings are ONE team copy on the server
  // now, so the page says so — and says "synced to the team" only once the save
  // has actually landed (the state comes from App through context).
  function withSync(sync: Partial<TeamSettingsSync>) {
    const value: TeamSettingsSync = {
      status: 'idle',
      savedAt: null,
      backup: null,
      adoptBackup: vi.fn(),
      discardBackup: vi.fn(),
      ...sync,
    };
    render(
      <TeamSettingsSyncContext.Provider value={value}>
        <Harness />
      </TeamSettingsSyncContext.Provider>,
    );
    return value;
  }

  it('says settings are shared with the whole team, not "on this device only"', () => {
    render(<Harness />);
    expect(screen.getByText(/shared with the whole team and sync to every device/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/on this device only/);
  });

  it('says "synced to the team" only once the save landed', () => {
    withSync({ status: 'saving' });
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/synced to the team/);
    cleanup();
    withSync({ status: 'failed' });
    expect(screen.getByText(/Not saved yet/)).toBeTruthy();
    cleanup();
    withSync({ status: 'saved', savedAt: new Date(2026, 11, 18, 15, 42) });
    expect(screen.getByText(/^Saved · .*3:42.* · synced to the team$/)).toBeTruthy();
    cleanup();
    withSync({ status: 'unavailable' });
    expect(screen.getByText(/on this device only — team sync is not available/)).toBeTruthy();
  });

  it('no backup → no notice', () => {
    withSync({});
    expect(screen.queryByText(/had different settings before team sync/)).toBeNull();
  });

  it('a backup from before team sync: use it for the team, or discard it', () => {
    const sync = withSync({ backup: normaliseTeam(defaultSettings()) });
    expect(screen.getByText('This device had different settings before team sync was turned on.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Use this device's earlier settings for the team" }));
    expect(sync.adoptBackup).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(sync.discardBackup).toHaveBeenCalledTimes(1);
  });
});
