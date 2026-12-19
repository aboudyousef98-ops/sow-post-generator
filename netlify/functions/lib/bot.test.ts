// Request/response-level tests for the bot API's edit-update route (Aboud
// 2026-11-26), PATCH /projects/:id/updates/:updateId. The rest of bot.mts has
// no unit harness yet (precedent: "live end-to-end tested with a real token" —
// see _CHECKPOINT_pending_package.md, Group C) — this introduces one, scoped
// to the new route, rather than reaching for every endpoint at once.
//
// The store is a tiny in-memory fake, not @netlify/blobs: bot.mts only calls
// get / getWithMetadata / setJSON, so that is all this needs to implement.
// This runs the REAL handler (the actual default export), not a reimplemented
// copy of its logic.
//
// Lives in lib/ alongside the other netlify/functions test files — NOT beside
// bot.mts itself — because netlify dev auto-discovers any top-level file in
// netlify/functions/ as a function candidate; a sibling bot.test.ts showed up
// as a phantom "bot.test" function in local dev. lib/ is never scanned.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateTokenValue, newTokenRecord, type TokenRecord } from './botAuth';
import { addressMismatch, labelRequiresReason, streetLineKey } from './botBoard';
import { checkRosterNames } from './botRoster';
import handler from '../bot.mts';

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

vi.mock('./store', () => ({
  getSowpostStore: () => store,
  getSowpostStoreStrong: () => store,
}));

const sendWebhookMock = vi.fn();
vi.mock('./webhook', () => ({ sendWebhook: (...args: unknown[]) => sendWebhookMock(...args) }));

const SITE = 'https://sow-post-generator.netlify.app';
const BOT_TOKEN = generateTokenValue();
const HUMAN_TOKEN = generateTokenValue();
// Safely in the past relative to the real wall clock the handler stamps
// edits with (new Date().toISOString()) — otherwise mergeStamped's
// newer-updatedAt-wins rule would reject the "after" write as older.
const NOW = '2026-01-01T00:00:00.000Z';

function seed() {
  store.data.clear();
  const botRecord: TokenRecord = newTokenRecord(BOT_TOKEN, 'sow_bot', 'aboudyousef', undefined, NOW);
  const humanRecord: TokenRecord = newTokenRecord(HUMAN_TOKEN, 'orajab', 'aboudyousef', undefined, NOW);
  store.data.set('tokens', [botRecord, humanRecord]);
  store.data.set('users', [
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' },
    { username: 'orajab', displayName: 'Omar Rajab', role: 'member' },
  ]);
  store.data.set('board', {
    projects: [{ id: 'p1', name: 'Test Project', coordinator: '', statusId: null, updatedAt: NOW }],
    labels: [],
    activity: [],
    updates: [
      { id: 'u-bot', projectId: 'p1', text: 'Original bot text', by: 'SOW Bot - Aboud', at: NOW, kind: 'note', updatedAt: NOW },
      { id: 'u-human', projectId: 'p1', text: 'A human wrote this', by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW },
      {
        id: 'u-deleted',
        projectId: 'p1',
        text: 'Gone',
        by: 'SOW Bot - Aboud',
        at: NOW,
        kind: 'note',
        updatedAt: NOW,
        deleted: { at: NOW, by: 'SOW Bot - Aboud' },
      },
    ],
  });
}

function patch(path: string, body: unknown, token = BOT_TOKEN, extra: Record<string, string> = {}) {
  return handler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body),
    }),
  );
}

function get(path: string, token = BOT_TOKEN) {
  return handler(new Request(`${SITE}/api/bot/v1${path}`, { headers: { Authorization: `Bearer ${token}` } }));
}

function post(path: string, body: unknown, token = BOT_TOKEN, extra: Record<string, string> = {}) {
  return handler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body),
    }),
  );
}

function del(path: string, token = BOT_TOKEN, extra: Record<string, string> = {}) {
  return handler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, ...extra },
    }),
  );
}

type BoardShape = {
  projects: Record<string, unknown>[];
  labels: Record<string, unknown>[];
  activity: Record<string, unknown>[];
  updates: Record<string, unknown>[];
};

const readBoard = async () => (await store.get('board')) as BoardShape;

/**
 * A project that looks exactly like one `POST /projects` made: the row stamped
 * createdBy/updatedBy the bot, plus the `create` activity entry with
 * `source: 'api'` that is the PROOF botRemovable looks for. Seeded directly
 * rather than through the real route so each refusal can be isolated by
 * breaking exactly one of those facts.
 */
async function seedBotProject(id: string, over: { project?: Record<string, unknown>; create?: Record<string, unknown> } = {}) {
  const board = await readBoard();
  board.projects.push({
    id,
    name: `Bot Row ${id}`,
    coordinator: '',
    statusId: null,
    createdAt: NOW,
    createdBy: 'SOW Bot - Aboud',
    updatedAt: NOW,
    updatedBy: 'SOW Bot - Aboud',
    ...over.project,
  });
  board.activity.push({
    id: `act-create-${id}`,
    projectId: id,
    actor: 'SOW Bot - Aboud',
    action: 'create',
    changes: { name: { old: '—', new: `Bot Row ${id}` } },
    batchId: `batch-${id}`,
    source: 'api',
    at: NOW,
    ...over.create,
  });
  await store.setJSON('board', board);
}

/** Run `fn` on a frozen, strictly-advancing clock — mergeStamped's
 *  newer-updatedAt-wins rule silently drops two writes in the same ms. */
async function onTicks(fn: (tick: (n: number) => void) => Promise<void>) {
  vi.useFakeTimers();
  try {
    await fn((n) => vi.setSystemTime(Date.parse(NOW) + n * 1000));
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  seed();
  sendWebhookMock.mockReset();
});

describe('PATCH /projects/:id/updates/:updateId', () => {
  it('edits the bot\'s own update: 200, text changed, editedAt/editedBy set', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { text: 'Updated text from the bot' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.update.text).toBe('Updated text from the bot');
    expect(json.update.by).toBe('SOW Bot - Aboud'); // author unchanged
    expect(json.update.editedBy).toBe('SOW Bot - Aboud');
    expect(typeof json.update.editedAt).toBe('string');

    // Persisted, not just echoed.
    const board = (await store.get('board')) as { updates: { id: string; text: string }[] };
    expect(board.updates.find((u) => u.id === 'u-bot')?.text).toBe('Updated text from the bot');
  });

  it('logs an update-edit activity entry with no duplicated text', async () => {
    await patch('/projects/p1/updates/u-bot', { text: 'Second edit' });
    const board = (await store.get('board')) as {
      activity: { projectId: string; action: string; actor: string; source?: string; changes?: unknown }[];
    };
    const entry = board.activity.find((a) => a.action === 'update-edit');
    expect(entry).toBeTruthy();
    expect(entry!.projectId).toBe('p1');
    expect(entry!.actor).toBe('SOW Bot - Aboud');
    expect(entry!.source).toBe('api');
    expect(entry!.changes).toBeUndefined();
  });

  it('refuses to edit someone else\'s update: 403, nothing written', async () => {
    const res = await patch('/projects/p1/updates/u-human', { text: 'hijacked' });
    expect(res.status).toBe(403);
    const board = (await store.get('board')) as { updates: { id: string; text: string }[] };
    expect(board.updates.find((u) => u.id === 'u-human')?.text).toBe('A human wrote this');
  });

  it('an admin bot token still cannot edit another user\'s update (no admin override)', async () => {
    // sow_bot is seeded with role admin; confirm that role alone does not
    // bypass the "own update only" rule — this must be author-scoped, not
    // permission-scoped, per the ask.
    const res = await patch('/projects/p1/updates/u-human', { text: 'still not allowed' });
    expect(res.status).toBe(403);
  });

  it('404s for an update that does not exist', async () => {
    const res = await patch('/projects/p1/updates/does-not-exist', { text: 'x' });
    expect(res.status).toBe(404);
  });

  it('404s for a soft-deleted update — it reads as gone, not editable', async () => {
    const res = await patch('/projects/p1/updates/u-deleted', { text: 'resurrect' });
    expect(res.status).toBe(404);
  });

  it('404s when the update exists but belongs to a different project', async () => {
    const res = await patch('/projects/p-other/updates/u-bot', { text: 'wrong project' });
    expect(res.status).toBe(404);
  });

  it('400s for an empty or missing text body', async () => {
    expect((await patch('/projects/p1/updates/u-bot', { text: '' })).status).toBe(400);
    expect((await patch('/projects/p1/updates/u-bot', {})).status).toBe(400);
  });

  it('identical text is a no-op — no activity entry, no editedAt stamp', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { text: 'Original bot text' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.noop).toBe(true);
    expect(json.update.editedAt).toBeUndefined();
    const board = (await store.get('board')) as { activity: { action: string }[] };
    expect(board.activity.some((a) => a.action === 'update-edit')).toBe(false);
  });

  it('401s for a revoked or unknown token', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { text: 'x' }, 'sow_live_not-a-real-token');
    expect(res.status).toBe(401);
  });

  it('the human member\'s own token CAN edit the human\'s own update', async () => {
    const res = await patch('/projects/p1/updates/u-human', { text: 'self-edit is fine' }, HUMAN_TOKEN);
    expect(res.status).toBe(200);
  });
});

// One consistent {error, code} shape on every 4xx (SOW Bot, Slack 2026-11-27)
// — it branches on `code`, so this is load-bearing, not cosmetic.
describe('error shape — every 4xx carries {error, code}', () => {
  it('401 unauthorized', async () => {
    const res = await get('/board', 'sow_live_not-a-real-token');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'invalid or revoked token', code: 'unauthorized' });
  });

  it('404 not_found — unknown endpoint', async () => {
    const res = await get('/nope');
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('not_found');
  });

  it('404 not_found — missing update', async () => {
    const res = await patch('/projects/p1/updates/does-not-exist', { text: 'x' });
    expect((await res.json()).code).toBe('not_found');
  });

  it('403 forbidden — editing someone else\'s update', async () => {
    const res = await patch('/projects/p1/updates/u-human', { text: 'hijacked' });
    expect((await res.json()).code).toBe('forbidden');
  });

  it('400 bad_request — empty text', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { text: '' });
    expect((await res.json()).code).toBe('bad_request');
  });
});

// Install feedback (Aboud / SOW Bot, 2026-11-27) — read-only on this API for
// every token, bot included. No PATCH route exists for it anywhere; these
// tests lock in that it stays that way rather than quietly growing one.
describe('GET /projects/:id — install feedback', () => {
  it('returns null when nobody has entered any', async () => {
    const res = await get('/projects/p1');
    expect((await res.json()).installFeedback).toBeNull();
  });

  it('returns the full object, read-only, once one exists on a posted record', async () => {
    store.data.set('records', [
      {
        id: 'r1',
        projectId: 'p1',
        status: 'posted',
        postedAt: NOW,
        installFeedback: {
          outcome: 'rework',
          whatChanged: ['Panel layout'],
          notes: 'Moved 2 panels west',
          link: 'https://workspace.slack.com/archives/C1/p1',
          editedBy: 'Omar Rajab',
          editedAt: NOW,
        },
      },
    ]);
    const res = await get('/projects/p1');
    const json = await res.json();
    expect(json.installFeedback).toEqual({
      outcome: 'rework',
      whatChanged: ['Panel layout'],
      notes: 'Moved 2 panels west',
      link: 'https://workspace.slack.com/archives/C1/p1',
      editedBy: 'Omar Rajab',
      editedAt: NOW,
    });
  });

  it('PATCH /projects/:id silently ignores an installFeedback body field — no write path exists for it, by the bot or anyone', async () => {
    store.data.set('records', [{ id: 'r1', projectId: 'p1', status: 'posted', postedAt: NOW, installFeedback: { outcome: 'as-designed' } }]);
    const res = await patch('/projects/p1', { installFeedback: { outcome: 'rework' } });
    // Not a field this route recognizes at all → "nothing to change".
    expect(res.status).toBe(400);
    const records = (await store.get('records')) as { installFeedback: { outcome: string } }[];
    expect(records[0].installFeedback.outcome).toBe('as-designed');
  });
});

// Redesign field (Aboud 2026-11-29) — bot-set only, no board UI control.
describe('PATCH /projects/:id — Redesign fields', () => {
  it('sets redesign/redesignNote/redesignSource, stamps redesignUpdatedAt, logs the change', async () => {
    const res = await patch('/projects/p1', {
      redesign: 'confirmed',
      redesignNote: 'Panel count dropped from 24 to 18',
      redesignSource: 'https://workspace.slack.com/archives/C1/p1',
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.project.redesign).toBe('confirmed');
    expect(json.project.redesignNote).toBe('Panel count dropped from 24 to 18');
    expect(json.project.redesignSource).toBe('https://workspace.slack.com/archives/C1/p1');

    const board = (await store.get('board')) as {
      projects: { id: string; redesignUpdatedAt?: string }[];
      activity: { action: string; changes?: Record<string, unknown> }[];
    };
    const p = board.projects.find((x) => x.id === 'p1')!;
    expect(typeof p.redesignUpdatedAt).toBe('string');

    const entry = board.activity.find((a) => a.action === 'update');
    expect(entry).toBeTruthy();
    expect(entry!.changes).toHaveProperty('redesign');
    expect(entry!.changes).toHaveProperty('redesignNote');
    expect(entry!.changes).toHaveProperty('redesignSource');
    // Server-stamped metadata, not a loggable field change on its own.
    expect(entry!.changes).not.toHaveProperty('redesignUpdatedAt');
  });

  it('400s for an invalid redesign value', async () => {
    const res = await patch('/projects/p1', { redesign: 'maybe' });
    expect(res.status).toBe(400);
  });

  it('clears all three fields back to null with explicit nulls', async () => {
    await patch('/projects/p1', { redesign: 'possible', redesignNote: 'temp', redesignSource: 'https://x' });
    const res = await patch('/projects/p1', { redesign: null, redesignNote: null, redesignSource: null });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.project.redesign).toBeNull();
    expect(json.project.redesignNote).toBeNull();
    expect(json.project.redesignSource).toBeNull();
  });

  it('does not stamp redesignUpdatedAt when patching an unrelated field', async () => {
    const res = await patch('/projects/p1', { stars: 3 });
    expect(res.status).toBe(200);
    const board = (await store.get('board')) as { projects: { id: string; redesignUpdatedAt?: string }[] };
    expect(board.projects.find((p) => p.id === 'p1')?.redesignUpdatedAt).toBeUndefined();
  });

  it('GET /board carries the fields, null when never set', async () => {
    const res = await get('/board');
    const json = await res.json();
    const row = json.projects.find((r: { id: string }) => r.id === 'p1');
    expect(row.redesign).toBeNull();
    expect(row.redesignNote).toBeNull();
    expect(row.redesignSource).toBeNull();
    expect(row.redesignUpdatedAt).toBeNull();
  });

  it('GET /board?redesign=confirmed filters to only confirmed rows', async () => {
    await patch('/projects/p1', { redesign: 'confirmed' });
    const confirmedRes = await get('/board?redesign=confirmed');
    expect((await confirmedRes.json()).projects.map((r: { id: string }) => r.id)).toEqual(['p1']);
    const possibleRes = await get('/board?redesign=possible');
    expect((await possibleRes.json()).projects).toEqual([]);
  });
});

// Expanded Redesign fields (Aboud 2026-11-30): types, driver, waiting-on,
// HCO signed, conflict marker, and the append-only history.
describe('PATCH /projects/:id — Redesign refinement (2026-11-30)', () => {
  it('sets redesignTypes, deduped, and 400s on an unknown type', async () => {
    const res = await patch('/projects/p1', {
      redesignTypes: ['Battery move', 'Battery move', 'Panel add/remove'],
    });
    expect(res.status).toBe(200);
    expect((await res.json()).project.redesignTypes).toEqual(['Battery move', 'Panel add/remove']);

    const bad = await patch('/projects/p1', { redesignTypes: ['Not a real type'] });
    expect(bad.status).toBe(400);
  });

  it('validates redesignDriver, redesignWaitingOn, redesignHcoSigned against their enums', async () => {
    expect((await patch('/projects/p1', { redesignDriver: 'weather' })).status).toBe(400);
    expect((await patch('/projects/p1', { redesignDriver: 'AHJ' })).status).toBe(200);
    expect((await patch('/projects/p1', { redesignWaitingOn: 'inspector' })).status).toBe(400);
    expect((await patch('/projects/p1', { redesignWaitingOn: 'Solrite' })).status).toBe(200);
    expect((await patch('/projects/p1', { redesignHcoSigned: 'maybe' })).status).toBe(400);
    expect((await patch('/projects/p1', { redesignHcoSigned: 'not-seen' })).status).toBe(200);
  });

  it('sets redesignConflict as free text, shown separately from the main fields', async () => {
    const res = await patch('/projects/p1', { redesignConflict: 'Designer says battery stays put, bot said moved' });
    expect(res.status).toBe(200);
    expect((await res.json()).project.redesignConflict).toBe('Designer says battery stays put, bot said moved');
  });

  it('clears redesignTypes/Driver/WaitingOn/HcoSigned/Conflict with explicit nulls', async () => {
    await patch('/projects/p1', {
      redesignTypes: ['HCO only'],
      redesignDriver: 'homeowner',
      redesignWaitingOn: 'designer',
      redesignHcoSigned: 'no',
      redesignConflict: 'temp',
    });
    const res = await patch('/projects/p1', {
      redesignTypes: null,
      redesignDriver: null,
      redesignWaitingOn: null,
      redesignHcoSigned: null,
      redesignConflict: null,
    });
    const json = await res.json();
    expect(json.project.redesignTypes).toEqual([]);
    expect(json.project.redesignDriver).toBeNull();
    expect(json.project.redesignWaitingOn).toBeNull();
    expect(json.project.redesignHcoSigned).toBeNull();
    expect(json.project.redesignConflict).toBeNull();
  });

  it('appends one redesignHistory entry per redesign-touching PATCH, value/note/source only', async () => {
    // mergeBoard's project merge is "strictly newer updatedAt wins" — two
    // real-clock PATCHes issued back-to-back can land in the same
    // millisecond and the second would be silently dropped. Fake timers
    // force each call onto a distinct, unambiguous tick.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(NOW) + 1000);
      await patch('/projects/p1', { redesign: 'possible', redesignNote: 'First pass' });
      vi.setSystemTime(Date.parse(NOW) + 2000);
      await patch('/projects/p1', { redesignDriver: 'site' }); // touches redesign namespace, no value/note change
      vi.setSystemTime(Date.parse(NOW) + 3000);
      const res = await patch('/projects/p1', { redesign: 'confirmed', redesignNote: 'Confirmed with CLR' });
      expect(res.status).toBe(200);

      const board = (await store.get('board')) as {
        projects: { id: string; redesignHistory?: { value: string | null; note: string | null; by: string }[] }[];
      };
      const history = board.projects.find((p) => p.id === 'p1')!.redesignHistory!;
      expect(history).toHaveLength(3);
      expect(history[0]).toMatchObject({ value: 'possible', note: 'First pass' });
      expect(history[1]).toMatchObject({ value: 'possible', note: 'First pass' }); // driver-only patch snapshots the unchanged value/note
      expect(history[2]).toMatchObject({ value: 'confirmed', note: 'Confirmed with CLR' });
      expect(history.every((h) => h.by === 'SOW Bot - Aboud')).toBe(true);

      // An unrelated field (stars) must NOT append to history.
      vi.setSystemTime(Date.parse(NOW) + 4000);
      await patch('/projects/p1', { stars: 2 });
      const board2 = (await store.get('board')) as { projects: { id: string; redesignHistory?: unknown[] }[] };
      expect(board2.projects.find((p) => p.id === 'p1')!.redesignHistory).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps redesignHistory at 50 entries, dropping the oldest', async () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 52; i++) {
        vi.setSystemTime(Date.parse(NOW) + (i + 1) * 1000);
        await patch('/projects/p1', { redesignNote: `note ${i}` });
      }
      const board = (await store.get('board')) as { projects: { id: string; redesignHistory?: { note: string | null }[] }[] };
      const history = board.projects.find((p) => p.id === 'p1')!.redesignHistory!;
      expect(history).toHaveLength(50);
      expect(history[0].note).toBe('note 2'); // the oldest 2 of 52 fell off
      expect(history[49].note).toBe('note 51');
    } finally {
      vi.useRealTimers();
    }
  });

  it('GET /projects/:id returns the full redesignHistory array; GET /board returns only the count', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(NOW) + 1000);
      await patch('/projects/p1', { redesign: 'possible', redesignNote: 'a' });
      vi.setSystemTime(Date.parse(NOW) + 2000);
      await patch('/projects/p1', { redesign: 'confirmed', redesignNote: 'b' });
    } finally {
      vi.useRealTimers();
    }

    const single = await get('/projects/p1');
    const singleJson = await single.json();
    expect(singleJson.redesignHistory).toHaveLength(2);

    const board = await get('/board');
    const row = (await board.json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(row.redesignHistoryCount).toBe(2);
    expect(row.redesignHistory).toBeUndefined();
  });

  it('GET /board carries redesignStale — only Possible rows untouched 7+ days', async () => {
    const stale = await get('/board');
    expect((await stale.json()).projects.find((r: { id: string }) => r.id === 'p1').redesignStale).toBe(false);
    // Backdating redesignUpdatedAt directly in the store (test-only shortcut —
    // the API itself always stamps "now", never a past date).
    const board = (await store.get('board')) as { projects: { id: string; redesign?: string; redesignUpdatedAt?: string }[] };
    const p = board.projects.find((x) => x.id === 'p1')!;
    p.redesign = 'possible';
    p.redesignUpdatedAt = '2020-01-01T00:00:00.000Z';
    await store.setJSON('board', board);
    const res = await get('/board');
    expect((await res.json()).projects.find((r: { id: string }) => r.id === 'p1').redesignStale).toBe(true);
  });
});

// SOW Bot's pre-deploy asks (2026-12-01).
describe('designedDate on create and PATCH', () => {
  it('POST /projects stores it and returns it on the row', async () => {
    const res = await post('/projects', { name: 'Dated On Create', designedDate: '2026-12-04' });
    expect(res.status).toBe(201);
    expect((await res.json()).project.designedDate).toBe('2026-12-04');
    const board = await readBoard();
    expect(board.projects.find((p) => p.name === 'Dated On Create')!.designedDate).toBe('2026-12-04');
  });

  it('sourceUrl and requestedBy already worked, and still do — pinned so nobody "adds" them twice', async () => {
    const res = await post('/projects', {
      name: 'Linked Row',
      sourceUrl: 'https://solrite.lightning.force.com/lightning/r/Opportunity/006XX/view',
      requestedBy: 'daily-sync',
    });
    const { project } = await res.json();
    expect(project.sourceUrl).toBe('https://solrite.lightning.force.com/lightning/r/Opportunity/006XX/view');
    expect(project.requestedBy).toBe('daily-sync');
  });

  it('PATCH sets it, logs it under its own field, and null clears it', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const set = await patch('/projects/p1', { designedDate: '2026-12-04' });
      expect(set.status).toBe(200);
      expect((await set.json()).project.designedDate).toBe('2026-12-04');
      const board = await readBoard();
      const entry = board.activity.find((a) => a.action === 'update')!;
      expect(entry.changes).toHaveProperty('designedDate');

      tick(2);
      const cleared = await patch('/projects/p1', { designedDate: null });
      expect((await cleared.json()).project.designedDate).toBeNull();
    });
  });

  it('400s on anything that is not a real calendar date in YYYY-MM-DD', async () => {
    for (const bad of ['12/04/2026', '2026-12-4', 'next Tuesday', '2026-02-31', '2026-13-01', '']) {
      const res = await patch('/projects/p1', { designedDate: bad });
      expect(res.status, `expected 400 for ${JSON.stringify(bad)}`).toBe(400);
    }
    expect((await post('/projects', { name: 'Bad Date', designedDate: '31-12-2026' })).status).toBe(400);
  });

  it('GET /board carries designedDate, null when unset', async () => {
    const row = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(row.designedDate).toBeNull();
  });

  it('a reverted designedDate goes back to its old value', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { designedDate: '2026-12-04' });
      tick(2);
      const { batchId } = await (await patch('/projects/p1', { designedDate: '2026-12-09' })).json();
      tick(3);
      await post(`/changes/${batchId}/revert`, {});
      const board = await readBoard();
      expect(board.projects.find((p) => p.id === 'p1')!.designedDate).toBe('2026-12-04');
    });
  });

  it('is permission-scoped like the board scopes it — a restricted column refuses a member token', async () => {
    const board = await readBoard();
    board.activity = [];
    (board as Record<string, unknown>).columnPerms = [
      { id: 'designedDate', columnKey: 'designedDate', editors: ['aboudyousef'], updatedAt: NOW, updatedBy: 'aboudyousef' },
    ];
    await store.setJSON('board', board);
    // HUMAN_TOKEN is orajab, a member, not in `editors`.
    const res = await patch('/projects/p1', { designedDate: '2026-12-04' }, HUMAN_TOKEN);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain('designedDate');
  });
});

