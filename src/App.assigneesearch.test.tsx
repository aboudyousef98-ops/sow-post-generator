// @vitest-environment jsdom
// Assignee search (2026-12-19) — Aboud: "when I want to assign a coordinator,
// the list is now getting bigger and bigger since we are adding more people.
// So let's add a small search bar there … add this for any assignee column
// that we add."
//
// Every assignee / person picker has a search box on top, on BOTH layouts
// (CLAUDE.md "Phone app parity"):
//   web   — SOW coordinator, Reviewer, SVT partner, a team-added Person
//           column, and the bulk bar's "Set coordinator";
//   phone — the SOW coordinator sheet, and the Reviewer / SVT partner /
//           team-added Person sheets of the project detail.
// Pinned here: filtering, picking a filtered person, the no-match message,
// reset on reopen, keyboard use on the web, the un-filtered "Assign to me" /
// "Unassigned" rows, and staying open — search text included — across a
// background refresh (the popup fix of the same day must not regress).
//
// Local fake backend only (FakeSyncServer) — nothing leaves the process.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import type { BoardField } from './lib/boardFields';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { installFakeViewport } from './lib/__fixtures__/fakeViewport';
import { resetTypingTrackerForTests } from './lib/layoutLatch';
import { resetClientIdForTests } from './lib/opQueue';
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
const ROSTER = [
  user('aboudyousef', 'Aboud Yousef', 'admin'),
  user('anas', 'Anas Khalil'),
  // An apostrophe in a name: the search must not care about it.
  user('darcy', "D'Arcy Stone"),
  user('layla', 'Layla Haddad'),
  user('refai', 'Mohammad Refai'),
  user('omar', 'Omar Rajab'),
  user('sara', 'Sara Al Najjar'),
];
const NAMES = ROSTER.map((u) => u.displayName);

/** A team-added Person column. */
const SITE_LEAD: BoardField = {
  id: 'f_sitelead1',
  label: 'Site lead',
  type: 'people',
  createdBy: 'Aboud Yousef',
  createdAt: T0,
  updatedAt: T0,
};

function project(id: string, name: string, over: Partial<BoardProject> = {}): BoardProject {
  return { ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0), id, ...over };
}
const seedBoard = (): BoardState => ({
  ...emptyBoard(),
  fields: [SITE_LEAD],
  projects: [
    project('alpha', 'Alpha Project'),
    project('beta', 'Beta Project'),
    // In Pre-Design: the only section with the SVT partner column.
    project('pre', 'Pre Project', { statusId: 'status-predesign', preDesignStatusId: 'predesign-working', svtPartner: '' }),
  ],
});

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}
async function quiet(server: FakeSyncServer) {
  let n = -1;
  while (n !== server.requests.length) {
    n = server.requests.length;
    await settle(200);
  }
}
async function mount(server: FakeSyncServer) {
  server.install();
  render(<App session={ADMIN} />);
  await waitFor(() => expect(server.gets().length).toBeGreaterThanOrEqual(4));
  await quiet(server);
}
/** The background refresh: window focus re-fetches the roster and runs the poll. */
async function refresh(server: FakeSyncServer) {
  const before = server.requests.length;
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(server.requests.slice(before).some((r) => r.path === 'pollsync')).toBe(true));
  await quiet(server);
}
/** Let this test's own edit reach the server, so it cannot leak into the next test. */
async function saved(server: FakeSyncServer) {
  const before = server.puts('board').length;
  await waitFor(() => expect(server.puts('board').length).toBeGreaterThan(before), { timeout: 5000 });
  await quiet(server);
}
/** A teammate edits another row AND a new teammate joins — a refresh that brings both. */
function teammatesChangeThings(server: FakeSyncServer) {
  const at = later();
  server.teammate('board', (b) => ({
    ...b,
    projects: b.projects.map((p) => (p.id === 'beta' ? { ...p, coordinator: 'Omar Rajab', updatedAt: at, updatedBy: 'Omar Rajab' } : p)),
  }));
  server.users = [...server.users, user('omran', 'Omran Saleh')];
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

// ---- web ----------------------------------------------------------------------

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLTableRowElement;
const cell = (name: string, col: string) => rowOf(name).querySelector(`td[data-column-id="${col}"]`) as HTMLElement;
const popup = () => document.querySelector('.board-popover') as HTMLElement | null;
const searchOf = (p: HTMLElement) => within(p).getByRole('combobox') as HTMLInputElement;
const people = (p: HTMLElement) => within(p).queryAllByRole('option').map((o) => (o.textContent ?? '').replace(/^[A-Z]{1,2} /, ''));
const type = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });

