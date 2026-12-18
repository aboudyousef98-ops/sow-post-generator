// @vitest-environment jsdom
// Team settings sync end to end in the App (audit 4.2, Phase 1.1, 2026-12-18),
// against an in-memory fake of /settings and /pollsync that follows the
// server contract in netlify/functions/settings.mts: GET for anyone, PUT
// { seed } / { patch } / { patch, seed }, patches applied to the CURRENT copy.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { resetSyncEtags } from './lib/api';
import { defaultSettings } from './lib/storage';
import { applyPatch, normaliseTeam, type SettingsPatch, type TeamSettings } from './lib/teamSettings';
import type { Session, Settings } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const MEMBER: Session = { username: 'anas', displayName: 'Anas Member', role: 'member' };
const EMPTY_BOARD = { projects: [], labels: [], activity: [], updates: [] };

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

interface Doc {
  settings: TeamSettings;
  rev: number;
  updatedAt: string;
  updatedBy: string;
}

interface Backend {
  doc: Doc | null;
  /** Answer 404 on /settings and 400 to a pollsync that asks for settings (a deploy from before 1.1). */
  old: boolean;
  /** Fail this many upcoming settings PUTs with a 500. */
  failPuts: number;
  /** When set, settings PUTs wait on this before answering. */
  hold: Promise<void> | null;
  puts: { seed?: TeamSettings; patch?: SettingsPatch }[];
  polls: { etags: Record<string, string> }[];
}

let be: Backend;

function serverTeam(over: Partial<TeamSettings> = {}): TeamSettings {
  return { ...normaliseTeam(defaultSettings()), ...over };
}

const etagOf = () => (be.doc ? `s${be.doc.rev}` : undefined);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function mockFetch() {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u.includes('/pollsync')) {
      be.polls.push(body);
      if (be.old && body.etags.settings !== undefined) return json({ error: 'bad payload' }, 400);
      const stores: Record<string, unknown> = { records: { etag: 'r' }, ahjs: { etag: 'a' }, board: { etag: 'b' }, extrawork: { etag: 'e' } };
      if (body.etags.settings !== undefined) {
        const etag = etagOf();
        stores.settings =
          etag && body.etags.settings === etag ? { etag } : { ...(etag ? { etag } : {}), data: be.doc ?? { settings: null } };
      }
      return json({ stores });
    }
    if (u.includes('/settings')) {
      if (be.old) return json({ error: 'not found' }, 404);
      if (init?.method === 'PUT') {
        be.puts.push(body);
        if (be.hold) await be.hold;
        if (be.failPuts > 0) {
          be.failPuts--;
          return json({ error: 'boom' }, 500);
        }
        if (be.doc) {
          if (!body.patch) return json({ ...be.doc, etag: etagOf(), seeded: false });
          be.doc = { ...be.doc, settings: applyPatch(be.doc.settings, body.patch), rev: be.doc.rev + 1 };
          return json({ ...be.doc, etag: etagOf() });
        }
        if (!body.seed) return json({ error: 'no team settings yet', code: 'not-seeded' }, 409);
        be.doc = { settings: applyPatch(normaliseTeam(body.seed), body.patch), rev: 1, updatedAt: 'now', updatedBy: 'x' };
        return json({ ...be.doc, etag: etagOf(), seeded: true });
      }
      return json(be.doc ? { ...be.doc, etag: etagOf() } : { settings: null });
    }
    if (u.includes('/board')) {
      if (init?.method === 'PUT') return json({ board: body, etag: 'b' });
      return json({ board: EMPTY_BOARD });
    }
    if (u.includes('/records')) return json({ records: init?.method === 'PUT' ? body.records : [], etag: 'r' });
    if (u.includes('/ahjs')) return json({ ahjs: [], etag: 'a' });
    if (u.includes('/extrawork')) return json({ entries: [], etag: 'e' });
    if (u.includes('/users')) return json({ users: [] });
    return json({ ok: true, hasKey: false });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const pillTitle = () => (document.querySelector('.status-pill .status-item') as HTMLElement).title;