// Phase through the bot API (SOW Bot request, 2026-12-04). `phaseId` has been
// on board rows since the beginning and was reachable from nowhere on this API
// — `POST /projects` hardcoded `null`, `PATCH` ignored it, and no read route
// exposed it. SOW Bot syncs Salesforce's own per-row Project Status each
// morning, so it needs to both read and set it, in BOTH directions.
describe('phase on the read routes, create and PATCH', () => {
  /** The board's own two phase labels — exact ids/names from src/lib/board.ts. */
  async function seedPhases() {
    const board = await readBoard();
    board.labels.push(
      { id: 'phase-design', columnKey: 'phase', name: 'Design', sortOrder: 10 },
      { id: 'phase-schedule', columnKey: 'phase', name: 'Schedule', sortOrder: 20 },
    );
    await store.setJSON('board', board);
  }

  const updateEntries = async () => (await readBoard()).activity.filter((a) => a.action === 'update');

  beforeEach(seedPhases);

  it('POST /projects stores a phase given by name, and returns it as a name', async () => {
    const res = await post('/projects', { name: 'Phased On Create', phase: 'Schedule' });
    expect(res.status).toBe(201);
    expect((await res.json()).project.phase).toBe('Schedule');
    expect((await readBoard()).projects.find((p) => p.name === 'Phased On Create')!.phaseId).toBe('phase-schedule');
  });

  it('POST /projects resolves the name case-insensitively, same as status', async () => {
    const res = await post('/projects', { name: 'Lowercase Phase', phase: 'design' });
    expect(res.status).toBe(201);
    expect((await res.json()).project.phase).toBe('Design');
  });

  it('POST /projects without a phase still creates an unplaced row — phaseId null, phase null', async () => {
    const res = await post('/projects', { name: 'No Phase At All' });
    expect(res.status).toBe(201);
    expect((await res.json()).project.phase).toBeNull();
    expect((await readBoard()).projects.find((p) => p.name === 'No Phase At All')!.phaseId).toBeNull();
  });

  it('POST /projects 400s on an unknown phase name, and creates nothing', async () => {
    const res = await post('/projects', { name: 'Bad Phase', phase: 'Permitting' });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('bad_request');
    expect(json.error).toBe('unknown phase "Permitting"');
    expect((await readBoard()).projects.some((p) => p.name === 'Bad Phase')).toBe(false);
  });

  it('PATCH moves a row Design -> Schedule AND Schedule -> Design, logging the label names', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const toDesign = await patch('/projects/p1', { phase: 'Design' });
      expect(toDesign.status).toBe(200);
      expect((await toDesign.json()).project.phase).toBe('Design');

      tick(2);
      const forward = await patch('/projects/p1', { phase: 'Schedule' });
      expect(forward.status).toBe(200);
      expect((await forward.json()).project.phase).toBe('Schedule');
      expect(
        (await updateEntries()).some(
          (a) => (a.changes as Record<string, { old: string; new: string }>).phaseId?.old === 'Design'
            && (a.changes as Record<string, { old: string; new: string }>).phaseId?.new === 'Schedule',
        ),
      ).toBe(true);

      // ...and BACKWARDS. The import reconciler's "Schedule beats Design"
      // rule (src/lib/sfImport.ts, Aboud 2026-10-19) governs a blunt report
      // PASTE and deliberately does not apply here — this API syncs one named
      // row from Salesforce's own Project Status (Aboud approved, 2026-12-04).
      tick(3);
      const backward = await patch('/projects/p1', { phase: 'Design' });
      expect(backward.status).toBe(200);
      expect((await backward.json()).project.phase).toBe('Design');
      expect((await readBoard()).projects.find((p) => p.id === 'p1')!.phaseId).toBe('phase-design');
      expect(
        (await updateEntries()).some(
          (a) => (a.changes as Record<string, { old: string; new: string }>).phaseId?.old === 'Schedule'
            && (a.changes as Record<string, { old: string; new: string }>).phaseId?.new === 'Design',
        ),
      ).toBe(true);
    });
  });

  it('PATCH 400s on an unknown phase name and writes nothing', async () => {
    const res = await patch('/projects/p1', { phase: 'Permitting' });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('bad_request');
    expect(json.error).toBe('unknown phase "Permitting"');
    const board = await readBoard();
    expect(board.projects.find((p) => p.id === 'p1')!.phaseId).toBeUndefined();
    expect(board.activity).toEqual([]);
  });

  it('PATCH phase: null on a row with no phase is a noop — nothing logged', async () => {
    const res = await patch('/projects/p1', { phase: null });
    expect(res.status).toBe(200);
    expect((await res.json()).noop).toBe(true);
    expect((await readBoard()).activity).toEqual([]);
  });

  it('PATCH phase: null clears the phase, logs it, and the batch reverts back to the old phase', async () => {
    await onTicks(async (tick) => {
      tick(1);
      expect((await patch('/projects/p1', { phase: 'Schedule' })).status).toBe(200);
      tick(2);
      const res = await patch('/projects/p1', { phase: null });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.project.phase).toBeNull();
      expect((await readBoard()).projects.find((p) => p.id === 'p1')!.phaseId).toBeNull();
      const entry = (await updateEntries()).find((a) => a.batchId === json.batchId);
      expect(entry?.changes).toEqual({ phaseId: { old: 'Schedule', new: '—' } });

      tick(3);
      const reverted = await (await post(`/changes/${json.batchId}/revert`, {})).json();
      expect(reverted.reverted).toEqual(['p1']);
      expect((await readBoard()).projects.find((p) => p.id === 'p1')!.phaseId).toBe('phase-schedule');
    });
  });

  it('PATCH phase: null respects the row lock, and a non-string phase is a 400', async () => {
    const board = await readBoard();
    Object.assign(board.projects.find((p) => p.id === 'p1')!, { phaseId: 'phase-design', archivedAt: NOW });
    await store.setJSON('board', board);
    const locked = await patch('/projects/p1', { phase: null });
    expect(locked.status).toBe(409);
    expect((await locked.json()).code).toBe('row_locked');

    seed();
    await seedPhases();
    const bad = await patch('/projects/p1', { phase: 7 });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('phase must be "Design", "Schedule", or null to clear it');
  });

  it('a phase PATCH never fires project.status_changed — that event stays status-only', async () => {
    const res = await patch('/projects/p1', { phase: 'Schedule' });
    expect(res.status).toBe(200);
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('a phase PATCH never seeds a Pre-Design sub-status, nor stamps redesign metadata', async () => {
    await patch('/projects/p1', { phase: 'Schedule' });
    const p = (await readBoard()).projects.find((x) => x.id === 'p1')!;
    expect(p.preDesignStatusId).toBeUndefined();
    expect(p.redesignUpdatedAt).toBeUndefined();
    expect(p.redesignHistory).toBeUndefined();
  });

  it('a phase alongside another field lands in ONE activity batch', async () => {
    const res = await patch('/projects/p1', { phase: 'Schedule', stars: 4 });
    expect(res.status).toBe(200);
    const { batchId } = await res.json();
    const entries = (await readBoard()).activity.filter((a) => a.batchId === batchId);
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0].changes as Record<string, unknown>).sort()).toEqual(['phaseId', 'rating']);
  });

  it('re-sending the phase a row is already on is a 200 noop — no second activity entry', async () => {
    await onTicks(async (tick) => {
      tick(1);
      expect((await patch('/projects/p1', { phase: 'Schedule' })).status).toBe(200);
      tick(2);
      const again = await patch('/projects/p1', { phase: 'Schedule' });
      expect(again.status).toBe(200);
      const json = await again.json();
      expect(json.noop).toBe(true);
      expect(json.project.phase).toBe('Schedule');
      expect(await updateEntries()).toHaveLength(1);
    });
  });

  it('dryRun reports wouldChange.phaseId and writes absolutely nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await patch('/projects/p1', { phase: 'Schedule', dryRun: true });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.dryRun).toBe(true);
    expect(json.project.phase).toBe('Schedule');
    // The label NAMES on both sides, never the ids — the same display the
    // activity bell would have shown.
    expect(json.wouldChange.phaseId).toEqual({ old: '—', new: 'Schedule' });

    expect(JSON.stringify(await readBoard())).toBe(snapshot);
    expect(await store.get('idempotency')).toBeNull();
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('dryRun still 400s on an unknown phase, and rehearses a null phase without writing', async () => {
    expect((await patch('/projects/p1', { phase: 'Permitting', dryRun: true })).status).toBe(400);
    const board = await readBoard();
    Object.assign(board.projects.find((p) => p.id === 'p1')!, { phaseId: 'phase-design' });
    await store.setJSON('board', board);
    const res = await patch('/projects/p1', { phase: null, dryRun: true });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.wouldChange).toEqual({ phaseId: { old: 'Design', new: '—' } });
    expect(json.project.phase).toBeNull();
    expect((await readBoard()).projects.find((p) => p.id === 'p1')!.phaseId).toBe('phase-design');
  });

  it('is permission-scoped by the `phase` column, exactly as the browser scopes it', async () => {
    // MUST mirror PATCH_COLUMN in src/board/BoardTab.tsx, which maps
    // phaseId -> 'phase'. Without the entry a MEMBER token would write past a
    // restriction a human in the same role is held to.
    const board = await readBoard();
    (board as Record<string, unknown>).columnPerms = [
      { id: 'phase', columnKey: 'phase', editors: ['aboudyousef'], updatedAt: NOW, updatedBy: 'aboudyousef' },
    ];
    await store.setJSON('board', board);

    // HUMAN_TOKEN is orajab, a member, not in `editors`.
    const refused = await patch('/projects/p1', { phase: 'Schedule' }, HUMAN_TOKEN);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain('phase');
    expect((await readBoard()).projects.find((p) => p.id === 'p1')!.phaseId).toBeUndefined();

    // ...and an admin always passes.
    expect((await patch('/projects/p1', { phase: 'Schedule' })).status).toBe(200);
  });

  it('GET /board carries phase, null until it is set', async () => {
    const before = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(before.phase).toBeNull();
    await patch('/projects/p1', { phase: 'Schedule' });
    const after = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(after.phase).toBe('Schedule');
  });

  it('GET /projects/:id and GET /projects?ids= carry it too — one serializer, three routes', async () => {
    await patch('/projects/p1', { phase: 'Design' });
    const single = await (await get('/projects/p1')).json();
    expect(single.project.phase).toBe('Design');
    const batch = await (await get('/projects?ids=p1')).json();
    expect(batch.projects[0].project.phase).toBe('Design');
  });

  it('a reverted phase change goes back to its old label', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { phase: 'Design' });
      tick(2);
      const { batchId } = await (await patch('/projects/p1', { phase: 'Schedule' })).json();
      tick(3);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect(res.status).toBe(200);
      expect((await res.json()).reverted).toEqual(['p1']);
      expect((await readBoard()).projects.find((p) => p.id === 'p1')!.phaseId).toBe('phase-design');
    });
  });
});

// Salesforce notes through the bot API (SOW Bot request, 2026-12-04). The bot
// SUPPLIES the five values — there is no server-side Salesforce access
// anywhere in this app and none was added. Until now the board tab's
// "Import from Salesforce" .xlsx flow was the only writer, so the rows the bot
// creates each weekday reached the team with an empty Compose banner.
describe('POST /projects — sfNotes', () => {
  const NOTES = { alerts: 'Dog on site, call ahead.', utilityDesign: 'Main breaker upgrade required.' };

  it('stores the notes, stamps sfNotesAt, and reports which sections it filled', async () => {
    const res = await post('/projects', { name: 'Notes On Create', sfNotes: NOTES });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.sfNotesFilled).toEqual(['alerts', 'utilityDesign']);
    expect(typeof json.project.sfNotesAt).toBe('string');

    const board = await readBoard();
    const p = board.projects.find((x) => x.name === 'Notes On Create')!;
    expect(p.sfNotes).toEqual(NOTES);
    expect(p.sfNotesAt).toBe(p.createdAt);
  });

  it('trims each section and drops the blank ones — all-blank is an empty fill list, not a write', async () => {
    const res = await post('/projects', { name: 'Blank Notes', sfNotes: { alerts: '   ', ahjBattery: '\n\t' } });
    expect(res.status).toBe(201);
    expect((await res.json()).sfNotesFilled).toEqual([]);
    const p = (await readBoard()).projects.find((x) => x.name === 'Blank Notes')!;
    expect(p.sfNotes).toBeUndefined();
    expect(p.sfNotesAt).toBeUndefined();

    const trimmed = await post('/projects', { name: 'Trimmed Notes', sfNotes: { alerts: '  Dog on site.  ' } });
    expect(((await trimmed.json()).project as { sfNotesAt: string }).sfNotesAt).toBeTruthy();
    expect((await readBoard()).projects.find((x) => x.name === 'Trimmed Notes')!.sfNotes).toEqual({ alerts: 'Dog on site.' });
  });

  it('a create WITHOUT sfNotes is unchanged — no fields, no sfNotesFilled key at all', async () => {
    const res = await post('/projects', { name: 'No Notes At All' });
    const json = await res.json();
    expect(json.sfNotesFilled).toBeUndefined();
    expect(json.project.sfNotesAt).toBeNull();
    const p = (await readBoard()).projects.find((x) => x.name === 'No Notes At All')!;
    expect(p.sfNotes).toBeUndefined();
    expect(p.sfNotesAt).toBeUndefined();
  });

  it('the create activity entry still logs the name only — notes are not a create diff', async () => {
    await post('/projects', { name: 'Create Log Shape', sfNotes: NOTES });
    const board = await readBoard();
    const entry = board.activity.find((a) => a.action === 'create' && a.projectId !== 'p1')!;
    expect(Object.keys(entry.changes as Record<string, unknown>)).toEqual(['name']);
  });

  it('400s on every validation failure, naming the problem', async () => {
    const bad = async (sfNotes: unknown) => {
      const res = await post('/projects', { name: `Bad ${JSON.stringify(sfNotes)}`, sfNotes });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe('bad_request');
      return json.error as string;
    };
    expect(await bad({ ahjNotes: 'typo' })).toContain('ahjNotes');
    expect(await bad({ alerts: 42 })).toContain('sfNotes.alerts');
    expect(await bad({ alerts: null })).toContain('sfNotes.alerts');
    expect(await bad({ ahjDesign: 'x'.repeat(8001) })).toContain('8000');
    expect(await bad('alerts: dog on site')).toContain('must be an object');
    expect(await bad(null)).toContain('null');
    // Nothing was created by any of those.
    expect((await readBoard()).projects.filter((p) => String(p.name).startsWith('Bad '))).toEqual([]);
  });
});

// FILL-ONLY-EMPTY, per section. The bot fills a gap; it never arbitrates. The
// .xlsx import remains the only writer allowed to overwrite or clear notes.
describe('PATCH /projects/:id — sfNotes (fill-only-empty)', () => {
  it('fills an empty row, stamps sfNotesAt, and logs the section summary pair', async () => {
    const res = await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site, call ahead.' } });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.sfNotesFilled).toEqual(['alerts']);
    expect(json.sfNotesSkipped).toEqual([]);
    expect(typeof json.project.sfNotesAt).toBe('string');

    const board = await readBoard();
    const p = board.projects.find((x) => x.id === 'p1')!;
    expect(p.sfNotes).toEqual({ alerts: 'Dog on site, call ahead.' });
    expect(p.sfNotesAt).toBe(p.updatedAt);

    const entry = board.activity.find((a) => a.action === 'update')!;
    // Section LABELS, never the text — the exact client convention
    // (src/lib/board.activityForPatch).
    expect(entry.changes).toMatchObject({ sfNotes: { old: '—', new: 'Scheduling alerts' } });
    expect(entry.changes).not.toHaveProperty('sfNotesAt');
  });

  it('a second identical PATCH is a noop: all skipped, no new activity, sfNotesAt unchanged', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site.' } });
      const stampedAt = (await readBoard()).projects.find((x) => x.id === 'p1')!.sfNotesAt;

      tick(2);
      const res = await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site.' } });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.noop).toBe(true);
      expect(json.sfNotesFilled).toEqual([]);
      expect(json.sfNotesSkipped).toEqual(['alerts']);

      const board = await readBoard();
      expect(board.activity.filter((a) => a.action === 'update')).toHaveLength(1);
      expect(board.projects.find((x) => x.id === 'p1')!.sfNotesAt).toBe(stampedAt);
    });
  });

  it('per section: an already-filled section is SKIPPED and its text never altered', async () => {
    // A prior xlsx import wrote AHJ design requirements; the bot has both that
    // and a scheduling alert to offer.
    const seeded = await readBoard();
    const p = seeded.projects.find((x) => x.id === 'p1')!;
    p.sfNotes = { ahjDesign: 'From the xlsx import — stamped plans required.' };
    p.sfNotesAt = NOW;
    await store.setJSON('board', seeded);

    const res = await patch('/projects/p1', {
      sfNotes: { ahjDesign: 'The bot would have written this.', alerts: 'Dog on site.' },
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.sfNotesFilled).toEqual(['alerts']);
    expect(json.sfNotesSkipped).toEqual(['ahjDesign']);

    const board = await readBoard();
    const after = board.projects.find((x) => x.id === 'p1')!;
    expect(after.sfNotes).toEqual({
      ahjDesign: 'From the xlsx import — stamped plans required.',
      alerts: 'Dog on site.',
    });
    const entry = board.activity.find((a) => a.action === 'update')!;
    expect(entry.changes).toMatchObject({
      sfNotes: { old: 'AHJ — design requirements', new: 'Scheduling alerts · AHJ — design requirements' },
    });
  });

  it('rides in ONE activity batch alongside another field', async () => {
    const res = await patch('/projects/p1', { designedDate: '2026-12-04', sfNotes: { alerts: 'Dog on site.' } });
    expect(res.status).toBe(200);
    const { batchId } = await res.json();
    const board = await readBoard();
    const entries = board.activity.filter((a) => a.batchId === batchId);
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0].changes as Record<string, unknown>).sort()).toEqual(['designedDate', 'sfNotes']);
  });

  it('never touches redesignUpdatedAt or redesignHistory', async () => {
    await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site.' } });
    const p = (await readBoard()).projects.find((x) => x.id === 'p1')!;
    expect(p.redesignUpdatedAt).toBeUndefined();
    expect(p.redesignHistory).toBeUndefined();
  });

  it('sfNotes alone counts as "something to change" — never the 400 nothing-to-change guard', async () => {
    // Even when every provided section is skipped, the call is a 200 noop with
    // the skipped list, not a 400 that reads as "you sent me nothing".
    const seeded = await readBoard();
    seeded.projects.find((x) => x.id === 'p1')!.sfNotes = { alerts: 'already here' };
    await store.setJSON('board', seeded);
    const res = await patch('/projects/p1', { sfNotes: { alerts: 'bot version' } });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.noop).toBe(true);
    expect(json.sfNotesSkipped).toEqual(['alerts']);
    expect((await readBoard()).projects.find((x) => x.id === 'p1')!.sfNotes).toEqual({ alerts: 'already here' });
  });

  it('a PATCH with no sfNotes in the body carries neither report field', async () => {
    const json = await (await patch('/projects/p1', { stars: 3 })).json();
    expect(json.sfNotesFilled).toBeUndefined();
    expect(json.sfNotesSkipped).toBeUndefined();
  });

  it('400s on the same validation failures as create, and writes nothing', async () => {
    for (const sfNotes of [{ ahjNotes: 'typo' }, { alerts: 7 }, { alerts: null }, { alerts: 'x'.repeat(8001) }, 'nope', null, []]) {
      const res = await patch('/projects/p1', { sfNotes });
      expect(res.status, `expected 400 for ${JSON.stringify(sfNotes)}`).toBe(400);
      expect((await res.json()).code).toBe('bad_request');
    }
    const board = await readBoard();
    expect(board.projects.find((x) => x.id === 'p1')!.sfNotes).toBeUndefined();
    expect(board.activity).toEqual([]);
  });

  it('an empty sfNotes object is a 400 only when nothing else is in the body', async () => {
    // `{}` passes validation (no bad section) but asks for nothing — with no
    // other field there is genuinely nothing to change.
    expect((await patch('/projects/p1', { sfNotes: {} })).status).toBe(400);
    const withField = await patch('/projects/p1', { sfNotes: {}, stars: 2 });
    expect(withField.status).toBe(200);
    const json = await withField.json();
    expect(json.sfNotesFilled).toEqual([]);
    expect(json.sfNotesSkipped).toEqual([]);
  });
});

// dryRun (SOW Bot request, 2026-12-04): "I never test against production
// data." Full validation and the full computed result, zero writes.
describe('PATCH /projects/:id — dryRun', () => {
  it('computes the whole result and writes absolutely nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await patch('/projects/p1', {
      designedDate: '2026-12-09',
      sfNotes: { alerts: 'Dog on site.' },
      dryRun: true,
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.dryRun).toBe(true);
    expect(json.project.designedDate).toBe('2026-12-09');
    expect(typeof json.project.sfNotesAt).toBe('string');
    expect(Object.keys(json.wouldChange).sort()).toEqual(['designedDate', 'sfNotes']);
    expect(json.wouldChange.sfNotes).toEqual({ old: '—', new: 'Scheduling alerts' });
    expect(json.sfNotesFilled).toEqual(['alerts']);
    expect(json.sfNotesSkipped).toEqual([]);

    // The board blob is byte-identical, there is no activity, no idempotency
    // record, and no webhook went out.
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
    expect(await store.get('idempotency')).toBeNull();
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('reports the per-section skips without writing them either', async () => {
    const seeded = await readBoard();
    seeded.projects.find((x) => x.id === 'p1')!.sfNotes = { alerts: 'already here' };
    await store.setJSON('board', seeded);
    const snapshot = JSON.stringify(await readBoard());

    const json = await (await patch('/projects/p1', { sfNotes: { alerts: 'bot', ahjBattery: 'new' }, dryRun: true })).json();
    expect(json.sfNotesFilled).toEqual(['ahjBattery']);
    expect(json.sfNotesSkipped).toEqual(['alerts']);
    expect(json.project.sfNotesAt).toBeTruthy();
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('a status dryRun never fires project.status_changed', async () => {
    const board = await readBoard();
    board.labels.push({ id: 'status-review', columnKey: 'status', name: 'Installation Review' });
    await store.setJSON('board', board);
    const res = await patch('/projects/p1', { status: 'Installation Review', dryRun: true });
    expect(res.status).toBe(200);
    expect((await res.json()).project.status).toBe('Installation Review');
    expect(sendWebhookMock).not.toHaveBeenCalled();
    expect((await readBoard()).projects.find((x) => x.id === 'p1')!.statusId).toBeNull();
  });

  it('still returns the real 4xx on invalid input — that is the whole point', async () => {
    expect((await patch('/projects/p1', { sfNotes: { ahjNotes: 'typo' }, dryRun: true })).status).toBe(400);
    expect((await patch('/projects/p1', { designedDate: '12/09/2026', dryRun: true })).status).toBe(400);
    expect((await patch('/projects/p1', { status: 'No Such Status', dryRun: true })).status).toBe(400);
    expect((await patch('/projects/p1', { dryRun: true })).status).toBe(400); // nothing to change
    expect((await patch('/projects/nope', { stars: 3, dryRun: true })).status).toBe(404);
  });

  it('is permission-checked like a real write — a restricted column still 403s', async () => {
    const board = await readBoard();
    (board as Record<string, unknown>).columnPerms = [
      { id: 'designedDate', columnKey: 'designedDate', editors: ['aboudyousef'], updatedAt: NOW, updatedBy: 'aboudyousef' },
    ];
    await store.setJSON('board', board);
    const res = await patch('/projects/p1', { designedDate: '2026-12-04', dryRun: true }, HUMAN_TOKEN);
    expect(res.status).toBe(403);
  });

  it('wouldChange is empty when the patch would change nothing', async () => {
    const json = await (await patch('/projects/p1', { coordinator: '', dryRun: true })).json();
    expect(json.dryRun).toBe(true);
    expect(json.wouldChange).toEqual({});
  });

  it('burns no Idempotency-Key — the same key still works for the real write afterwards', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { stars: 4, dryRun: true }, BOT_TOKEN, { 'Idempotency-Key': 'sf-notes-dry' });
      tick(2);
      const real = await patch('/projects/p1', { stars: 4 }, BOT_TOKEN, { 'Idempotency-Key': 'sf-notes-dry' });
      expect((await real.json()).idempotent).toBeUndefined();
      expect((await readBoard()).projects.find((x) => x.id === 'p1')!.rating).toBe(4);
    });
  });

  it('400s on a non-boolean dryRun rather than guessing', async () => {
    expect((await patch('/projects/p1', { stars: 3, dryRun: 'yes' })).status).toBe(400);
    // Explicit false is the normal write path.
    expect((await patch('/projects/p1', { stars: 3, dryRun: false })).status).toBe(200);
  });
});

describe('sfNotes on the read routes', () => {
  it('GET /projects/:id carries the full notes object and the timestamp, null when never mirrored', async () => {
    const empty = await (await get('/projects/p1')).json();
    expect(empty.sfNotes).toBeNull();
    expect(empty.sfNotesAt).toBeNull();

    await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site.' } });
    const filled = await (await get('/projects/p1')).json();
    expect(filled.sfNotes).toEqual({ alerts: 'Dog on site.' });
    expect(typeof filled.sfNotesAt).toBe('string');
  });

  it('GET /projects?ids= answers identically — one builder, two routes', async () => {
    await patch('/projects/p1', { sfNotes: { ahjBattery: 'Battery disconnect outside.' } });
    const single = await (await get('/projects/p1')).json();
    const batch = await (await get('/projects?ids=p1')).json();
    expect(batch.projects[0]).toEqual(single);
    expect(batch.projects[0].sfNotes).toEqual({ ahjBattery: 'Battery disconnect outside.' });
  });

  it('GET /board carries sfNotesAt ONLY — never the note bodies', async () => {
    const before = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(before.sfNotesAt).toBeNull();
    expect(before.sfNotes).toBeUndefined();

    await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site.' } });
    const after = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(typeof after.sfNotesAt).toBe('string');
    expect(after.sfNotes).toBeUndefined();
  });
});

