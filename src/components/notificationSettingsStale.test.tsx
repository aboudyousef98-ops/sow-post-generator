// @vitest-environment jsdom
// A settings sheet saved from an old copy (2026-12-18): the server answers 409
// with the current values; the sheet shows them, stays open and says why.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePrefs } from '../../netlify/functions/lib/notify';
import NotificationSettings from './NotificationSettings';

const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const puts: string[] = [];

describe('NotificationSettings with a stale copy', () => {
  beforeEach(() => {
    puts.length = 0;
    vi.stubGlobal('Notification', undefined);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the message and the server values on a 409, then saves with the new version', async () => {
    vi.stubGlobal('fetch', (url: string, init?: { method?: string }) => {
      if (init?.method !== 'PUT') return reply({ prefs: resolvePrefs(), stored: {}, version: 'v1' });
      puts.push(url);
      if (puts.length === 1) {
        return reply(
          { error: 'stale', prefs: resolvePrefs({ digestHour: 14 }), stored: { digestHour: 14 }, version: 'v2' },
          409,
        );
      }
      return reply({ prefs: resolvePrefs({ digestHour: 14 }), stored: { digestHour: 14 }, version: 'v3' });
    });
    render(<NotificationSettings user="aboud" scope="defaults" />);
    const digest = (await screen.findByRole('combobox', { name: 'Digest hour' })) as HTMLSelectElement;
    fireEvent.change(digest, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/changed on another device/));
    expect(puts[0]).toContain('base=v1');
    expect((screen.getByRole('combobox', { name: 'Digest hour' }) as HTMLSelectElement).value).toBe('14');
    expect(screen.getByRole('form', { name: 'Team defaults' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved.'));
    expect(puts[1]).toContain('base=v2');
  });

  it('sends base=none when nothing was stored, and no base against an older server', async () => {
    let answer: Record<string, unknown> = { prefs: resolvePrefs(), stored: {}, version: null };
    vi.stubGlobal('fetch', (url: string, init?: { method?: string }) => {
      if (init?.method === 'PUT') puts.push(url);
      return reply(answer);
    });
    const { unmount } = render(<NotificationSettings user="aboud" />);
    await screen.findByRole('combobox', { name: 'Digest hour' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toContain('base=none');
    unmount();

    answer = { prefs: resolvePrefs(), stored: {} }; // no `version` field at all
    render(<NotificationSettings user="aboud" />);
    await screen.findByRole('combobox', { name: 'Digest hour' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).not.toContain('base=');
  });
});
