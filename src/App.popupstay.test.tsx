// @vitest-environment jsdom
// Popup fix (2026-12-19) — Aboud: "I wanted to change the status of a project,
// or assign a coordinator, and whenever the cursor is outside the popup box,
// the popup box closes by itself."
//
// It was never the cursor. A background refresh (the roster re-fetch on window
// focus, a teammate's or SOW Bot's board edit, a teammate's saved draft)
// rebuilt BoardTab's column defs, every cell was unmounted and remounted, and
// whatever a cell was holding — an open popup, a half-typed name — went with
// it. These tests pin the target behaviour on BOTH layouts (CLAUDE.md "Phone
// app parity"): a cell popup / phone sheet stays open across refreshes, shows
// live data, and still closes on a pick, an outside click, Escape, or when
// its row disappears.
//
// Local fake backend only (FakeSyncServer) — nothing leaves the process.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { saveCachedUsers } from './lib/auth';
import { emptyBoard, labelsFor, newProject } from './lib/board';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { installFakeViewport } from './lib/__fixtures__/fakeViewport';
import { resetTypingTrackerForTests } from './lib/layoutLatch';
import { resetClientIdForTests } from './lib/opQueue';
import { blankRecord } from './lib/record';
import { defaultSettings } from './lib/storage';
import type { Session, TeamUser } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';
const later = () => new Date(Date.now() + 60_000).toISOString();

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const user = (username: string, displayName: string, role: TeamUser['role'] = 'member'): TeamUser =>
  ({ username, displayName, role, updatedAt: T0 }) as TeamUser;
const ROSTER = [user('aboudyousef', 'Aboud Yousef', 'admin'), user('omar', 'Omar Rajab')];

function project(id: string, name: string): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id };
}
const seedBoard = (): BoardState => ({
  ...emptyBoard(),
  projects: [project('alpha', 'Alpha Project'), project('beta', 'Beta Project')],
});
const STATUS = labelsFor(emptyBoard().labels, 'status');

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}
/** Wait until the fake server has been quiet for a moment (every answer applied). */
async function quiet(server: FakeSyncServer) {
  let n = -1;
  while (n !== server.requests.length) {
    n = server.requests.length;
    await settle(200);
  }
}
/**
 * Let this test's own edit reach the server before the test ends. The board
 * push is debounced by a second; left pending, it would fire into the NEXT
 * test's server and move the shared etag past that test's teammate edit.
 */
async function saved(server: FakeSyncServer) {
  const before = server.puts('board').length;
  await waitFor(() => expect(server.puts('board').length).toBeGreaterThan(before), { timeout: 5000 });
  await quiet(server);
}
async function mount(server: FakeSyncServer) {
  server.install();
  render(<App session={ADMIN} />);
  await waitFor(() => expect(server.gets().length).toBeGreaterThanOrEqual(4));
  await quiet(server);
}
/**
 * The background refresh: the window regains focus, which re-fetches the
 * roster AND runs the same pull the 10-second timer runs.
 */
async function refresh(server: FakeSyncServer) {
  const before = server.requests.length;
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(server.requests.slice(before).some((r) => r.path === 'pollsync')).toBe(true));
  await quiet(server);
}

// ---- what "teammates" do on the server --------------------------------------

