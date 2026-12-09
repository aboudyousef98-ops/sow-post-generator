// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxItem } from '../lib/notifications';
import NotificationBell from './NotificationBell';

const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  id,
  type: 'status',
  projectId: 'p1',
  projectName: 'Smith',
  projectIds: ['p1'],
  actor: 'Omar',
  bot: false,
  text: `Omar moved Smith: Working → ${id}`,
  at: '2026-12-09T10:00:00.000Z',
  firstAt: '2026-12-09T10:00:00.000Z',
  count: 1,
  sources: [],
  popup: 'instant',
  popKey: id,
  target: 'activity',
  ...over,
});

let calls: { url: string; body?: unknown }[] = [];
let page: { items: InboxItem[]; unread: number; nextBefore: string | null };
const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);

beforeEach(() => {
  calls = [];
  page = {
    items: [item('Ready'), item('c1', { type: 'comment', target: 'thread', text: 'Omar commented on Smith', note: 'call the city' })],
    unread: 120,
    nextBefore: null,
  };
  vi.stubGlobal('fetch', (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.includes('/notifications/read')) {
      // Like the server: a mark persists, so a later poll agrees.
      const body = JSON.parse(init!.body!) as { ids?: string[]; all?: true };
      page = {
        ...page,
        unread: body.all ? 0 : 119,
        items: page.items.map((i) => (body.all || body.ids?.includes(i.id) ? { ...i, readAt: 'x' } : i)),
      };
      return reply({ unread: page.unread });
    }
    if (url.includes('/prefs')) return reply({ stored: {} });
    return reply(page);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openPanel = async (variant: 'topbar' | 'tab' = 'topbar', onOpen = vi.fn()) => {
  render(<NotificationBell user="aboud" variant={variant} onOpen={onOpen} />);
  const bell = await screen.findByRole('button', { name: 'Notifications — 120 unread' });
  expect(bell.textContent).toContain('99+');
  fireEvent.click(bell);
  return { dialog: screen.getByRole('dialog', { name: 'Notifications' }), onOpen };
};

describe('NotificationBell', () => {
  it('shows a skeleton while loading', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    render(<NotificationBell user="aboud" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(screen.getByRole('status').textContent).toBe('Loading notifications…');
  });

  it('asks for my own inbox, labels comments, shows the exact time on hover and filters', async () => {
    const { dialog } = await openPanel();
    expect(calls[0].url).toContain('/notifications?user=aboud');
    expect(within(dialog).getByText('Comment')).toBeTruthy();
    expect(within(dialog).getByText('call the city')).toBeTruthy();
    expect(dialog.querySelector(`[title="${new Date('2026-12-09T10:00:00.000Z').toLocaleString()}"]`)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Comments' }));
    expect(within(dialog).queryByText(/Omar moved Smith/)).toBeNull();
    expect(within(dialog).getByText('Omar commented on Smith')).toBeTruthy();
  });

  it('marks one read from its dot, then all', async () => {
    const { dialog } = await openPanel();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark read: Omar commented on Smith' }));
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ ids: ['c1'] }));
    expect(within(dialog).queryByRole('button', { name: 'Mark read: Omar commented on Smith' })).toBeNull();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ all: true }));
  });

  it('clicking an item marks it read and routes to its thread', async () => {
    const { dialog, onOpen } = await openPanel();
    fireEvent.click(within(dialog).getByText('Omar commented on Smith'));
    expect(onOpen).toHaveBeenCalledWith('p1', 'thread');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('on the phone the sheet renders outside the tab bar', async () => {
    const { dialog } = await openPanel('tab');
    expect(dialog.parentElement).toBe(document.body);
    fireEvent.mouseDown(dialog);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
