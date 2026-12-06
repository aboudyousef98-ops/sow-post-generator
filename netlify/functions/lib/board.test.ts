// Request/response-level tests for board.mts's webhook wiring (Aboud
// 2026-11-30): a human's status change in the browser never fired anything
// before this — only the bot API's own PATCH did. This pins the fix without
// re-testing the merge layer itself (covered elsewhere via boardMerge).
//
// Lives in lib/ — not beside board.mts — same netlify-dev phantom-function
// reason as every other *.test.ts in this folder.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../board.mts';
import { sessionCookie, testUsers, useTestSessionEnv } from './testSession';

class FakeStore {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `etag-${key}-${JSON.stringify(this.data.get(key)).length}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));

const sendWebhookMock = vi.fn();
vi.mock('./webhook', () => ({ sendWebhook: (...args: unknown[]) => sendWebhookMock(...args) }));

const SITE = 'https://sow-post-generator.netlify.app';

function put(body: unknown) {
  return handler(
    new Request(`${SITE}/api/tok/board`, {
      method: 'PUT',
      headers: { origin: SITE, 'Content-Type': 'application/json', cookie: sessionCookie() },
      body: JSON.stringify(body),
    }),
  );
}

const NOW = '2026-11-30T14:23:00.000Z';
const project = { id: 'p1', name: 'Omar Test Project', statusId: 'status-new', updatedAt: NOW };

function board(activity: unknown[] = [], projects = [project]) {
  return { projects, labels: [], activity, updates: [] };
}

beforeEach(() => {
  store.data.clear();
  store.data.set('users', testUsers());
  useTestSessionEnv();
  sendWebhookMock.mockReset();
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.API_PATH_TOKEN = 'tok';
});

describe('PUT /board — fires project.status_changed for a human status edit', () => {
  it('fires once for an activity entry carrying a statusId change', async () => {
    const res = await put(
      board([{ id: 'a1', at: NOW, projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'New project', new: 'Working on it' } } }]),
    );
    expect(res.status).toBe(200);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(sendWebhookMock).toHaveBeenCalledWith(
      store,
      'project.status_changed',
      expect.objectContaining({
        project: { id: 'p1', name: 'Omar Test Project', status: 'Working on it' },
        from: 'New project',
        to: 'Working on it',
        actor: 'Omar Rajab',
      }),
    );
  });

  it('does not fire for an activity entry that changes a different field', async () => {
    const res = await put(board([{ id: 'a1', at: NOW, projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { rating: { old: '—', new: '4 stars' } } }]));
    expect(res.status).toBe(200);
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('does not fire for a non-update action (e.g. a posted update)', async () => {
    await put(board([{ id: 'a1', at: NOW, projectId: 'p1', action: 'update-post' }]));
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('fires once per status change when a bulk action touches several rows', async () => {
    await put(
      board(
        [
          { id: 'a1', at: NOW, projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'A', new: 'B' } } },
          { id: 'a2', at: NOW, projectId: 'p2', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'A', new: 'B' } } },
        ],
        [project, { id: 'p2', name: 'Second Project', statusId: 'status-new', updatedAt: NOW }],
      ),
    );
    expect(sendWebhookMock).toHaveBeenCalledTimes(2);
  });

  it('does not fire for an empty PUT with no new activity', async () => {
    await put(board([]));
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('a second PUT replaying the SAME already-merged activity entry does NOT re-fire', async () => {
    // The client resends its whole local activity list every save (same as
    // projects/labels) — without the existing-id filter, this would re-fire
    // the same webhook on every subsequent save, forever.
    const entry = { id: 'a1', at: NOW, projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'A', new: 'B' } } };
    await put(board([entry]));
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    sendWebhookMock.mockClear();
    await put(board([entry])); // same client, same cached activity, saving again
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('a genuinely NEW entry in the same PUT as an old replayed one still fires, once', async () => {
    const oldEntry = { id: 'a1', at: NOW, projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'A', new: 'B' } } };
    await put(board([oldEntry]));
    sendWebhookMock.mockClear();
    const newEntry = { id: 'a2', at: NOW, projectId: 'p1', actor: 'Omar Rajab', action: 'update', changes: { statusId: { old: 'B', new: 'C' } } };
    await put(board([oldEntry, newEntry]));
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(sendWebhookMock).toHaveBeenCalledWith(store, 'project.status_changed', expect.objectContaining({ to: 'C' }));
  });
});