function openPicker(name: string, col: string): HTMLElement {
  fireEvent.click(cell(name, col).querySelector('button') as HTMLElement);
  const p = popup();
  expect(p).not.toBeNull();
  return p as HTMLElement;
}

/** The four web cell pickers: row, column id, the picker's name, and whether "Assign to me" shows. */
const WEB_PICKERS = [
  { title: 'SOW coordinator', row: 'Alpha Project', col: 'coordinator', label: 'SOW coordinator', clear: 'Unassigned' },
  { title: 'Reviewer', row: 'Alpha Project', col: 'reviewer', label: 'Reviewer', clear: 'Unassigned' },
  { title: 'SVT partner', row: 'Pre Project', col: 'svtPartner', label: 'SVT partner', clear: 'Unassigned' },
  { title: 'team-added Person column', row: 'Alpha Project', col: SITE_LEAD.id, label: 'Site lead', clear: null },
] as const;

describe.each(WEB_PICKERS)('web: $title picker has a search box', ({ row, col, label, clear }) => {
  it('filters as you type, says so when nobody matches, and clearing brings everyone back', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const p = openPicker(row, col);
    const search = searchOf(p);

    // The search box is named after its column, and the cursor starts in it.
    expect(search.getAttribute('aria-label')).toBe(`Search ${label}`);
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(within(p).getByRole('listbox', { name: label })).toBeTruthy();
    expect(people(p)).toEqual(NAMES);

    // Partial, case-insensitive.
    type(search, 'RA');
    expect(people(p)).toEqual(['Omar Rajab', 'Sara Al Najjar']);
    // Apostrophes do not matter.
    type(search, 'darcy');
    expect(people(p)).toEqual(["D'Arcy Stone"]);

    // Nobody: a clear message, and the clear row is still there.
    type(search, 'zzz');
    expect(people(p)).toEqual([]);
    expect(within(p).getByRole('status').textContent).toBe('No one matches “zzz”');
    if (clear) expect(within(p).getByRole('button', { name: clear })).toBeTruthy();

    type(search, '');
    expect(people(p)).toEqual(NAMES);
    expect(within(p).queryByRole('status')).toBeNull();
  });

  it('picking a filtered person assigns them and closes; reopening starts with an empty search', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    let p = openPicker(row, col);
    type(searchOf(p), 'layla');
    fireEvent.click(within(p).getByRole('option', { name: /Layla Haddad/ }));

    expect(popup()).toBeNull();
    expect(cell(row, col).textContent).toContain('Layla Haddad');
    // Nobody else's row was touched.
    expect(rowOf('Beta Project').textContent).not.toContain('Layla Haddad');

    p = openPicker(row, col);
    expect(searchOf(p).value).toBe('');
    expect(people(p)).toEqual(NAMES);
    expect(within(p).getByRole('option', { name: /Layla Haddad/ }).getAttribute('aria-selected')).toBe('true');

    // Closing with text typed, then reopening, also starts clean.
    type(searchOf(p), 'om');
    fireEvent.keyDown(searchOf(p), { key: 'Escape' });
    expect(popup()).toBeNull();
    p = openPicker(row, col);
    expect(searchOf(p).value).toBe('');
    await saved(server);
    const stored = server.board.projects.find((x) => x.name === row) as unknown as Record<string, unknown>;
    expect(stored[col]).toBe('Layla Haddad');
  });

  it('stays open — search text and filtered list included — across a background refresh', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const p = openPicker(row, col);
    const search = searchOf(p);
    type(search, 'om');
    expect(people(p)).toEqual(['Omar Rajab']);

    teammatesChangeThings(server);
    await refresh(server);

    expect(popup()).toBe(p);
    expect(searchOf(p)).toBe(search);
    expect(search.value).toBe('om');
    expect(document.activeElement).toBe(search);
    // Live: the teammate who just joined matches the search already typed.
    expect(people(p)).toEqual(['Omar Rajab', 'Omran Saleh']);
    expect(cell('Beta Project', 'coordinator').textContent).toContain('Omar Rajab');

    fireEvent.click(within(p).getByRole('option', { name: /Omran Saleh/ }));
    expect(popup()).toBeNull();
    expect(cell(row, col).textContent).toContain('Omran Saleh');
    await saved(server);
  });
});