describe('POST /changes/:batchId/revert — an sfNotes change cannot be reversed', () => {
  it('reverts the other fields, reports sfNotes as skipped, and leaves the notes intact', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { designedDate: '2026-12-04' });
      tick(2);
      const { batchId } = await (await patch('/projects/p1', {
        designedDate: '2026-12-09',
        sfNotes: { alerts: 'Dog on site.' },
      })).json();

      tick(3);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.reverted).toEqual(['p1']);
      expect(json.skipped).toEqual([{ projectId: 'p1', fields: ['sfNotes'] }]);
      expect(json.conflicts).toEqual([]);

      const p = (await readBoard()).projects.find((x) => x.id === 'p1')!;
      expect(p.designedDate).toBe('2026-12-04');
      // Untouched — a summary string has no way back to the note bodies.
      expect(p.sfNotes).toEqual({ alerts: 'Dog on site.' });
      expect(p.sfNotesAt).toBeTruthy();
    });
  });

  it('a batch whose ONLY change is sfNotes reverts nothing, 200, notes intact', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const { batchId } = await (await patch('/projects/p1', { sfNotes: { alerts: 'Dog on site.' } })).json();
      tick(2);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.reverted).toEqual([]);
      expect(json.skipped).toEqual([{ projectId: 'p1', fields: ['sfNotes'] }]);
      expect(json.note).toContain('skipped');
      expect((await readBoard()).projects.find((x) => x.id === 'p1')!.sfNotes).toEqual({ alerts: 'Dog on site.' });
    });
  });
});

describe('GET /changes — actor and action filters', () => {
  beforeEach(async () => {
    const board = await readBoard();
    board.activity = [
      { id: 'a1', projectId: 'p1', actor: 'SOW Bot - Aboud', action: 'create', batchId: 'b1', source: 'api', at: '2026-12-01T09:00:00.000Z' },
      { id: 'a2', projectId: 'p1', actor: 'Omar Rajab', action: 'update', batchId: 'b2', at: '2026-12-01T10:00:00.000Z' },
      { id: 'a3', projectId: 'p2', actor: 'SOW Bot - Aboud', action: 'archive', batchId: 'b3', source: 'api', at: '2026-12-01T11:00:00.000Z' },
      { id: 'a4', projectId: 'p2', actor: 'SOW Bot - Aboud', action: 'update-post', batchId: 'b4', source: 'api', at: '2026-11-01T11:00:00.000Z' },
    ];
    await store.setJSON('board', board);
  });

  const ids = async (qs: string) => (await (await get(`/changes${qs}`)).json()).changes.map((c: { id: string }) => c.id).sort();

  it('filters by actor, case-insensitively', async () => {
    expect(await ids('?actor=SOW%20Bot%20-%20Aboud')).toEqual(['a1', 'a3', 'a4']);
    expect(await ids('?actor=sow%20bot%20-%20aboud')).toEqual(['a1', 'a3', 'a4']);
    expect(await ids('?actor=Omar%20Rajab')).toEqual(['a2']);
    expect(await ids('?actor=Nobody')).toEqual([]);
  });

  it('filters by action, and by a comma-separated list of actions', async () => {
    expect(await ids('?action=create')).toEqual(['a1']);
    expect(await ids('?action=create,archive')).toEqual(['a1', 'a3']);
    expect(await ids('?action=CREATE')).toEqual(['a1']);
  });

  it('composes with since and projectId — the whole cleanup in one call', async () => {
    expect(await ids('?actor=SOW%20Bot%20-%20Aboud&action=create,archive&since=2026-12-01T00:00:00.000Z')).toEqual(['a1', 'a3']);
    expect(await ids('?actor=SOW%20Bot%20-%20Aboud&projectId=p2')).toEqual(['a3', 'a4']);
  });

  it('no filters still returns everything — unchanged behaviour', async () => {
    expect(await ids('')).toEqual(['a1', 'a2', 'a3', 'a4']);
  });
});

describe('GET /projects?ids= — batch read', () => {
  it('returns the same payload as the single route, in the order asked', async () => {
    await seedBotProject('pz1');
    await seedBotProject('pz2');
    const res = await get('/projects?ids=pz2,p1,pz1');
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.projects.map((e: { project: { id: string } }) => e.project.id)).toEqual(['pz2', 'p1', 'pz1']);
    expect(json.notFound).toEqual([]);

    // Byte-for-byte the same object the one-project route builds.
    const single = await (await get('/projects/p1')).json();
    const fromBatch = json.projects.find((e: { project: { id: string } }) => e.project.id === 'p1');
    expect(fromBatch).toEqual(single);
  });

  it('carries the per-project extras, not just the light row', async () => {
    await post('/projects/p1/updates', { text: 'batch read me' });
    const json = await (await get('/projects?ids=p1')).json();
    const entry = json.projects[0];
    expect(entry).toHaveProperty('installFeedback');
    expect(entry).toHaveProperty('redesignHistory');
    expect(entry.updates.some((u: { text: string }) => u.text === 'batch read me')).toBe(true);
    expect(Array.isArray(entry.activity)).toBe(true);
  });

  it('reports unknown ids instead of 404ing the whole call', async () => {
    const json = await (await get('/projects?ids=p1,ghost,also-ghost')).json();
    expect(json.projects).toHaveLength(1);
    expect(json.notFound).toEqual(['ghost', 'also-ghost']);
  });

  it('de-dupes repeated ids', async () => {
    const json = await (await get('/projects?ids=p1,p1,p1')).json();
    expect(json.projects).toHaveLength(1);
  });

  it('400s on a missing ids param, and on more than the 100-id cap — never truncates silently', async () => {
    expect((await get('/projects')).status).toBe(400);
    expect((await get('/projects?ids=')).status).toBe(400);
    expect((await get('/projects?ids=,,,')).status).toBe(400);
    const tooMany = Array.from({ length: 101 }, (_, i) => `id-${i}`).join(',');
    const res = await get(`/projects?ids=${tooMany}`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('101');
  });

  it('does not shadow the single-project route or POST /projects', async () => {
    expect((await get('/projects/p1')).status).toBe(200);
    expect((await post('/projects', { name: 'Still Creates Fine' })).status).toBe(201);
  });
});

// A permanently-deleted project must read as gone on the READ routes too, not
// only the write ones (2026-12-01). Before this, an admin's "Delete
// permanently" left the row fetchable through the API while being hidden from
// every human in the app.
describe('deletedAt reads as gone on the read routes', () => {
  it('GET /projects/:id 404s for a permanently-deleted project', async () => {
    await seedBotProject('pd1', { project: { deletedAt: NOW } });
    const res = await get('/projects/pd1');
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('not_found');
  });

  it('GET /projects?ids= reports it in notFound rather than returning it', async () => {
    await seedBotProject('pd2', { project: { deletedAt: NOW } });
    const json = await (await get('/projects?ids=p1,pd2')).json();
    expect(json.projects.map((e: { project: { id: string } }) => e.project.id)).toEqual(['p1']);
    expect(json.notFound).toEqual(['pd2']);
  });

  it('an ARCHIVED project is still readable — filed, not gone', async () => {
    await onTicks(async (tick) => {
      await seedBotProject('pd3');
      tick(1);
      await del('/projects/pd3'); // archives it
      // GET /board hides it...
      expect((await (await get('/board')).json()).projects.map((r: { id: string }) => r.id)).not.toContain('pd3');
      // ...but the bot must still be able to read it to decide on a restore.
      expect((await get('/projects/pd3')).status).toBe(200);
      const batch = await (await get('/projects?ids=pd3')).json();
      expect(batch.projects).toHaveLength(1);
      expect(batch.notFound).toEqual([]);
    });
  });
});

// DELETE /projects/:id (Aboud 2026-11-30) — the bot taking back a project it
// created. The whole value of this route is in what it REFUSES, so the
// refusals carry more tests than the happy path.
describe('DELETE /projects/:id', () => {
  it('archives a project the bot created through this API: 200, archivedAt set, no deletedAt', async () => {
    await seedBotProject('pb1');
    const res = await del('/projects/pb1');
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.archived).toBe(true);
    expect(typeof json.archivedAt).toBe('string');
    expect(typeof json.batchId).toBe('string');
    expect(json.project).toEqual({ id: 'pb1', name: 'Bot Row pb1' });

    const board = await readBoard();
    const p = board.projects.find((x) => x.id === 'pb1')!;
    expect(typeof p.archivedAt).toBe('string');
    // Archive, NOT the admin "Delete permanently" tombstone — that is the
    // whole point, because deletedAt has no way back.
    expect(p.deletedAt).toBeUndefined();
    expect(p.updatedBy).toBe('SOW Bot - Aboud');
  });

  it('logs an `archive` activity entry with source api and a batchId, and no changes map', async () => {
    await seedBotProject('pb1');
    const batchId = (await (await del('/projects/pb1')).json()).batchId;
    const board = await readBoard();
    const entry = board.activity.find((a) => a.action === 'archive')!;
    expect(entry).toBeTruthy();
    expect(entry.projectId).toBe('pb1');
    expect(entry.actor).toBe('SOW Bot - Aboud');
    expect(entry.source).toBe('api');
    expect(entry.batchId).toBe(batchId);
    expect(entry.changes).toBeUndefined();
  });

  it('the archive shows up in GET /changes under its own batchId — the handle for reverting it', async () => {
    await seedBotProject('pb1');
    const batchId = (await (await del('/projects/pb1')).json()).batchId;
    const res = await get(`/changes?batchId=${batchId}`);
    const { changes } = await res.json();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ projectId: 'pb1', action: 'archive', actor: 'SOW Bot - Aboud', source: 'api' });
  });

  it('the archived row drops out of GET /board', async () => {
    await seedBotProject('pb1');
    expect((await (await get('/board')).json()).projects.map((r: { id: string }) => r.id)).toContain('pb1');
    await del('/projects/pb1');
    expect((await (await get('/board')).json()).projects.map((r: { id: string }) => r.id)).not.toContain('pb1');
  });

  it('end-to-end through the real create route, not a seeded row', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const created = await post('/projects', { name: 'Created Then Removed' });
      expect(created.status).toBe(201);
      const { project } = await created.json();
      tick(2);
      const res = await del(`/projects/${project.id}`);
      expect(res.status).toBe(200);
      expect((await res.json()).archived).toBe(true);
    });
  });

  it('403 not_bot_created — no create entry in the log at all (fails CLOSED)', async () => {
    // p1 from the shared seed: a project with no create activity, exactly how
    // a row whose create entry has aged off the capped log looks.
    const res = await del('/projects/p1');
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe('forbidden');
    expect(json.reason).toBe('not_bot_created');
    const board = await readBoard();
    expect(board.projects.find((x) => x.id === 'p1')!.archivedAt).toBeUndefined();
  });

  it('403 not_bot_created — a human created the row', async () => {
    await seedBotProject('pb2', {
      project: { createdBy: 'Omar Rajab', updatedBy: 'Omar Rajab' },
      create: { actor: 'Omar Rajab', source: undefined },
    });
    const json = await (await del('/projects/pb2')).json();
    expect(json.reason).toBe('not_bot_created');
    expect(json.error).toContain('Omar Rajab');
  });

  it('403 not_via_api — the bot\'s own user added it in the BROWSER, not through this API', async () => {
    await seedBotProject('pb3', { create: { source: undefined } });
    const res = await del('/projects/pb3');
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('not_via_api');
  });

  it('403 touched_by_others — a human changed a field since', async () => {
    await seedBotProject('pb4');
    const board = await readBoard();
    board.activity.push({
      id: 'act-human', projectId: 'pb4', actor: 'Omar Rajab', action: 'update',
      changes: { rating: { old: '—', new: '4 stars' } }, at: NOW,
    });
    await store.setJSON('board', board);
    const res = await del('/projects/pb4');
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('touched_by_others');
    expect((await readBoard()).projects.find((x) => x.id === 'pb4')!.archivedAt).toBeUndefined();
  });

  it('403 touched_by_others — a human posted an update on it', async () => {
    await seedBotProject('pb5');
    const board = await readBoard();
    board.updates.push({ id: 'u-h', projectId: 'pb5', text: 'I am working on this', by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW });
    await store.setJSON('board', board);
    const res = await del('/projects/pb5');
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('touched_by_others');
  });

  it('a human\'s DELETED update does not block it — the thread is empty again', async () => {
    await seedBotProject('pb6');
    const board = await readBoard();
    board.updates.push({
      id: 'u-gone', projectId: 'pb6', text: 'oops', by: 'Omar Rajab', at: NOW, kind: 'note', updatedAt: NOW,
      deleted: { at: NOW, by: 'Omar Rajab' },
    });
    await store.setJSON('board', board);
    expect((await del('/projects/pb6')).status).toBe(200);
  });

  it('403 touched_by_others — a human DRAG-REORDERED it, which logs no activity at all', async () => {
    // The gap the project.updatedBy check exists to close: activityForPatch
    // deliberately skips `position`, so the activity log is silent here.
    await seedBotProject('pb7', { project: { updatedBy: 'Omar Rajab', position: 5 } });
    const res = await del('/projects/pb7');
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('touched_by_others');
  });

  it('the bot\'s OWN later edits never block it', async () => {
    await onTicks(async (tick) => {
      await seedBotProject('pb8');
      tick(1);
      await patch('/projects/pb8', { stars: 3 });
      tick(2);
      await post('/projects/pb8/updates', { text: 'my own note' });
      tick(3);
      expect((await del('/projects/pb8')).status).toBe(200);
    });
  });

  // Was "a 200 noop" until the row lock (2026-12-09): an archived row is closed
  // on every route, so the bare retry is told so. Still never a double write.
  it('a second DELETE is 409 row_locked (rowState archived), not a double write', async () => {
    await seedBotProject('pb9');
    await del('/projects/pb9');
    const res = await del('/projects/pb9');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'row_locked', rowState: 'archived' });
    const board = await readBoard();
    expect(board.activity.filter((a) => a.action === 'archive')).toHaveLength(1);
  });

  it('a retried DELETE with the SAME Idempotency-Key is still answered from the key', async () => {
    await seedBotProject('pb9k');
    const first = await (await del('/projects/pb9k', BOT_TOKEN, { 'Idempotency-Key': 'del-pb9k' })).json();
    const again = await del('/projects/pb9k', BOT_TOKEN, { 'Idempotency-Key': 'del-pb9k' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ idempotent: true, batchId: first.batchId });
  });

  it('once a HUMAN restores it, the bot can no longer re-archive it', async () => {
    await onTicks(async (tick) => {
      await seedBotProject('pb10');
      tick(1);
      await del('/projects/pb10');
      // A human hits Restore in the browser: archivedAt cleared, `restore` logged.
      tick(2);
      const board = await readBoard();
      const p = board.projects.find((x) => x.id === 'pb10')!;
      delete p.archivedAt;
      p.updatedBy = 'Omar Rajab';
      p.updatedAt = new Date().toISOString();
      board.activity.push({ id: 'act-restore-h', projectId: 'pb10', actor: 'Omar Rajab', action: 'restore', at: p.updatedAt });
      await store.setJSON('board', board);

      tick(3);
      const res = await del('/projects/pb10');
      expect(res.status).toBe(403);
      expect((await res.json()).reason).toBe('touched_by_others');
    });
  });

  it('replays an Idempotency-Key instead of archiving twice', async () => {
    await seedBotProject('pb11');
    const first = await del('/projects/pb11', BOT_TOKEN, { 'Idempotency-Key': 'rm-pb11' });
    const batchId = (await first.json()).batchId;
    const second = await del('/projects/pb11', BOT_TOKEN, { 'Idempotency-Key': 'rm-pb11' });
    expect(await second.json()).toEqual({ idempotent: true, batchId });
  });

  it('404s for an unknown id, and for a permanently-deleted row', async () => {
    expect((await del('/projects/nope')).status).toBe(404);
    await seedBotProject('pb12', { project: { deletedAt: NOW } });
    expect((await del('/projects/pb12')).status).toBe(404);
  });

  it('401s for a revoked or unknown token, before any eligibility check', async () => {
    await seedBotProject('pb13');
    expect((await del('/projects/pb13', 'sow_live_not-a-real-token')).status).toBe(401);
  });

  it('a human member\'s token cannot remove the bot\'s project', async () => {
    await seedBotProject('pb14');
    const res = await del('/projects/pb14', HUMAN_TOKEN);
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('not_bot_created');
  });
});

// POST /changes/:batchId/revert, extended 2026-11-30 to the lifecycle actions.
describe('POST /changes/:batchId/revert — create / archive / restore', () => {
  it('reverting a bot `create` batch archives the project and logs it', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const { project, batchId } = await (await post('/projects', { name: 'Reverted Creation' })).json();
      tick(2);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.reverted).toEqual([project.id]);
      expect(json.blocked).toEqual([]);

      const board = await readBoard();
      expect(typeof board.projects.find((x) => x.id === project.id)!.archivedAt).toBe('string');
      const entry = board.activity.find((a) => a.action === 'archive' && a.batchId === json.batchId)!;
      expect(entry).toMatchObject({ projectId: project.id, actor: 'SOW Bot - Aboud', source: 'api' });
    });
  });

  it('reverting a create a human has since touched is BLOCKED — the DELETE guard is not bypassable this way', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const { project, batchId } = await (await post('/projects', { name: 'Human Took It Over' })).json();
      tick(2);
      const board = await readBoard();
      board.activity.push({
        id: 'act-h2', projectId: project.id, actor: 'Omar Rajab', action: 'update',
        changes: { coordinator: { old: '—', new: 'Omar Rajab' } }, at: new Date().toISOString(),
      });
      await store.setJSON('board', board);

      tick(3);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.reverted).toEqual([]);
      expect(json.blocked).toEqual([{ projectId: project.id, action: 'create', reason: 'touched_by_others', detail: expect.stringContaining('Omar Rajab') }]);
      // Still a live row.
      expect((await readBoard()).projects.find((x) => x.id === project.id)!.archivedAt).toBeUndefined();
    });
  });

  it('reverting the bot\'s own archive restores the project', async () => {
    await onTicks(async (tick) => {
      await seedBotProject('pr1');
      tick(1);
      const { batchId } = await (await del('/projects/pr1')).json();
      tick(2);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect(res.status).toBe(200);
      expect((await res.json()).reverted).toEqual(['pr1']);

      const board = await readBoard();
      expect(board.projects.find((x) => x.id === 'pr1')!.archivedAt).toBeUndefined();
      expect(board.activity.some((a) => a.action === 'restore' && a.actor === 'SOW Bot - Aboud')).toBe(true);
      // Back on the board for real.
      expect((await (await get('/board')).json()).projects.map((r: { id: string }) => r.id)).toContain('pr1');
    });
  });

  it('reverting the same create twice reports a conflict on archivedAt, not a second archive', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const { project, batchId } = await (await post('/projects', { name: 'Double Revert' })).json();
      tick(2);
      await post(`/changes/${batchId}/revert`, {});
      tick(3);
      const res = await post(`/changes/${batchId}/revert`, {});
      const json = await res.json();
      expect(json.reverted).toEqual([]);
      expect(json.conflicts).toEqual([{ projectId: project.id, fields: ['archivedAt'] }]);
    });
  });

  it('refuses to revert a HUMAN\'s archive — lifecycle reverts are own-action only', async () => {
    await seedBotProject('pr2', { project: { archivedAt: NOW, updatedBy: 'Omar Rajab' } });
    const board = await readBoard();
    board.activity.push({ id: 'act-h-arch', projectId: 'pr2', actor: 'Omar Rajab', action: 'archive', batchId: 'human-batch', at: NOW });
    await store.setJSON('board', board);

    const res = await post('/changes/human-batch/revert', {});
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.reverted).toEqual([]);
    expect(json.blocked).toEqual([{ projectId: 'pr2', action: 'archive', reason: 'not_own_action', detail: expect.stringContaining('Omar Rajab') }]);
    expect((await readBoard()).projects.find((x) => x.id === 'pr2')!.archivedAt).toBe(NOW);
  });

  it('still 404s for a batch with nothing reversible in it', async () => {
    await seedBotProject('pr3');
    await post('/projects/pr3/updates', { text: 'a note' });
    const board = await readBoard();
    const noteBatch = board.activity.find((a) => a.action === 'update-post')!.batchId as string;
    expect((await post(`/changes/${noteBatch}/revert`, {})).status).toBe(404);
    expect((await post('/changes/no-such-batch/revert', {})).status).toBe(404);
  });

  it('regression — reverting a plain field change still works and still reports conflicts', async () => {
    await onTicks(async (tick) => {
      const board = await readBoard();
      board.labels.push(
        { id: 'status-new', columnKey: 'status', name: 'New', isDefault: true },
        { id: 'status-wip', columnKey: 'status', name: 'Working on it' },
      );
      const p = board.projects.find((x) => x.id === 'p1')!;
      p.statusId = 'status-new';
      await store.setJSON('board', board);

      tick(1);
      const { batchId } = await (await patch('/projects/p1', { status: 'Working on it' })).json();
      tick(2);
      const res = await post(`/changes/${batchId}/revert`, {});
      expect((await res.json()).reverted).toEqual(['p1']);
      expect((await readBoard()).projects.find((x) => x.id === 'p1')!.statusId).toBe('status-new');
    });
  });
});

// Webhook payload shapes (SOW Bot, 2026-11-30) — SOW Bot is writing its
// routine against these; project.status_changed must be the SAME light
// shape whether the BOT or a human (board.mts) changed the status.
describe('outgoing webhook payload shapes', () => {
  it('project.status_changed: {project: {id, name, status}, from, to, actor} — no full row', async () => {
    // The shared seed() has no labels — add one so a real status PATCH (not
    // just a direct statusId poke) can resolve and actually fire.
    const board = (await store.get('board')) as { labels: unknown[] };
    board.labels = [{ id: 'status-review', columnKey: 'status', name: 'Installation Review' }];
    await store.setJSON('board', board);

    const res = await patch('/projects/p1', { status: 'Installation Review' });
    expect(res.status).toBe(200);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(sendWebhookMock).toHaveBeenCalledWith(
      store,
      'project.status_changed',
      {
        project: { id: 'p1', name: 'Test Project', status: 'Installation Review' },
        from: null,
        to: 'Installation Review',
        actor: 'SOW Bot - Aboud',
      },
    );
  });

  it('project.created: the full board row, including id/name/section/status', async () => {
    const res = await post('/projects', { name: 'Webhook Shape Test' });
    expect(res.status).toBe(201);
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    const [, event, data] = sendWebhookMock.mock.calls[0] as [unknown, string, Record<string, unknown>];
    expect(event).toBe('project.created');
    expect(data).toMatchObject({ name: 'Webhook Shape Test', section: 'active' });
    expect(typeof data.id).toBe('string');
  });

  it('a PATCH that does not touch status never fires project.status_changed', async () => {
    await patch('/projects/p1', { stars: 4 });
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  // project.archived (Aboud 2026-12-01) — without it SOW Bot hears about a
  // creation and never hears the row went away, so it can keep refreshing a
  // project that no longer exists.
  it('project.archived on DELETE: {project: {id, name, status}, archivedAt, actor}', async () => {
    const board = await readBoard();
    board.labels.push({ id: 'status-new', columnKey: 'status', name: 'New project' });
    await store.setJSON('board', board);
    await seedBotProject('pw1', { project: { statusId: 'status-new' } });

    const res = await del('/projects/pw1');
    expect(res.status).toBe(200);
    const archivedAt = (await res.json()).archivedAt;
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    expect(sendWebhookMock).toHaveBeenCalledWith(store, 'project.archived', {
      project: { id: 'pw1', name: 'Bot Row pw1', status: 'New project' },
      archivedAt,
      actor: 'SOW Bot - Aboud',
    });
  });

  it('project.archived fires when a create batch is reverted — same event, same shape', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const { project, batchId } = await (await post('/projects', { name: 'Reverted And Announced' })).json();
      sendWebhookMock.mockReset(); // drop the project.created call
      tick(2);
      await post(`/changes/${batchId}/revert`, {});
      expect(sendWebhookMock).toHaveBeenCalledTimes(1);
      const [, event, data] = sendWebhookMock.mock.calls[0] as [unknown, string, Record<string, unknown>];
      expect(event).toBe('project.archived');
      expect(data).toMatchObject({ project: { id: project.id, name: 'Reverted And Announced' }, actor: 'SOW Bot - Aboud' });
      expect(typeof data.archivedAt).toBe('string');
    });
  });

  it('never announces an archive that did not happen — 403, 404 and the noop retry stay silent', async () => {
    // 403: not the bot's project.
    await del('/projects/p1');
    expect(sendWebhookMock).not.toHaveBeenCalled();
    // 404: no such project.
    await del('/projects/nope');
    expect(sendWebhookMock).not.toHaveBeenCalled();
    // The real archive fires once...
    await seedBotProject('pw2');
    await del('/projects/pw2');
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
    // ...and the noop retry does not fire again.
    await del('/projects/pw2');
    expect(sendWebhookMock).toHaveBeenCalledTimes(1);
  });

  it('a restore does NOT emit project.archived (and there is no project.restored)', async () => {
    await onTicks(async (tick) => {
      await seedBotProject('pw3');
      tick(1);
      const { batchId } = await (await del('/projects/pw3')).json();
      sendWebhookMock.mockReset();
      tick(2);
      await post(`/changes/${batchId}/revert`, {}); // archive -> restore
      expect(sendWebhookMock).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// SOW Bot timeline events (Aboud 2026-12-04, timeline approval on the
// _PROPOSAL mockup). `headline` + `events[]` on the update object, written
// either wholesale (`events`) or appended (`appendEvents`), and `text` finally
// optional on the PATCH.
// ---------------------------------------------------------------------------

const EV = {
  svt: {
    id: 'e-svt',
    date: '2026-11-18',
    type: 'survey',
    summary: 'SVT completed by Mohammad Alhawari',
    detail: 'Survey video by Everick Kincaid.',
    channel: '#sow-svt-collab',
    url: 'https://dynamicecohome.slack.com/archives/C01/p1',
  },
  pause: { id: 'e-pause', date: '2026-11-18', type: 'blocker', summary: 'Design paused — x1 tree removal needed' },
  ta: { id: 'e-ta', date: '2026-12-01', type: 'design', summary: 'TA sent to the client for fulfillment' },
};

const manyEvents = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    id: `bulk-${from + i}`,
    date: '2026-12-01',
    type: 'other',
    summary: `bulk event ${from + i}`,
  }));

/** The stored update row, straight out of the board blob. */
const storedUpdate = async (id: string) =>
  (await readBoard()).updates.find((u) => u.id === id) as Record<string, unknown> | undefined;

describe('POST /projects/:id/updates — headline and events', () => {
  it('stores the headline and the events alongside the required text', async () => {
    const res = await post('/projects/p1/updates', {
      text: '*SOW Bot notes* — see the timeline.',
      headline: 'Working on it — x1 tree removal needed.',
      events: [EV.svt, EV.pause, EV.ta],
    });
    expect(res.status).toBe(201);
    const { update } = await res.json();
    expect(update.headline).toBe('Working on it — x1 tree removal needed.');
    expect(update.events).toHaveLength(3);
    expect(update.events[0]).toEqual(EV.svt);
    // Persisted, not just echoed.
    const stored = await storedUpdate(update.id);
    expect((stored!.events as unknown[]).length).toBe(3);
    expect(stored!.headline).toBe('Working on it — x1 tree removal needed.');
  });

  it('generates an id for any event that arrives without one', async () => {
    const { update } = await (
      await post('/projects/p1/updates', {
        text: 'note',
        events: [{ date: '2026-12-01', type: 'design', summary: 'no id supplied' }],
      })
    ).json();
    expect(update.events[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('trims the strings and drops the keys nobody sent', async () => {
    const { update } = await (
      await post('/projects/p1/updates', {
        text: 'note',
        headline: '   padded headline  ',
        events: [{ date: '2026-12-01', type: 'other', summary: '  padded summary  ', id: 'x' }],
      })
    ).json();
    expect(update.headline).toBe('padded headline');
    expect(update.events[0]).toEqual({ id: 'x', date: '2026-12-01', type: 'other', summary: 'padded summary' });
  });

  it('a post WITHOUT either key is byte-identical to what it always wrote', async () => {
    const { update } = await (await post('/projects/p1/updates', { text: 'plain note' })).json();
    expect(Object.keys(update).sort()).toEqual(['at', 'by', 'id', 'kind', 'projectId', 'text', 'updatedAt']);
  });

  it('an empty events array stores no events key at all', async () => {
    const { update } = await (await post('/projects/p1/updates', { text: 'plain note', events: [] })).json();
    expect(update.events).toBeUndefined();
  });

  it('still requires text — events are an addition, not a replacement', async () => {
    const res = await post('/projects/p1/updates', { events: [EV.ta] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('text required');
  });

  it('404s for a project that does not exist, writing nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    expect((await post('/projects/nope/updates', { text: 'x', events: [EV.ta] })).status).toBe(404);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('refuses appendEvents on create — there is nothing to append to yet', async () => {
    const res = await post('/projects/p1/updates', { text: 'x', appendEvents: [EV.ta] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('on a plain create, send the events list as "events"');
  });
});

describe('PATCH /projects/:id/updates/:updateId — text is now optional', () => {
  it('a headline-only PATCH leaves the text exactly as it was', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { headline: 'Blocked on the AHJ.' });
    expect(res.status).toBe(200);
    const { update } = await res.json();
    expect(update.text).toBe('Original bot text');
    expect(update.headline).toBe('Blocked on the AHJ.');
    expect(typeof update.editedAt).toBe('string');
    expect(update.editedBy).toBe('SOW Bot - Aboud');
  });

  it('an events-only PATCH replaces the events wholesale and leaves the text alone', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { events: [EV.svt, EV.pause] });
      tick(2);
      const { update } = await (await patch('/projects/p1/updates/u-bot', { events: [EV.ta] })).json();
      expect(update.events).toHaveLength(1);
      expect(update.events[0].id).toBe('e-ta');
      expect(update.text).toBe('Original bot text');
    });
  });

  it('`events: []` clears them — the note goes back to its plain-text self', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { events: [EV.ta] });
      tick(2);
      const { update } = await (await patch('/projects/p1/updates/u-bot', { events: [] })).json();
      expect(update.events).toBeUndefined();
      expect((await storedUpdate('u-bot'))!.events).toBeUndefined();
    });
  });

  it('`headline: null` clears it', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { headline: 'temporary' });
      tick(2);
      const { update } = await (await patch('/projects/p1/updates/u-bot', { headline: null })).json();
      expect(update.headline).toBeUndefined();
      expect((await storedUpdate('u-bot'))!.headline).toBeUndefined();
    });
  });

  it('text still works on its own, exactly as before', async () => {
    const { update } = await (await patch('/projects/p1/updates/u-bot', { text: 'new text' })).json();
    expect(update.text).toBe('new text');
    expect(update.headline).toBeUndefined();
    expect(update.events).toBeUndefined();
  });

  it('400s on an EMPTY body — there has to be something to change', async () => {
    const res = await patch('/projects/p1/updates/u-bot', {});
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('nothing to change — send text, headline, events or appendEvents');
  });

  it('400s on an empty-string text rather than silently wiping the note', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { text: '   ' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('text cannot be empty — omit it to leave the text unchanged');
  });

  it('re-sending identical everything is a noop — no activity, no editedAt stamp', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { headline: 'Same', events: [EV.ta] });
      const countBefore = (await readBoard()).activity.length;
      tick(2);
      const res = await patch('/projects/p1/updates/u-bot', { headline: 'Same', events: [EV.ta] });
      expect((await res.json()).noop).toBe(true);
      expect((await readBoard()).activity.length).toBe(countBefore);
    });
  });

  it('the own-notes-only rule is untouched — a human note is still 403', async () => {
    const res = await patch('/projects/p1/updates/u-human', { headline: 'mine now' });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('can only edit your own updates');
    expect((await storedUpdate('u-human'))!.headline).toBeUndefined();
  });
});

