// Notification rules, storage and routes (11a). Fake in-memory store only.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardBlob } from './boardMerge';
import { sessionCookie, useTestSessionEnv } from './testSession';
import {
  applyEvents,
  deriveEvents,
  emitNotifications,
  type InboxItem,
  type NotifyEvent,
  type NotifyStore,
  quietUntil,
  resolvePrefs,
} from './notify';

class FakeStore {
  data = new Map<string, unknown>();
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `e-${key}-${JSON.stringify(this.data.get(key))}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.data.set(key, value);
    return { modified: true };
  }
}
const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));
vi.mock('./webhook', () => ({ sendWebhook: () => Promise.resolve() }));

const NOW = new Date('2026-12-09T12:00:00.000Z');
const at = (min = 0) => new Date(NOW.getTime() + min * 60_000);
const iso = (min = 0) => at(min).toISOString();

const USERS = [
  { username: 'aboud', displayName: 'Aboud', role: 'admin' },
  { username: 'omar', displayName: 'Omar', role: 'member' },
  { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'member' },
];

const row = (over: Record<string, unknown> = {}) => ({ id: 'p1', name: 'Smith', coordinator: 'Aboud', statusId: 's1', updatedAt: iso(-100), ...over });
const board = (over: Partial<Record<keyof BoardBlob, unknown[]>> = {}): BoardBlob =>
  ({
    projects: [row()],
    labels: [
      { id: 's1', name: 'Working', updatedAt: iso(-100) },
      { id: 's2', name: 'Ready for SOW', updatedAt: iso(-100) },
    ],
    activity: [],
    updates: [],
    ...over,
  }) as unknown as BoardBlob;

const act = (over: Record<string, unknown> = {}) => ({ id: 'a1', projectId: 'p1', actor: 'Omar', action: 'update', changes: {}, at: iso(), ...over });
const note = (over: Record<string, unknown> = {}) => ({ id: 'u1', projectId: 'p1', by: 'Omar', text: 'waiting on the city', at: iso(), kind: 'note', updatedAt: iso(), ...over });
const moved = (over: Record<string, unknown> = {}) => board({ projects: [row({ statusId: 's2' })], activity: [act(over)] });
const derive = (before: BoardBlob, after: BoardBlob) => deriveEvents(before, after, USERS, NOW);

const ev = (over: Partial<NotifyEvent> = {}): NotifyEvent => ({
  kind: 'status', recipient: 'aboud', projectId: 'p1', projectName: 'Smith', actor: 'Omar', bot: false,
  old: 'Working', new: 'Ready', source: 'a1:statusId', at: iso(), ...over,
});
const defaults = resolvePrefs();

describe('who hears what', () => {
  it('a status change on my card: "Actor moved Card: Old → New", instant', () => {
    const events = derive(board(), moved());
    expect(events).toMatchObject([{ kind: 'status', recipient: 'aboud', old: 'Working', new: 'Ready for SOW' }]);
    const [item] = applyEvents([], events, defaults, NOW);
    expect(item).toMatchObject({ text: 'Omar moved Smith: Working → Ready for SOW', popup: 'instant', target: 'activity' });
  });

  it('a pre-design status change counts too', () => {
    const after = board({ projects: [row({ preDesignStatusId: 's2' })], activity: [act()] });
    expect(derive(board(), after)).toMatchObject([{ kind: 'status', old: '—', new: 'Ready for SOW' }]);
  });

  it('never tells you about your own action', () => {
    expect(derive(board(), moved({ actor: 'Aboud' }))).toEqual([]);
  });

  it('assignment in any role, with the previous holder; the new person gets one line, not two', () => {
    const before = board({ projects: [row({ coordinator: 'Omar' })] });
    const after = board({ projects: [row({ coordinator: 'Aboud', statusId: 's2' })], activity: [act({ actor: 'SOW Bot - Aboud', source: 'api' })] });
    const events = derive(before, after).filter((e) => e.recipient === 'aboud');
    expect(events).toMatchObject([{ kind: 'assigned', role: 'coordinator', old: 'Omar', bot: true }]);
    expect(applyEvents([], events, defaults, NOW)[0].text).toBe('SOW Bot - Aboud assigned you to Smith (coordinator, was Omar)');
    for (const field of ['reviewer', 'svtPartner']) {
      const a = board({ projects: [row({ coordinator: '', [field]: 'Aboud' })], activity: [act()] });
      expect(derive(board({ projects: [row({ coordinator: '' })] }), a)).toMatchObject([{ kind: 'assigned' }]);
    }
  });

  it('a new card and a Person column both count as assignment', () => {
    const created = board({ projects: [row()], activity: [act({ action: 'create' })] });
    expect(derive(board({ projects: [] }), created)).toMatchObject([{ kind: 'assigned', recipient: 'aboud' }]);
    const fields = [{ id: 'f_1', label: 'Checker', type: 'people', updatedAt: iso() }];
    const after = board({ projects: [row({ coordinator: '', fields: { f_1: 'Aboud' } })], fields, activity: [act()] });
    expect(derive(board({ projects: [row({ coordinator: '' })] }), after)).toMatchObject([{ kind: 'assigned', role: 'Checker' }]);
  });

  it('a comment on my card is INSTANT by default; a comment that is also a mention is one item, the mention', () => {
    const plain = derive(board(), board({ updates: [note()] }));
    expect(plain).toMatchObject([{ kind: 'comment', recipient: 'aboud' }]);
    expect(applyEvents([], plain, defaults, NOW)[0]).toMatchObject({ popup: 'instant', target: 'thread' });
    const mention = derive(board(), board({ updates: [note({ mentions: [{ username: 'aboud' }] })] }));
    expect(mention).toMatchObject([{ kind: 'mention' }]);
    expect(applyEvents([], mention, defaults, NOW)).toHaveLength(1);
    expect(applyEvents([], mention, defaults, NOW)[0].popup).toBe('instant');
  });

  it('comments on a card where I am a Person-column, reviewer or SVT partner pop too', () => {
    const fields = [{ id: 'f_1', label: 'Checker', type: 'people', updatedAt: iso() }];
    for (const over of [{ coordinator: '', reviewer: 'Aboud' }, { coordinator: '', svtPartner: 'Aboud' }, { coordinator: '', fields: { f_1: 'Aboud' } }]) {
      const events = derive(board({ projects: [row(over)], fields }), board({ projects: [row(over)], fields, updates: [note()] }));
      expect(applyEvents([], events, defaults, NOW)[0]).toMatchObject({ type: 'comment', popup: 'instant' });
    }
  });

  it('a second comment on the same card (folded into one line) still pops', () => {
    const comment = (source: string) => ev({ kind: 'comment', old: undefined, new: undefined, source });
    const first = applyEvents([], [comment('u1:comment')], defaults, NOW);
    const next = applyEvents(first, [comment('u2:comment')], defaults, at(2));
    expect(next).toHaveLength(1);
    expect(next[0].count).toBe(2);
    expect(next[0].popKey).not.toBe(first[0].popKey);
  });

  it('only a NEWLY added mention notifies on edit', () => {
    const had = board({ updates: [note({ mentions: [{ username: 'aboud' }] })] });
    expect(derive(had, board({ updates: [note({ mentions: [{ username: 'aboud' }], text: 'edited' })] }))).toEqual([]);
  });

  it('the reason note folds into its status line instead of arriving twice', () => {
    const after = moved();
    after.updates = [note({ kind: 'status' })] as never;
    expect(derive(board(), after)).toMatchObject([{ kind: 'status', note: 'waiting on the city' }]);
  });

  it('everything else is off by default: stars never; renames and dates only if opted in', () => {
    expect(derive(board(), board({ projects: [row({ rating: 5 })], activity: [act()] }))).toEqual([]);
    const after = board({ projects: [row({ name: 'Smith 2', designedDate: '2026-12-01' })], activity: [act()] });
    const events = derive(board(), after);
    expect(events.map((e) => e.kind)).toEqual(['card', 'card']);
    expect(applyEvents([], events, defaults, NOW)).toEqual([]);
    const [item] = applyEvents([], events.slice(0, 1), resolvePrefs({ types: { card: { inbox: true } } }), NOW);
    expect(item).toMatchObject({ text: 'Omar renamed Smith 2', note: 'Smith → Smith 2', popup: 'off' });
  });

  it('archive and delete are opt-in card changes too', () => {
    for (const [field, verb] of [['archivedAt', 'archived'], ['deletedAt', 'deleted']]) {
      const after = board({ projects: [row({ [field]: iso() })], activity: [act({ action: 'archive' })] });
      expect(derive(board(), after)).toMatchObject([{ kind: 'card', new: verb, recipient: 'aboud' }]);
    }
  });

  it('ignores replayed ids and entries older than 48 h', () => {
    const seen = moved();
    expect(derive(seen, seen)).toEqual([]);
    expect(derive(board(), moved({ at: iso(-49 * 60) }))).toEqual([]);
  });
});

describe('noise control', () => {
  it('a replayed event is not added twice', () => {
    const once = applyEvents([], [ev()], defaults, NOW);
    expect(applyEvents(once, [ev()], defaults, NOW)).toEqual(once);
  });

  it('bot changes are inbox-only unless opted in — except assignment, which pops once per run', () => {
    expect(applyEvents([], [ev({ bot: true })], defaults, NOW)[0].popup).toBe('off');
    expect(applyEvents([], [ev({ bot: true })], resolvePrefs({ botChanges: true }), NOW)[0].popup).toBe('instant');
    const first = applyEvents([], [ev({ kind: 'assigned', bot: true, batch: 'run1' })], defaults, NOW);
    const second = applyEvents(first, [ev({ kind: 'assigned', bot: true, batch: 'run1', projectId: 'p2', source: 'a2' })], defaults, at(20));
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ popup: 'instant', count: 2, popKey: first[0].popKey });
  });

  it('groups a bulk run: same batch, or the same move within 5 minutes', () => {
    const events = Array.from({ length: 10 }, (_, i) => ev({ kind: 'assigned', projectId: `p${i}`, source: `a${i}` }));
    const items = applyEvents([], events, defaults, NOW);
    expect(items).toHaveLength(1);
    expect(items[0].text).toBe('Omar assigned you to 10 cards');
    const first = applyEvents([], [ev()], defaults, NOW);
    expect(applyEvents(first, [ev({ projectId: 'p2', source: 'b' })], defaults, at(4))[0].text).toBe('Omar moved 2 cards → Ready');
    expect(applyEvents(first, [ev({ projectId: 'p2', source: 'b' })], defaults, at(6))).toHaveLength(2);
    expect(applyEvents(first, [ev({ projectId: 'p2', source: 'b', new: 'Hold' })], defaults, at(1))).toHaveLength(2);
  });

  it('collapses repeat changes on one card within 10 minutes, keeping the first old value', () => {
    const first = applyEvents([], [ev()], defaults, NOW);
    const next = applyEvents(first, [ev({ old: 'Ready', new: 'Hold', source: 'a2' })], defaults, at(9));
    expect(next).toHaveLength(1);
    expect(next[0].text).toBe('Omar moved Smith: Working → Hold');
    expect(next[0].popKey).not.toBe(first[0].popKey);
    expect(applyEvents(first, [ev({ old: 'Ready', new: 'Hold', source: 'a2' })], defaults, at(11))).toHaveLength(2);
    const read = [{ ...first[0], readAt: iso() }];
    expect(applyEvents(read, [ev({ new: 'Hold', source: 'a2' })], defaults, at(1))).toHaveLength(2);
  });

  it('an undo removes the unread line, for a move and for an assignment', () => {
    const move = applyEvents([], [ev()], defaults, NOW);
    expect(applyEvents(move, [ev({ old: 'Ready', new: 'Working', source: 'a2' })], defaults, at(1))).toEqual([]);
    const assigned = applyEvents([], [ev({ kind: 'assigned' })], defaults, NOW);
    expect(applyEvents(assigned, [ev({ kind: 'unassigned', source: 'a2' })], defaults, at(1))).toEqual([]);
  });

  it('respects a muted project and a type turned off; top triggers can never be digest-only', () => {
    expect(applyEvents([], [ev()], resolvePrefs({ mutedProjects: ['p1'] }), NOW)).toEqual([]);
    expect(applyEvents([], [ev()], resolvePrefs({ types: { status: { inbox: false } } }), NOW)).toEqual([]);
    const p = resolvePrefs({ types: { status: { popup: 'digest' }, assigned: { popup: 'digest' }, comment: { popup: 'off' } } });
    expect([p.types.status.popup, p.types.assigned.popup, p.types.comment.popup]).toEqual(['instant', 'instant', 'off']);
  });

  it('instant for the four triggers, card changes off; digest stays an opt-in; saved choices are kept', () => {
    const popups = (p: ReturnType<typeof resolvePrefs>) => Object.fromEntries(Object.entries(p.types).map(([t, c]) => [t, c.popup]));
    const expected = { assigned: 'instant', status: 'instant', mention: 'instant', comment: 'instant', card: 'off' };
    expect(popups(resolvePrefs())).toEqual(expected);
    // Team defaults saved without a comment choice, and a person who never saved anything.
    expect(popups(resolvePrefs({ digestHour: 7 }, {}))).toEqual(expected);
    expect(popups(resolvePrefs({}, null))).toEqual(expected);
    // Explicit choices win — own over team, digest and off included.
    expect(resolvePrefs({ types: { comment: { popup: 'digest' } } }).types.comment.popup).toBe('digest');
    expect(resolvePrefs({ types: { comment: { popup: 'digest' } } }, { types: { comment: { popup: 'off' } } }).types.comment.popup).toBe('off');
    expect(resolvePrefs({ types: { comment: { popup: 'off' } } }, { types: { comment: { popup: 'digest' } } }).types.comment.popup).toBe('digest');
  });

  it('admin defaults sit under the person\'s own settings', () => {
    const p = resolvePrefs({ digestHour: 7, botChanges: true }, { digestHour: 16 });
    expect([p.digestHour, p.botChanges]).toEqual([16, true]);
  });

  it('quiet hours queue everything, top triggers included, until they end (own timezone, over midnight)', () => {
    // 12:00Z is 15:00 in Amman.
    const prefs = resolvePrefs({ quietHours: { enabled: true, start: '14:00', end: '08:00' } });
    expect(quietUntil(prefs, NOW)?.toISOString()).toBe('2026-12-10T05:00:00.000Z');
    for (const kind of ['assigned', 'status', 'mention'] as const) {
      expect(applyEvents([], [ev({ kind })], prefs, NOW)[0].popAfter).toBe('2026-12-10T05:00:00.000Z');
    }
    expect(quietUntil(resolvePrefs({ quietHours: { enabled: true, start: '16:00', end: '08:00' } }), NOW)).toBeNull();
    expect(quietUntil(resolvePrefs(), NOW)).toBeNull();
  });
});

describe('writing inboxes', () => {
  beforeEach(() => {
    store.data.clear();
    store.data.set('users', USERS);
  });
  const inbox = () => (store.data.get('inbox:aboud') ?? []) as InboxItem[];

  it('writes the recipient\'s inbox once, and a replay writes nothing', async () => {
    await emitNotifications(store as NotifyStore, board(), moved(), NOW);
    await emitNotifications(store as NotifyStore, board(), moved(), NOW);
    expect(inbox()).toHaveLength(1);
    expect(store.data.has('inbox:omar')).toBe(false);
  });

  it('never throws, whatever the store does', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { ...store, get: () => Promise.reject(new Error('blobs down')) } as unknown as NotifyStore;
    await expect(emitNotifications(broken, board(), moved(), NOW)).resolves.toEqual([]);
    quiet.mockRestore();
  });
});

describe('routes', () => {
  const SITE = 'https://example.test';
  // `as` is who is SIGNED IN (null = nobody). Whose inbox is touched follows
  // from that alone — the routes ignore ?user=.
  const call = async (path: string, init: { method?: string; body?: unknown; as?: string | null } = {}) => {
    const handler = (await import('../notifications.mts')).default;
    const as = init.as === undefined ? 'aboud' : init.as;
    return handler(
      new Request(`${SITE}/api/tok/notifications${path}`, {
        method: init.method ?? 'GET',
        headers: {
          origin: SITE,
          'Content-Type': 'application/json',
          ...(as ? { cookie: sessionCookie(as) } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    );
  };
  const item = (id: string, min: number): InboxItem => ({
    id, type: 'status', projectId: 'p1', projectName: 'Smith', projectIds: ['p1'], actor: 'Omar', bot: false,
    text: id, at: iso(min), firstAt: iso(min), count: 1, sources: [id], popup: 'instant', popKey: id, target: 'activity',
  });

  beforeEach(() => {
    process.env.ALLOWED_ORIGINS = SITE;
    process.env.API_PATH_TOKEN = 'tok';
    useTestSessionEnv();
    store.data.clear();
    store.data.set('users', USERS);
    store.data.set('inbox:aboud', [item('n3', 3), item('n2', 2), item('n1', 1)]);
    store.data.set('inbox:omar', [item('o1', 1)]);
  });

  it('pages newest first with the real unread count, and answers an unchanged poll cheaply', async () => {
    const first = await (await call('?limit=2')).json();
    expect(first.items.map((i: InboxItem) => i.id)).toEqual(['n3', 'n2']);
    expect(first.unread).toBe(3);
    const older = await (await call(`?limit=2&before=${first.nextBefore}`)).json();
    expect(older.items.map((i: InboxItem) => i.id)).toEqual(['n1']);
    expect(older.nextBefore).toBeNull();
    expect(await (await call(`?etag=${encodeURIComponent(first.etag)}`)).json()).toMatchObject({ unchanged: true });
  });

  it('marks some or all read — only in my own inbox', async () => {
    expect(await (await call('/read', { method: 'POST', body: { ids: ['n2', 'o1'] } })).json()).toEqual({ unread: 2 });
    expect(await (await call('/read', { method: 'POST', body: { all: true } })).json()).toEqual({ unread: 0 });
    expect((store.data.get('inbox:omar') as InboxItem[])[0].readAt).toBeUndefined();
  });

  it('refuses a request with no session, or a session for someone who is gone', async () => {
    expect((await call('', { as: null })).status).toBe(401);
    expect((await call('', { as: 'nobody' })).status).toBe(401);
  });

  it('ignores ?user= — the session alone decides whose inbox this is', async () => {
    // Omar naming Aboud used to read and clear ABOUD's inbox. Now it is Omar's.
    expect(await (await call('/read?user=aboud', { method: 'POST', body: { all: true }, as: 'omar' })).json()).toEqual({ unread: 0 });
    expect((store.data.get('inbox:aboud') as InboxItem[]).every((i) => !i.readAt)).toBe(true);
    expect(await (await call('?user=aboud', { as: 'omar' })).json()).toMatchObject({ unread: 0 });
    expect(await (await call('?user=omar', { as: 'aboud' })).json()).toMatchObject({ unread: 3 });
  });

  it('stores my settings; admin defaults are admin-only to change', async () => {
    const saved = await (await call('/prefs', { method: 'PUT', body: { digestHour: 17 }, as: 'omar' })).json();
    expect(saved.prefs.digestHour).toBe(17);
    expect((await call('/prefs', { method: 'PUT', body: { nope: 1 }, as: 'omar' })).status).toBe(400);
    expect((await call('/defaults', { method: 'PUT', body: { botChanges: true }, as: 'omar' })).status).toBe(403);
    expect((await call('/defaults', { method: 'PUT', body: { botChanges: true }, as: 'aboud' })).status).toBe(200);
    expect((await (await call('/prefs', { as: 'omar' })).json()).prefs).toMatchObject({ botChanges: true, digestHour: 17 });
  });

  it('a browser board PUT lands in the recipient\'s inbox', async () => {
    store.data.set('inbox:aboud', []);
    const t = new Date().toISOString();
    // Stored row safely in the past: the merge is newer-updatedAt-wins.
    store.data.set('board', board({ projects: [row({ updatedAt: '2026-01-01T00:00:00.000Z' })] }));
    const handler = (await import('../board.mts')).default;
    const res = await handler(
      new Request(`${SITE}/api/tok/board`, {
        method: 'PUT',
        // Session-guarded since sec/0 — Origin + token alone no longer passes.
        headers: { origin: SITE, cookie: sessionCookie('omar'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ projects: [row({ statusId: 's2', updatedAt: t })], labels: [], activity: [act({ at: t })], updates: [] }),
      }),
    );
    expect(res.status).toBe(200);
    expect(store.data.get('inbox:aboud')).toMatchObject([{ type: 'status', text: 'Omar moved Smith: Working → Ready for SOW' }]);
  });
});
