// @vitest-environment jsdom
// Phase 3 — phone and web are ONE save path (plan §2.1, CLAUDE.md "Phone app
// parity"). The same edit, made through each layout's REAL UI, must send an
// equivalent /ops body, and both layouts must show the same indicator states
// (web top-bar pill; phone header account button, its strip, and its sheet).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import type { Op } from './lib/deltaOps';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { DELTA_BASE_KEY } from './lib/deltaSync';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { resetClientIdForTests } from './lib/opQueue';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';

type Layout = 'web' | 'phone';

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let online = true;

function project(id: string, name: string): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id };
}
const boardWith = (...projects: BoardProject[]): BoardState => ({ ...emptyBoard(), projects });

function stubLayout(layout: Layout) {
  if (layout === 'phone') {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
    );
  }
}

/** Rate a project through the layout's own UI. */
function rate(layout: Layout, name: string, stars: number) {
  const row = screen.getByText(name).closest('tr')! as HTMLElement;
  const label = `${stars} star${stars === 1 ? '' : 's'}`;
  if (layout === 'web') {
    fireEvent.click(within(row).getByRole('button', { name: label }));
    return;
  }
  fireEvent.click(row.querySelector('.m-cell-stars')!);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Rating' })).getByRole('button', { name: label }));
}

interface Shown {
  label: string;
  detail: string;
  tone: string;
}

/** What the layout's sync indicator shows right now. */
function shown(layout: Layout): Shown {
  if (layout === 'web') {
    const el = document.querySelector('.status-pill .status-item') as HTMLElement;
    const tone = ['ok', 'warn', 'danger', 'off'].find((t) => el.classList.contains(t)) ?? '';
    return { label: el.textContent ?? '', detail: el.title, tone };
  }
  const btn = document.querySelector('.m-account-btn') as HTMLElement;
  const tone = ['ok', 'warn', 'danger', 'off'].find((t) => btn.classList.contains(t)) ?? '';
  const label = (btn.getAttribute('aria-label') ?? '').replace(/^Account — /, '');
  // A loud state shows its label beside the avatar too (colour is never the only signal).
  const beside = btn.querySelector('.m-account-label')?.textContent;
  if (tone === 'warn' || tone === 'danger') expect(beside).toBe(label);
  // The account sheet: same label, the full sentence.
  fireEvent.click(btn);
  const sheet = document.querySelector('.m-account-status') as HTMLElement;
  const sheetLabel = sheet.querySelector('.m-account-status-label')!.textContent ?? '';
  const detail = sheet.querySelector('.m-account-detail')!.textContent ?? '';
  expect(sheetLabel).toBe(label);
  fireEvent.click(document.querySelector('.m-scrim')!);
  return { label, detail, tone };
}

/** The label only — no DOM changes, so it is safe inside waitFor (whose observer re-runs on every mutation). */
function labelOf(layout: Layout): string {
  if (layout === 'web') return (document.querySelector('.status-pill .status-item') as HTMLElement)?.textContent ?? '';
  return ((document.querySelector('.m-account-btn') as HTMLElement)?.getAttribute('aria-label') ?? '').replace(/^Account — /, '');
}

/** The phone's strip above every screen (loud states only). */
const phoneBanner = () => document.querySelector('.m-sync-banner')?.textContent ?? null;

/** An /ops body without the random parts (op ids, activity ids and times). */
function normalise(body: { store: string; ops: Op[] }) {
  return {
    store: body.store,
    ops: body.ops.map((o) => {
      const { id: _id, ...rest } = o;
      void _id;
      if (rest.kind === 'activity') {
        return {
          ...rest,
          entries: rest.entries.map((e) => {
            const { id: _e, at: _a, ...keep } = e;
            void _e;
            void _a;
            return keep;
          }),
        };
      }
      return rest;
    }),
  };
}

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  online = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  vi.stubGlobal('ResizeObserver', RO);
  localStorage.setItem('sowpost.deltaSync', 'on');
  localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
});
afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (navigator as unknown as Record<string, unknown>).onLine;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetDeltaSwitchForTests();
});