describe('appendEvents — append, dedupe, cap', () => {
  it('appends to what is already there and reports the ids it wrote', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { events: [EV.svt] });
      tick(2);
      const res = await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.pause, EV.ta] });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.appendedIds).toEqual(['e-pause', 'e-ta']);
      expect(json.skippedIds).toEqual([]);
      // Append order is preserved on the stored array — the card's tie-break
      // reads "later in the array = later appended".
      expect(json.update.events.map((e: { id: string }) => e.id)).toEqual(['e-svt', 'e-pause', 'e-ta']);
    });
  });

  it('appending onto a note with no events at all just creates them', async () => {
    const json = await (await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.ta] })).json();
    expect(json.appendedIds).toEqual(['e-ta']);
    expect(json.update.events).toHaveLength(1);
  });

  it('a supplied id that already exists is SKIPPED — the same call twice is idempotent', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const first = await (await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.svt, EV.ta] })).json();
      expect(first.appendedIds).toEqual(['e-svt', 'e-ta']);
      tick(2);
      const retry = await (await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.svt, EV.ta] })).json();
      expect(retry.appendedIds).toEqual([]);
      expect(retry.skippedIds).toEqual(['e-svt', 'e-ta']);
      expect(retry.noop).toBe(true);
      expect(retry.update.events).toHaveLength(2);
      // The stored event is the FIRST one — a retry never overwrites.
      expect((await storedUpdate('u-bot'))!.events).toHaveLength(2);
    });
  });

  it('dedupes WITHIN one call too — the same id twice lands once', async () => {
    const json = await (
      await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.ta, { ...EV.ta, summary: 'again' }] })
    ).json();
    expect(json.appendedIds).toEqual(['e-ta']);
    expect(json.skippedIds).toEqual(['e-ta']);
    expect(json.update.events).toHaveLength(1);
    expect(json.update.events[0].summary).toBe('TA sent to the client for fulfillment');
  });

  it('a partial retry appends only the new one', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.svt] });
      tick(2);
      const json = await (await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.svt, EV.ta] })).json();
      expect(json.appendedIds).toEqual(['e-ta']);
      expect(json.skippedIds).toEqual(['e-svt']);
    });
  });

  it('caps a wholesale replace at 50', async () => {
    const ok = await patch('/projects/p1/updates/u-bot', { events: manyEvents(50) });
    expect(ok.status).toBe(200);
    const res = await patch('/projects/p1/updates/u-bot', { events: manyEvents(51) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('too many events (51) — a note holds at most 50');
  });

  it('caps one appendEvents call at 20', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { appendEvents: manyEvents(21) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('too many appendEvents (21) — at most 20 per call');
  });

  it('refuses an append that would push the note past 50, and says what to do instead', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { events: manyEvents(45) });
      tick(2);
      const res = await patch('/projects/p1/updates/u-bot', { appendEvents: manyEvents(10, 100) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe(
        'appending 10 events would put this note at 55, over the 50 cap — send a full "events" list with the old ones pruned instead',
      );
      // Nothing was written: still 45.
      expect((await storedUpdate('u-bot'))!.events).toHaveLength(45);
    });
  });

  it('counts only the events it would actually append against the cap', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { events: manyEvents(50) });
      tick(2);
      // All 10 are duplicates, so the note stays at 50 — not a 400.
      const json = await (await patch('/projects/p1/updates/u-bot', { appendEvents: manyEvents(10) })).json();
      expect(json.skippedIds).toHaveLength(10);
      expect(json.appendedIds).toEqual([]);
      expect(json.update.events).toHaveLength(50);
    });
  });

  it('events and appendEvents in one body is a 400 — they are mutually exclusive', async () => {
    const res = await patch('/projects/p1/updates/u-bot', { events: [EV.svt], appendEvents: [EV.ta] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('send either events (a full replace) or appendEvents (an append), never both');
  });
});

describe('event validation — every rule its own 400, and nothing written', () => {
  const bad = async (body: unknown, message: string) => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await patch('/projects/p1/updates/u-bot', body);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('bad_request');
    expect(json.error).toBe(message);
    // The whole board blob, byte for byte — a rejected payload writes nothing.
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  };
  const one = (over: Record<string, unknown>) => ({ events: [{ ...EV.ta, ...over }] });

  it('events must be an array', async () => {
    await bad({ events: { date: '2026-12-01' } }, 'events must be an array of event objects');
    await bad({ appendEvents: 'nope' }, 'appendEvents must be an array of event objects');
  });

  it('each element must be an object', async () => {
    await bad({ events: ['nope'] }, 'events[0] must be an object');
    await bad({ events: [EV.ta, null] }, 'events[1] must be an object');
  });

  it('rejects an unknown field instead of silently dropping it', async () => {
    await bad(
      one({ note: 'typo' }),
      'events[0] has an unknown field "note" — allowed fields: id, date, type, summary, detail, channel, url',
    );
  });

  it('date: required, strict YYYY-MM-DD, a real calendar day', async () => {
    const msg = 'events[0].date is required and must be a calendar date in YYYY-MM-DD form';
    await bad(one({ date: undefined }), msg);
    await bad(one({ date: '12/01/2026' }), msg);
    await bad(one({ date: '2026-02-30' }), msg);
    await bad(one({ date: '2026-12-01T00:00:00Z' }), msg);
    await bad(one({ date: 20261201 }), msg);
  });

  it('type: required, one of the six', async () => {
    const msg = 'events[0].type is required and must be one of: survey, design, ahj-utility, install, blocker, other';
    await bad(one({ type: undefined }), msg);
    await bad(one({ type: 'inspection' }), msg);
    await bad(one({ type: 'Design' }), msg);
    await bad(one({ type: 3 }), msg);
  });

  it('summary: required, 1-200 chars, one line', async () => {
    await bad(one({ summary: undefined }), 'events[0].summary is required — 1 to 200 characters, one line');
    await bad(one({ summary: '   ' }), 'events[0].summary is required — 1 to 200 characters, one line');
    await bad(one({ summary: 42 }), 'events[0].summary is required — 1 to 200 characters, one line');
    await bad(one({ summary: 'x'.repeat(201) }), 'events[0].summary is 201 characters — the cap is 200');
    await bad(one({ summary: 'two\nlines' }), 'events[0].summary must be one line — no line breaks');
  });

  it('detail: optional, a string, max 500', async () => {
    await bad(one({ detail: 7 }), 'events[0].detail must be a string');
    await bad(one({ detail: 'x'.repeat(501) }), 'events[0].detail is 501 characters — the cap is 500');
  });

  it('channel: optional, a string, starts with #, max 60', async () => {
    await bad(one({ channel: 7 }), 'events[0].channel must be a string');
    // Not a bare channel name (capitals, a space, 60 chars) — still needs its own #.
    await bad(one({ channel: 'Design Team' }), 'events[0].channel must start with "#" — e.g. "#design-sow-team"');
    await bad(one({ channel: 'Design-sow-team' }), 'events[0].channel must start with "#" — e.g. "#design-sow-team"');
    await bad(one({ channel: 'x'.repeat(60) }), 'events[0].channel must start with "#" — e.g. "#design-sow-team"');
    await bad(one({ channel: `#${'x'.repeat(60)}` }), 'events[0].channel is 61 characters — the cap is 60');
  });

  it('channel: a bare channel name is stored with the # added; one that has it is untouched', async () => {
    const stored = async (channel: string) => {
      const res = await patch('/projects/p1/updates/u-bot', one({ channel }));
      expect(res.status).toBe(200);
      return (await res.json()).update.events[0].channel;
    };
    await onTicks(async (tick) => {
      tick(1);
      expect(await stored('design-sow-team')).toBe('#design-sow-team');
      tick(2);
      expect(await stored('  sow_svt-collab2 ')).toBe('#sow_svt-collab2');
      tick(3);
      expect(await stored('x'.repeat(59))).toBe(`#${'x'.repeat(59)}`);
      tick(4);
      expect(await stored('#design-sow-team')).toBe('#design-sow-team');
      tick(5);
      expect(await stored('#Design Team')).toBe('#Design Team');
    });
  });

  it('url: optional, https:// only, max 500', async () => {
    await bad(one({ url: 7 }), 'events[0].url must be a string');
    await bad(one({ url: 'http://slack.com/x' }), 'events[0].url must be an https:// link');
    await bad(one({ url: 'javascript:alert(1)' }), 'events[0].url must be an https:// link');
    await bad(one({ url: `https://x.com/${'y'.repeat(490)}` }), 'events[0].url is 504 characters — the cap is 500');
  });

  it('id: optional, a string, max 40', async () => {
    await bad(one({ id: 7 }), 'events[0].id must be a string');
    await bad(one({ id: '   ' }), 'events[0].id must be a string of 1 to 40 characters');
    await bad(one({ id: 'x'.repeat(41) }), 'events[0].id is 41 characters — the cap is 40');
  });

  it('headline: a single-line string of max 200, or null to clear', async () => {
    await bad({ headline: 7 }, 'headline must be a single-line string of at most 200 characters');
    await bad({ headline: 'x'.repeat(201) }, 'headline is 201 characters — the cap is 200');
    await bad({ headline: 'two\nlines' }, 'headline must be one line — no line breaks');
    // Blank is not a headline — ask for the clear explicitly.
    await bad({ headline: '   ' }, 'headline cannot be blank — send null to clear it');
  });

  it('names the offending event by INDEX, so a 20-event batch is debuggable', async () => {
    await bad(
      { appendEvents: [EV.svt, EV.pause, { ...EV.ta, type: 'nope' }] },
      'appendEvents[2].type is required and must be one of: survey, design, ahj-utility, install, blocker, other',
    );
  });

  it('POST rejects the same payloads, with the same messages', async () => {
    const res = await post('/projects/p1/updates', { text: 'x', events: [{ ...EV.ta, type: 'nope' }] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      'events[0].type is required and must be one of: survey, design, ahj-utility, install, blocker, other',
    );
    const h = await post('/projects/p1/updates', { text: 'x', headline: null });
    expect(h.status).toBe(400);
    expect((await h.json()).error).toBe(
      'headline must be a single-line string of at most 200 characters — null only clears an existing one, on PATCH',
    );
  });
});

describe('PATCH /projects/:id/updates/:updateId — dryRun', () => {
  it('computes the whole update and writes absolutely nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await patch('/projects/p1/updates/u-bot', {
      headline: 'Working on it.',
      events: [EV.svt, EV.ta],
      dryRun: true,
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.dryRun).toBe(true);
    expect(json.update.headline).toBe('Working on it.');
    expect(json.update.events).toHaveLength(2);
    expect(typeof json.update.editedAt).toBe('string');
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('reports the append dedupe without writing it', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { events: [EV.svt] });
      const snapshot = JSON.stringify(await readBoard());
      tick(2);
      const json = await (
        await patch('/projects/p1/updates/u-bot', { appendEvents: [EV.svt, EV.ta], dryRun: true })
      ).json();
      expect(json.appendedIds).toEqual(['e-ta']);
      expect(json.skippedIds).toEqual(['e-svt']);
      expect(json.update.events).toHaveLength(2);
      expect(JSON.stringify(await readBoard())).toBe(snapshot);
    });
  });

  it('answers in the dryRun shape even when nothing would change', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1/updates/u-bot', { headline: 'Same' });
      tick(2);
      const json = await (await patch('/projects/p1/updates/u-bot', { headline: 'Same', dryRun: true })).json();
      expect(json.dryRun).toBe(true);
      expect(json.noop).toBeUndefined();
    });
  });

  it('still returns the real 4xx on an invalid payload — that is the whole point', async () => {
    expect((await patch('/projects/p1/updates/u-bot', { events: [{ ...EV.ta, type: 'x' }], dryRun: true })).status).toBe(400);
    expect((await patch('/projects/p1/updates/u-bot', { dryRun: true })).status).toBe(400);
    expect((await patch('/projects/p1/updates/u-human', { headline: 'x', dryRun: true })).status).toBe(403);
    expect((await patch('/projects/p1/updates/nope', { headline: 'x', dryRun: true })).status).toBe(404);
    expect((await patch('/projects/p1/updates/u-bot', { headline: 'x', dryRun: 'yes' })).status).toBe(400);
  });

  it('logs no activity entry at all', async () => {
    const before = (await readBoard()).activity.length;
    await patch('/projects/p1/updates/u-bot', { headline: 'x', dryRun: true });
    expect((await readBoard()).activity.length).toBe(before);
  });
});

describe('events ride out of the read routes for free', () => {
  it('GET /projects/:id returns the update with its headline and events', async () => {
    await patch('/projects/p1/updates/u-bot', { headline: 'Working on it.', events: [EV.svt, EV.ta] });
    const json = await (await get('/projects/p1')).json();
    const note = json.updates.find((u: { id: string }) => u.id === 'u-bot');
    expect(note.headline).toBe('Working on it.');
    expect(note.events.map((e: { id: string }) => e.id)).toEqual(['e-svt', 'e-ta']);
  });

  it('GET /projects?ids= answers identically — one builder, two routes', async () => {
    await patch('/projects/p1/updates/u-bot', { events: [EV.ta] });
    const single = await (await get('/projects/p1')).json();
    const batch = await (await get('/projects?ids=p1')).json();
    expect(batch.projects[0]).toEqual(single);
  });
});

// SVT pre-design routing through the bot API (Aboud 2026-12-07, stage B of the
// SVT/Pre-Design collab). `svtPartner` and `flagReasons` landed on board rows
// in stage A with no way to reach them from anywhere — and the bot is the
// first thing that sees the kW, the stories and the electrical on a new job,
// so it is the natural writer of the reasons.
describe('svtPartner + flagReasons', () => {
  const SVT = 'Hamza Qadri';
  const ALL_REASONS = ['kw15', 'kw20', 'multi_story', 'detached', 'complex_electrical', 'svt_request'];

  /** One live SVT member on the roster, plus one deactivated. */
  async function seedSvtRoster() {
    const users = (await store.get('users')) as Record<string, unknown>[];
    users.push(
      { username: 'hqadri', displayName: SVT, role: 'member', team: 'svt' },
      { username: 'gone', displayName: 'Former Partner', role: 'member', team: 'svt', deletedAt: NOW },
    );
    await store.setJSON('users', users);
  }

  beforeEach(seedSvtRoster);

  const p1 = async () => (await readBoard()).projects.find((x) => x.id === 'p1')!;

  describe('reads', () => {
    it('GET /board carries both — "" and [] on a row that never had them', async () => {
      const row = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
      expect(row.svtPartner).toBe('');
      expect(row.flagReasons).toEqual([]);
    });

    it('GET /board carries the stored values once set', async () => {
      await patch('/projects/p1', { svtPartner: SVT, flagReasons: ['multi_story', 'kw20'] });
      const row = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
      expect(row.svtPartner).toBe(SVT);
      // Canonical FLAG_REASONS order, never the order the body happened to use.
      expect(row.flagReasons).toEqual(['kw20', 'multi_story']);
    });

    it('GET /projects/:id and GET /projects?ids= carry them too — one serializer, three routes', async () => {
      await patch('/projects/p1', { svtPartner: SVT, flagReasons: ['kw15'] });
      const single = await (await get('/projects/p1')).json();
      expect(single.project.svtPartner).toBe(SVT);
      expect(single.project.flagReasons).toEqual(['kw15']);
      const batch = await (await get('/projects?ids=p1')).json();
      expect(batch.projects[0]).toEqual(single);
    });

    it('an unknown id stored by a newer client is echoed, never filtered out of a read', async () => {
      const board = await readBoard();
      board.projects.find((x) => x.id === 'p1')!.flagReasons = ['kw15', 'kw30'];
      await store.setJSON('board', board);
      const row = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
      expect(row.flagReasons).toEqual(['kw15', 'kw30']);
    });
  });

  describe('POST /projects', () => {
    it('stores both and returns them on the row', async () => {
      const res = await post('/projects', { name: 'Flagged On Create', svtPartner: SVT, flagReasons: ['kw20', 'detached'] });
      expect(res.status).toBe(201);
      const { project } = await res.json();
      expect(project.svtPartner).toBe(SVT);
      expect(project.flagReasons).toEqual(['kw20', 'detached']);
      const stored = (await readBoard()).projects.find((x) => x.name === 'Flagged On Create')!;
      expect(stored.svtPartner).toBe(SVT);
      expect(stored.flagReasons).toEqual(['kw20', 'detached']);
    });

    it('a create without either field stores NEITHER key — byte-identical to every older row', async () => {
      const res = await post('/projects', { name: 'Unflagged' });
      const { project } = await res.json();
      expect(project.svtPartner).toBe('');
      expect(project.flagReasons).toEqual([]);
      const stored = (await readBoard()).projects.find((x) => x.name === 'Unflagged')!;
      expect('svtPartner' in stored).toBe(false);
      expect('flagReasons' in stored).toBe(false);
    });

    it('explicit null / "" / [] all mean "unpaired, no reasons" and store nothing', async () => {
      await post('/projects', { name: 'Explicit Empty', svtPartner: null, flagReasons: null });
      const a = (await readBoard()).projects.find((x) => x.name === 'Explicit Empty')!;
      expect('svtPartner' in a).toBe(false);
      expect('flagReasons' in a).toBe(false);

      await post('/projects', { name: 'Explicit Blank', svtPartner: '', flagReasons: [] });
      const b = (await readBoard()).projects.find((x) => x.name === 'Explicit Blank')!;
      expect('svtPartner' in b).toBe(false);
      expect('flagReasons' in b).toBe(false);
    });

    it('400s on an unknown svtPartner and on an unknown flag reason, creating nothing', async () => {
      const bad = await post('/projects', { name: 'Bad Partner', svtPartner: 'Nobody At All' });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toContain('Nobody At All');

      const badReason = await post('/projects', { name: 'Bad Reason', flagReasons: ['kw15', 'kw30'] });
      expect(badReason.status).toBe(400);
      expect((await badReason.json()).error).toContain('kw30');

      expect((await readBoard()).projects.filter((p) => String(p.name).startsWith('Bad '))).toEqual([]);
    });

    it('the create activity entry still logs the name only — flags are not a create diff', async () => {
      await post('/projects', { name: 'Create Log Shape SVT', svtPartner: SVT, flagReasons: ['kw15'] });
      const entry = (await readBoard()).activity.find((a) => a.action === 'create' && a.projectId !== 'p1')!;
      expect(Object.keys(entry.changes as Record<string, unknown>)).toEqual(['name']);
    });
  });

  describe('PATCH /projects/:id — svtPartner', () => {
    it('pairs a live roster member, logs it under its own field, attributed to the token user', async () => {
      const res = await patch('/projects/p1', { svtPartner: SVT });
      expect(res.status).toBe(200);
      expect((await res.json()).project.svtPartner).toBe(SVT);
      const entry = (await readBoard()).activity.find((a) => a.action === 'update')!;
      expect(entry.changes).toEqual({ svtPartner: { old: '—', new: SVT } });
      expect(entry.actor).toBe('SOW Bot - Aboud');
    });

    it('resolves the name case-insensitively and stores the roster spelling', async () => {
      await patch('/projects/p1', { svtPartner: '  hamza qadri ' });
      expect((await p1()).svtPartner).toBe(SVT);
    });

    it('null and "" both unpair, writing the empty string — never undefined', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { svtPartner: SVT });
        tick(2);
        const cleared = await patch('/projects/p1', { svtPartner: null });
        expect((await cleared.json()).project.svtPartner).toBe('');
        expect((await p1()).svtPartner).toBe('');

        tick(3);
        await patch('/projects/p1', { svtPartner: SVT });
        tick(4);
        await patch('/projects/p1', { svtPartner: '' });
        expect((await p1()).svtPartner).toBe('');
      });
    });

    it('400s on a name nobody live answers to, and on a DEACTIVATED member', async () => {
      const unknown = await patch('/projects/p1', { svtPartner: 'Totally Made Up' });
      expect(unknown.status).toBe(400);
      const json = await unknown.json();
      expect(json.code).toBe('bad_request');
      expect(json.error).toContain('Totally Made Up');
      // The error names who IS available, so the bot's author can fix it.
      expect(json.error).toContain(SVT);

      const deactivated = await patch('/projects/p1', { svtPartner: 'Former Partner' });
      expect(deactivated.status).toBe(400);
      expect((await p1()).svtPartner).toBeUndefined();
    });

    it('400s on a non-string, non-null svtPartner rather than guessing', async () => {
      expect((await patch('/projects/p1', { svtPartner: 42 })).status).toBe(400);
      expect((await patch('/projects/p1', { svtPartner: ['x'] })).status).toBe(400);
      expect((await p1()).svtPartner).toBeUndefined();
    });

    it('re-asserting the same partner is a 200 noop — no second activity entry', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { svtPartner: SVT });
        const count = (await readBoard()).activity.length;
        tick(2);
        const again = await patch('/projects/p1', { svtPartner: SVT });
        expect((await again.json()).noop).toBe(true);
        expect((await readBoard()).activity.length).toBe(count);
      });
    });
  });

  describe('PATCH /projects/:id — flagReasons', () => {
    it('sets them in canonical order and logs the change in WORDS, not ids', async () => {
      const res = await patch('/projects/p1', { flagReasons: ['svt_request', 'kw15'] });
      expect(res.status).toBe(200);
      expect((await res.json()).project.flagReasons).toEqual(['kw15', 'svt_request']);
      const entry = (await readBoard()).activity.find((a) => a.action === 'update')!;
      expect(entry.changes).toEqual({ flagReasons: { old: '—', new: '≥15 kW, SVT request' } });
    });

    it('dedupes silently', async () => {
      await patch('/projects/p1', { flagReasons: ['kw15', 'kw15', 'detached', 'kw15'] });
      expect((await p1()).flagReasons).toEqual(['kw15', 'detached']);
    });

    it('accepts all six at once — the cap is every reason there is', async () => {
      const res = await patch('/projects/p1', { flagReasons: [...ALL_REASONS].reverse() });
      expect(res.status).toBe(200);
      expect((await res.json()).project.flagReasons).toEqual(ALL_REASONS);
    });

    it('[] and null both clear', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { flagReasons: ['kw20'] });
        tick(2);
        expect((await (await patch('/projects/p1', { flagReasons: [] })).json()).project.flagReasons).toEqual([]);
        tick(3);
        await patch('/projects/p1', { flagReasons: ['kw20'] });
        tick(4);
        expect((await (await patch('/projects/p1', { flagReasons: null })).json()).project.flagReasons).toEqual([]);
      });
    });

    it('400s on an unknown id, listing all six valid ones, and writes nothing', async () => {
      const res = await patch('/projects/p1', { flagReasons: ['kw15', 'kw30'] });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe('bad_request');
      expect(json.error).toContain('kw30');
      for (const id of ALL_REASONS) expect(json.error).toContain(id);
      expect((await p1()).flagReasons).toBeUndefined();
    });

    it('400s on a LABEL instead of an id, on a non-array, and on a non-string element', async () => {
      for (const bad of [['Multi-story'], 'kw15', 42, {}, [null], [42]]) {
        const res = await patch('/projects/p1', { flagReasons: bad });
        expect(res.status, JSON.stringify(bad)).toBe(400);
      }
      expect((await p1()).flagReasons).toBeUndefined();
    });

    it('re-asserting the same reasons in a different order is a noop — no activity churn', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { flagReasons: ['kw15', 'detached'] });
        const count = (await readBoard()).activity.length;
        tick(2);
        const again = await patch('/projects/p1', { flagReasons: ['detached', 'kw15', 'kw15'] });
        expect((await again.json()).noop).toBe(true);
        expect((await readBoard()).activity.length).toBe(count);
      });
    });

    it('clearing a list that was never set is a noop — absent and [] are the same statement', async () => {
      const res = await patch('/projects/p1', { flagReasons: [] });
      expect(res.status).toBe(200);
      expect((await res.json()).noop).toBe(true);
      expect((await readBoard()).activity).toEqual([]);
    });

    it('rides in ONE activity batch alongside another field', async () => {
      const res = await patch('/projects/p1', { flagReasons: ['kw20'], svtPartner: SVT, stars: 4 });
      const { batchId } = await res.json();
      const entries = (await readBoard()).activity.filter((a) => a.batchId === batchId);
      expect(entries).toHaveLength(1);
      expect(Object.keys(entries[0].changes as Record<string, unknown>).sort()).toEqual([
        'flagReasons',
        'rating',
        'svtPartner',
      ]);
    });

    it('never stamps redesign metadata — these are not redesign fields', async () => {
      await patch('/projects/p1', { flagReasons: ['kw20'], svtPartner: SVT });
      const p = await p1();
      expect(p.redesignUpdatedAt).toBeUndefined();
      expect(p.redesignHistory).toBeUndefined();
    });

    it('a flags-only PATCH never fires project.status_changed', async () => {
      await patch('/projects/p1', { flagReasons: ['kw20'], svtPartner: SVT });
      expect(sendWebhookMock).not.toHaveBeenCalled();
    });
  });

  describe('dryRun covers them like any other field', () => {
    it('reports wouldChange for both and writes absolutely nothing', async () => {
      const snapshot = JSON.stringify(await readBoard());
      const res = await patch('/projects/p1', { svtPartner: SVT, flagReasons: ['kw20'], dryRun: true });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.dryRun).toBe(true);
      expect(json.project.svtPartner).toBe(SVT);
      expect(json.project.flagReasons).toEqual(['kw20']);
      expect(Object.keys(json.wouldChange).sort()).toEqual(['flagReasons', 'svtPartner']);
      expect(JSON.stringify(await readBoard())).toBe(snapshot);
    });

    it('still 400s on an unknown partner or reason under dryRun', async () => {
      expect((await patch('/projects/p1', { svtPartner: 'Nobody', dryRun: true })).status).toBe(400);
      expect((await patch('/projects/p1', { flagReasons: ['kw30'], dryRun: true })).status).toBe(400);
    });
  });

  describe('POST /changes/:batchId/revert', () => {
    it('reverts svtPartner back to its old value, like coordinator', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { svtPartner: SVT });
        tick(2);
        const { batchId } = await (await patch('/projects/p1', { svtPartner: null })).json();
        tick(3);
        const res = await post(`/changes/${batchId}/revert`, {});
        expect((await res.json()).reverted).toEqual(['p1']);
        expect((await p1()).svtPartner).toBe(SVT);
      });
    });

    it('a flagReasons change is SKIPPED, not reversed — the log holds labels, not ids', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { flagReasons: ['kw15'], stars: 3 });
        tick(2);
        const { batchId } = await (await patch('/projects/p1', { flagReasons: ['kw20'], stars: 5 })).json();
        tick(3);
        const res = await post(`/changes/${batchId}/revert`, {});
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.skipped).toEqual([{ projectId: 'p1', fields: ['flagReasons'] }]);
        expect(json.conflicts).toEqual([]);
        expect(json.reverted).toEqual(['p1']);
        const p = await p1();
        // The other field in the same batch still reverted; the reasons stand.
        expect(p.rating).toBe(3);
        expect(p.flagReasons).toEqual(['kw20']);
      });
    });

    it('a batch whose ONLY change is flagReasons reverts nothing, 200, reasons intact', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const { batchId } = await (await patch('/projects/p1', { flagReasons: ['kw15'] })).json();
        tick(2);
        const json = await (await post(`/changes/${batchId}/revert`, {})).json();
        expect(json.reverted).toEqual([]);
        expect(json.skipped).toEqual([{ projectId: 'p1', fields: ['flagReasons'] }]);
        expect(json.note).toContain('skipped');
        expect((await p1()).flagReasons).toEqual(['kw15']);
      });
    });
  });
});