describe('web: keyboard and the rows outside the filter', () => {
  it('Enter picks the first match while searching; with an empty box it picks nobody', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    let p = openPicker('Alpha Project', 'coordinator');

    // Empty box: Enter must not assign whoever happens to be first.
    fireEvent.keyDown(searchOf(p), { key: 'Enter' });
    expect(popup()).toBe(p);
    expect(cell('Alpha Project', 'coordinator').textContent).toBe('—');

    type(searchOf(p), 'ra');
    const first = within(p).getByRole('option', { name: /Omar Rajab/ });
    expect(first.className).toContain('cursor');
    expect(searchOf(p).getAttribute('aria-activedescendant')).toBe(first.id);
    fireEvent.keyDown(searchOf(p), { key: 'Enter' });
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', 'coordinator').textContent).toContain('Omar Rajab');

    // No match: Enter does nothing and the picker stays.
    p = openPicker('Alpha Project', 'coordinator');
    type(searchOf(p), 'zzz');
    fireEvent.keyDown(searchOf(p), { key: 'Enter' });
    expect(popup()).toBe(p);
    expect(cell('Alpha Project', 'coordinator').textContent).toContain('Omar Rajab');
    await saved(server);
  });

  it('↓ / ↑ move the highlight through the people shown, wrapping, and Enter picks it', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const p = openPicker('Alpha Project', 'reviewer');
    const search = searchOf(p);
    const highlighted = () => p.querySelector('.board-menu-item.cursor')?.textContent?.replace(/^[A-Z]{1,2} /, '') ?? null;

    expect(highlighted()).toBeNull();
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(highlighted()).toBe('Aboud Yousef');
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(highlighted()).toBe('Sara Al Najjar');

    type(search, 'ha la');
    expect(people(p)).toEqual(['Layla Haddad']);
    type(search, 'ra');
    expect(highlighted()).toBe('Omar Rajab');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(highlighted()).toBe('Sara Al Najjar');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(highlighted()).toBe('Omar Rajab');
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(highlighted()).toBe('Sara Al Najjar');

    fireEvent.keyDown(search, { key: 'Enter' });
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', 'reviewer').textContent).toContain('Sara Al Najjar');
    await saved(server);
  });

  it('a Space typed in the search box is just a space — it does not pick the row up for dragging', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    for (const col of ['coordinator', 'reviewer', SITE_LEAD.id]) {
      const p = openPicker('Alpha Project', col);
      const search = searchOf(p);
      // fireEvent returns false when something called preventDefault — which
      // is what swallowed the space (dnd-kit's keyboard sensor on the row).
      expect(fireEvent.keyDown(search, { key: ' ', code: 'Space' })).toBe(true);
      expect(document.querySelector('.board-row-dragging')).toBeNull();
      type(search, 'sara al');
      expect(people(p)).toEqual(['Sara Al Najjar']);
      expect(popup()).toBe(p);
      fireEvent.keyDown(search, { key: 'Escape' });
      expect(popup()).toBeNull();
    }
    // The same for a project name being edited in place.
    fireEvent.click(within(rowOf('Alpha Project')).getByTitle('Alpha Project'));
    expect(fireEvent.keyDown(screen.getByLabelText('Project name'), { key: ' ', code: 'Space' })).toBe(true);
    expect(document.querySelector('.board-row-dragging')).toBeNull();
  });

  it('an Enter that only commits an IME composition picks nobody', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const p = openPicker('Alpha Project', 'coordinator');
    type(searchOf(p), 'om');
    fireEvent.keyDown(searchOf(p), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(searchOf(p), { key: 'Enter', keyCode: 229 });
    expect(popup()).toBe(p);
    expect(cell('Alpha Project', 'coordinator').textContent).toBe('—');
  });

  it('a highlight chosen with the arrows is dropped, not moved, when that person leaves the list', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    const p = openPicker('Alpha Project', 'coordinator');
    const search = searchOf(p);
    type(search, 'ra');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(p.querySelector('.board-menu-item.cursor')?.textContent).toContain('Sara Al Najjar');

    // Sara's account is removed while the picker is open.
    server.users = server.users.filter((u) => u.username !== 'sara');
    await refresh(server);
    expect(popup()).toBe(p);
    expect(people(p)).toEqual(['Omar Rajab']);
    expect(p.querySelector('.board-menu-item.cursor')).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(popup()).toBe(p);
    expect(cell('Alpha Project', 'coordinator').textContent).toBe('—');

    // An arrow press chooses again, and Enter then assigns that person.
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(cell('Alpha Project', 'coordinator').textContent).toContain('Omar Rajab');
    await saved(server);
  });

  it('on a touch device with the web layout, the search box is not focused on open (no surprise keyboard)', async () => {
    installFakeViewport({ width: 1180, height: 820, coarse: true });
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    expect(document.querySelector('.m-app')).toBeNull();
    const p = openPicker('Alpha Project', 'coordinator');
    await settle(100);
    expect(document.activeElement).not.toBe(searchOf(p));
    // Tapping into it and typing works as everywhere else.
    type(searchOf(p), 'layla');
    expect(people(p)).toEqual(['Layla Haddad']);
  });

  it('Escape and an outside click still close it, with text typed', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    let p = openPicker('Alpha Project', 'coordinator');
    type(searchOf(p), 'om');
    fireEvent.keyDown(searchOf(p), { key: 'Escape' });
    expect(popup()).toBeNull();

    p = openPicker('Alpha Project', 'coordinator');
    type(searchOf(p), 'om');
    await settle(20);
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', 'coordinator').textContent).toBe('—');
  });

  it('"Assign to me" and "Unassigned" stay reachable whatever is typed', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    let p = openPicker('Alpha Project', 'coordinator');
    type(searchOf(p), 'zzz');
    fireEvent.click(within(p).getByRole('button', { name: 'Assign to me' }));
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', 'coordinator').textContent).toContain('Aboud Yousef');

    p = openPicker('Alpha Project', 'coordinator');
    type(searchOf(p), 'omar');
    fireEvent.click(within(p).getByRole('button', { name: 'Unassigned' }));
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', 'coordinator').textContent).toBe('—');
    await saved(server);
  });

  it('a team-added Person column keeps its "Clear" row and its click-again-to-clear rule', async () => {
    const server = new FakeSyncServer({
      board: { ...seedBoard(), projects: seedBoard().projects.map((x) => (x.id === 'alpha' ? { ...x, [SITE_LEAD.id]: 'Omar Rajab' } : x)) },
      users: ROSTER,
    });
    await mount(server);
    let p = openPicker('Alpha Project', SITE_LEAD.id);
    type(searchOf(p), 'zzz');
    fireEvent.click(within(p).getByRole('button', { name: 'Clear' }));
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', SITE_LEAD.id).textContent).toBe('—');

    p = openPicker('Alpha Project', SITE_LEAD.id);
    expect(within(p).queryByRole('button', { name: 'Clear' })).toBeNull();
    type(searchOf(p), 'anas');
    fireEvent.click(within(p).getByRole('option', { name: /Anas Khalil/ }));
    // Enter on the person already assigned CONFIRMS — it must not erase them.
    p = openPicker('Alpha Project', SITE_LEAD.id);
    type(searchOf(p), 'anas');
    fireEvent.keyDown(searchOf(p), { key: 'Enter' });
    expect(popup()).toBeNull();
    expect(cell('Alpha Project', SITE_LEAD.id).textContent).toContain('Anas Khalil');
    // Clicking the current person again still clears, as it always did.
    p = openPicker('Alpha Project', SITE_LEAD.id);
    type(searchOf(p), 'anas');
    fireEvent.click(within(p).getByRole('option', { name: /Anas Khalil/ }));
    expect(cell('Alpha Project', SITE_LEAD.id).textContent).toBe('—');
    await saved(server);
  });

  it('someone no longer on the roster is still listed while assigned, and is searchable', async () => {
    const server = new FakeSyncServer({
      board: { ...seedBoard(), projects: seedBoard().projects.map((x) => (x.id === 'alpha' ? { ...x, coordinator: 'Former Person' } : x)) },
      users: ROSTER,
    });
    await mount(server);
    const p = openPicker('Alpha Project', 'coordinator');
    expect(people(p)[0]).toBe('Former Person');
    type(searchOf(p), 'former');
    expect(people(p)).toEqual(['Former Person']);
  });

  it('the bulk bar\'s "Set coordinator" has the same search', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    fireEvent.click(within(rowOf('Alpha Project')).getByRole('checkbox'));
    fireEvent.click(within(rowOf('Beta Project')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Set coordinator/ }));
    const p = popup() as HTMLElement;
    const search = searchOf(p);
    expect(search.getAttribute('aria-label')).toBe('Search Set coordinator');

    type(search, 'zzz');
    expect(within(p).getByRole('status').textContent).toBe('No one matches “zzz”');
    type(search, 'refai');
    expect(people(p)).toEqual(['Mohammad Refai']);
    fireEvent.click(within(p).getByRole('option', { name: /Mohammad Refai/ }));

    expect(cell('Alpha Project', 'coordinator').textContent).toContain('Mohammad Refai');
    expect(cell('Beta Project', 'coordinator').textContent).toContain('Mohammad Refai');
    expect(cell('Pre Project', 'coordinator').textContent).not.toContain('Mohammad Refai');
    await saved(server);
  });

  it('pickers that are not about people get no search box', async () => {
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    for (const col of ['status', 'designedDate', 'phase']) {
      const p = openPicker('Alpha Project', col);
      expect(within(p).queryByRole('combobox')).toBeNull();
      expect(p.querySelector('.board-people-search')).toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(popup()).toBeNull();
    }
  });
});

