// @vitest-environment jsdom
// A quick double tap on Save (review finding, 2026-12-18). Both taps used to
// send the same `base` version; the first moved the server on, so the second
// came back 409 "changed on another device" although nobody else had touched
// the settings. One save at a time now, and the button says so.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePrefs } from '../../netlify/functions/lib/notify';
import NotificationSettings from './NotificationSettings';

describe('NotificationSettings Save', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sends one PUT for a double tap and disables the button until it answers', async () => {
    vi.stubGlobal('Notification', undefined);
    let release: () => void = () => {};
    const puts: string[] = [];
    vi.stubGlobal('fetch', (url: string, init?: { method?: string }) => {
      const body = JSON.stringify({ prefs: resolvePrefs(), stored: {}, version: puts.length ? 'v2' : 'v1' });
      if (init?.method !== 'PUT') return Promise.resolve(new Response(body, { status: 200 }));
      puts.push(url);
      return new Promise<Response>((resolve) => {
        release = () => resolve(new Response(body, { status: 200 }));
      });
    });
    render(<NotificationSettings user="aboud" scope="defaults" />);
    await screen.findByRole('combobox', { name: 'Digest hour' });

    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.click(save);
    fireEvent.click(save); // same tick: blocked by the in-flight guard, not only by `disabled`
    fireEvent.submit(screen.getByRole('form', { name: 'Team defaults' }));
    expect(puts).toHaveLength(1);
    await waitFor(() => expect(save.disabled).toBe(true));

    release();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved.'));
    expect(save.disabled).toBe(false);
  });
});