// dryRun on CREATE (Aboud 2026-12-07) — the same rehearsal PATCH has had since
// 2026-12-04, on the route where a mistake is hardest to take back: a bad
// PATCH is revertible, a bad create leaves a row on the team's board.
describe('POST /projects — dryRun', () => {
  it('computes the whole create payload and writes absolutely nothing', async () => {
    const board = await readBoard();
    board.labels.push({ id: 'status-new', columnKey: 'status', name: 'New', isDefault: true });
    await store.setJSON('board', board);
    const snapshot = JSON.stringify(await readBoard());

    const res = await post('/projects', {
      name: 'Rehearsal Row',
      status: 'New',
      flagReasons: ['kw20'],
      sfNotes: { alerts: 'Dog on site.' },
      dryRun: true,
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.dryRun).toBe(true);
    expect(json.project.name).toBe('Rehearsal Row');
    expect(json.project.status).toBe('New');
    expect(json.project.flagReasons).toEqual(['kw20']);
    expect(typeof json.project.sfNotesAt).toBe('string');
    expect(json.sfNotesFilled).toEqual(['alerts']);
    // No batchId: nothing was written, so there is no batch to revert.
    expect(json.batchId).toBeUndefined();

    // The board blob is byte-identical — no project, no activity entry. No
    // idempotency record either, and no webhook went out.
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
    expect(await store.get('idempotency')).toBeNull();
    expect(sendWebhookMock).not.toHaveBeenCalled();
  });

  it('runs the fuzzy-duplicate check for real — 409 with the candidates, still nothing written', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await post('/projects', { name: 'Test Projekt', dryRun: true });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.duplicates.map((d: { id: string }) => d.id)).toEqual(['p1']);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('force: true gets past the duplicate check under dryRun too, and still writes nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await post('/projects', { name: 'Test Projekt', force: true, dryRun: true });
    expect(res.status).toBe(200);
    expect((await res.json()).dryRun).toBe(true);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('still returns the real 4xx on invalid input — that is the whole point', async () => {
    expect((await post('/projects', { dryRun: true })).status).toBe(400); // name required
    expect((await post('/projects', { name: 'X', status: 'No Such Status', dryRun: true })).status).toBe(400);
    expect((await post('/projects', { name: 'X', designedDate: '12/09/2026', dryRun: true })).status).toBe(400);
    expect((await post('/projects', { name: 'X', sfNotes: { ahjNotes: 'typo' }, dryRun: true })).status).toBe(400);
    expect((await post('/projects', { name: 'X', flagReasons: ['kw30'], dryRun: true })).status).toBe(400);
    expect((await readBoard()).projects.filter((p) => p.name === 'X')).toEqual([]);
  });

  it('400s on a non-boolean dryRun rather than guessing, and false is the normal write', async () => {
    expect((await post('/projects', { name: 'Guessed', dryRun: 'yes' })).status).toBe(400);
    expect((await readBoard()).projects.filter((p) => p.name === 'Guessed')).toEqual([]);
    expect((await post('/projects', { name: 'Really Created', dryRun: false })).status).toBe(201);
    expect((await readBoard()).projects.some((p) => p.name === 'Really Created')).toBe(true);
  });

  it('burns no Idempotency-Key — the same key still creates for real afterwards', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const dry = await post('/projects', { name: 'Keyed Row', dryRun: true }, BOT_TOKEN, { 'Idempotency-Key': 'create-keyed' });
      expect((await dry.json()).dryRun).toBe(true);
      tick(2);
      const real = await post('/projects', { name: 'Keyed Row' }, BOT_TOKEN, { 'Idempotency-Key': 'create-keyed' });
      expect(real.status).toBe(201);
      expect((await real.json()).idempotent).toBeUndefined();
    });
  });

  it('a dry run leaves no trace in GET /board or GET /changes', async () => {
    await post('/projects', { name: 'Ghost Row', dryRun: true });
    const rows = (await (await get('/board')).json()).projects;
    expect(rows.some((r: { name: string }) => r.name === 'Ghost Row')).toBe(false);
    expect((await (await get('/changes')).json()).changes).toEqual([]);
  });
});

// ---- lastUsedAt touch vs. a concurrent revoke (2026-12-09) -----------------
// The touch is fire-and-forget; give it a turn of the event loop to finish.
const settle = () => new Promise((r) => setTimeout(r, 0));
const tokenRows = () => store.data.get('tokens') as TokenRecord[];
const botRow = () => tokenRows().find((t) => t.username === 'sow_bot')!;

describe('the last-used touch can never undo a revoke', () => {
  it('stamps lastUsedAt on an ordinary call, as a compare-and-swap write', async () => {
    const setSpy = vi.spyOn(store, 'setJSON');
    try {
      expect((await get('/board')).status).toBe(200);
      await settle();
      expect(typeof botRow().lastUsedAt).toBe('string');
      const call = setSpy.mock.calls.find((c) => c[0] === 'tokens') as unknown[] | undefined;
      expect(call?.[2]).toEqual({ onlyIfMatch: expect.any(String) });
    } finally {
      setSpy.mockRestore();
    }
  });

  it('a revoke that lands between authentication and the touch stays revoked', async () => {
    const revokedAt = '2026-12-09T10:00:00.000Z';
    const getSpy = vi.spyOn(store, 'getWithMetadata').mockImplementation(async (key: string) => {
      if (key === 'tokens') {
        // The admin's revoke commits just before the touch re-reads the list.
        store.data.set('tokens', tokenRows().map((t) => (t.username === 'sow_bot' ? { ...t, revokedAt, updatedAt: revokedAt } : t)));
      }
      return store.data.has(key) ? { data: store.data.get(key), etag: `etag-${key}` } : null;
    });
    try {
      // Authenticated against the pre-revoke list, so this call itself succeeds…
      expect((await get('/board')).status).toBe(200);
      await settle();
    } finally {
      getSpy.mockRestore();
    }
    // …but the touch must not write the live record back.
    expect(botRow().revokedAt).toBe(revokedAt);
    expect(botRow().lastUsedAt).toBeUndefined();
    expect((await get('/board')).status).toBe(401);
  });

  it('never writes the token list unconditionally — no etag, no write', async () => {
    const getSpy = vi.spyOn(store, 'getWithMetadata').mockImplementation(async (key: string) =>
      store.data.has(key) ? ({ data: store.data.get(key) } as never) : null,
    );
    const setSpy = vi.spyOn(store, 'setJSON');
    try {
      expect((await get('/requirements')).status).toBe(200);
      await settle();
      expect(setSpy.mock.calls.some((c) => c[0] === 'tokens')).toBe(false);
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });
});
// ---- sourceUrl on PATCH + the duplicate check (2026-12-09) -----------------
describe('sourceUrl', () => {
  const SLACK = 'https://dynamicecohome.slack.com/archives/C0123/p1765000000000100';
  const project = async (id: string) => (await readBoard()).projects.find((p) => p.id === id)!;

  describe('PATCH /projects/:id', () => {
    it('sets it, logs it in changes, and returns it on the row', async () => {
      const res = await patch('/projects/p1', { sourceUrl: `  ${SLACK}  ` });
      expect(res.status).toBe(200);
      expect((await res.json()).project.sourceUrl).toBe(SLACK);
      expect((await project('p1')).sourceUrl).toBe(SLACK);
      const entry = (await readBoard()).activity.find((a) => a.action === 'update')!;
      expect(entry.changes).toEqual({ sourceUrl: { old: '—', new: SLACK } });
    });

    it('null clears it by dropping the key; so does an empty string', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { sourceUrl: SLACK });
        tick(2);
        const res = await patch('/projects/p1', { sourceUrl: null });
        expect(res.status).toBe(200);
        expect((await res.json()).project.sourceUrl).toBeNull();
        // `undefined`, so the key is gone once the blob is serialised (this
        // in-memory fake keeps the object as-is) — how the browser clears it.
        expect(JSON.parse(JSON.stringify(await project('p1')))).not.toHaveProperty('sourceUrl');
        tick(3);
        await patch('/projects/p1', { sourceUrl: SLACK });
        tick(4);
        expect((await patch('/projects/p1', { sourceUrl: '' })).status).toBe(200);
        expect(JSON.parse(JSON.stringify(await project('p1')))).not.toHaveProperty('sourceUrl');
      });
    });

    it('clearing a row that has no link is a noop, not a logged "— → —" change', async () => {
      const res = await patch('/projects/p1', { sourceUrl: null });
      expect(res.status).toBe(200);
      expect((await res.json()).noop).toBe(true);
      expect((await readBoard()).activity).toEqual([]);
    });

    it('re-sending the same link is a noop', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { sourceUrl: SLACK });
        tick(2);
        expect((await (await patch('/projects/p1', { sourceUrl: SLACK })).json()).noop).toBe(true);
      });
    });

    it.each([
      ['http://example.com/x', 'https://'],
      ['javascript:alert(1)', 'https://'],
      ['data:text/html,hi', 'https://'],
      ['not a url', 'https://'],
      [`https://example.com/${'a'.repeat(500)}`, 'cap'],
    ])('400s %s and writes nothing', async (bad, hint) => {
      const res = await patch('/projects/p1', { sourceUrl: bad });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain(hint);
      expect('sourceUrl' in (await project('p1'))).toBe(false);
    });

    it('400s a non-string', async () => {
      expect((await patch('/projects/p1', { sourceUrl: 42 })).status).toBe(400);
    });

    it('dryRun shows the change and writes nothing', async () => {
      const json = await (await patch('/projects/p1', { sourceUrl: SLACK, dryRun: true })).json();
      expect(json.dryRun).toBe(true);
      expect(json.wouldChange).toEqual({ sourceUrl: { old: '—', new: SLACK } });
      expect('sourceUrl' in (await project('p1'))).toBe(false);
    });

    it('is revertable: set → revert drops it; change → revert restores the old link', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const first = await (await patch('/projects/p1', { sourceUrl: SLACK })).json();
        tick(2);
        const second = await (await patch('/projects/p1', { sourceUrl: 'https://example.com/other' })).json();
        tick(3);
        expect((await (await post(`/changes/${second.batchId}/revert`, {})).json()).reverted).toEqual(['p1']);
        expect((await project('p1')).sourceUrl).toBe(SLACK);
        tick(4);
        expect((await (await post(`/changes/${first.batchId}/revert`, {})).json()).reverted).toEqual(['p1']);
        expect((await project('p1')).sourceUrl || '').toBe('');
      });
    });
  });

  describe('POST /projects', () => {
    it('now validates: a non-https sourceUrl is a 400 and creates nothing', async () => {
      const res = await post('/projects', { name: 'Bad Link Row', sourceUrl: 'javascript:alert(1)' });
      expect(res.status).toBe(400);
      expect((await readBoard()).projects.some((p) => p.name === 'Bad Link Row')).toBe(false);
    });

    it('an empty or null sourceUrl creates the row with no key', async () => {
      const { project: made } = await (await post('/projects', { name: 'No Link Row', sourceUrl: '' })).json();
      expect('sourceUrl' in (await project(made.id))).toBe(false);
      expect((await post('/projects', { name: 'Zeta Quartz Household', sourceUrl: null })).status).toBe(201);
    });

    it('the same sourceUrl is a CERTAIN duplicate even under a completely different name', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const first = await (await post('/projects', { name: 'Maria Gonzalez', sourceUrl: SLACK })).json();
        tick(2);
        const res = await post('/projects', { name: 'Totally Different Household', sourceUrl: SLACK });
        expect(res.status).toBe(409);
        const json = await res.json();
        expect(json.code).toBe('conflict');
        expect(json.certain).toBe(true);
        expect(json.duplicates).toEqual([
          { id: first.project.id, name: 'Maria Gonzalez', score: expect.any(Number), matchedOn: 'sourceUrl', sourceUrl: SLACK, address: null, sfAddress: null },
        ]);
        expect(json.duplicates[0].score).toBeLessThan(0.82);
      });
    });

    it('matches through a trailing slash, host case and a #fragment — but not a different query', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await post('/projects', { name: 'Maria Gonzalez', sourceUrl: 'https://Example.com/deal/42/' });
        tick(2);
        expect((await post('/projects', { name: 'Unrelated One', sourceUrl: 'https://example.com/deal/42#top' })).status).toBe(409);
        tick(3);
        expect((await post('/projects', { name: 'Unrelated Two', sourceUrl: 'https://example.com/deal/42?thread_ts=1' })).status).toBe(201);
      });
    });

    it('a fuzzy NAME match says matchedOn name, certain false, and carries sourceUrl + address', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const first = await (await post('/projects', { name: 'Anthony S Torres', sourceUrl: SLACK })).json();
        store.data.set('records', [
          { id: 'r1', projectId: first.project.id, status: 'posted', updatedAt: NOW, sf: { siteAddress: '12 Oak St, Austin TX' } },
        ]);
        tick(2);
        const res = await post('/projects', { name: 'Antony Torres' });
        expect(res.status).toBe(409);
        const json = await res.json();
        expect(json.certain).toBe(false);
        expect(json.error).toBe('possible duplicate');
        expect(json.duplicates[0]).toMatchObject({
          id: first.project.id,
          matchedOn: 'name',
          sourceUrl: SLACK,
          address: '12 Oak St, Austin TX',
          sfAddress: null,
        });
      });
    });

    it('sourceUrl matches sort first, ahead of a higher-scoring name match', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await post('/projects', { name: 'Anthony S Torres' });
        tick(2);
        await post('/projects', { name: 'Completely Other Person', sourceUrl: SLACK });
        tick(3);
        const json = await (await post('/projects', { name: 'Antony Torres', sourceUrl: SLACK })).json();
        expect(json.duplicates.map((d: { matchedOn: string }) => d.matchedOn)).toEqual(['sourceUrl', 'name']);
      });
    });

    it('an ARCHIVED row with the same link does not block — re-creating after a mis-parse is the legitimate retry', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const first = await (await post('/projects', { name: 'Mis Parsed Name', sourceUrl: SLACK })).json();
        tick(2);
        expect((await del(`/projects/${first.project.id}`)).status).toBe(200);
        tick(3);
        expect((await post('/projects', { name: 'Correct Household Name', sourceUrl: SLACK })).status).toBe(201);
      });
    });

    it('force: true still creates, and dryRun reports the same 409', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await post('/projects', { name: 'Maria Gonzalez', sourceUrl: SLACK });
        tick(2);
        const dry = await post('/projects', { name: 'Someone Else Entirely', sourceUrl: SLACK, dryRun: true });
        expect(dry.status).toBe(409);
        expect((await dry.json()).certain).toBe(true);
        tick(3);
        expect((await post('/projects', { name: 'Someone Else Entirely', sourceUrl: SLACK, force: true })).status).toBe(201);
      });
    });

    it('a link set later by PATCH is seen by the duplicate check', async () => {
      await onTicks(async (tick) => {
        tick(1);
        await patch('/projects/p1', { sourceUrl: SLACK });
        tick(2);
        const json = await (await post('/projects', { name: 'Brand New Household', sourceUrl: SLACK })).json();
        expect(json.duplicates).toEqual([expect.objectContaining({ id: 'p1', matchedOn: 'sourceUrl' })]);
      });
    });
  });
});