const stored = (): Settings => JSON.parse(localStorage.getItem('sowpost.settings') ?? 'null');
const settingsGets = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.filter(([url, init]) => String(url).includes('/settings') && (init as RequestInit | undefined)?.method !== 'PUT');

async function openSettings() {
  fireEvent.click(screen.getByRole('button', { name: 'Admin' }));
  await screen.findByText('Region leads', { selector: 'h3' });
}
const leadRow = (region: string) => screen.getByText(region, { selector: '.sv2-lead-region' }).closest('.sv2-lead') as HTMLElement;
const leadOn = (region: string) => within(leadRow(region)).getAllByRole('button').find((b) => b.classList.contains('on'))?.textContent;
const tick = () => act(async () => void window.dispatchEvent(new Event('focus')));

describe('team settings sync', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    be = { doc: null, old: false, failPuts: 0, hold: null, puts: [], polls: [] };
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('a member device adopts the team copy, keeps its own name + lastAuthor local, and never PUTs', async () => {
    be.doc = { settings: serverTeam({ utilities: ['Team Util'], regionLead: { HOU: 'Team Lead', DFW: null, OTHER: null } }), rev: 3, updatedAt: 'x', updatedBy: 'Aboud' };
    const f = mockFetch();
    render(<App session={MEMBER} />);
    await waitFor(() => expect(stored()?.utilities).toEqual(['Team Util']));
    const s = stored();
    expect(s.regionLead.HOU).toBe('Team Lead');
    expect(s.lastAuthor).toBe('Anas Member');
    expect(s.authors).toContain('Anas Member');
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    expect(be.puts).toHaveLength(0);
    expect(settingsGets(f).length).toBe(1);
    // A later poll that brings a changed copy is applied too.
    be.doc = { ...be.doc, settings: { ...be.doc.settings, utilities: ['Changed'] }, rev: 4 };
    await tick();
    await waitFor(() => expect(stored()?.utilities).toEqual(['Changed']));
    expect(stored().authors).toContain('Anas Member');
  });

  it('an admin edit sends ONLY the changed part, and says "synced to the team" once it lands', async () => {
    be.doc = { settings: serverTeam(), rev: 1, updatedAt: 'x', updatedBy: 'x' };
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    await openSettings();
    fireEvent.click(within(leadRow('HOU')).getByRole('button', { name: 'Omar Rajab' }));
    expect(screen.getByText('Saving…')).toBeTruthy();
    await waitFor(() => expect(be.puts).toHaveLength(1), { timeout: 3000 });
    expect(be.puts[0]).toEqual({ patch: { regionLead: { HOU: 'Omar Rajab' } } });
    await screen.findByText(/· synced to the team$/);
    expect(be.doc!.settings.regionLead.HOU).toBe('Omar Rajab');
    expect(localStorage.getItem('sowpost.settings.pending')).toBeNull();
  });

  it('a team copy arriving while a patch is pending is applied with the patch kept on top', async () => {
    be.doc = { settings: serverTeam(), rev: 1, updatedAt: 'x', updatedBy: 'x' };
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    await openSettings();
    let open!: () => void;
    be.hold = new Promise<void>((r) => (open = r));
    fireEvent.click(within(leadRow('HOU')).getByRole('button', { name: 'Omar Rajab' }));
    await waitFor(() => expect(be.puts).toHaveLength(1), { timeout: 3000 });

    // Meanwhile another device changed DFW; this device polls before its PUT answers.
    be.doc = { ...be.doc!, settings: { ...be.doc!.settings, regionLead: { ...be.doc!.settings.regionLead, DFW: 'Mohammad Refai' } }, rev: 2 };
    await tick();
    await waitFor(() => expect(leadOn('DFW')).toBe('Mohammad Refai'));
    expect(leadOn('HOU')).toBe('Omar Rajab'); // the pending edit did not flicker back
    expect(JSON.parse(localStorage.getItem('sowpost.settings.pending')!)).toEqual({ regionLead: { HOU: 'Omar Rajab' } });

    await act(async () => open());
    await screen.findByText(/· synced to the team$/);
    expect(be.doc!.settings.regionLead).toMatchObject({ HOU: 'Omar Rajab', DFW: 'Mohammad Refai' });
    expect(leadOn('HOU')).toBe('Omar Rajab');
    expect(leadOn('DFW')).toBe('Mohammad Refai');
  });

  // Review fix 2026-12-18 (must-fix): a second edit used to start a second
  // PUT while the first was still on its way. Each carries the whole pending
  // patch, they can land in either order, and the older one landing last put
  // the older state back on the server and on screen under "synced".
  it('one push at a time: an edit made while a push is on its way waits for it, then goes up', async () => {
    be.doc = { settings: serverTeam(), rev: 1, updatedAt: 'x', updatedBy: 'x' };
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    await openSettings();
    let open!: () => void;
    be.hold = new Promise<void>((r) => (open = r));
    fireEvent.click(within(leadRow('HOU')).getByRole('button', { name: 'Omar Rajab' }));
    await waitFor(() => expect(be.puts).toHaveLength(1), { timeout: 3000 });

    fireEvent.click(within(leadRow('DFW')).getByRole('button', { name: 'Mohammad Refai' }));
    // Well past the debounce: still only the one PUT, and the edit is kept on disk.
    await act(async () => void (await new Promise((r) => setTimeout(r, 1000))));
    expect(be.puts).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem('sowpost.settings.pending')!)).toEqual({ regionLead: { HOU: 'Omar Rajab', DFW: 'Mohammad Refai' } });
    expect(screen.getByText('Saving…')).toBeTruthy();
    // Neither a poll tick nor a page-hide flush starts a second one.
    await tick();
    await act(async () => void window.dispatchEvent(new Event('pagehide')));
    expect(be.puts).toHaveLength(1);

    be.hold = null;
    await act(async () => open());
    await waitFor(() => expect(be.puts).toHaveLength(2), { timeout: 3000 });
    expect(be.puts[1]).toEqual({ patch: { regionLead: { DFW: 'Mohammad Refai' } } });
    await screen.findByText(/· synced to the team$/);
    expect(be.doc!.settings.regionLead).toMatchObject({ HOU: 'Omar Rajab', DFW: 'Mohammad Refai' });
    expect(leadOn('HOU')).toBe('Omar Rajab');
    expect(leadOn('DFW')).toBe('Mohammad Refai');
    expect(localStorage.getItem('sowpost.settings.pending')).toBeNull();
  });

  it('an admin device with customised settings seeds an empty server with them', async () => {
    localStorage.setItem('sowpost.settings', JSON.stringify({ ...defaultSettings(), utilities: ['Local Util'] }));
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(be.puts).toHaveLength(1));
    expect(be.puts[0].patch).toBeUndefined();
    expect(be.puts[0].seed!.utilities).toEqual(['Local Util']);
    expect('lastAuthor' in be.puts[0].seed!).toBe(false);
    await waitFor(() => expect(be.doc?.settings.utilities).toEqual(['Local Util']));
    // This device's copy became the team's: nothing to back up.
    expect(localStorage.getItem('sowpost.settings.presync')).toBeNull();
  });

  it('an admin on the built-in defaults does not seed; its first real edit seeds the whole copy', async () => {
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    await tick();
    expect(be.puts).toHaveLength(0);
    expect(be.doc).toBeNull();

    await openSettings();
    fireEvent.click(within(leadRow('DFW')).getByRole('button', { name: 'No lead' }));
    await waitFor(() => expect(be.puts).toHaveLength(1), { timeout: 3000 });
    expect(be.puts[0].patch).toEqual({ regionLead: { DFW: null } });
    expect(be.puts[0].seed!.regionLead.DFW).toBeNull();
    expect(be.puts[0].seed!.designers).toEqual(defaultSettings().designers);
    await waitFor(() => expect(be.doc?.settings.regionLead.DFW).toBeNull());
  });

  it('a failed settings push shows "Not saved" and is retried on the next tick', async () => {
    be.doc = { settings: serverTeam(), rev: 1, updatedAt: 'x', updatedBy: 'x' };
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    await openSettings();
    be.failPuts = 1;
    fireEvent.click(within(leadRow('HOU')).getByRole('button', { name: 'Omar Rajab' }));
    await waitFor(() => expect(pillTitle()).toMatch(/NOT SAVED/), { timeout: 3000 });
    expect(screen.getByText(/Not saved yet/)).toBeTruthy();
    expect(localStorage.getItem('sowpost.settings.pending')).not.toBeNull();

    await tick();
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    expect(be.puts).toHaveLength(2);
    expect(be.puts[1]).toEqual({ patch: { regionLead: { HOU: 'Omar Rajab' } } });
    expect(be.doc!.settings.regionLead.HOU).toBe('Omar Rajab');
  });

  it('an older server without the settings endpoint: edits stay local, the pill stays green, polling still works', async () => {
    be.old = true;
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pillTitle()).toBe('Team synced'));
    await openSettings();
    fireEvent.click(within(leadRow('HOU')).getByRole('button', { name: 'Omar Rajab' }));
    expect(leadOn('HOU')).toBe('Omar Rajab');
    await screen.findByText(/team sync is not available/, {}, { timeout: 3000 });
    expect(pillTitle()).toBe('Team synced');
    expect(stored().regionLead.HOU).toBe('Omar Rajab');

    // The poll fell back to the four stores and keeps working.
    await tick();
    await tick();
    const last = be.polls[be.polls.length - 1];
    expect(last.etags.settings).toBeUndefined();
    expect(pillTitle()).toBe('Team synced');
  });

  it('a customised device receiving a different team copy keeps a backup; "use it for the team" pushes it', async () => {
    localStorage.setItem('sowpost.settings', JSON.stringify({ ...defaultSettings(), utilities: ['Mine'] }));
    be.doc = { settings: serverTeam({ utilities: ['Team'] }), rev: 5, updatedAt: 'x', updatedBy: 'x' };
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(stored()?.utilities).toEqual(['Team']));
    expect(be.puts).toHaveLength(0); // never overwrites the team copy on its own
    expect(JSON.parse(localStorage.getItem('sowpost.settings.presync')!).utilities).toEqual(['Mine']);

    await openSettings();
    expect(screen.getByText('This device had different settings before team sync was turned on.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Use this device's earlier settings for the team" }));
    expect(screen.queryByText(/had different settings before team sync/)).toBeNull();
    await waitFor(() => expect(be.doc?.settings.utilities).toEqual(['Mine']), { timeout: 3000 });
    expect(be.puts[0].patch!.utilities).toEqual(['Mine']);
    expect(localStorage.getItem('sowpost.settings.presync')).toBeNull();
  });

  it('Discard drops the backup, and a later team copy never writes a new one', async () => {
    localStorage.setItem('sowpost.settings', JSON.stringify({ ...defaultSettings(), utilities: ['Mine'] }));
    be.doc = { settings: serverTeam({ utilities: ['Team'] }), rev: 5, updatedAt: 'x', updatedBy: 'x' };
    mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(stored()?.utilities).toEqual(['Team']));
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(localStorage.getItem('sowpost.settings.presync')).toBeNull();
    be.doc = { ...be.doc!, settings: { ...be.doc!.settings, utilities: ['Team 2'] }, rev: 6 };
    await tick();
    await waitFor(() => expect(stored()?.utilities).toEqual(['Team 2']));
    expect(localStorage.getItem('sowpost.settings.presync')).toBeNull();
    expect(be.puts).toHaveLength(0);
  });
});