/** Omar takes Beta — a change to a row OTHER than the one with the popup. */
function teammateTakesBeta(server: FakeSyncServer) {
  const at = later();
  server.teammate('board', (b) => ({
    ...b,
    projects: b.projects.map((p) => (p.id === 'beta' ? { ...p, coordinator: 'Omar Rajab', updatedAt: at, updatedBy: 'Omar Rajab' } : p)),
    activity: [
      { id: crypto.randomUUID(), projectId: 'beta', actor: 'Omar Rajab', action: 'update', at, changes: { coordinator: { old: '', new: 'Omar Rajab' } } } as BoardState['activity'][number],
      ...b.activity,
    ],
  }));
}
/** Omar saves a Compose draft linked to Beta (the records store). */
function teammateSavesDraftForBeta(server: FakeSyncServer) {
  const at = later();
  server.teammate('records', (rs) => [
    { ...blankRecord('Omar Rajab', defaultSettings()), projectId: 'beta', createdAt: at, updatedAt: at, sf: { customerName: 'Beta Project', installScheduledDate: '', region: 'HOU', source: 'manual' } },
    ...rs,
  ]);
}
/** A new teammate gets an account — the roster really changes. */
function teammateJoins(server: FakeSyncServer) {
  server.users = [...server.users, user('lina', 'Lina Haddad')];
}

// ---- web helpers -------------------------------------------------------------

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLTableRowElement;
const cellButton = (name: string, col: string) =>
  rowOf(name).querySelector(`td[data-column-id="${col}"] button`) as HTMLElement;
const cellText = (name: string, col: string) =>
  rowOf(name).querySelector(`td[data-column-id="${col}"]`)?.textContent ?? '';
const popup = () => document.querySelector('.board-popover') as HTMLElement | null;

function openCellPopup(name: string, col: string): HTMLElement {
  fireEvent.click(cellButton(name, col));
  const p = popup();
  expect(p).not.toBeNull();
  return p as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  resetTypingTrackerForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  vi.stubGlobal('ResizeObserver', RO);
});
afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (window.screen as unknown as Record<string, unknown>).width;
  delete (window.screen as unknown as Record<string, unknown>).height;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetDeltaSwitchForTests();
});