// ---- POST /projects/:id/updates with upsert: true (2026-12-09) -------------
describe('note upsert', () => {
  const liveBotNotes = async (projectId: string) =>
    (await readBoard()).updates.filter((u) => u.projectId === projectId && u.by === 'SOW Bot - Aboud' && !u.deleted);
  const note = async (id: string) => (await readBoard()).updates.find((u) => u.id === id)!;

  it('edits my existing note instead of adding a second one: 200, result updated', async () => {
    const res = await post('/projects/p1/updates', { text: 'Today: permit submitted.', upsert: true });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ result: 'updated', created: false });
    expect(json.update).toMatchObject({ id: 'u-bot', text: 'Today: permit submitted.', editedBy: 'SOW Bot - Aboud' });
    expect(json.duplicatesFound).toBeUndefined();
    expect(await liveBotNotes('p1')).toHaveLength(1);
    const acts = (await readBoard()).activity;
    expect(acts.filter((a) => a.action === 'update-edit')).toHaveLength(1);
    expect(acts.filter((a) => a.action === 'update-post')).toHaveLength(0);
  });

  it('creates when I have no live note there: 201, result created', async () => {
    await seedBotProject('pu-empty');
    const res = await post('/projects/pu-empty/updates', { text: 'First note.', upsert: true });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json).toMatchObject({ result: 'created', created: true });
    expect(await liveBotNotes('pu-empty')).toHaveLength(1);
  });

  it('never touches a human note, and a DELETED note of mine does not count', async () => {
    const board = await readBoard();
    board.updates = board.updates.filter((u) => u.id !== 'u-bot'); // leaves u-human + u-deleted
    await store.setJSON('board', board);
    const res = await post('/projects/p1/updates', { text: 'Fresh start.', upsert: true });
    expect(res.status).toBe(201);
    expect((await note('u-human')).text).toBe('A human wrote this');
    expect((await note('u-deleted')).text).toBe('Gone');
  });

  it('each token edits its OWN note — the human token upserts the human note', async () => {
    const res = await post('/projects/p1/updates', { text: 'Human edit via API', upsert: true }, HUMAN_TOKEN);
    expect((await res.json()).update.id).toBe('u-human');
    expect((await note('u-bot')).text).toBe('Original bot text');
  });

  it('with 2+ live notes of mine: updates the NEWEST, reports the others in duplicatesFound, deletes nothing', async () => {
    const board = await readBoard();
    board.updates.push(
      { id: 'u-bot-new', projectId: 'p1', text: 'Newest', by: 'SOW Bot - Aboud', at: '2026-03-01T00:00:00.000Z', kind: 'note', updatedAt: '2026-03-01T00:00:00.000Z' },
      { id: 'u-bot-mid', projectId: 'p1', text: 'Middle', by: 'SOW Bot - Aboud', at: '2026-02-01T00:00:00.000Z', kind: 'note', updatedAt: '2026-02-01T00:00:00.000Z' },
    );
    await store.setJSON('board', board);
    const total = (await readBoard()).updates.length;

    const json = await (await post('/projects/p1/updates', { text: 'Current state.', upsert: true })).json();
    expect(json.update.id).toBe('u-bot-new');
    expect(json.duplicatesFound).toEqual(['u-bot-mid', 'u-bot']);
    expect((await readBoard()).updates).toHaveLength(total);
    expect((await note('u-bot-mid')).text).toBe('Middle');
    expect((await note('u-bot')).text).toBe('Original bot text');
    expect(await liveBotNotes('p1')).toHaveLength(3);
  });

  it('the same content again is result unchanged / noop — no edit stamp, no activity', async () => {
    const res = await post('/projects/p1/updates', { text: 'Original bot text', upsert: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: 'unchanged', created: false, noop: true });
    expect((await note('u-bot')).editedAt).toBeUndefined();
    expect((await readBoard()).activity).toEqual([]);
  });

  it('headline and events are only changed when sent; events replaces, appendEvents appends', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await post('/projects/p1/updates', { text: 'v1', headline: 'Waiting on HOA', events: [EV.svt], upsert: true });
      expect(await note('u-bot')).toMatchObject({ headline: 'Waiting on HOA', events: [expect.objectContaining({ id: 'e-svt' })] });
      tick(2);
      await post('/projects/p1/updates', { text: 'v2', upsert: true });
      expect(await note('u-bot')).toMatchObject({ text: 'v2', headline: 'Waiting on HOA' });
      expect((await note('u-bot')).events as unknown[]).toHaveLength(1);
      tick(3);
      const json = await (await post('/projects/p1/updates', { text: 'v2', appendEvents: [EV.svt, EV.ta], upsert: true })).json();
      expect(json).toMatchObject({ result: 'updated', appendedIds: ['e-ta'], skippedIds: ['e-svt'] });
      expect((await note('u-bot')).events as unknown[]).toHaveLength(2);
    });
  });

  it('appendEvents on an upsert that CREATES becomes the first events; events + appendEvents together is a 400', async () => {
    await seedBotProject('pu-append');
    const json = await (await post('/projects/pu-append/updates', { text: 'x', appendEvents: [EV.ta], upsert: true })).json();
    expect(json.result).toBe('created');
    expect(json.update.events).toHaveLength(1);
    expect((await post('/projects/p1/updates', { text: 'x', events: [EV.ta], appendEvents: [EV.svt], upsert: true })).status).toBe(400);
  });

  it('400s a non-boolean upsert or dryRun', async () => {
    expect((await post('/projects/p1/updates', { text: 'x', upsert: 'yes' })).status).toBe(400);
    expect((await post('/projects/p1/updates', { text: 'x', dryRun: 1 })).status).toBe(400);
  });

  it('without upsert nothing changed: a post still adds a new note and answers the old body', async () => {
    const res = await post('/projects/p1/updates', { text: 'Another one' });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(Object.keys(json)).toEqual(['update']);
    expect(await liveBotNotes('p1')).toHaveLength(2);
  });

  describe('row lock', () => {
    it('works on a Done project, is 409 row_locked on an archived one, 404 on a deleted one', async () => {
      const board = await readBoard();
      board.labels.push({ id: 'st-done', columnKey: 'status', name: 'Completed', isDone: true });
      board.projects.push(
        { id: 'pu-done', name: 'Done Job', statusId: 'st-done', updatedAt: NOW },
        { id: 'pu-arch', name: 'Archived Job', statusId: null, archivedAt: NOW, updatedAt: NOW },
        { id: 'pu-gone', name: 'Deleted Job', statusId: null, deletedAt: NOW, updatedAt: NOW },
      );
      for (const id of ['pu-done', 'pu-arch']) {
        board.updates.push({ id: `u-${id}`, projectId: id, text: 'Old', by: 'SOW Bot - Aboud', at: NOW, kind: 'note', updatedAt: NOW });
      }
      await store.setJSON('board', board);

      const done = await post('/projects/pu-done/updates', { text: 'Closed out.', upsert: true });
      expect(done.status).toBe(200);
      expect((await done.json()).update.id).toBe('u-pu-done');

      const arch = await post('/projects/pu-arch/updates', { text: 'x', upsert: true });
      expect(arch.status).toBe(409);
      expect((await arch.json()).code).toBe('row_locked');
      expect((await note('u-pu-arch')).text).toBe('Old');

      expect((await post('/projects/pu-gone/updates', { text: 'x', upsert: true })).status).toBe(404);
    });
  });

  describe('dryRun', () => {
    it('reports what an upsert WOULD do and writes nothing', async () => {
      const snapshot = JSON.stringify(await readBoard());
      const upd = await (await post('/projects/p1/updates', { text: 'Rehearsal', upsert: true, dryRun: true })).json();
      expect(upd).toMatchObject({ dryRun: true, result: 'updated', created: false });
      expect(upd.update).toMatchObject({ id: 'u-bot', text: 'Rehearsal' });

      await seedBotProject('pu-dry');
      const snapshot2 = JSON.stringify(await readBoard());
      const cre = await (await post('/projects/pu-dry/updates', { text: 'Rehearsal', upsert: true, dryRun: true })).json();
      expect(cre).toMatchObject({ dryRun: true, result: 'created', created: true });
      expect(JSON.stringify(await readBoard())).toBe(snapshot2);
      expect(snapshot2).toContain(JSON.parse(snapshot).updates[0].text);
      expect(await store.get('idempotency')).toBeNull();
    });

    it('a plain post has dryRun too, and it reports the lock', async () => {
      const before = (await readBoard()).updates.length;
      const res = await post('/projects/p1/updates', { text: 'Not really', dryRun: true });
      expect(res.status).toBe(200);
      expect((await res.json()).dryRun).toBe(true);
      expect((await readBoard()).updates).toHaveLength(before);
    });

    it('does not consume the Idempotency-Key', async () => {
      await post('/projects/p1/updates', { text: 'Keyed', upsert: true, dryRun: true }, BOT_TOKEN, { 'Idempotency-Key': 'ups-dry' });
      const real = await post('/projects/p1/updates', { text: 'Keyed', upsert: true }, BOT_TOKEN, { 'Idempotency-Key': 'ups-dry' });
      expect((await real.json()).idempotent).toBeUndefined();
    });
  });

  describe('Idempotency-Key', () => {
    const key = { 'Idempotency-Key': 'ups-1' };

    it('a replayed upsert returns the same note and logs no second edit', async () => {
      await post('/projects/p1/updates', { text: 'Keyed upsert', upsert: true }, BOT_TOKEN, key);
      const again = await post('/projects/p1/updates', { text: 'Keyed upsert', upsert: true }, BOT_TOKEN, key);
      expect(again.status).toBe(200);
      const json = await again.json();
      expect(json.idempotent).toBe(true);
      expect(json.update.id).toBe('u-bot');
      expect((await readBoard()).activity.filter((a) => a.action === 'update-edit')).toHaveLength(1);
    });

    it('a replayed upsert that CREATED does not then edit — still one note, one post', async () => {
      await seedBotProject('pu-key');
      const first = await (await post('/projects/pu-key/updates', { text: 'Keyed create', upsert: true }, BOT_TOKEN, key)).json();
      const again = await (await post('/projects/pu-key/updates', { text: 'Keyed create', upsert: true }, BOT_TOKEN, key)).json();
      expect(again).toEqual({ idempotent: true, update: first.update });
      expect(await liveBotNotes('pu-key')).toHaveLength(1);
    });

    it('the same key with different text is 422', async () => {
      await post('/projects/p1/updates', { text: 'Keyed upsert', upsert: true }, BOT_TOKEN, key);
      const res = await post('/projects/p1/updates', { text: 'Other text', upsert: true }, BOT_TOKEN, key);
      expect(res.status).toBe(422);
    });
  });
});

// ---- Idempotency-Key: note routes + scoping (2026-12-09) -------------------
describe('Idempotency-Key', () => {
  const key = (k: string) => ({ 'Idempotency-Key': k });
  const notesOn = async (projectId: string) => (await readBoard()).updates.filter((u) => u.projectId === projectId);
  const idemEntries = () => (store.data.get('idempotency') as Record<string, unknown>[] | undefined) ?? [];
  const expectReused = async (res: Response) => {
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe('idempotency_key_reused');
  };

  describe('POST /projects/:id/updates', () => {
    it('a replay returns the ORIGINAL update with idempotent: true and posts nothing new', async () => {
      const before = (await notesOn('p1')).length;
      const first = await post('/projects/p1/updates', { text: 'Called the homeowner.' }, BOT_TOKEN, key('note-1'));
      expect(first.status).toBe(201);
      const made = (await first.json()).update;

      const again = await post('/projects/p1/updates', { text: 'Called the homeowner.' }, BOT_TOKEN, key('note-1'));
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ idempotent: true, update: made });
      expect(await notesOn('p1')).toHaveLength(before + 1);
      expect((await readBoard()).activity.filter((a) => a.action === 'update-post')).toHaveLength(1);
    });

    it('body key order and whitespace do not matter — it is the same request', async () => {
      await post('/projects/p1/updates', { text: 'T', headline: 'H' }, BOT_TOKEN, key('note-order'));
      const again = await post('/projects/p1/updates', { headline: 'H', text: 'T' }, BOT_TOKEN, key('note-order'));
      expect((await again.json()).idempotent).toBe(true);
    });

    it('the same key with a DIFFERENT body is 422 idempotency_key_reused, and nothing is posted', async () => {
      await post('/projects/p1/updates', { text: 'First note' }, BOT_TOKEN, key('note-2'));
      const n = (await notesOn('p1')).length;
      await expectReused(await post('/projects/p1/updates', { text: 'A different note' }, BOT_TOKEN, key('note-2')));
      expect(await notesOn('p1')).toHaveLength(n);
    });

    it('the same key on a DIFFERENT project is 422, not a silent skip', async () => {
      await seedBotProject('pi-other');
      await post('/projects/p1/updates', { text: 'Same text' }, BOT_TOKEN, key('note-3'));
      await expectReused(await post('/projects/pi-other/updates', { text: 'Same text' }, BOT_TOKEN, key('note-3')));
      expect(await notesOn('pi-other')).toHaveLength(0);
    });

    it('without a key nothing changes: the same text twice is two notes', async () => {
      const before = (await notesOn('p1')).length;
      await post('/projects/p1/updates', { text: 'Twice' });
      await post('/projects/p1/updates', { text: 'Twice' });
      expect(await notesOn('p1')).toHaveLength(before + 2);
      expect(idemEntries()).toEqual([]);
    });

    it('a replay is answered even if the project was archived in between', async () => {
      const made = (await (await post('/projects/p1/updates', { text: 'Before archive' }, BOT_TOKEN, key('note-arch'))).json()).update;
      const board = await readBoard();
      board.projects.find((p) => p.id === 'p1')!.archivedAt = NOW;
      await store.setJSON('board', board);
      const again = await post('/projects/p1/updates', { text: 'Before archive' }, BOT_TOKEN, key('note-arch'));
      expect(again.status).toBe(200);
      expect((await again.json()).update.id).toBe(made.id);
    });

    it('race: a copy that arrives before the key was recorded still creates only ONE note', async () => {
      const before = (await notesOn('p1')).length;
      const made = (await (await post('/projects/p1/updates', { text: 'Racing' }, BOT_TOKEN, key('note-race'))).json()).update;
      // The other copy read the idempotency store before this one recorded.
      store.data.delete('idempotency');
      const again = await post('/projects/p1/updates', { text: 'Racing' }, BOT_TOKEN, key('note-race'));
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ idempotent: true, update: made });
      expect(await notesOn('p1')).toHaveLength(before + 1);
    });

    it('a failed post (400 / 404) does not consume the key', async () => {
      expect((await post('/projects/nope/updates', { text: 'x' }, BOT_TOKEN, key('note-404'))).status).toBe(404);
      expect(idemEntries()).toEqual([]);
      expect((await post('/projects/p1/updates', { text: 'x' }, BOT_TOKEN, key('note-404'))).status).toBe(201);
    });
  });

  describe('PATCH /projects/:id/updates/:updateId', () => {
    it('a replay returns the update with idempotent: true and logs no second edit', async () => {
      const first = await patch('/projects/p1/updates/u-bot', { text: 'Edited once' }, BOT_TOKEN, key('edit-1'));
      expect(first.status).toBe(200);
      const again = await patch('/projects/p1/updates/u-bot', { text: 'Edited once' }, BOT_TOKEN, key('edit-1'));
      expect(again.status).toBe(200);
      const json = await again.json();
      expect(json.idempotent).toBe(true);
      expect(json.update).toMatchObject({ id: 'u-bot', text: 'Edited once' });
      expect((await readBoard()).activity.filter((a) => a.action === 'update-edit')).toHaveLength(1);
    });

    it('the same key with a different body, or on a different update, is 422', async () => {
      await patch('/projects/p1/updates/u-bot', { text: 'Edited once' }, BOT_TOKEN, key('edit-2'));
      await expectReused(await patch('/projects/p1/updates/u-bot', { text: 'Something else' }, BOT_TOKEN, key('edit-2')));
      await expectReused(await patch('/projects/p1/updates/u-human', { text: 'Edited once' }, BOT_TOKEN, key('edit-2')));
      expect((await readBoard()).updates.find((u) => u.id === 'u-bot')!.text).toBe('Edited once');
    });

    it('a dryRun neither consumes nor records the key', async () => {
      await patch('/projects/p1/updates/u-bot', { text: 'Rehearsed', dryRun: true }, BOT_TOKEN, key('edit-dry'));
      expect(idemEntries()).toEqual([]);
      const real = await patch('/projects/p1/updates/u-bot', { text: 'Rehearsed' }, BOT_TOKEN, key('edit-dry'));
      expect((await real.json()).idempotent).toBeUndefined();
    });
  });

  describe('scope on the project routes — the silent skip is gone', () => {
    it('PATCH: same key + same body replays; same key + different body is 422 and writes nothing', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const first = await (await patch('/projects/p1', { stars: 4 }, BOT_TOKEN, key('patch-1'))).json();
        tick(2);
        expect(await (await patch('/projects/p1', { stars: 4 }, BOT_TOKEN, key('patch-1'))).json()).toEqual({ idempotent: true, batchId: first.batchId });
        tick(3);
        // Before 2026-12-09 this answered 200 {idempotent:true} and the bot
        // believed stars had been set to 2.
        await expectReused(await patch('/projects/p1', { stars: 2 }, BOT_TOKEN, key('patch-1')));
        expect((await readBoard()).projects.find((p) => p.id === 'p1')!.rating).toBe(4);
      });
    });

    it('PATCH: the same key on a different project is 422', async () => {
      await seedBotProject('pi-two');
      await patch('/projects/p1', { stars: 4 }, BOT_TOKEN, key('patch-2'));
      await expectReused(await patch('/projects/pi-two', { stars: 4 }, BOT_TOKEN, key('patch-2')));
      expect((await readBoard()).projects.find((p) => p.id === 'pi-two')!.rating).toBeUndefined();
    });

    it('POST /projects: replay by same key + body; a different body under the same key is 422', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const first = await (await post('/projects', { name: 'Keyed Household' }, BOT_TOKEN, key('create-1'))).json();
        tick(2);
        expect(await (await post('/projects', { name: 'Keyed Household' }, BOT_TOKEN, key('create-1'))).json()).toEqual({ idempotent: true, batchId: first.batchId });
        tick(3);
        await expectReused(await post('/projects', { name: 'Another Household Entirely' }, BOT_TOKEN, key('create-1')));
        expect((await readBoard()).projects.some((p) => p.name === 'Another Household Entirely')).toBe(false);
      });
    });

    it('POST /projects race: a copy that beats the key record still creates only ONE row, same batchId', async () => {
      const first = await (await post('/projects', { name: 'Raced Household' }, BOT_TOKEN, key('create-race'))).json();
      store.data.delete('idempotency');
      const again = await post('/projects', { name: 'Raced Household' }, BOT_TOKEN, key('create-race'));
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ idempotent: true, batchId: first.batchId });
      expect((await readBoard()).projects.filter((p) => p.name === 'Raced Household')).toHaveLength(1);
    });

    it('DELETE: the same key on another project, or reused on a PATCH, is 422', async () => {
      await seedBotProject('pi-d1');
      await seedBotProject('pi-d2');
      await del('/projects/pi-d1', BOT_TOKEN, key('del-1'));
      await expectReused(await del('/projects/pi-d2', BOT_TOKEN, key('del-1')));
      expect((await readBoard()).projects.find((p) => p.id === 'pi-d2')!.archivedAt).toBeUndefined();
      await expectReused(await patch('/projects/p1', { stars: 3 }, BOT_TOKEN, key('del-1')));
    });

    it('a key used on a note route cannot be replayed on a project route', async () => {
      await post('/projects/p1/updates', { text: 'note' }, BOT_TOKEN, key('cross-1'));
      await expectReused(await patch('/projects/p1', { stars: 3 }, BOT_TOKEN, key('cross-1')));
    });

    it('the entry records scope + body hash, never the body itself', async () => {
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, key('patch-shape'));
      const [entry] = idemEntries();
      expect(entry).toMatchObject({ key: 'patch-shape', scope: 'PATCH /api/bot/v1/projects/p1', batchId: expect.any(String) });
      expect(entry.bodyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(entry)).not.toContain('Omar Rajab');
    });
  });

  describe('legacy entries (written before scoping) keep the old behaviour until they age out', () => {
    const legacy = (k: string, at = new Date().toISOString()) => store.data.set('idempotency', [{ key: k, batchId: 'legacy-batch', at }]);

    it('project routes: a legacy hit still replays by key alone, whatever the body', async () => {
      legacy('old-key');
      const res = await patch('/projects/p1', { stars: 5 }, BOT_TOKEN, key('old-key'));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ idempotent: true, batchId: 'legacy-batch' });
    });

    it('note routes: a legacy hit is ignored — those routes never honoured keys', async () => {
      legacy('old-key');
      const res = await post('/projects/p1/updates', { text: 'Posted as before' }, BOT_TOKEN, key('old-key'));
      expect(res.status).toBe(201);
      // …and the key is now a scoped entry for this note.
      expect(idemEntries()).toEqual([expect.objectContaining({ key: 'old-key', scope: 'POST /api/bot/v1/projects/p1/updates' })]);
    });

    it('an entry older than 24 hours is not replayed (it used to linger until the next write pruned it)', async () => {
      legacy('stale-key', new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
      const res = await patch('/projects/p1', { stars: 5 }, BOT_TOKEN, key('stale-key'));
      expect((await res.json()).idempotent).toBeUndefined();
      expect((await readBoard()).projects.find((p) => p.id === 'p1')!.rating).toBe(5);
    });
  });
});

// ---- Row-state lock (2026-12-09) -------------------------------------------
// One rule, lib/botBoard.rowWriteGuard: deleted → 404 everywhere; archived →
// 409 row_locked for everything; Done → 409 row_locked for fields, DELETE and
// revert, notes still allowed. No override flag exists.
describe('row-state lock', () => {
  const DONE = { id: 'st-done', columnKey: 'status', name: 'Completed', isDone: true };
  const DESIGN = { id: 'st-design', columnKey: 'status', name: 'In Design' };

  /** p1 plus one row in each closed state, each with a bot note on it. */
  async function seedStates() {
    const board = await readBoard();
    board.labels.push(DONE, DESIGN);
    board.projects.push(
      { id: 'p-done', name: 'Finished Job', coordinator: '', statusId: 'st-done', updatedAt: NOW },
      { id: 'p-arch', name: 'Filed Away', coordinator: '', statusId: 'st-design', archivedAt: NOW, updatedAt: NOW },
      { id: 'p-arch-done', name: 'Filed And Finished', coordinator: '', statusId: 'st-done', archivedAt: NOW, updatedAt: NOW },
      { id: 'p-gone', name: 'Deleted Forever', coordinator: '', statusId: 'st-design', deletedAt: NOW, updatedAt: NOW },
    );
    for (const id of ['p-done', 'p-arch', 'p-arch-done', 'p-gone']) {
      board.updates.push({ id: `u-${id}`, projectId: id, text: 'Bot note', by: 'SOW Bot - Aboud', at: NOW, kind: 'note', updatedAt: NOW });
    }
    await store.setJSON('board', board);
  }

  const project = async (id: string) => (await readBoard()).projects.find((p) => p.id === id)!;
  const expectLocked = async (res: Response, rowState: 'archived' | 'done') => {
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json).toMatchObject({ code: 'row_locked', rowState });
    expect(typeof json.error).toBe('string');
  };
  const expectGone = async (res: Response) => {
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('not_found');
  };

  beforeEach(seedStates);

  describe('a permanently-deleted row is 404 on every write route', () => {
    it('PATCH (and its dryRun)', async () => {
      await expectGone(await patch('/projects/p-gone', { coordinator: 'Omar Rajab' }));
      await expectGone(await patch('/projects/p-gone', { coordinator: 'Omar Rajab', dryRun: true }));
      expect((await project('p-gone')).coordinator).toBe('');
    });

    it('DELETE', async () => {
      await expectGone(await del('/projects/p-gone'));
    });

    it('POST /updates — it used to accept a note nobody could ever see', async () => {
      const before = (await readBoard()).updates.length;
      await expectGone(await post('/projects/p-gone/updates', { text: 'hello?' }));
      expect((await readBoard()).updates).toHaveLength(before);
    });

    it('PATCH /updates/:id (and its dryRun)', async () => {
      await expectGone(await patch('/projects/p-gone/updates/u-p-gone', { text: 'edited' }));
      await expectGone(await patch('/projects/p-gone/updates/u-p-gone', { text: 'edited', dryRun: true }));
      expect((await readBoard()).updates.find((u) => u.id === 'u-p-gone')!.text).toBe('Bot note');
    });

    it('revert skips it — nothing is written to a tombstone', async () => {
      const board = await readBoard();
      board.activity.push({
        id: 'act-gone', projectId: 'p-gone', actor: 'SOW Bot - Aboud', action: 'update',
        changes: { coordinator: { old: 'Omar Rajab', new: '—' } }, batchId: 'batch-gone', source: 'api', at: NOW,
      });
      await store.setJSON('board', board);
      const json = await (await post('/changes/batch-gone/revert', {})).json();
      expect(json.reverted).toEqual([]);
      expect((await project('p-gone')).coordinator).toBe('');
    });
  });

  describe('an archived row is locked for everything', () => {
    it('PATCH → 409 row_locked, nothing written, no activity', async () => {
      await expectLocked(await patch('/projects/p-arch', { coordinator: 'Omar Rajab' }), 'archived');
      expect((await project('p-arch')).coordinator).toBe('');
      expect((await readBoard()).activity).toEqual([]);
    });

    it('PATCH dryRun reports the lock instead of a rehearsal that would then fail for real', async () => {
      await expectLocked(await patch('/projects/p-arch', { coordinator: 'Omar Rajab', dryRun: true }), 'archived');
    });

    it('the lock is reported before body validation — a bad body on a closed row is still 409', async () => {
      await expectLocked(await patch('/projects/p-arch', { status: 'No Such Status' }), 'archived');
    });

    it('there is no override: force / override keys change nothing', async () => {
      await expectLocked(await patch('/projects/p-arch', { coordinator: 'Omar Rajab', force: true, override: true }), 'archived');
    });

    it('DELETE → 409 row_locked', async () => {
      await expectLocked(await del('/projects/p-arch'), 'archived');
    });

    it('POST /updates → 409 row_locked, no note stored', async () => {
      const before = (await readBoard()).updates.length;
      await expectLocked(await post('/projects/p-arch/updates', { text: 'still writing' }), 'archived');
      expect((await readBoard()).updates).toHaveLength(before);
    });

    it('PATCH /updates/:id → 409 row_locked (and for a dryRun)', async () => {
      await expectLocked(await patch('/projects/p-arch/updates/u-p-arch', { text: 'edited' }), 'archived');
      await expectLocked(await patch('/projects/p-arch/updates/u-p-arch', { text: 'edited', dryRun: true }), 'archived');
      expect((await readBoard()).updates.find((u) => u.id === 'u-p-arch')!.text).toBe('Bot note');
    });

    it('archived wins over Done: an archived Done row refuses notes too', async () => {
      await expectLocked(await post('/projects/p-arch-done/updates', { text: 'note' }), 'archived');
      await expectLocked(await patch('/projects/p-arch-done', { coordinator: 'Omar Rajab' }), 'archived');
    });

    it('revert of a field change lists the row in `blocked` with reason row_locked', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const { batchId } = await (await patch('/projects/p1', { coordinator: 'Omar Rajab' })).json();
        tick(2);
        const board = await readBoard();
        board.projects.find((p) => p.id === 'p1')!.archivedAt = new Date().toISOString();
        await store.setJSON('board', board);
        tick(3);
        const res = await post(`/changes/${batchId}/revert`, {});
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.reverted).toEqual([]);
        expect(json.blocked).toEqual([{ projectId: 'p1', action: 'update', reason: 'row_locked', detail: expect.stringContaining('archived') }]);
        expect(json.note).toContain('blocked');
        expect((await project('p1')).coordinator).toBe('Omar Rajab');
      });
    });

    it('the ONE way out stays open: reverting the bot\'s own archive still restores the row', async () => {
      await onTicks(async (tick) => {
        await seedBotProject('pl-restore');
        tick(1);
        const { batchId } = await (await del('/projects/pl-restore')).json();
        tick(2);
        const json = await (await post(`/changes/${batchId}/revert`, {})).json();
        expect(json.reverted).toEqual(['pl-restore']);
        expect(json.blocked).toEqual([]);
        expect((await project('pl-restore')).archivedAt).toBeUndefined();
      });
    });
  });

  describe('a Done row is locked for fields, DELETE and revert — notes stay open', () => {
    it('PATCH → 409 row_locked (rowState done), nothing written', async () => {
      await expectLocked(await patch('/projects/p-done', { coordinator: 'Omar Rajab' }), 'done');
      expect((await project('p-done')).coordinator).toBe('');
    });

    it('PATCH dryRun reports the lock', async () => {
      await expectLocked(await patch('/projects/p-done', { coordinator: 'Omar Rajab', dryRun: true }), 'done');
    });

    it('a bot cannot reopen it either: a status PATCH on a Done row is refused', async () => {
      await expectLocked(await patch('/projects/p-done', { status: 'In Design' }), 'done');
      expect((await project('p-done')).statusId).toBe('st-done');
    });

    it('DELETE → 409 row_locked, even for a row the bot created itself', async () => {
      await seedBotProject('pl-own-done', { project: { statusId: 'st-done' } });
      await expectLocked(await del('/projects/pl-own-done'), 'done');
      expect((await project('pl-own-done')).archivedAt).toBeUndefined();
    });

    it('POST /updates is ALLOWED on Done', async () => {
      const res = await post('/projects/p-done/updates', { text: 'Install photos received.' });
      expect(res.status).toBe(201);
      expect((await readBoard()).updates.some((u) => u.projectId === 'p-done' && u.text === 'Install photos received.')).toBe(true);
    });

    it('PATCH /updates/:id is ALLOWED on Done', async () => {
      const res = await patch('/projects/p-done/updates/u-p-done', { text: 'Corrected note' });
      expect(res.status).toBe(200);
      expect((await readBoard()).updates.find((u) => u.id === 'u-p-done')!.text).toBe('Corrected note');
    });

    it('moving a card INTO Done is allowed — the check is on the pre-write state; the NEXT write is refused', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const into = await patch('/projects/p1', { status: 'Completed' });
        expect(into.status).toBe(200);
        expect((await project('p1')).statusId).toBe('st-done');
        tick(2);
        await expectLocked(await patch('/projects/p1', { coordinator: 'Omar Rajab' }), 'done');
      });
    });

    it('a dryRun of the move into Done succeeds too — it rehearses the same rule', async () => {
      const res = await patch('/projects/p1', { status: 'Completed', dryRun: true });
      expect(res.status).toBe(200);
      expect((await res.json()).dryRun).toBe(true);
      expect((await project('p1')).statusId).toBeNull();
    });

    it('revert of a field change on a row that is now Done is `blocked` row_locked — including the move into Done itself', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const { batchId } = await (await patch('/projects/p1', { status: 'Completed' })).json();
        tick(2);
        const json = await (await post(`/changes/${batchId}/revert`, {})).json();
        expect(json.reverted).toEqual([]);
        expect(json.blocked).toEqual([{ projectId: 'p1', action: 'update', reason: 'row_locked', detail: expect.stringContaining('Done') }]);
        expect((await project('p1')).statusId).toBe('st-done');
      });
    });

    it('revert of a bot `create` on a row that is now Done is blocked — it is DELETE by another name', async () => {
      await onTicks(async (tick) => {
        tick(1);
        const { project: made, batchId } = await (await post('/projects', { name: 'Created Then Finished', status: 'Completed' })).json();
        tick(2);
        const json = await (await post(`/changes/${batchId}/revert`, {})).json();
        expect(json.reverted).toEqual([]);
        expect(json.blocked).toEqual([{ projectId: made.id, action: 'create', reason: 'row_locked', detail: expect.stringContaining('Done') }]);
        expect((await project(made.id)).archivedAt).toBeUndefined();
      });
    });

    it('a mixed batch reverts the open rows and blocks only the locked one', async () => {
      await onTicks(async (tick) => {
        const board = await readBoard();
        board.projects.push({ id: 'p-open', name: 'Open Job', coordinator: 'Omar Rajab', statusId: 'st-design', updatedAt: NOW });
        board.projects.find((p) => p.id === 'p-done')!.coordinator = 'Omar Rajab';
        for (const id of ['p-open', 'p-done']) {
          board.activity.push({
            id: `act-mix-${id}`, projectId: id, actor: 'SOW Bot - Aboud', action: 'update',
            changes: { coordinator: { old: '—', new: 'Omar Rajab' } }, batchId: 'batch-mix', source: 'api', at: NOW,
          });
        }
        await store.setJSON('board', board);
        tick(5);
        const json = await (await post('/changes/batch-mix/revert', {})).json();
        expect(json.reverted).toEqual(['p-open']);
        expect(json.blocked).toEqual([{ projectId: 'p-done', action: 'update', reason: 'row_locked', detail: expect.any(String) }]);
        expect((await project('p-open')).coordinator).toBe('');
        expect((await project('p-done')).coordinator).toBe('Omar Rajab');
      });
    });
  });

  it('an open row is untouched by any of this', async () => {
    expect((await patch('/projects/p1', { coordinator: 'Omar Rajab' })).status).toBe(200);
    expect((await post('/projects/p1/updates', { text: 'note' })).status).toBe(201);
  });

  it('409 has two codes now: a duplicate create is still `conflict`, a closed row is `row_locked`', async () => {
    const dup = await post('/projects', { name: 'Finished Job' });
    expect(dup.status).toBe(409);
    const dupJson = await dup.json();
    expect(dupJson.code).toBe('conflict');
    expect(Array.isArray(dupJson.duplicates)).toBe(true);
    const locked = await patch('/projects/p-done', { coordinator: 'Omar Rajab' });
    expect((await locked.json()).code).toBe('row_locked');
  });
});

