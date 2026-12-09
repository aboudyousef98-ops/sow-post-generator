// @vitest-environment jsdom
// Admin → Settings → Bots, and the reserved-name refusal in Admin → Users.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BOTS, isReservedName, loadCachedBots, type Bot } from '../lib/bots';
import BotsSettings from './BotsSettings';
import UsersTab from './UsersTab';

const TOKEN_VALUE = 'sow_live_NEVER-STORED-0123456789abcdef';
let registry: Bot[];
const calls: { url: string; method: string; body?: unknown }[] = [];
const reply = (status: number, body: unknown) =>
  Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response);

beforeEach(() => {
  registry = [...DEFAULT_BOTS];
  calls.length = 0;
  localStorage.clear();
  vi.stubGlobal('fetch', (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body && JSON.parse(init.body) });
    if (method === 'POST') {
      const { name, handle } = JSON.parse(init!.body!);
      if (handle === 'bot') return reply(409, { error: '"bot" is reserved' });
      const bot = { handle, name, username: `bot_${handle}`, createdAt: 'now' };
      registry = [...registry, bot];
      return reply(200, { bot, token: TOKEN_VALUE });
    }
    if (method === 'DELETE') {
      registry = registry.filter((b) => !url.includes(`/bots/${b.handle}`));
      return reply(200, { ok: true });
    }
    return reply(200, { bots: registry });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Bots settings', () => {
  it('shows a loading skeleton, then the built-in bot (no remove)', async () => {
    render(<BotsSettings user="aboud" />);
    expect(screen.getByRole('status').textContent).toBe('Loading bots…');
    expect(await screen.findByText('@sowbot')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove @sowbot' })).toBeNull();
    expect(screen.getByText('built in')).toBeTruthy();
  });

  it('adds a bot: the token is shown once and is in no storage, no later fetch, no re-render', async () => {
    const { container } = render(<BotsSettings user="aboud" />);
    await screen.findByText('@sowbot');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Rag Bot' } });
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: '@RagBot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bot' }));
    expect((await screen.findByRole('alert')).textContent).toContain(TOKEN_VALUE);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Rag Bot', handle: 'ragbot' });
    expect(JSON.stringify({ ...localStorage })).not.toContain('NEVER-STORED');
    // The list now has it; dismissing the notice removes the value for good.
    await waitFor(() => expect(screen.getAllByText('@ragbot').length).toBeGreaterThan(1)); // the list row + the notice
    fireEvent.click(screen.getByRole('button', { name: 'I have copied it' }));
    expect(container.textContent).not.toContain('NEVER-STORED');
    expect(loadCachedBots().map((b) => b.handle)).toEqual(['sowbot', 'ragbot']);
    // Re-mounting (a fresh visit) cannot show it: nothing returns it.
    cleanup();
    const again = render(<BotsSettings user="aboud" />);
    await screen.findByText('@ragbot');
    expect(again.container.textContent).not.toContain('NEVER-STORED');
  });

  it('shows the server\'s refusal for a bad handle and invalid input never reaches the server', async () => {
    render(<BotsSettings user="aboud" />);
    await screen.findByText('@sowbot');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bot' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/2–30 characters/);
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'bot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bot' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('"bot" is reserved'));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('removes a bot after a confirm', async () => {
    registry = [...DEFAULT_BOTS, { handle: 'ragbot', name: 'Rag Bot', username: 'bot_ragbot', createdAt: 'now' }];
    render(<BotsSettings user="aboud" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove @ragbot' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(screen.queryByText('@ragbot')).toBeNull());
    expect(calls.find((c) => c.method === 'DELETE')?.url).toContain('/bots/ragbot?user=aboud');
  });
});

describe('reserved names in Admin → Users', () => {
  const admin = { username: 'aboud', displayName: 'Aboud', role: 'admin', salt: 's', passHash: 'h' };
  const session = { username: 'aboud', displayName: 'Aboud', role: 'admin' } as never;

  it('the shared check knows handles, the alias and the registry the browser has cached', () => {
    expect(isReservedName('SowBot')).toBe(true);
    expect(isReservedName('bot')).toBe(true);
    expect(isReservedName('ragbot')).toBe(false);
    expect(isReservedName('ragbot', [...DEFAULT_BOTS, { handle: 'ragbot', name: 'Rag Bot', username: 'bot_ragbot' }])).toBe(true);
  });

  it('refuses to add a person named like a bot, by username or by display name', async () => {
    localStorage.setItem('sowpost.users', JSON.stringify([admin]));
    const toast = vi.fn();
    render(<UsersTab session={session} toast={toast} />);
    const fill = (username: string, display: string) => {
      const field = (label: string | RegExp) => screen.getByLabelText(label);
      fireEvent.change(field('Username'), { target: { value: username } });
      fireEvent.change(field(/^Display name/), { target: { value: display } });
      fireEvent.change(field('Password'), { target: { value: 'secret1' } });
      fireEvent.submit(field('Username').closest('form')!);
    };
    fill('sowbot', 'Some One');
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('"sowbot" is reserved for a bot.'));
    fill('someone', ' Bot ');
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('"Bot" is reserved for a bot.'));
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});