// ---- phone parity -------------------------------------------------------------

const PHONE = { width: 390, height: 844, coarse: true };
const sheet = (title: string) => screen.getByRole('dialog', { name: title });
const anySheet = () => document.querySelector('.m-sheet') as HTMLElement | null;
const phoneRow = (name: string) => screen.getByText(name).closest('tr') as HTMLTableRowElement;
const phoneSearch = (s: HTMLElement) => s.querySelector('.m-people-search input') as HTMLInputElement;
const phonePeople = (s: HTMLElement) =>
  Array.from(s.querySelectorAll('.m-people .m-sheet-list .m-sheet-item')).map((b) => (b.textContent ?? '').replace(/^[A-Z]{1,2}(?=[A-Z])/, ''));

/** Tap cells of an active row until the SOW coordinator sheet opens. */
function openCoordinatorSheet(name: string): HTMLElement {
  for (const td of Array.from(phoneRow(name).querySelectorAll('td'))) {
    fireEvent.click(td);
    if (anySheet()?.getAttribute('aria-label') === 'SOW coordinator') return anySheet() as HTMLElement;
    const scrim = document.querySelector('.m-scrim');
    if (scrim) fireEvent.click(scrim);
  }
  throw new Error(`no SOW coordinator sheet for ${name}`);
}
const detailRow = (label: string) =>
  [...sheet('Project details').querySelectorAll('.m-detail-row')].find(
    (r) => r.querySelector('.m-detail-label')?.textContent === label,
  ) as HTMLElement;