describe('web: a cell popup survives background refreshes', () => {
  it('A — Status popup stays open when the window regains focus and the roster changed', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'status');

    teammateJoins(server);
    await refresh(server);

    // Same DOM node: the cell was updated in place, not rebuilt.
    expect(popup()).toBe(before);
    expect(within(before).getAllByRole('option').length).toBe(STATUS.length);
  });

  it('A2 — SOW coordinator popup stays open on focus, and its list shows the new teammate', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'coordinator');
    expect(within(before).queryByRole('option', { name: /Lina Haddad/ })).toBeNull();

    teammateJoins(server);
    await refresh(server);

    expect(popup()).toBe(before);
    // Live options: the roster inside the OPEN popup is today's.
    const lina = within(before).getByRole('option', { name: /Lina Haddad/ });

    // …and picking still assigns and closes.
    fireEvent.click(lina);
    expect(popup()).toBeNull();
    expect(cellText('Alpha Project', 'coordinator')).toContain('Lina Haddad');
    await saved(server);
  });

  it('A — a roster change written by the Users screen (or another tab) still reaches an open picker on the next focus', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'coordinator');

    // The Users screen saves the roster to the same cache the focus pull
    // writes, and the server then answers with that same list: comparing the
    // cache before/after the pull would see "no change" and never rebuild
    // the pickers.
    const withLina = [...ROSTER, user('lina', 'Lina Haddad')];
    saveCachedUsers(withLina);
    server.users = withLina;
    await refresh(server);

    expect(popup()).toBe(before);
    expect(within(before).getByRole('option', { name: /Lina Haddad/ })).toBeTruthy();
  });

  it('A — a focus that brings nothing new leaves the popup alone too', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'status');
    await refresh(server);
    await refresh(server);
    expect(popup()).toBe(before);
  });

  it('B — Status popup stays open when a teammate changes another project; that row updates behind it', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'status');
    expect(cellText('Beta Project', 'coordinator')).not.toContain('Omar Rajab');

    teammateTakesBeta(server);
    await refresh(server);

    expect(popup()).toBe(before);
    // Not stale: the other row shows the teammate's change.
    expect(cellText('Beta Project', 'coordinator')).toContain('Omar Rajab');
  });

  it('B — a teammate changing the SAME row keeps the popup open and the row current; my pick then wins', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'coordinator');

    const at = later();
    server.teammate('board', (b) => ({
      ...b,
      projects: b.projects.map((p) => (p.id === 'alpha' ? { ...p, coordinator: 'Omar Rajab', updatedAt: at, updatedBy: 'Omar Rajab' } : p)),
    }));
    await refresh(server);

    expect(popup()).toBe(before);
    expect(cellText('Alpha Project', 'coordinator')).toContain('Omar Rajab');
    // The open list marks the teammate's value as the current one.
    expect(within(before).getByRole('option', { name: /Omar Rajab/ }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(within(before).getByRole('button', { name: 'Assign to me' }));
    expect(popup()).toBeNull();
    expect(cellText('Alpha Project', 'coordinator')).toContain('Aboud Yousef');
    await saved(server);
  });

  it('rows shifting under an open popup: it stays on ITS project, and the pick lands there', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const order = () =>
      Array.from(document.querySelectorAll('tr[data-project-id]')).map((tr) => tr.getAttribute('data-project-id'));
    const posBefore = order().indexOf('beta');
    const before = openCellPopup('Beta Project', 'coordinator');

    // A teammate adds a project: it sorts in on top, so Beta's position in
    // the table changes while its popup is open (asserted below).
    const at = later();
    server.teammate('board', (b) => ({
      ...b,
      projects: [{ ...newProject('Gamma Project', 'Omar Rajab', b.labels, at), id: 'gamma' }, ...b.projects],
    }));
    await refresh(server);
    expect(screen.getByText('Gamma Project')).toBeTruthy();
    expect(order().indexOf('beta')).not.toBe(posBefore);

    expect(popup()).toBe(before);
    fireEvent.click(within(before).getByRole('option', { name: /Omar Rajab/ }));
    expect(popup()).toBeNull();
    expect(cellText('Beta Project', 'coordinator')).toContain('Omar Rajab');
    expect(cellText('Gamma Project', 'coordinator')).not.toContain('Omar Rajab');
    expect(cellText('Alpha Project', 'coordinator')).not.toContain('Omar Rajab');
    await saved(server);
    expect(server.board.projects.find((p) => p.id === 'beta')?.coordinator).toBe('Omar Rajab');
    expect(server.board.projects.find((p) => p.id === 'gamma')?.coordinator).toBe('');
  });

  it('B — on the 10-second timer, with no focus event at all', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'coordinator');

    teammateTakesBeta(server);
    await waitFor(() => expect(cellText('Beta Project', 'coordinator')).toContain('Omar Rajab'), {
      timeout: 15_000,
      interval: 250,
    });
    expect(popup()).toBe(before);
  });

  it('C — Status popup stays open when a teammate saves a Compose draft; the Post cell shows it', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const before = openCellPopup('Alpha Project', 'status');
    expect(cellText('Beta Project', 'post')).not.toContain('Draft');

    teammateSavesDraftForBeta(server);
    await refresh(server);

    expect(popup()).toBe(before);
    expect(cellText('Beta Project', 'post')).toContain('Draft');
  });

  it('the row "⋯" menu and the Designed date popup stay open across a refresh', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    fireEvent.click(within(rowOf('Alpha Project')).getByRole('button', { name: 'Row actions' }));
    const menu = popup();
    expect(menu).not.toBeNull();
    teammateTakesBeta(server);
    teammateJoins(server);
    await refresh(server);
    expect(popup()).toBe(menu);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(popup()).toBeNull();

    const date = openCellPopup('Alpha Project', 'designedDate');
    teammateSavesDraftForBeta(server);
    await refresh(server);
    expect(popup()).toBe(date);
    expect(within(date).getByLabelText('Designed date')).toBeTruthy();
  });

  it('E — a half-typed project name keeps its text and focus through a refresh, then saves on Enter', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    fireEvent.click(within(rowOf('Alpha Project')).getByTitle('Alpha Project'));
    const input = screen.getByLabelText('Project name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Alpha Project East' } });

    teammateTakesBeta(server);
    teammateSavesDraftForBeta(server);
    teammateJoins(server);
    await refresh(server);

    const still = screen.getByLabelText('Project name') as HTMLInputElement;
    expect(still).toBe(input);
    expect(still.value).toBe('Alpha Project East');
    expect(document.activeElement).toBe(still);

    fireEvent.keyDown(still, { key: 'Enter' });
    expect(screen.getByTitle('Alpha Project East')).toBeTruthy();
    await quiet(server);
    await waitFor(() => expect(server.board.projects.find((p) => p.id === 'alpha')?.name).toBe('Alpha Project East'), {
      timeout: 5000,
    });
  });
});

