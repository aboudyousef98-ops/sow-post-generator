// @vitest-environment jsdom
// Desktop pop-ups and notification settings (11a), with mocked browser APIs.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePrefs } from '../../netlify/functions/lib/notify';
import { claimLeader, planPops, showPop } from '../lib/desktopNotify';
import type { InboxItem } from '../lib/notifications';
import NotificationBell from './NotificationBell';
import NotificationSettings from './NotificationSettings';

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  id, type: 'status', projectId: 'p1', projectName: 'Smith', projectIds: ['p1'], actor: 'Omar', bot: false,
  text: `Omar moved ${id}`, at: NOW.toISOString(), firstAt: NOW.toISOString(), count: 1, sources: [],
  popup: 'instant', popKey: id, target: 'activity', ...over,
});
const prefs = resolvePrefs({ digestHour: 9 });
const empty = { popped: [] as string[] };

describe('planPops', () => {
  it('the first run on a browser is silent', () => {
    const first = planPops([item('a')], null, prefs, NOW);
    expect(first.pops).toEqual([]);
    expect(first.state.popped).toEqual(['a']);
  });

  it('pops each instant item once, tagged with its group id', () => {
    const first = planPops([item('a'), item('b', { readAt: 'x' }), item('c', { popup: 'off' })], empty, prefs, NOW);
    expect(first.pops.map((p) => p.tag)).toEqual(['a']);
    expect(planPops([item('a')], first.state, prefs, NOW).pops).toEqual([]);
    // A further change to the same line has a new popKey and pops again.
    expect(planPops([item('a', { popKey: 'a:2' })], first.state, prefs, NOW).pops).toHaveLength(1);
  });

  it('more than three at once become one summary', () => {
    const { pops } = planPops(['a', 'b', 'c', 'd'].map((i) => item(i)), empty, prefs, NOW);
    expect(pops).toHaveLength(1);
    expect(pops[0]).toMatchObject({ title: '4 new notifications', tag: 'sow-summary' });
  });

  it('holds everything during quiet hours, then one summary', () => {
    const quiet = resolvePrefs({ quietHours: { enabled: true, start: '00:00', end: '23:59' }, timezone: 'UTC' });
    const midDay = new Date('2026-12-09T12:00:00.000Z');
    expect(planPops([item('a')], empty, quiet, midDay)).toEqual({ pops: [], state: empty });
    const held = { popAfter: new Date(NOW.getTime() - 1000).toISOString() };
    const after = planPops([item('a', held), item('b', held)], empty, prefs, NOW);
    expect(after.pops.map((p) => p.title)).toEqual(['2 new notifications']);
    expect(planPops([item('a', { popAfter: new Date(NOW.getTime() + 60_000).toISOString() })], empty, prefs, NOW).pops).toEqual([]);
  });

  it('digest items wait for the digest hour and fire once a day', () => {
    const c = item('c', { popup: 'digest' });
    expect(planPops([c], empty, resolvePrefs({ digestHour: 17 }), NOW).pops).toEqual([]);
    const due = planPops([c], empty, prefs, NOW);
    expect(due.pops[0]).toMatchObject({ title: 'Daily digest: 1 update', tag: 'sow-digest' });
    expect(planPops([item('d', { popup: 'digest' })], due.state, prefs, NOW).pops).toEqual([]);
  });
});

describe('browser APIs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('only the tab holding the lock is leader', async () => {
    const queue: (() => unknown)[] = [];
    vi.stubGlobal('navigator', {
      locks: { request: (_n: string, _o: unknown, cb: () => unknown) => (queue.push(cb), Promise.resolve()) },
    });
    const first = vi.fn();
    const second = vi.fn();
    claimLeader('aboud', first);
    claimLeader('aboud', second);
    void queue[0]();
    expect(first).toHaveBeenCalledWith(true);
    expect(second).not.toHaveBeenCalled();
  });

  it('a browser that refuses new Notification does not break the app', () => {
    vi.stubGlobal('Notification', function () {
      throw new TypeError('Illegal constructor');
    });
    expect(() => showPop({ title: 't', body: 'b', tag: 'x' }, () => {})).not.toThrow();
  });
});

describe('settings and permission', () => {
  const requestPermission = vi.fn(() => Promise.resolve('granted' as const));
  const shown: { title: string; tag?: string }[] = [];
  let saved: unknown;
  let inbox: InboxItem[] = [];
  const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);
  const stubNotification = (state: NotificationPermission) => {
    class Fake {
      static permission = state;
      static requestPermission = requestPermission;
      onclick = null;
      constructor(title: string, o: { tag?: string }) {
        shown.push({ title, tag: o.tag });
      }
      close() {}
    }
    vi.stubGlobal('Notification', Fake);
  };

  beforeEach(() => {
    requestPermission.mockClear();
    shown.length = 0;
    saved = undefined;
    inbox = [];
    localStorage.clear();
    vi.stubGlobal('fetch', (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'PUT') saved = JSON.parse(init.body!);
      if (url.includes('/prefs') || url.includes('/defaults')) return reply({ prefs: resolvePrefs(), stored: {} });
      return reply({ items: inbox, unread: inbox.length, nextBefore: null });
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks for permission only when the button is clicked', async () => {
    stubNotification('default');
    render(<NotificationBell user="aboud" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Notification settings' }));
    const enable = await screen.findByRole('button', { name: 'Enable desktop notifications' });
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(enable);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Desktop notifications are on/)).toBeTruthy();
  });

  it('pops a new item from the open tab when permission is granted', async () => {
    stubNotification('granted');
    localStorage.setItem('sowpost.popped.v1.aboud', JSON.stringify({ popped: [] }));
    inbox = [item('n1', { at: new Date().toISOString() })];
    render(<NotificationBell user="aboud" onOpen={vi.fn()} />);
    await waitFor(() => expect(shown).toEqual([{ title: 'Omar moved n1', tag: 'n1' }]));
  });

  it('saves only what was changed; the top triggers offer no digest; projects can be muted', async () => {
    stubNotification('denied');
    render(<NotificationSettings user="aboud" projects={[{ id: 'p1', name: 'Smith' }]} />);
    const status = (await screen.findByRole('combobox', { name: 'Status pop-up' })) as HTMLSelectElement;
    expect([...status.options].map((o) => o.value)).toEqual(['instant', 'off']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Comment pop-up' }), { target: { value: 'off' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Mute a project' }), { target: { value: 'p1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved).toEqual({ types: { comment: { popup: 'off' } }, mutedProjects: ['p1'] }));
  });

  it('shows a skeleton while settings load', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    render(<NotificationSettings user="aboud" />);
    expect(screen.getByRole('status').textContent).toBe('Loading notification settings…');
  });
});