/** An active row's detail sheet (via its row menu), then the editor of one of its rows. */
function openActiveDetailEditor(name: string, rowLabel: string): HTMLElement {
  fireEvent.click(within(phoneRow(name)).getAllByRole('cell')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Project details' }));
  fireEvent.click(detailRow(rowLabel));
  return sheet(rowLabel);
}
/** A Pre-Design row's detail sheet (from its card), then the SVT partner editor. */
function openPartnerEditor(name: string): HTMLElement {
  const card = document.querySelector('.m-predesign') as HTMLElement;
  if (!card.querySelector('.m-done-list')) fireEvent.click(within(card).getAllByRole('button')[0]);
  fireEvent.click(within(card).getByRole('button', { name }));
  fireEvent.click(detailRow('SVT partner'));
  return sheet('SVT partner');
}
const serverRow = (server: FakeSyncServer, id: string) =>
  server.board.projects.find((p) => p.id === id) as unknown as Record<string, unknown>;

describe('phone: the SOW coordinator sheet has a search box', () => {
  it('filters, says so when nobody matches, clears, and never opens the keyboard by itself', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);
    expect(document.querySelector('.m-app')).not.toBeNull();

    const s = openCoordinatorSheet('Alpha Project');
    const search = phoneSearch(s);
    expect(search.getAttribute('aria-label')).toBe('Search SOW coordinator');
    // Not focused on open: that would throw the keyboard over the sheet.
    expect(document.activeElement).not.toBe(search);
    expect(phonePeople(s)).toEqual(NAMES);

    type(search, 'RA');
    expect(phonePeople(s)).toEqual(['Omar Rajab', 'Sara Al Najjar']);
    type(search, 'darcy');
    expect(phonePeople(s)).toEqual(["D'Arcy Stone"]);

    type(search, 'zzz');
    expect(phonePeople(s)).toEqual([]);
    expect(within(s).getByRole('status').textContent).toBe('No one matches “zzz”');
    expect(within(s).getByRole('button', { name: 'Assign to me' })).toBeTruthy();
    expect(within(s).getByRole('button', { name: 'Unassigned' })).toBeTruthy();

    type(search, '');
    expect(phonePeople(s)).toEqual(NAMES);
    expect(within(s).queryByRole('status')).toBeNull();
  });

  it('picking a filtered person assigns and closes; reopening starts with an empty search', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    let s = openCoordinatorSheet('Alpha Project');
    type(phoneSearch(s), 'layla');
    fireEvent.click(within(s).getByRole('button', { name: /Layla Haddad/ }));
    expect(anySheet()).toBeNull();
    expect(phoneRow('Alpha Project').textContent).toMatch(/Layla|LH/);
    await saved(server);
    expect(serverRow(server, 'alpha').coordinator).toBe('Layla Haddad');
    expect(serverRow(server, 'beta').coordinator).toBe('');

    s = openCoordinatorSheet('Alpha Project');
    expect(phoneSearch(s).value).toBe('');
    expect(phonePeople(s)).toEqual(NAMES);
    expect(within(s).getByRole('button', { name: /Layla Haddad/ }).getAttribute('aria-current')).toBe('true');

    // The un-filtered rows work with text typed.
    type(phoneSearch(s), 'zzz');
    fireEvent.click(within(s).getByRole('button', { name: 'Unassigned' }));
    expect(anySheet()).toBeNull();
    await saved(server);
    expect(serverRow(server, 'alpha').coordinator).toBe('');
  });

  it('the keyboard\'s Go picks the first match while searching, never with an empty box', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    const s = openCoordinatorSheet('Alpha Project');
    fireEvent.keyDown(phoneSearch(s), { key: 'Enter' });
    expect(anySheet()).toBe(s);
    type(phoneSearch(s), 'zzz');
    fireEvent.keyDown(phoneSearch(s), { key: 'Enter' });
    expect(anySheet()).toBe(s);

    type(phoneSearch(s), 'refai');
    fireEvent.keyDown(phoneSearch(s), { key: 'Enter' });
    expect(anySheet()).toBeNull();
    await saved(server);
    expect(serverRow(server, 'alpha').coordinator).toBe('Mohammad Refai');
  });

  it('stays open — search text and filtered list included — across a background refresh', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    const s = openCoordinatorSheet('Alpha Project');
    const search = phoneSearch(s);
    type(search, 'om');
    expect(phonePeople(s)).toEqual(['Omar Rajab']);

    teammatesChangeThings(server);
    await refresh(server);

    expect(anySheet()).toBe(s);
    expect(phoneSearch(s)).toBe(search);
    expect(search.value).toBe('om');
    expect(phonePeople(s)).toEqual(['Omar Rajab', 'Omran Saleh']);
    expect(phoneRow('Beta Project').textContent).toContain('Omar');

    fireEvent.click(within(s).getByRole('button', { name: /Omran Saleh/ }));
    expect(anySheet()).toBeNull();
    await saved(server);
    expect(serverRow(server, 'alpha').coordinator).toBe('Omran Saleh');
  });
});