describe('web: inline edits and edge cases now that cells persist', () => {
  it('a teammate renaming the SAME project mid-typing does not replace the typed text', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    fireEvent.click(within(rowOf('Alpha Project')).getByTitle('Alpha Project'));
    const input = screen.getByLabelText('Project name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Alpha Project East' } });

    const at = later();
    server.teammate('board', (b) => ({
      ...b,
      projects: b.projects.map((p) => (p.id === 'alpha' ? { ...p, name: 'Alpha Renamed', updatedAt: at, updatedBy: 'Omar Rajab' } : p)),
    }));
    await refresh(server);

    const still = screen.getByLabelText('Project name') as HTMLInputElement;
    expect(still).toBe(input);
    expect(still.value).toBe('Alpha Project East');
    fireEvent.keyDown(still, { key: 'Enter' });
    expect(screen.getByTitle('Alpha Project East')).toBeTruthy();
    await saved(server);
  });

  it('starting a new edit always begins from the current name', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    fireEvent.click(within(rowOf('Alpha Project')).getByTitle('Alpha Project'));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'scrap' } });
    fireEvent.keyDown(screen.getByLabelText('Project name'), { key: 'Escape' });
    fireEvent.click(within(rowOf('Alpha Project')).getByTitle('Alpha Project'));
    expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('Alpha Project');
  });
});

describe('web: a cell popup still closes the ways it always did', () => {
  it('picking an option closes it and applies the choice', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const pop = openCellPopup('Alpha Project', 'coordinator');
    fireEvent.click(within(pop).getByRole('option', { name: /Omar Rajab/ }));
    expect(popup()).toBeNull();
    expect(cellText('Alpha Project', 'coordinator')).toContain('Omar Rajab');
    await saved(server);
  });

  it('picking a status closes it and applies the choice — also after a refresh', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const current = cellText('Alpha Project', 'status');
    const pop = openCellPopup('Alpha Project', 'status');
    teammateTakesBeta(server);
    await refresh(server);
    const other = within(pop)
      .getAllByRole('option')
      .find((o) => o.getAttribute('aria-selected') !== 'true' && o.textContent !== current) as HTMLElement;
    const picked = other.textContent as string;
    fireEvent.click(other);
    expect(popup()).toBeNull();
    // Wherever the row now lives (a status can move it to another section),
    // it carries the picked status — or a gate is asking about exactly it.
    const moved = screen.queryByText('Alpha Project')?.closest('tr');
    const gate = document.querySelector('.modal-overlay');
    expect(moved?.textContent?.includes(picked) || (gate?.textContent ?? '').includes(picked)).toBe(true);
    await saved(server);
  });

  it('a click outside closes it', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    openCellPopup('Alpha Project', 'status');
    await settle(20); // floating-ui arms its outside-press listener after the open
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    expect(popup()).toBeNull();
  });

  it('Escape closes it', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    openCellPopup('Alpha Project', 'coordinator');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(popup()).toBeNull();
  });

  it('moving the mouse off the popup does not close it', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const pop = openCellPopup('Alpha Project', 'status');
    fireEvent.mouseLeave(pop);
    fireEvent.pointerLeave(pop);
    fireEvent.mouseOut(pop);
    fireEvent.mouseMove(document.body);
    fireEvent.mouseOver(rowOf('Beta Project'));
    await settle(100);
    expect(popup()).toBe(pop);
  });

  it('it closes when its row disappears (a teammate deletes the project)', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    openCellPopup('Alpha Project', 'status');

    const at = later();
    server.teammate('board', (b) => ({
      ...b,
      projects: b.projects.map((p) => (p.id === 'alpha' ? { ...p, deletedAt: at, updatedAt: at, updatedBy: 'Omar Rajab' } : p)),
    }));
    await refresh(server);

    expect(screen.queryByText('Alpha Project')).toBeNull();
    expect(popup()).toBeNull();
    expect(screen.getByText('Beta Project')).toBeTruthy();
  });
});

