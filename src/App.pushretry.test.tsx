// @vitest-environment jsdom
// Push retry + live records sync (Aboud 2026-12-03).
//
// Before this change a failed push had NO retry: the pill flipped to
// "not saved" and the work sat in localStorage until the user happened to
// make another edit — which could be never. Now every poll tick (and window
// focus) re-pushes whatever is pending until it lands. And the poll itself is
// /pollsync, which finally carries records — before, a teammate's record edit
// reached this tab only on a full page reload.

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const EMPTY_BOARD = { projects: [], labels: [], activity: [], updates: [] };

/** fetch stub: board PUT fails `failPuts` times, everything else succeeds. */
function mockFetch(opts: { failBoardPuts: number; pollStores?: unknown }) {
  let boardPutsFailed = 0;
  const boardPut = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/pollsync')) {
        return new Response(
          JSON.stringify({
            stores: opts.pollStores ?? {
              records: { etag: 'r1' },
              ahjs: { etag: 'a1' },
              board: { etag: 'b1' },
              extrawork: { etag: 'e1' },
            },
          }),
          { status: 200 },
        );
      }
      if (u.includes('/board')) {
        if (init?.method === 'PUT') {
          boardPut();
          if (boardPutsFailed < opts.failBoardPuts) {
            boardPutsFailed++;
            return new Response(JSON.stringify({ error: 'conflict, retry' }), { status: 503 });
          }
          return new Response(JSON.stringify({ board: EMPTY_BOARD, etag: 'b1' }), { status: 200 });
        }
        return new Response(JSON.stringify({ board: EMPTY_BOARD }), { status: 200 });
      }
      if (u.includes('/records')) return new Response(JSON.stringify({ records: [], etag: 'r1' }), { status: 200 });
      if (u.includes('/ahjs')) return new Response(JSON.stringify({ ahjs: [], etag: 'a1' }), { status: 200 });
      if (u.includes('/extrawork')) return new Response(JSON.stringify({ entries: [], etag: 'e1' }), { status: 200 });
      if (u.includes('/users')) return new Response(JSON.stringify({ users: [] }), { status: 200 });
      return new Response(JSON.stringify({ ok: true, hasKey: false }), { status: 200 });
    }),
  );
  return { boardPut };
}

describe('failed pushes retry on the poll tick', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('a board push that failed at mount is re-pushed on focus and the pill heals', async () => {
    const { boardPut } = mockFetch({ failBoardPuts: 1 });

    render(<App />);

    // Mount sync: the board PUT dies → unsaved, booked for retry.
    await waitFor(() => expect(screen.getByText(/not saved/i)).toBeTruthy());
    expect(boardPut).toHaveBeenCalledTimes(1);

    // The focus pull (same code path as the 10 s tick) retries the push.
    window.dispatchEvent(new Event('focus'));

    await waitFor(() => expect(screen.getByText('Synced')).toBeTruthy());
    expect(boardPut).toHaveBeenCalledTimes(2);
  });

  it('a pollsync answer carrying records data lands in local storage — no reload needed', async () => {
    const teammateRecord = { id: 'rec-from-omar', status: 'posted', updatedAt: '2026-12-03T10:00:00.000Z' };
    mockFetch({
      failBoardPuts: 0,
      pollStores: {
        records: { etag: 'r2', data: [teammateRecord] },
        ahjs: { etag: 'a1' },
        board: { etag: 'b1' },
        extrawork: { etag: 'e1' },
      },
    });

    render(<App />);
    await waitFor(() => expect(screen.getByText('Synced')).toBeTruthy());

    window.dispatchEvent(new Event('focus'));

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem('sowpost.records') ?? '[]') as { id: string }[];
      expect(stored.some((r) => r.id === 'rec-from-omar')).toBe(true);
    });
  });
});