async function mount(layout: Layout) {
  stubLayout(layout);
  const server = new FakeSyncServer({ board: boardWith(project('p1', 'Martha Thompson'), project('p2', 'Karan Staggers')) });
  server.install();
  render(<App session={ADMIN} />);
  if (layout === 'phone') await waitFor(() => expect(document.querySelector('.m-tabbar')).not.toBeNull());
  else expect(document.querySelector('.m-tabbar')).toBeNull();
  await waitFor(() => expect(labelOf(layout)).toBe('Synced'));
  expect(shown(layout).tone).toBe('ok');
  return server;
}

/** Runs one scenario in a layout and records the /ops body + every indicator state on the way. */
async function scenario(layout: Layout) {
  const server = await mount(layout);
  const states: Record<string, Shown> = {};
  const banners: Record<string, string | null> = {};

  // 1. One edit, answer held: "Saving…".
  server.holdOps = true;
  rate(layout, 'Martha Thompson', 3);
  await waitFor(() => expect(server.opsRequests('board')).toHaveLength(1));
  await waitFor(() => expect(labelOf(layout)).toBe('Saving…'));
  states.saving = shown(layout);
  const body = server.opsRequests('board')[0];
  await act(async () => server.releaseOps());
  await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(3));
  await waitFor(() => expect(labelOf(layout)).toBe('Synced'));
  states.synced = shown(layout);

  // 2. Offline: the edit waits, "Offline · 1 waiting".
  online = false;
  server.network = false;
  await act(async () => {
    window.dispatchEvent(new Event('offline'));
  });
  rate(layout, 'Karan Staggers', 2);
  await settle(700); // past the debounce: nothing can go
  await waitFor(() => expect(labelOf(layout)).toBe('Offline · 1 waiting'));
  states.offline = shown(layout);
  banners.offline = phoneBanner();

  // 3. Back online: sent, "Synced".
  online = true;
  server.network = true;
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 30));
  });
  await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p2')!.rating).toBe(2));
  await waitFor(() => expect(labelOf(layout)).toBe('Synced'));

  // 4. The server fails the send: "Not saved · 1 waiting".
  server.opsStatusQueue = [503];
  rate(layout, 'Martha Thompson', 1); // (4+ stars asks for a reason first)
  await waitFor(() => expect(labelOf(layout)).toBe('Not saved · 1 waiting'));
  states.notSaved = shown(layout);
  banners.notSaved = phoneBanner();
  // The tick retries and it lands.
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 30));
  });
  await waitFor(() => expect(server.board.projects.find((p) => p.id === 'p1')!.rating).toBe(1));
  await waitFor(() => expect(labelOf(layout)).toBe('Synced'));

  // Nothing ever went as a whole store.
  expect(server.puts()).toHaveLength(0);
  return { body, states, banners };
}

describe('phone and web: one save path', () => {
  it('the same rating edit sends an equivalent /ops body and shows the same indicator states', async () => {
    const web = await scenario('web');
    cleanup();
    vi.unstubAllGlobals();
    vi.stubGlobal('ResizeObserver', RO);
    localStorage.clear();
    localStorage.setItem('sowpost.deltaSync', 'on');
    localStorage.setItem(DELTA_BASE_KEY, JSON.stringify({ board: true, records: true, ahjs: true, extrawork: true }));
    resetSyncEtags();
    resetDeltaSwitchForTests();
    const phone = await scenario('phone');

    // The op: same store, kind, collection, row, paths and values.
    const w = normalise(web.body);
    const p = normalise(phone.body);
    expect(w.ops.find((o) => o.kind === 'set')).toMatchObject({ kind: 'set', coll: 'projects', rowId: 'p1' });
    expect(p).toEqual(w);

    // The indicator: identical label, sentence and tone in every state.
    expect(phone.states).toEqual(web.states);
    expect(web.states.saving).toMatchObject({ label: 'Saving…', tone: 'off' });
    expect(web.states.offline).toMatchObject({ label: 'Offline · 1 waiting', tone: 'warn' });
    expect(web.states.offline.detail).toMatch(/waiting for a connection/);
    expect(web.states.notSaved).toMatchObject({ label: 'Not saved · 1 waiting', tone: 'danger' });

    // The phone's strip above every screen says the same thing in a line.
    expect(phone.banners.offline).toMatch(/^Offline · 1 waiting/);
    expect(phone.banners.notSaved).toMatch(/^Not saved · 1 waiting/);
  });
});
