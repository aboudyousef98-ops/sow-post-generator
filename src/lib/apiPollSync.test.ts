// pollSync client contract (Aboud 2026-12-03): the etag registry is module
// state, so the FIRST poll asks with no etags (server answers everything),
// and every later poll carries what the last answer — or this tab's own PUT —
// taught it. Only stores that came back WITH data are returned to App; an
// etag-only answer means "nothing changed, don't touch state".

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollSync, putSharedBoard, resetSyncEtags } from './api';

type FetchCall = { url: string; body: unknown };

const calls: FetchCall[] = [];
let responses: unknown[] = [];

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const next = responses.shift();
      return new Response(JSON.stringify(next), { status: 200 });
    }),
  );
}

const BOARD = { projects: [{ id: 'p1', name: 'P', statusId: 's', updatedAt: 'T' }], labels: [], activity: [], updates: [] };

beforeEach(() => {
  calls.length = 0;
  responses = [];
  resetSyncEtags();
  stubFetch();
});
afterEach(() => vi.unstubAllGlobals());

describe('pollSync', () => {
  it('first poll sends no etags and returns every store that carried data', async () => {
    responses = [
      {
        stores: {
          records: { etag: 'r1', data: [{ id: 'rec1', updatedAt: 'T' }] },
          ahjs: { etag: 'a1', data: [] },
          board: { etag: 'b1', data: BOARD },
          extrawork: { etag: 'e1', data: { entries: [{ id: 'ew1', updatedAt: 'T' }] } },
        },
      },
    ];

    const changed = await pollSync();

    expect(calls[0].url).toContain('/pollsync');
    expect(calls[0].body).toEqual({ etags: {} });
    expect(changed.records).toHaveLength(1);
    expect(changed.ahjs).toEqual([]);
    expect(changed.board?.projects).toHaveLength(1);
    expect(changed.extrawork).toHaveLength(1);
  });

  it('second poll carries the learned etags; etag-only answers return no changes', async () => {
    responses = [
      {
        stores: {
          records: { etag: 'r1', data: [] },
          ahjs: { etag: 'a1', data: [] },
          board: { etag: 'b1', data: BOARD },
          extrawork: { etag: 'e1', data: { entries: [] } },
        },
      },
      {
        stores: {
          records: { etag: 'r1' },
          ahjs: { etag: 'a1' },
          board: { etag: 'b1' },
          extrawork: { etag: 'e1' },
        },
      },
    ];

    await pollSync();
    const changed = await pollSync();

    expect(calls[1].body).toEqual({ etags: { records: 'r1', ahjs: 'a1', board: 'b1', extrawork: 'e1' } });
    expect(changed).toEqual({});
  });

  it("this tab's own PUT teaches the registry, so the next poll doesn't re-download its own write", async () => {
    responses = [
      { board: BOARD, etag: 'b2' }, // putSharedBoard answer
      { stores: { records: {}, ahjs: {}, board: { etag: 'b2' }, extrawork: {} } },
    ];

    await putSharedBoard(BOARD as never);
    await pollSync();

    expect((calls[1].body as { etags: Record<string, string> }).etags.board).toBe('b2');
  });

  it('throws on a malformed response so the caller reports the sync as failing', async () => {
    responses = [{ ok: true }];
    await expect(pollSync()).rejects.toMatchObject({ status: 502 });
  });
});