describe('phone: the Reviewer, SVT partner and team-added Person sheets have the same search', () => {
  it.each([
    { title: 'Reviewer', key: 'reviewer' },
    { title: 'Site lead', key: SITE_LEAD.id },
  ])('$title: filter, no match, pick, reset on reopen, and through a refresh', async ({ title, key }) => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    let s = openActiveDetailEditor('Alpha Project', title);
    let search = phoneSearch(s);
    expect(search.getAttribute('aria-label')).toBe(`Search ${title}`);
    expect(phonePeople(s)).toEqual(NAMES);

    type(search, 'zzz');
    expect(phonePeople(s)).toEqual([]);
    expect(within(s).getByRole('status').textContent).toBe('No one matches “zzz”');
    expect(within(s).getByRole('button', { name: title === 'Reviewer' ? 'Unassigned' : 'Clear' })).toBeTruthy();

    type(search, 'om');
    expect(phonePeople(s)).toEqual(['Omar Rajab']);
    teammatesChangeThings(server);
    await refresh(server);
    s = sheet(title);
    expect(phoneSearch(s)).toBe(search);
    expect(search.value).toBe('om');
    expect(phonePeople(s)).toEqual(['Omar Rajab', 'Omran Saleh']);

    fireEvent.click(within(s).getByRole('button', { name: /Omran Saleh/ }));
    await saved(server);
    expect(serverRow(server, 'alpha')[key]).toBe('Omran Saleh');
    expect(serverRow(server, 'beta')[key] ?? '').toBe('');

    // Back on the detail sheet; the editor reopens with an empty search.
    fireEvent.click(detailRow(title));
    s = sheet(title);
    search = phoneSearch(s);
    expect(search.value).toBe('');
    expect(phonePeople(s)).toContain('Layla Haddad');
  });

  it('SVT partner: filter, no match, pick, and through a refresh', async () => {
    installFakeViewport(PHONE);
    const server = new FakeSyncServer({ board: seedBoard(), users: ROSTER });
    await mount(server);

    let s = openPartnerEditor('Pre Project');
    const search = phoneSearch(s);
    expect(search.getAttribute('aria-label')).toBe('Search SVT partner');
    type(search, 'zzz');
    expect(within(s).getByRole('status').textContent).toBe('No one matches “zzz”');

    type(search, 'sara');
    expect(phonePeople(s)).toEqual(['Sara Al Najjar']);
    teammatesChangeThings(server);
    await refresh(server);
    s = sheet('SVT partner');
    expect(phoneSearch(s)).toBe(search);
    expect(search.value).toBe('sara');

    fireEvent.click(within(s).getByRole('button', { name: /Sara Al Najjar/ }));
    await saved(server);
    expect(serverRow(server, 'pre').svtPartner).toBe('Sara Al Najjar');
  });
});