// ---- phone parity -------------------------------------------------------------

const PHONE = { width: 390, height: 844, coarse: true };
const sheet = () => document.querySelector('.m-sheet') as HTMLElement | null;
const phoneRow = (name: string) => screen.getByText(name).closest('tr') as HTMLTableRowElement;

/** Tap cells of the row until the sheet with this title opens. */
function openSheet(name: string, title: string): HTMLElement {
  for (const td of Array.from(phoneRow(name).querySelectorAll('td'))) {
    fireEvent.click(td);
    const s = sheet();
    if (s?.getAttribute('aria-label') === title) return s;
    const scrim = document.querySelector('.m-scrim');
    if (scrim) fireEvent.click(scrim);
  }
  throw new Error(`no "${title}" sheet for ${name}`);
}

describe('phone: the Status and SOW coordinator sheets survive the same refreshes', () => {
  it('Status sheet stays open through roster + board + records refreshes; a pick then applies and closes', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    expect(document.querySelector('.m-app')).not.toBeNull();

    const before = openSheet('Alpha Project', 'Status');
    teammateJoins(server);
    teammateTakesBeta(server);
    teammateSavesDraftForBeta(server);
    await refresh(server);

    expect(sheet()).toBe(before);
    // The board behind the sheet is current.
    expect(phoneRow('Beta Project').textContent).toContain('Omar');

    const grid = before.querySelector('.m-label-grid') as HTMLElement;
    const other = Array.from(grid.querySelectorAll('button')).find((b) => !b.classList.contains('selected')) as HTMLElement;
    const picked = other.textContent as string;
    fireEvent.click(other);
    expect(sheet()?.getAttribute('aria-label')).not.toBe('Status');
    // Applied, or a gate sheet is asking about exactly this change.
    const applied = screen.queryByText('Alpha Project')?.closest('tr')?.textContent?.includes(picked) ?? false;
    expect(applied || (sheet()?.textContent ?? '').includes(picked)).toBe(true);
    await saved(server);
  });

  it('SOW coordinator sheet stays open, lists the new teammate, and a pick assigns and closes', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    const before = openSheet('Alpha Project', 'SOW coordinator');
    expect(within(before).queryByText(/Lina Haddad/)).toBeNull();

    teammateJoins(server);
    teammateTakesBeta(server);
    await refresh(server);

    expect(sheet()).toBe(before);
    const lina = within(before).getByText(/Lina Haddad/);
    fireEvent.click(lina.closest('button') as HTMLElement);
    expect(sheet()).toBeNull();
    expect(phoneRow('Alpha Project').textContent).toMatch(/Lina|LH/);
    await saved(server);
  });

  it('the dim background still closes the sheet after a refresh', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    const before = openSheet('Alpha Project', 'SOW coordinator');
    teammateTakesBeta(server);
    await refresh(server);
    expect(phoneRow('Beta Project').textContent).toContain('Omar');
    expect(sheet()).toBe(before);

    fireEvent.click(document.querySelector('.m-scrim') as HTMLElement);
    expect(sheet()).toBeNull();
  });
});
