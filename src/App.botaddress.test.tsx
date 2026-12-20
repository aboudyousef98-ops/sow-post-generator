// @vitest-environment jsdom
// Bot API fields reaching the people (2026-12-20). The phone check pins that a
// bot-set `reviewer` shows on the phone project screen (CLAUDE.md parity);
// the rest pin the bot-written card address reaching Compose's Site address:
// the real App against the in-memory fake server; "SOW Bot" is the test
// writing the board row on the server (server.teammate), exactly what
// PATCH /api/bot/v1/projects/:id leaves behind. Rule: lib/botAddress.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardProject, BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { emptyBoard, newProject } from './lib/board';
import { resetDeltaSwitchForTests } from './lib/deltaSwitch';
import { FakeSyncServer } from './lib/__fixtures__/fakeSyncServer';
import { resetClientIdForTests } from './lib/opQueue';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const T0 = '2026-12-01T09:00:00.000Z';

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const project = (id: string, name: string, over: Partial<BoardProject> = {}): BoardProject => ({
  ...newProject(name, 'Aboud Yousef', emptyBoard().labels, T0),
  id,
  ...over,
});
const pill = () => document.querySelector('.status-pill .status-item') as HTMLElement;
const site = () => screen.getByLabelText(/Site address/) as HTMLInputElement;
const poll = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 30));
  });
};
/** SOW Bot's PATCH, as the board row it leaves on the server. */
const botWrites = (server: FakeSyncServer, over: Partial<BoardProject>) =>
  server.teammate('board', (b: BoardState) => ({
    ...b,
    projects: b.projects.map((p) => (p.id === 'p1' ? { ...p, ...over, updatedAt: new Date().toISOString(), updatedBy: 'SOW Bot - Aboud' } : p)),
  }));

async function mount(server: FakeSyncServer) {
  server.install();
  render(<App session={ADMIN} />);
  await waitFor(() => expect(pill().title).toMatch(/^Team synced/));
}

beforeEach(() => {
  localStorage.clear();
  resetSyncEtags();
  resetDeltaSwitchForTests();
  resetClientIdForTests();
  vi.stubGlobal('ResizeObserver', RO);
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetDeltaSwitchForTests();
});

describe('bot card address → Compose Site address', () => {
  it('a draft started from the card opens with the bot address, and no Designed date is stamped for it', async () => {
    const server = new FakeSyncServer({ board: { ...emptyBoard(), projects: [project('p1', 'Martha Thompson', { address: '12 Oak St, Austin, TX' })] } });
    await mount(server);
    const row = screen.getByText('Martha Thompson').closest('tr')!;
    fireEvent.click(within(row).getByTitle('Start a post for this project'));
    expect(site().value).toBe('12 Oak St, Austin, TX');
    // past the 500 ms autosave: the prefill (name + adopted address) is not design work
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(screen.queryByText(/Designed date set to/)).toBeNull();
  });

  it('an open draft fills an empty Site address on the next poll, follows a bot correction, keeps a typed one, and takes an overwrite once', async () => {
    const server = new FakeSyncServer({ board: { ...emptyBoard(), projects: [project('p1', 'Martha Thompson')] } });
    await mount(server);
    fireEvent.click(within(screen.getByText('Martha Thompson').closest('tr')!).getByTitle('Start a post for this project'));
    expect(site().value).toBe('');

    // empty → filled
    botWrites(server, { address: '12 Oak St' });
    await poll();
    await waitFor(() => expect(site().value).toBe('12 Oak St'));

    // still the bot's value → follows the correction
    botWrites(server, { address: '14 Oak St' });
    await poll();
    await waitFor(() => expect(site().value).toBe('14 Oak St'));

    // a person types → theirs; a later plain bot write does not touch it
    fireEvent.change(site(), { target: { value: '99 Typed Rd' } });
    botWrites(server, { address: '16 Oak St' });
    await poll();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(site().value).toBe('99 Typed Rd');

    // overwriteAddress → replaced once
    botWrites(server, { address: '18 Oak St', addressOverwriteAt: new Date().toISOString() });
    await poll();
    await waitFor(() => expect(site().value).toBe('18 Oak St'));
    // the person corrects it again: the same stamp does not fire twice
    fireEvent.change(site(), { target: { value: '20 Typed Rd' } });
    await poll();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(site().value).toBe('20 Typed Rd');
  });
});

describe('phone parity: a bot-set reviewer', () => {
  it('shows on the phone project screen after the next poll', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })));
    const server = new FakeSyncServer({ board: { ...emptyBoard(), projects: [project('p1', 'Martha Thompson')] } });
    server.install();
    render(<App session={ADMIN} />);
    await screen.findByText('Martha Thompson');
    botWrites(server, { reviewer: 'Omar Rajab' });
    await poll();
    fireEvent.click(await screen.findByText('Martha Thompson'));
    fireEvent.click(await screen.findByRole('button', { name: 'Project details' }));
    const label = await screen.findByText('Reviewer', { selector: '.m-detail-label' });
    await waitFor(() => expect(label.closest('.m-detail-row')!.textContent).toContain('Omar Rajab'));
  });
});