// ---- item 5: statusSetBy/At + lastHumanActivity* ----------------------------

describe('statusSet* and lastHumanActivity* on rows', () => {
  type Row = Record<string, unknown>;
  const rowOf = async (id: string, query = ''): Promise<Row | undefined> => {
    const json = (await (await get(`/board${query}`)).json()) as { projects: Row[] };
    return json.projects.find((r) => r.id === id);
  };
  const addActivity = async (...entries: Record<string, unknown>[]) => {
    const board = await readBoard();
    board.activity.push(...entries);
    await store.setJSON('board', board);
  };
  const T1 = '2026-02-01T10:00:00.000Z';
  const T2 = '2026-02-05T10:00:00.000Z';
  const T3 = '2026-02-09T10:00:00.000Z';
  const statusChange = (id: string, actor: string, at: string, extra: Record<string, unknown> = {}) => ({
    id,
    projectId: 'p1',
    actor,
    action: 'update',
    changes: { statusId: { old: 'A', new: 'B' } },
    at,
    ...extra,
  });

  it('statusSet*: the newest logged status change wins, whoever made it', async () => {
    await addActivity(
      statusChange('s1', 'Dana Field', T1),
      statusChange('s2', 'SOW Bot - Aboud', T2, { source: 'api' }),
      // Newer, but not a status change — must not move statusSet*.
      { id: 's3', projectId: 'p1', actor: 'Dana Field', action: 'update', changes: { coordinator: { old: '', new: 'X' } }, at: T3 },
      // Another project's entry must never leak across.
      { ...statusChange('s4', 'Someone Else', T3), projectId: 'p-other' },
    );
    const row = await rowOf('p1');
    expect(row).toMatchObject({
      statusSetBy: 'SOW Bot - Aboud',
      statusSetAt: T2,
      statusSetSource: 'activity',
      daysInStatusSource: 'activity',
    });
    expect(typeof row?.daysInStatus).toBe('number');
  });

  it('statusSet*: falls back to createdBy/createdAt, and to nulls when neither is known', async () => {
    await seedBotProject('p-new');
    expect(await rowOf('p-new')).toMatchObject({
      statusSetBy: 'SOW Bot - Aboud',
      statusSetAt: NOW,
      statusSetSource: 'created',
      daysInStatusSource: 'created',
    });
    // p1 has no createdAt and no status entry.
    expect(await rowOf('p1')).toMatchObject({ statusSetBy: null, statusSetAt: null, statusSetSource: null, daysInStatus: null });
  });

  it('lastHumanActivity*: null when only token owners have touched the row', async () => {
    // p1's "human" note is by Omar Rajab, who owns a LIVE token in this seed —
    // so by the rule (bot = owner of a live token) nobody human is on record.
    expect(await rowOf('p1')).toMatchObject({
      lastHumanActivityAt: null,
      lastHumanActivityBy: null,
      lastHumanActivitySource: null,
    });
  });

  it('lastHumanActivity*: bot entries, api-lane entries and "Run SOW Bot" clicks are not human', async () => {
    await addActivity(
      { id: 'h1', projectId: 'p1', actor: 'Dana Field', action: 'update', changes: { rating: { old: '', new: '3' } }, at: T1 },
      // All newer than the hand edit, none of them a person working the row:
      statusChange('b1', 'SOW Bot - Aboud', T2, { source: 'api' }),
      { id: 'b2', projectId: 'p1', actor: 'Dana Field', action: 'sow-bot-run', source: 'api', batchId: 'req-1', at: T3 },
      { id: 'b3', projectId: 'p1', actor: 'Dana Field', action: 'update', source: 'api', changes: { name: { old: 'a', new: 'b' } }, at: T3 },
      { id: 'b4', projectId: 'p1', actor: 'sow_bot', action: 'update', changes: { name: { old: 'b', new: 'c' } }, at: T3 },
    );
    expect(await rowOf('p1')).toMatchObject({
      lastHumanActivityAt: T1,
      lastHumanActivityBy: 'Dana Field',
      lastHumanActivitySource: 'activity',
    });
  });

  it('lastHumanActivity*: a newer human note wins, a deleted or bot note never counts', async () => {
    await addActivity({ id: 'h1', projectId: 'p1', actor: 'Dana Field', action: 'update', changes: {}, at: T1 });
    const board = await readBoard();
    board.updates.push(
      { id: 'n1', projectId: 'p1', text: 'called the customer', by: 'Lena Site', at: T2, kind: 'note', updatedAt: T2 },
      { id: 'n2', projectId: 'p1', text: 'gone', by: 'Lena Site', at: T3, kind: 'note', updatedAt: T3, deleted: { at: T3, by: 'Lena Site' } },
      { id: 'n3', projectId: 'p1', text: 'bot', by: 'SOW Bot - Aboud', at: T3, kind: 'note', updatedAt: T3 },
    );
    await store.setJSON('board', board);
    expect(await rowOf('p1')).toMatchObject({
      lastHumanActivityAt: T2,
      lastHumanActivityBy: 'Lena Site',
      lastHumanActivitySource: 'note',
    });

    // A human EDIT of a note counts at its editedAt.
    const again = await readBoard();
    Object.assign(again.updates.find((u) => u.id === 'n1')!, { editedAt: T3, editedBy: 'Lena Site' });
    await store.setJSON('board', again);
    expect(await rowOf('p1')).toMatchObject({ lastHumanActivityAt: T3, lastHumanActivitySource: 'note' });
  });

  it('lastHumanActivity*: the row\'s own updatedAt counts only when a human wrote it last', async () => {
    const board = await readBoard();
    board.projects.push(
      { id: 'p-h', name: 'Human Row', coordinator: '', statusId: null, updatedAt: T2, updatedBy: 'Dana Field' },
      { id: 'p-b', name: 'Bot Row', coordinator: '', statusId: null, updatedAt: T2, updatedBy: 'SOW Bot - Aboud' },
      { id: 'p-c', name: 'Old Row', coordinator: '', statusId: null, createdAt: T1, createdBy: 'Dana Field', updatedAt: T2, updatedBy: 'SOW Bot - Aboud' },
    );
    await store.setJSON('board', board);
    expect(await rowOf('p-h')).toMatchObject({ lastHumanActivityAt: T2, lastHumanActivityBy: 'Dana Field', lastHumanActivitySource: 'row' });
    expect(await rowOf('p-b')).toMatchObject({ lastHumanActivityAt: null, lastHumanActivitySource: null });
    // Nothing else on record: creation by a human is the last resort.
    expect(await rowOf('p-c')).toMatchObject({ lastHumanActivityAt: T1, lastHumanActivityBy: 'Dana Field', lastHumanActivitySource: 'created' });
  });

  it('"bot" follows the LIVE tokens: revoking a token makes its owner a person again', async () => {
    const tokens = (await store.get('tokens')) as TokenRecord[];
    await store.setJSON(
      'tokens',
      tokens.map((t) => (t.username === 'orajab' ? { ...t, revokedAt: T1, updatedAt: T1 } : t)),
    );
    // u-human (by Omar Rajab, at NOW) now reads as a human note.
    expect(await rowOf('p1')).toMatchObject({
      lastHumanActivityAt: NOW,
      lastHumanActivityBy: 'Omar Rajab',
      lastHumanActivitySource: 'note',
    });
  });

  it('a bot PATCH moves statusSet* but never lastHumanActivity*, on the response row and on the board', async () => {
    const board = await readBoard();
    board.labels.push(
      { id: 'st-a', columnKey: 'status', name: 'Working on it', updatedAt: NOW },
      { id: 'st-b', columnKey: 'status', name: 'Stuck', updatedAt: NOW },
    );
    Object.assign(board.projects.find((p) => p.id === 'p1')!, { statusId: 'st-a' });
    board.activity.push({ id: 'h1', projectId: 'p1', actor: 'Dana Field', action: 'update', changes: { rating: { old: '', new: '3' } }, at: T1 });
    await store.setJSON('board', board);

    const res = await patch('/projects/p1', { status: 'Stuck' });
    expect(res.status).toBe(200);
    const { project } = (await res.json()) as { project: Row };
    expect(project).toMatchObject({
      status: 'Stuck',
      statusSetBy: 'SOW Bot - Aboud',
      statusSetSource: 'activity',
      lastHumanActivityAt: T1,
      lastHumanActivityBy: 'Dana Field',
      lastHumanActivitySource: 'activity',
    });
    expect(project.statusSetAt).toBe(project.lastUpdatedAt);
    expect(await rowOf('p1')).toMatchObject({ statusSetBy: 'SOW Bot - Aboud', lastHumanActivityAt: T1 });
  });

  it('GET /projects/:id and GET /projects?ids= carry the same fields as the board row', async () => {
    await addActivity(statusChange('s1', 'Dana Field', T1));
    const boardRow = await rowOf('p1');
    const one = (await (await get('/projects/p1')).json()) as { project: Row };
    const many = (await (await get('/projects?ids=p1')).json()) as { projects: { project: Row }[] };
    for (const key of ['statusSetBy', 'statusSetAt', 'statusSetSource', 'lastHumanActivityAt', 'lastHumanActivityBy', 'lastHumanActivitySource']) {
      expect(one.project[key]).toEqual(boardRow?.[key]);
      expect(many.projects[0].project[key]).toEqual(boardRow?.[key]);
    }
    expect(one.project).toMatchObject({ statusSetBy: 'Dana Field', lastHumanActivityBy: 'Dana Field' });
  });

  it('?humanIdleDays= keeps rows idle that long plus rows with no human touch on record', async () => {
    const fresh = new Date().toISOString();
    const board = await readBoard();
    board.projects.push(
      { id: 'p-fresh', name: 'Fresh', coordinator: '', statusId: null, updatedAt: fresh, updatedBy: 'Dana Field' },
      { id: 'p-old', name: 'Old', coordinator: '', statusId: null, updatedAt: T1, updatedBy: 'Dana Field' },
    );
    await store.setJSON('board', board);
    const ids = async (q: string) =>
      ((await (await get(`/board${q}`)).json()) as { projects: Row[] }).projects.map((r) => r.id).sort();
    expect(await ids('')).toEqual(['p-fresh', 'p-old', 'p1']);
    expect(await ids('?humanIdleDays=0')).toEqual(['p-fresh', 'p-old', 'p1']);
    expect(await ids('?humanIdleDays=7')).toEqual(['p-old', 'p1']);
    for (const bad of ['-1', '1.5', 'soon', '']) {
      const res = await get(`/board?humanIdleDays=${bad}`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('humanIdleDays');
    }
  });
});

// ---- item 6: effectiveStatus, ?preDesignStatus=, coordinator roster check ----

describe('effectiveStatus and ?preDesignStatus=', () => {
  type Row = Record<string, unknown>;
  const rows = async (q = '') => ((await (await get(`/board${q}`)).json()) as { projects: Row[] }).projects;

  beforeEach(async () => {
    const board = await readBoard();
    board.labels.push(
      { id: 'st-work', columnKey: 'status', name: 'Working on it', updatedAt: NOW },
      { id: 'st-pre', columnKey: 'status', name: 'Pre-Design', updatedAt: NOW },
      { id: 'pd-wait', columnKey: 'predesign', name: 'Waiting on SVT', updatedAt: NOW },
      { id: 'pd-done', columnKey: 'predesign', name: 'Done', updatedAt: NOW },
    );
    board.projects.push(
      { id: 'p-pre-wait', name: 'Pre Waiting', coordinator: '', statusId: 'st-pre', preDesignStatusId: 'pd-wait', updatedAt: NOW },
      { id: 'p-pre-done', name: 'Pre Done', coordinator: '', statusId: 'st-pre', preDesignStatusId: 'pd-done', updatedAt: NOW },
      { id: 'p-pre-none', name: 'Pre Unset', coordinator: '', statusId: 'st-pre', updatedAt: NOW },
      // Left Pre-Design but still carries its old sub-status.
      { id: 'p-active', name: 'Active Now', coordinator: '', statusId: 'st-work', preDesignStatusId: 'pd-done', updatedAt: NOW },
    );
    await store.setJSON('board', board);
  });

  it('effectiveStatus is the Pre-Design sub-status on a predesign row, the main status everywhere else', async () => {
    const byId = new Map((await rows()).map((r) => [r.id, r]));
    expect(byId.get('p-pre-wait')).toMatchObject({ section: 'predesign', status: 'Pre-Design', effectiveStatus: 'Waiting on SVT' });
    // A Pre-Design "Done" is NOT project completion: the section says so.
    expect(byId.get('p-pre-done')).toMatchObject({ section: 'predesign', effectiveStatus: 'Done' });
    expect(byId.get('p-pre-none')).toMatchObject({ section: 'predesign', preDesignStatus: null, effectiveStatus: 'Pre-Design' });
    expect(byId.get('p-active')).toMatchObject({ section: 'active', preDesignStatus: 'Done', effectiveStatus: 'Working on it' });
    expect(byId.get('p1')).toMatchObject({ status: null, effectiveStatus: null });
  });

  it('?preDesignStatus= filters by the sub-status name, case-insensitively, and combines with ?section=', async () => {
    const ids = async (q: string) => (await rows(q)).map((r) => r.id).sort();
    expect(await ids('?preDesignStatus=waiting%20on%20svt')).toEqual(['p-pre-wait']);
    expect(await ids('?preDesignStatus=Done')).toEqual(['p-active', 'p-pre-done']);
    expect(await ids('?preDesignStatus=Done&section=predesign')).toEqual(['p-pre-done']);
    expect(await ids('?preDesignStatus=Nope')).toEqual([]);
  });

  it('GET /projects/:id carries effectiveStatus too', async () => {
    const json = await (await get('/projects/p-pre-wait')).json();
    expect(json.project.effectiveStatus).toBe('Waiting on SVT');
  });
});

describe('coordinator is checked against the live roster', () => {
  beforeEach(async () => {
    const users = (await store.get('users')) as Record<string, unknown>[];
    users.push(
      { username: 'osalem', displayName: 'Omar Salem', role: 'member' },
      { username: 'gone', displayName: 'Former Person', role: 'member', deletedAt: NOW },
    );
    await store.setJSON('users', users);
  });

  it('PATCH stores the roster spelling whatever casing was sent, and null or "" unassigns', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const res = await patch('/projects/p1', { coordinator: '  omar RAJAB ' });
      expect(res.status).toBe(200);
      expect((await res.json()).project.coordinator).toBe('Omar Rajab');
      tick(2);
      expect((await (await patch('/projects/p1', { coordinator: null })).json()).project.coordinator).toBe('');
      tick(3);
      await patch('/projects/p1', { coordinator: 'Omar Salem' });
      tick(4);
      expect((await (await patch('/projects/p1', { coordinator: '' })).json()).project.coordinator).toBe('');
    });
  });

  it('PATCH 400s on an unknown or removed name, lists the closest live names, and writes nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const res = await patch('/projects/p1', { coordinator: 'Omar Rajib' });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('bad_request');
    expect(json.error).toBe(
      'unknown coordinator "Omar Rajib" — it must be a live team member\'s display name. Closest: Omar Rajab, Omar Salem. Roster: SOW Bot - Aboud, Omar Rajab, Omar Salem',
    );
    const removed = await patch('/projects/p1', { coordinator: 'Former Person' });
    expect(removed.status).toBe(400);
    expect((await removed.json()).error).not.toContain('Closest');
    expect((await patch('/projects/p1', { coordinator: 7 })).status).toBe(400);
    // dryRun reports the same refusal.
    expect((await patch('/projects/p1', { coordinator: 'Nobody Here', dryRun: true })).status).toBe(400);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('POST /projects applies the same rule', async () => {
    const bad = await post('/projects', { name: 'Unknown Coordinator Job', coordinator: 'Nobody Here' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain('unknown coordinator "Nobody Here"');
    expect((await readBoard()).projects.some((p) => p.name === 'Unknown Coordinator Job')).toBe(false);

    const ok = await post('/projects', { name: 'Known Coordinator Job', coordinator: 'omar salem' });
    expect(ok.status).toBe(201);
    expect((await ok.json()).project.coordinator).toBe('Omar Salem');
    const none = await post('/projects', { name: 'Nobody Assigned Job', coordinator: null });
    expect(none.status).toBe(201);
    expect((await none.json()).project.coordinator).toBe('');
  });

  it('checkRosterNames vets a list the way the API will', () => {
    const users = [
      { username: 'a', displayName: 'Omar Rajab' },
      { username: 'b', displayName: 'Omar Salem' },
      { username: 'c', displayName: 'Former Person', deletedAt: NOW },
    ];
    expect(checkRosterNames(users, ['omar rajab', 'Omar Rajib', 'Former Person', ' '])).toEqual({
      ok: [
        { input: 'omar rajab', resolved: 'Omar Rajab' },
        { input: ' ', resolved: '' },
      ],
      unknown: [
        { input: 'Omar Rajib', closest: ['Omar Rajab', 'Omar Salem'] },
        { input: 'Former Person', closest: [] },
      ],
    });
  });
});

// ---- item 7: X-Bot-Run-Id, ?runId=, revert-by-run ----------------------------

describe('X-Bot-Run-Id and POST /changes/runs/:runId/revert', () => {
  const RUN = 'run-2026-12-09.morning:1';
  const run = (id = RUN) => ({ 'X-Bot-Run-Id': id });
  const project = async (id: string) => (await readBoard()).projects.find((p) => p.id === id)!;
  const entriesOf = async (runId: string) => (await readBoard()).activity.filter((a) => a.runId === runId);

  beforeEach(async () => {
    const board = await readBoard();
    board.labels.push(
      { id: 'phase-design', columnKey: 'phase', name: 'Design', sortOrder: 10 },
      { id: 'phase-schedule', columnKey: 'phase', name: 'Schedule', sortOrder: 20 },
      { id: 'st-work', columnKey: 'status', name: 'Working on it', updatedAt: NOW },
      { id: 'st-done', columnKey: 'status', name: 'Done', isDone: true, updatedAt: NOW },
    );
    board.projects.push({ id: 'p2', name: 'Second Project', coordinator: '', statusId: null, updatedAt: NOW });
    await store.setJSON('board', board);
  });

  it('a malformed X-Bot-Run-Id is a 400 on any route, and nothing is written', async () => {
    for (const bad of ['has space', 'x'.repeat(81), 'slash/y', '']) {
      const res = await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run(bad));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('X-Bot-Run-Id must be 1 to 80 characters');
    }
    expect((await readBoard()).activity).toEqual([]);
    expect((await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run('x'.repeat(80)))).status).toBe(200);
  });

  it('every bot writer stamps runId on its activity entry; without the header there is none', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const created = await (await post('/projects', { name: 'Run Stamped Job' }, BOT_TOKEN, run())).json();
      const id = created.project.id as string;
      tick(2);
      const patched = await (await patch(`/projects/${id}`, { coordinator: 'Omar Rajab' }, BOT_TOKEN, run())).json();
      tick(3);
      const note = await (await post(`/projects/${id}/updates`, { text: 'run note' }, BOT_TOKEN, run())).json();
      tick(4);
      await patch(`/projects/${id}/updates/${note.update.id}`, { text: 'run note, edited' }, BOT_TOKEN, run());
      tick(5);
      await post(`/changes/${patched.batchId}/revert`, {}, BOT_TOKEN, run());
      tick(6);
      await del(`/projects/${id}`, BOT_TOKEN, run());
      tick(7);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' });

      const actions = (await entriesOf(RUN)).map((a) => a.action).sort();
      expect(actions).toEqual(['archive', 'create', 'update', 'update', 'update-edit', 'update-post']);
      const unstamped = (await readBoard()).activity.filter((a) => a.projectId === 'p1');
      expect(unstamped).toHaveLength(1);
      expect('runId' in unstamped[0]).toBe(false);
    });
  });

  it('GET /changes?runId= returns exactly that run, and combines with the other filters', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      tick(2);
      await patch('/projects/p2', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      tick(3);
      await patch('/projects/p2', { phase: 'Design' }, BOT_TOKEN, run('other-run'));
      const all = await (await get(`/changes?runId=${encodeURIComponent(RUN)}`)).json();
      expect(all.changes.map((c: { projectId: string }) => c.projectId).sort()).toEqual(['p1', 'p2']);
      expect(all.changes.every((c: { runId: string }) => c.runId === RUN)).toBe(true);
      const one = await (await get(`/changes?runId=${encodeURIComponent(RUN)}&projectId=p2`)).json();
      expect(one.changes).toHaveLength(1);
      expect((await (await get('/changes?runId=nope')).json()).changes).toEqual([]);
    });
  });

  it('reverts a whole run newest-first: chained patches unwind, the created row is archived, one board write', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      tick(2);
      await patch('/projects/p1', { phase: 'Design' }, BOT_TOKEN, run());
      tick(3);
      await patch('/projects/p1', { phase: 'Schedule', coordinator: null }, BOT_TOKEN, run());
      tick(4);
      const created = await (await post('/projects', { name: 'Run Made Job' }, BOT_TOKEN, run())).json();
      const newId = created.project.id as string;
      tick(5);
      await patch(`/projects/${newId}`, { phase: 'Design' }, BOT_TOKEN, run());
      sendWebhookMock.mockReset();
      const setSpy = vi.spyOn(store, 'setJSON');

      tick(10);
      const res = await post(`/changes/runs/${RUN}/revert`, {});
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(setSpy.mock.calls.filter(([key]) => key === 'board')).toHaveLength(1);
      setSpy.mockRestore();

      expect(json.runId).toBe(RUN);
      expect([...json.reverted].sort()).toEqual([newId, 'p1'].sort());
      expect(json.conflicts).toEqual([]);
      expect(json.skipped).toEqual([]);
      expect(json.blocked).toEqual([]);
      expect(json.entries).toEqual({ considered: 5, ignoredOtherActors: 0 });
      expect(json.webhooks).toEqual({ sent: 1, suppressed: 0 });

      const p1 = await project('p1');
      expect(p1.coordinator).toBe('');
      expect(p1.phaseId ?? null).toBeNull();
      const made = await project(newId);
      expect(made.archivedAt).toBeTruthy();
      expect(made.phaseId ?? null).toBeNull();

      // One NET entry per row for the fields, one lifecycle entry for the archive.
      const written = (await readBoard()).activity.filter((a) => a.batchId === json.batchId);
      expect(written.filter((a) => a.projectId === 'p1')).toMatchObject([
        { action: 'update', actor: 'SOW Bot - Aboud', source: 'api', changes: { phaseId: { old: 'Schedule', new: '—' } } },
      ]);
      expect(written.filter((a) => a.projectId === newId).map((a) => a.action).sort()).toEqual(['archive', 'update']);
      expect(written.every((a) => !('runId' in a))).toBe(true);
      expect(sendWebhookMock).toHaveBeenCalledTimes(1);
      expect(sendWebhookMock.mock.calls[0][1]).toBe('project.archived');
    });
  });

  it('only the calling token\'s own entries are reverted; another actor\'s entries under the run are counted and left', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      tick(2);
      await patch('/projects/p2', { phase: 'Design' }, HUMAN_TOKEN, run());
      tick(3);
      const json = await (await post(`/changes/runs/${RUN}/revert`, {})).json();
      expect(json.reverted).toEqual(['p1']);
      expect(json.entries).toEqual({ considered: 1, ignoredOtherActors: 1 });
      expect((await project('p2')).phaseId).toBe('phase-design');

      // The other token has nothing of its own left to confuse: its view is its one entry.
      tick(4);
      const theirs = await (await post(`/changes/runs/${RUN}/revert`, {}, HUMAN_TOKEN)).json();
      expect(theirs.reverted).toEqual(['p2']);
      expect(theirs.entries).toEqual({ considered: 1, ignoredOtherActors: 1 });
    });
  });

  it('respects the row lock per row: a row since moved to Done or archived is blocked, the rest revert', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      tick(2);
      await patch('/projects/p1', { phase: 'Design' }, BOT_TOKEN, run());
      tick(3);
      await patch('/projects/p2', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      const board = await readBoard();
      Object.assign(board.projects.find((p) => p.id === 'p1')!, { statusId: 'st-done' });
      await store.setJSON('board', board);

      tick(4);
      const json = await (await post(`/changes/runs/${RUN}/revert`, {})).json();
      expect(json.reverted).toEqual(['p2']);
      // Two locked entries on one row are reported once.
      expect(json.blocked).toEqual([{ projectId: 'p1', action: 'update', reason: 'row_locked', detail: expect.any(String) }]);
      expect((await project('p1')).coordinator).toBe('Omar Rajab');
      expect((await project('p2')).coordinator).toBe('');
    });
  });

  it('undoing the run\'s own DELETE restores the row first, which re-opens it for the run\'s older field changes', async () => {
    await onTicks(async (tick) => {
      await seedBotProject('p-bot');
      tick(1);
      await patch('/projects/p-bot', { phase: 'Design' }, BOT_TOKEN, run());
      tick(2);
      expect((await del('/projects/p-bot', BOT_TOKEN, run())).status).toBe(200);
      tick(3);
      const json = await (await post(`/changes/runs/${RUN}/revert`, {})).json();
      expect(json.reverted).toEqual(['p-bot']);
      expect(json.blocked).toEqual([]);
      const row = await project('p-bot');
      expect(row.archivedAt).toBeUndefined();
      expect(row.phaseId ?? null).toBeNull();
      expect(json.webhooks).toEqual({ sent: 0, suppressed: 0 });
    });
  });

  it('a field somebody changed since is a conflict, never clobbered', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab', phase: 'Design' }, BOT_TOKEN, run());
      const board = await readBoard();
      Object.assign(board.projects.find((p) => p.id === 'p1')!, { phaseId: 'phase-schedule' });
      await store.setJSON('board', board);
      tick(2);
      const json = await (await post(`/changes/runs/${RUN}/revert`, {})).json();
      expect(json.reverted).toEqual(['p1']);
      expect(json.conflicts).toEqual([{ projectId: 'p1', fields: ['phaseId'] }]);
      const p1 = await project('p1');
      expect(p1.coordinator).toBe('');
      expect(p1.phaseId).toBe('phase-schedule');
    });
  });

  it('dryRun reports the same result and writes nothing', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      const snapshot = JSON.stringify(await readBoard());
      sendWebhookMock.mockReset();
      tick(2);
      const res = await post(`/changes/runs/${RUN}/revert`, { dryRun: true });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toMatchObject({ dryRun: true, runId: RUN, reverted: ['p1'], conflicts: [], skipped: [], blocked: [] });
      expect('batchId' in json).toBe(false);
      expect(JSON.stringify(await readBoard())).toBe(snapshot);
      expect(sendWebhookMock).not.toHaveBeenCalled();
      expect((await post(`/changes/runs/${RUN}/revert`, { dryRun: 'yes' })).status).toBe(400);
    });
  });

  it('a run over the cap is a 422 run_too_large, dry run included, and nothing is reverted', async () => {
    const board = await readBoard();
    for (let i = 0; i < 201; i++) {
      board.activity.push({
        id: `big-${i}`, projectId: 'p1', actor: 'SOW Bot - Aboud', action: 'update',
        changes: { coordinator: { old: '—', new: 'Omar Rajab' } }, batchId: `b-${i}`, source: 'api', runId: 'big-run', at: NOW,
      });
    }
    await store.setJSON('board', board);
    const snapshot = JSON.stringify(await readBoard());
    for (const body of [{}, { dryRun: true }]) {
      const res = await post('/changes/runs/big-run/revert', body);
      expect(res.status).toBe(422);
      const json = await res.json();
      expect(json.code).toBe('run_too_large');
      expect(json.error).toContain('201');
    }
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('refusals: unknown run 404, malformed run id 400, and the run\'s own id as X-Bot-Run-Id 400', async () => {
    await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
    const none = await post('/changes/runs/never-ran/revert', {});
    expect(none.status).toBe(404);
    expect((await none.json()).code).toBe('not_found');
    expect((await post('/changes/runs/bad%20id/revert', {})).status).toBe(400);
    const same = await post(`/changes/runs/${RUN}/revert`, {}, BOT_TOKEN, run());
    expect(same.status).toBe(400);
    expect((await same.json()).error).toContain('must not be the run being reverted');
    expect((await project('p1')).coordinator).toBe('Omar Rajab');
  });

  it('a second revert of the same run changes nothing more', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { coordinator: 'Omar Rajab' }, BOT_TOKEN, run());
      tick(2);
      expect((await (await post(`/changes/runs/${RUN}/revert`, {})).json()).reverted).toEqual(['p1']);
      tick(3);
      const again = await (await post(`/changes/runs/${RUN}/revert`, {})).json();
      expect(again.reverted).toEqual([]);
      expect(again.conflicts).toEqual([{ projectId: 'p1', fields: ['coordinator'] }]);
      expect(again.note).toContain('nothing reverted');
    });
  });
});

// ---- item 8: sfAddress + addressMismatch -------------------------------------

describe('sfAddress and addressMismatch', () => {
  const composeAddress = (projectId: string, siteAddress: string) =>
    store.data.set('records', [{ id: 'r1', projectId, status: 'posted', postedAt: NOW, updatedAt: NOW, sf: { siteAddress } }]);
  const rowOf = async (id: string) =>
    ((await (await get('/board')).json()) as { projects: Record<string, unknown>[] }).projects.find((r) => r.id === id);

  it('addressMismatch ignores case, punctuation, spacing and suffix/direction spellings', () => {
    const same: [string, string][] = [
      ['123 Main Street, Tampa, FL 33601', '123 main st., Tampa FL'],
      ['45 North Oak Avenue', '45 N. Oak Ave'],
      ['9 Elm Drive', '9  ELM   DR'],
      ['77 Sunset Boulevard, Austin, TX', '77 Sunset Blvd, Austin, Texas'],
      ['12 Mill Road', '12 Mill Rd'],
      ['3 Cedar Lane', '3 Cedar Ln'],
      ['8 Kings Court', '8 Kings Ct'],
      ['500 Lake Parkway, Apartment 4', '500 Lake Pkwy'],
      ['21 Pine St Unit 5', '21 Pine Street #5'],
      // Written without commas: matches the street line it starts with.
      ['123 Main St Tampa FL 33601', '123 Main Street, Tampa, FL 33601'],
    ];
    for (const [a, b] of same) {
      expect(addressMismatch(a, b), `${a} vs ${b}`).toBe(false);
      expect(addressMismatch(b, a), `${b} vs ${a}`).toBe(false);
    }
    const different: [string, string][] = [
      ['123 Main St, Tampa, FL', '125 Main St, Tampa, FL'],
      ['123 Main St, Tampa, FL', '123 Maple St, Tampa, FL'],
      ['123 Main St, Tampa, FL', '123 Main Ave, Tampa, FL'],
      ['21 Pine St Unit 5', '21 Pine St Unit 6'],
      // Same street line, different ZIP.
      ['123 Main St, Tampa, FL 33601', '123 Main St, Tampa, FL 33719'],
    ];
    for (const [a, b] of different) expect(addressMismatch(a, b), `${a} vs ${b}`).toBe(true);
    // Never a mismatch unless BOTH exist.
    expect(addressMismatch('123 Main St', null)).toBe(false);
    expect(addressMismatch('', '123 Main St')).toBe(false);
    expect(addressMismatch(undefined, undefined)).toBe(false);
    expect(streetLineKey(' 45 North Oak Avenue., Suite 2 ')).toBe('45 n oak ave');
  });

  it('PATCH sets sfAddress (logged), the row returns address, sfAddress and addressMismatch', async () => {
    composeAddress('p1', '123 Main Street, Tampa, FL 33601');
    expect(await rowOf('p1')).toMatchObject({ address: '123 Main Street, Tampa, FL 33601', sfAddress: null, addressMismatch: false });

    await onTicks(async (tick) => {
      tick(1);
      const res = await patch('/projects/p1', { sfAddress: '  123 main st,\n Tampa FL ' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.project).toMatchObject({ sfAddress: '123 main st, Tampa FL', addressMismatch: false });
      const entry = (await readBoard()).activity.find((a) => a.batchId === json.batchId)!;
      expect(entry.changes).toEqual({ sfAddress: { old: '—', new: '123 main st, Tampa FL' } });

      tick(2);
      const moved = await (await patch('/projects/p1', { sfAddress: '99 Other Rd, Tampa, FL' })).json();
      expect(moved.project.addressMismatch).toBe(true);
      expect(await rowOf('p1')).toMatchObject({ sfAddress: '99 Other Rd, Tampa, FL', addressMismatch: true });
      const one = await (await get('/projects/p1')).json();
      expect(one.project).toMatchObject({ address: '123 Main Street, Tampa, FL 33601', sfAddress: '99 Other Rd, Tampa, FL', addressMismatch: true });

      // Re-asserting the same value is a noop; the revert puts the old one back.
      tick(3);
      expect((await (await patch('/projects/p1', { sfAddress: '99 Other Rd, Tampa, FL' })).json()).noop).toBe(true);
      tick(4);
      const reverted = await (await post(`/changes/${moved.batchId}/revert`, {})).json();
      expect(reverted.reverted).toEqual(['p1']);
      expect((await rowOf('p1'))!.sfAddress).toBe('123 main st, Tampa FL');

      // null clears it (the key is dropped), and clearing an empty one is a noop.
      tick(5);
      expect((await (await patch('/projects/p1', { sfAddress: null })).json()).project.sfAddress).toBeNull();
      const stored = JSON.parse(JSON.stringify((await readBoard()).projects.find((p) => p.id === 'p1')));
      expect('sfAddress' in stored).toBe(false);
      tick(6);
      expect((await (await patch('/projects/p1', { sfAddress: '' })).json()).noop).toBe(true);
    });
    // The Compose record's own address was never written.
    expect(await store.get('records')).toEqual([
      { id: 'r1', projectId: 'p1', status: 'posted', postedAt: NOW, updatedAt: NOW, sf: { siteAddress: '123 Main Street, Tampa, FL 33601' } },
    ]);
  });

  it('validation and row lock: a non-string or over-long value is a 400, a closed row is 409 row_locked', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const notString = await patch('/projects/p1', { sfAddress: 12 });
    expect(notString.status).toBe(400);
    expect((await notString.json()).error).toBe('sfAddress must be a string, or null to clear it');
    const long = await patch('/projects/p1', { sfAddress: 'x'.repeat(301) });
    expect(long.status).toBe(400);
    expect((await long.json()).error).toBe('sfAddress is 301 characters — the cap is 300');
    expect((await post('/projects', { name: 'Bad Address Job', sfAddress: ['a'] })).status).toBe(400);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);

    const board = await readBoard();
    Object.assign(board.projects.find((p) => p.id === 'p1')!, { archivedAt: NOW });
    await store.setJSON('board', board);
    const locked = await patch('/projects/p1', { sfAddress: '1 Any St' });
    expect(locked.status).toBe(409);
    expect((await locked.json()).code).toBe('row_locked');
  });

  it('POST /projects stores sfAddress, dryRun shows it, and a 409 duplicate entry carries it', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const dry = await (await post('/projects', { name: 'Address Carrying Job', sfAddress: '5 Palm Ct, Miami, FL', dryRun: true })).json();
      expect(dry.project.sfAddress).toBe('5 Palm Ct, Miami, FL');
      tick(2);
      const res = await post('/projects', { name: 'Address Carrying Job', sfAddress: '5 Palm Ct, Miami, FL' });
      expect(res.status).toBe(201);
      const made = await res.json();
      expect(made.project).toMatchObject({ sfAddress: '5 Palm Ct, Miami, FL', address: null, addressMismatch: false });
      tick(3);
      const dup = await post('/projects', { name: 'Address Carrying Job' });
      expect(dup.status).toBe(409);
      expect((await dup.json()).duplicates[0]).toMatchObject({ id: made.project.id, sfAddress: '5 Palm Ct, Miami, FL', address: null });
      tick(4);
      const none = await post('/projects', { name: 'No Address Job', sfAddress: null });
      expect(none.status).toBe(201);
      expect((await none.json()).project.sfAddress).toBeNull();
    });
  });
});

// ---- item 9: waitingOn / waitingSince on rows ---------------------------------

describe('waitingOn / waitingSince', () => {
  const SINCE = '2026-02-01T10:00:00.000Z';
  const rowOf = async (id: string) =>
    ((await (await get('/board')).json()) as { projects: Record<string, unknown>[] }).projects.find((r) => r.id === id);

  beforeEach(async () => {
    const board = await readBoard();
    board.labels.push(
      { id: 'st-work', columnKey: 'status', name: 'Working on it', updatedAt: NOW },
      { id: 'st-pp', columnKey: 'status', name: 'Pending Permit', updatedAt: NOW },
      { id: 'st-pu', columnKey: 'status', name: 'Pending Update', updatedAt: NOW },
      { id: 'st-cd', columnKey: 'status', name: 'Check with design team', updatedAt: NOW },
      { id: 'st-off', columnKey: 'status', name: 'Pending Review', requiresNote: false, updatedAt: NOW },
      { id: 'st-on', columnKey: 'status', name: 'Overtime', requiresNote: true, updatedAt: NOW },
    );
    Object.assign(board.projects.find((p) => p.id === 'p1')!, { statusId: 'st-pp', waitingOn: 'the city', waitingSince: SINCE });
    await store.setJSON('board', board);
  });

  it('labelRequiresReason mirrors the app: Pending*, "Check with design team", the stored tick wins, never Done', () => {
    const l = (name: string, over: Record<string, unknown> = {}) => ({ id: 'x', columnKey: 'status', name, ...over });
    expect(['Pending Permit', ' pending hoa', 'Check with Design Team'].map((n) => labelRequiresReason(l(n)))).toEqual([true, true, true]);
    expect(['Working on it', 'Hold', 'Design pending'].map((n) => labelRequiresReason(l(n)))).toEqual([false, false, false]);
    expect(labelRequiresReason(l('Pending Permit', { requiresNote: false }))).toBe(false);
    expect(labelRequiresReason(l('Overtime', { requiresNote: true }))).toBe(true);
    expect(labelRequiresReason(l('Pending Permit', { isDone: true }))).toBe(false);
    expect(labelRequiresReason(l('Pending Permit', { columnKey: 'predesign' }))).toBe(false);
    expect(labelRequiresReason(undefined)).toBe(false);
  });

  it('rows and the project payload expose both fields, null when unset', async () => {
    expect(await rowOf('p1')).toMatchObject({ waitingOn: 'the city', waitingSince: SINCE });
    expect((await (await get('/projects/p1')).json()).project).toMatchObject({ waitingOn: 'the city', waitingSince: SINCE });
    await seedBotProject('p-plain');
    expect(await rowOf('p-plain')).toMatchObject({ waitingOn: null, waitingSince: null });
  });

  it('a status PATCH to one that needs no reason clears both, logged with the status change and revertable', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const res = await patch('/projects/p1', { status: 'Working on it' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.project).toMatchObject({ status: 'Working on it', waitingOn: null, waitingSince: null });
      const entry = (await readBoard()).activity.find((a) => a.batchId === json.batchId)!;
      expect(entry.changes).toEqual({
        statusId: { old: 'Pending Permit', new: 'Working on it' },
        waitingOn: { old: 'the city', new: '—' },
      });
      const stored = JSON.parse(JSON.stringify((await readBoard()).projects.find((p) => p.id === 'p1')));
      expect('waitingOn' in stored || 'waitingSince' in stored).toBe(false);

      tick(2);
      const reverted = await (await post(`/changes/${json.batchId}/revert`, {})).json();
      expect(reverted.reverted).toEqual(['p1']);
      expect(await rowOf('p1')).toMatchObject({ status: 'Pending Permit', waitingOn: 'the city' });
    });
  });

  it('an explicitly un-ticked "Pending…" status clears too; a dry run shows the clear without writing', async () => {
    const dry = await (await patch('/projects/p1', { status: 'Pending Review', dryRun: true })).json();
    expect(dry.project).toMatchObject({ waitingOn: null, waitingSince: null });
    expect(dry.wouldChange.waitingOn).toEqual({ old: 'the city', new: '—' });
    expect(await rowOf('p1')).toMatchObject({ waitingOn: 'the city', waitingSince: SINCE });
  });

  it('moving between statuses that DO need a reason keeps the wait, as does a PATCH that is not a status change', async () => {
    await onTicks(async (tick) => {
      let n = 0;
      for (const status of ['Pending Update', 'Check with design team', 'Overtime']) {
        tick(++n);
        const json = await (await patch('/projects/p1', { status })).json();
        expect(json.project, status).toMatchObject({ status, waitingOn: 'the city', waitingSince: SINCE });
      }
      tick(++n);
      const other = await (await patch('/projects/p1', { coordinator: 'Omar Rajab' })).json();
      expect(other.project).toMatchObject({ waitingOn: 'the city', waitingSince: SINCE });
    });
  });

  it('the bot cannot set either field — they are written by the app\'s reason prompt only', async () => {
    // On their own they are not writable fields at all: nothing to change → 400.
    const only = await patch('/projects/p1', { waitingOn: 'someone else', waitingSince: NOW });
    expect(only.status).toBe(400);
    // Alongside a real field they are ignored.
    const res = await patch('/projects/p1', { coordinator: 'Omar Rajab', waitingOn: 'someone else', waitingSince: NOW });
    expect(res.status).toBe(200);
    expect(await rowOf('p1')).toMatchObject({ waitingOn: 'the city', waitingSince: SINCE });
  });
});

describe('structured ahj (2026-12-09)', () => {
  const HARRIS = { name: 'Harris County', type: 'COUNTY', floodZone: 'pending', source: 'Census' };
  const HOUSTON = { name: 'City of Houston', type: 'CITY', sourceUrl: 'https://example.test/ahj', checkedAt: '2026-12-09' };
  const stored = async () => (await readBoard()).projects.find((x) => x.id === 'p1')!;

  it('PATCH stores it, logs one summary change, and GET /board + GET /projects/:id return it', async () => {
    const res = await patch('/projects/p1', { ahj: HARRIS });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.project.ahj).toEqual(HARRIS);
    expect((await stored()).ahj).toEqual(HARRIS);
    const act = (await readBoard()).activity.at(-1) as { changes: Record<string, unknown> };
    expect(act.changes).toEqual({ ahj: { old: '—', new: 'Harris County (COUNTY) · flood pending' } });

    const row = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(row.ahj).toEqual(HARRIS);
    const one = await (await get('/projects/p1')).json();
    expect(one.project.ahj).toEqual(HARRIS);
  });

  it('reads as null on both routes when never set', async () => {
    const row = (await (await get('/board')).json()).projects.find((r: { id: string }) => r.id === 'p1');
    expect(row.ahj).toBeNull();
    expect((await (await get('/projects/p1')).json()).project.ahj).toBeNull();
  });

  it('dryRun reports wouldChange with the summary and writes nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const json = await (await patch('/projects/p1', { ahj: HARRIS, dryRun: true })).json();
    expect(json.dryRun).toBe(true);
    expect(json.wouldChange).toEqual({ ahj: { old: '—', new: 'Harris County (COUNTY) · flood pending' } });
    expect(json.project.ahj).toEqual(HARRIS);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('re-asserting identical data (different key order) is a no-op, and dryRun wouldChange is {}', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { ahj: HARRIS });
      const activityCount = (await readBoard()).activity.length;
      tick(2);
      const same = { source: 'Census', floodZone: ' pending ', type: 'COUNTY', name: 'Harris County' };
      const dry = await (await patch('/projects/p1', { ahj: same, dryRun: true })).json();
      expect(dry.wouldChange).toEqual({});
      const real = await (await patch('/projects/p1', { ahj: same })).json();
      expect(real.noop).toBe(true);
      expect((await readBoard()).activity.length).toBe(activityCount);
    });
  });

  it('a new object REPLACES the old one (no merge), and null clears it', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { ahj: HARRIS });
      tick(2);
      const res = await (await patch('/projects/p1', { ahj: HOUSTON })).json();
      expect(res.project.ahj).toEqual(HOUSTON);
      expect((await stored()).ahj).toEqual(HOUSTON); // floodZone/source gone
      tick(3);
      const cleared = await (await patch('/projects/p1', { ahj: null })).json();
      expect(cleared.project.ahj).toBeNull();
      // Dropped (undefined → absent once JSON-serialized), like sourceUrl.
      expect((await stored()).ahj).toBeUndefined();
      const act = (await readBoard()).activity.find((a) => a.batchId === cleared.batchId) as { changes: Record<string, unknown> };
      expect(act.changes).toEqual({ ahj: { old: 'City of Houston (CITY)', new: '—' } });
      tick(4);
      // Clearing an already-empty field is a no-op, not a 400.
      expect((await (await patch('/projects/p1', { ahj: null })).json()).noop).toBe(true);
    });
  });

  it('400s with a clear message and writes nothing on invalid ahj (also under dryRun)', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const unknownKey = await patch('/projects/p1', { ahj: { ...HARRIS, zone: 'AE' } });
    expect(unknownKey.status).toBe(400);
    expect((await unknownKey.json()).error).toMatch(/unknown ahj key "zone"/);
    expect((await patch('/projects/p1', { ahj: { name: 'A', type: 'STATE' } })).status).toBe(400);
    expect((await patch('/projects/p1', { ahj: { name: 'A', type: 'CITY', sourceUrl: 'javascript:x' }, dryRun: true })).status).toBe(400);
    expect((await patch('/projects/p1', { ahj: 'Harris County' })).status).toBe(400);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);
  });

  it('is not column-gated (like sfNotes) — a member token may set it', async () => {
    const board = await readBoard();
    (board as Record<string, unknown>).columnPerms = [
      { id: 'designedDate', columnKey: 'designedDate', editors: ['aboudyousef'], updatedAt: NOW, updatedBy: 'aboudyousef' },
    ];
    await store.setJSON('board', board);
    expect((await patch('/projects/p1', { ahj: HARRIS }, HUMAN_TOKEN)).status).toBe(200);
  });

  it('revert skips ahj (summary-only log), leaving the object intact', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const { batchId } = await (await patch('/projects/p1', { ahj: HARRIS })).json();
      tick(2);
      const json = await (await post(`/changes/${batchId}/revert`, {})).json();
      expect(json.skipped).toEqual([{ projectId: 'p1', fields: ['ahj'] }]);
      expect((await stored()).ahj).toEqual(HARRIS);
    });
  });

  it('POST /projects stores it and returns it; dryRun returns it on the row and writes nothing', async () => {
    const snapshot = JSON.stringify(await readBoard());
    const dry = await (await post('/projects', { name: 'Ahj Dry', ahj: HARRIS, dryRun: true })).json();
    expect(dry.dryRun).toBe(true);
    expect(dry.project.ahj).toEqual(HARRIS);
    expect(JSON.stringify(await readBoard())).toBe(snapshot);

    const res = await post('/projects', { name: 'Ahj Create', ahj: HOUSTON });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.project.ahj).toEqual(HOUSTON);
    expect((await readBoard()).projects.find((x) => x.name === 'Ahj Create')!.ahj).toEqual(HOUSTON);
    expect((await (await get(`/projects/${json.project.id}`)).json()).project.ahj).toEqual(HOUSTON);
  });

  it('POST without ahj stores no key; POST with a bad ahj is a 400', async () => {
    const json = await (await post('/projects', { name: 'No Ahj' })).json();
    expect(json.project.ahj).toBeNull();
    expect('ahj' in (await readBoard()).projects.find((x) => x.name === 'No Ahj')!).toBe(false);
    const res = await post('/projects', { name: 'Bad Ahj', ahj: { name: 'A', type: 'CITY', checkedAt: 'yesterday' } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/ahj.checkedAt/);
  });
});
