// Bot API: `reviewer` and the card `address` (2026-12-20) on POST /projects,
// PATCH /projects/:id and the read routes. Runs the REAL handler against the
// same tiny in-memory store fake bot.test.ts uses (get / getWithMetadata /
// setJSON is all bot.mts calls). Lives in lib/ for the same netlify-dev
// phantom-function reason as every other functions test.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateTokenValue, newTokenRecord, type TokenRecord } from './botAuth';
import handler from '../bot.mts';

class FakeStore {
  data = new Map<string, unknown>();
  writes: string[] = [];
  async get(key: string) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  async getWithMetadata(key: string) {
    return this.data.has(key) ? { data: this.data.get(key), etag: `etag-${key}-${JSON.stringify(this.data.get(key)).length}` } : null;
  }
  async setJSON(key: string, value: unknown) {
    this.writes.push(key);
    this.data.set(key, value);
    return { modified: true };
  }
}

const store = new FakeStore();
vi.mock('./store', () => ({ getSowpostStore: () => store, getSowpostStoreStrong: () => store }));
vi.mock('./webhook', () => ({ sendWebhook: vi.fn() }));

const SITE = 'https://sow-post-generator.netlify.app';
const BOT_TOKEN = generateTokenValue();
const MEMBER_TOKEN = generateTokenValue();
const NOW = '2026-01-01T00:00:00.000Z';
const DONE = { id: 'st-done', columnKey: 'status', name: 'Completed', isDone: true };

type Row = Record<string, unknown>;
type Board = { projects: Row[]; labels: Row[]; activity: Row[]; updates: Row[]; columnPerms?: Row[] };

function seed() {
  store.data.clear();
  store.writes = [];
  const bot: TokenRecord = newTokenRecord(BOT_TOKEN, 'sow_bot', 'aboudyousef', undefined, NOW);
  const member: TokenRecord = newTokenRecord(MEMBER_TOKEN, 'orajab', 'aboudyousef', undefined, NOW);
  store.data.set('tokens', [bot, member]);
  store.data.set('users', [
    { username: 'sow_bot', displayName: 'SOW Bot - Aboud', role: 'admin' },
    { username: 'orajab', displayName: 'Omar Rajab', role: 'member' },
    { username: 'refai', displayName: 'Refai Haddad', role: 'member' },
    { username: 'gone', displayName: 'Former Person', role: 'member', deletedAt: NOW },
  ]);
  store.data.set('board', {
    projects: [
      { id: 'p1', name: 'Test Project', coordinator: '', statusId: null, updatedAt: NOW },
      { id: 'p-done', name: 'Finished Job', coordinator: '', statusId: 'st-done', updatedAt: NOW },
    ],
    labels: [DONE],
    activity: [],
    updates: [],
  });
}

const req = (method: string, path: string, body?: unknown, token = BOT_TOKEN) =>
  handler(
    new Request(`${SITE}/api/bot/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
const patch = (path: string, body: unknown, token?: string) => req('PATCH', path, body, token);
const post = (path: string, body: unknown, token?: string) => req('POST', path, body, token);
const get = (path: string) => req('GET', path);
const board = async () => (await store.get('board')) as Board;
const stored = async (id: string) => (await board()).projects.find((p) => p.id === id)!;
const rowOf = async (id: string) => ((await (await get('/board')).json()) as { projects: Row[] }).projects.find((r) => r.id === id)!;
const entryOf = async (batchId: string) => (await board()).activity.find((a) => a.batchId === batchId)!;

/** Clock ticks, so each write is newer than the last (the merge is newest-wins). */
async function onTicks(fn: (tick: (n: number) => void) => Promise<void>) {
  vi.useFakeTimers();
  try {
    await fn((n) => vi.setSystemTime(Date.parse(NOW) + n * 1000));
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(seed);

// ---- reviewer -----------------------------------------------------------------

describe('reviewer', () => {
  it('every read route carries it, "" when unassigned', async () => {
    expect((await rowOf('p1')).reviewer).toBe('');
    const b = await board();
    b.projects[0].reviewer = 'Omar Rajab';
    await store.setJSON('board', b);
    expect((await rowOf('p1')).reviewer).toBe('Omar Rajab');
    expect((await (await get('/projects/p1')).json()).project.reviewer).toBe('Omar Rajab');
    expect((await (await get('/projects?ids=p1')).json()).projects[0].project.reviewer).toBe('Omar Rajab');
  });

  it('PATCH sets it in the roster spelling, logs it, reverts it; null unassigns', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const res = await patch('/projects/p1', { reviewer: '  omar rajab ' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.project.reviewer).toBe('Omar Rajab');
      expect((await stored('p1')).reviewer).toBe('Omar Rajab');
      expect((await entryOf(json.batchId)).changes).toEqual({ reviewer: { old: '—', new: 'Omar Rajab' } });

      tick(2);
      expect((await (await patch('/projects/p1', { reviewer: 'Omar Rajab' })).json()).noop).toBe(true);

      tick(3);
      const reverted = await (await post(`/changes/${json.batchId}/revert`, {})).json();
      expect(reverted.reverted).toEqual(['p1']);
      expect((await stored('p1')).reviewer).toBe('');

      tick(4);
      await patch('/projects/p1', { reviewer: 'Refai Haddad' });
      tick(5);
      const cleared = await (await patch('/projects/p1', { reviewer: null })).json();
      expect(cleared.project.reviewer).toBe('');
      expect((await entryOf(cleared.batchId)).changes).toEqual({ reviewer: { old: 'Refai Haddad', new: '—' } });
      tick(6);
      expect((await (await patch('/projects/p1', { reviewer: '' })).json()).noop).toBe(true);
    });
  });

  it('an unknown, deactivated or non-string name is a 400 and writes nothing', async () => {
    const before = JSON.stringify(await board());
    const unknown = await patch('/projects/p1', { reviewer: 'Omar Rajib' });
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error).toMatch(/unknown reviewer "Omar Rajib".*Closest: Omar Rajab/);
    expect((await patch('/projects/p1', { reviewer: 'Former Person' })).status).toBe(400);
    expect((await patch('/projects/p1', { reviewer: 7 })).status).toBe(400);
    expect((await post('/projects', { name: 'New Job', reviewer: 'Nobody Here' })).status).toBe(400);
    expect(JSON.stringify(await board())).toBe(before);
  });

  it('dryRun shows the change and writes nothing', async () => {
    const before = JSON.stringify(await board());
    const json = await (await patch('/projects/p1', { reviewer: 'Omar Rajab', dryRun: true })).json();
    expect(json).toMatchObject({ dryRun: true, project: { reviewer: 'Omar Rajab' }, wouldChange: { reviewer: { old: '—', new: 'Omar Rajab' } } });
    expect(JSON.stringify(await board())).toBe(before);
  });

  it('POST /projects stores it (dryRun too) and GET /board?reviewer= filters on it', async () => {
    const dry = await (await post('/projects', { name: 'Review Me', reviewer: 'refai haddad', dryRun: true })).json();
    expect(dry.project.reviewer).toBe('Refai Haddad');
    const made = await post('/projects', { name: 'Review Me', reviewer: 'refai haddad' });
    expect(made.status).toBe(201);
    const { project } = await made.json();
    expect(project.reviewer).toBe('Refai Haddad');
    expect((await stored(project.id)).reviewer).toBe('Refai Haddad');
    const filtered = (await (await get('/board?reviewer=REFAI%20HADDAD')).json()).projects as Row[];
    expect(filtered.map((r) => r.id)).toEqual([project.id]);
    // Absent reviewer on create keeps the stored row shape unchanged.
    const plain = await (await post('/projects', { name: 'Totally Different Name' })).json();
    expect('reviewer' in (await stored(plain.project.id))).toBe(false);
  });

  it('honours the row lock and the reviewer column permission', async () => {
    const locked = await patch('/projects/p-done', { reviewer: 'Omar Rajab' });
    expect(locked.status).toBe(409);
    expect((await locked.json()).code).toBe('row_locked');
    expect((await patch('/projects/p-done', { reviewer: 'Omar Rajab', dryRun: true })).status).toBe(409);

    const b = await board();
    b.columnPerms = [{ id: 'reviewer', columnKey: 'reviewer', editors: ['aboudyousef'], updatedAt: NOW, updatedBy: 'aboudyousef' }];
    await store.setJSON('board', b);
    const refused = await patch('/projects/p1', { reviewer: 'Omar Rajab' }, MEMBER_TOKEN);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain('reviewer');
    // an admin token passes
    expect((await patch('/projects/p1', { reviewer: 'Omar Rajab' })).status).toBe(200);
  });
});

// ---- address --------------------------------------------------------------------

describe('address (the card / Compose Site address)', () => {
  const draft = (siteAddress: string, extra: Row = {}) =>
    store.data.set('records', [{ id: 'r1', projectId: 'p1', status: 'draft', updatedAt: NOW, sf: { siteAddress }, ...extra }]);
  const posted = (siteAddress: string) =>
    store.data.set('records', [{ id: 'r1', projectId: 'p1', status: 'posted', postedAt: NOW, updatedAt: NOW, sf: { siteAddress } }]);

  it('fills an empty card, logs it, reads back everywhere as addressSource "bot"; a bot correction is "updated"', async () => {
    await onTicks(async (tick) => {
      tick(1);
      const res = await patch('/projects/p1', { address: ' 12 Oak St,\n Austin, TX 78701 ' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.addressResult).toBe('filled');
      expect(json.project).toMatchObject({ address: '12 Oak St, Austin, TX 78701', addressSource: 'bot', sfAddress: null });
      expect((await stored('p1')).address).toBe('12 Oak St, Austin, TX 78701');
      expect((await entryOf(json.batchId)).changes).toEqual({ address: { old: '—', new: '12 Oak St, Austin, TX 78701' } });
      expect(await rowOf('p1')).toMatchObject({ address: '12 Oak St, Austin, TX 78701', addressSource: 'bot' });
      expect((await (await get('/projects/p1')).json()).project.address).toBe('12 Oak St, Austin, TX 78701');

      tick(2);
      const again = await (await patch('/projects/p1', { address: '12 Oak St, Austin, TX 78701' })).json();
      expect(again).toMatchObject({ noop: true, addressResult: 'unchanged' });

      tick(3);
      const moved = await (await patch('/projects/p1', { address: '14 Oak St, Austin, TX 78701' })).json();
      expect(moved.addressResult).toBe('updated');
      expect((await entryOf(moved.batchId)).changes).toEqual({
        address: { old: '12 Oak St, Austin, TX 78701', new: '14 Oak St, Austin, TX 78701' },
      });
    });
    // The Compose records were never written by the API.
    expect(store.writes).not.toContain('records');
  });

  it('a draft whose Site address is still the adopted bot value follows a correction', async () => {
    const b = await board();
    b.projects[0].address = '12 Oak St';
    await store.setJSON('board', b);
    draft('12 Oak St', { botAddress: '12 Oak St' });
    await onTicks(async (tick) => {
      tick(1);
      const json = await (await patch('/projects/p1', { address: '14 Oak St' })).json();
      expect(json.addressResult).toBe('updated');
      expect(json.project).toMatchObject({ address: '14 Oak St', addressSource: 'bot' });
    });
  });

  it('never replaces a typed Compose address unless overwriteAddress is sent', async () => {
    draft('99 Typed Rd, Austin TX');
    expect(await rowOf('p1')).toMatchObject({ address: '99 Typed Rd, Austin TX', addressSource: 'compose' });
    const before = JSON.stringify(await board());

    // different → skipped, nothing written, a 200 noop (not "nothing to change")
    const skipped = await patch('/projects/p1', { address: '14 Oak St' });
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).toMatchObject({ noop: true, addressResult: 'skipped', project: { address: '99 Typed Rd, Austin TX' } });
    // same (spacing/case) → unchanged
    expect((await (await patch('/projects/p1', { address: '99 typed rd,  austin tx' })).json()).addressResult).toBe('unchanged');
    // dryRun of the overwrite → shows it, writes nothing
    const dry = await (await patch('/projects/p1', { address: '14 Oak St', overwriteAddress: true, dryRun: true })).json();
    expect(dry).toMatchObject({ dryRun: true, addressResult: 'overwritten', wouldChange: { address: { old: '99 Typed Rd, Austin TX', new: '14 Oak St' } } });
    expect(JSON.stringify(await board())).toBe(before);
    // a skipped address alongside a real change still writes the real change only
    await onTicks(async (tick) => {
      tick(1);
      const mixed = await (await patch('/projects/p1', { address: '14 Oak St', reviewer: 'Omar Rajab' })).json();
      expect(mixed.addressResult).toBe('skipped');
      expect((await entryOf(mixed.batchId)).changes).toEqual({ reviewer: { old: '—', new: 'Omar Rajab' } });
      expect('address' in (await stored('p1'))).toBe(false);
    });
    expect(store.writes).not.toContain('records');
  });

  it('overwriteAddress: stamps the row, reads as the bot value, logs the typed one as old; revert brings it back', async () => {
    draft('99 Typed Rd');
    await onTicks(async (tick) => {
      tick(1);
      const json = await (await patch('/projects/p1', { address: '14 Oak St', overwriteAddress: true })).json();
      expect(json.addressResult).toBe('overwritten');
      expect(json.project).toMatchObject({ address: '14 Oak St', addressSource: 'bot' });
      const row = await stored('p1');
      expect(row.address).toBe('14 Oak St');
      expect(typeof row.addressOverwriteAt).toBe('string');
      expect((await entryOf(json.batchId)).changes).toEqual({ address: { old: '99 Typed Rd', new: '14 Oak St' } });

      tick(2);
      const reverted = await (await post(`/changes/${json.batchId}/revert`, {})).json();
      expect(reverted.reverted).toEqual(['p1']);
      const back = await stored('p1');
      expect(back.address).toBe('99 Typed Rd');
      expect(back.addressOverwriteAt).toBeUndefined();
      expect(await rowOf('p1')).toMatchObject({ address: '99 Typed Rd' });
    });
    expect(store.writes).not.toContain('records');
  });

  it('a posted project refuses an overwrite with 409 address_posted', async () => {
    posted('1 Posted Ln');
    const before = JSON.stringify(await board());
    const res = await patch('/projects/p1', { address: '14 Oak St', overwriteAddress: true });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('address_posted');
    expect((await (await patch('/projects/p1', { address: '14 Oak St' })).json()).addressResult).toBe('skipped');
    expect(JSON.stringify(await board())).toBe(before);
  });

  it('null / "" clears only the bot value — never a typed address', async () => {
    await onTicks(async (tick) => {
      tick(1);
      await patch('/projects/p1', { address: '12 Oak St' });
      tick(2);
      const cleared = await (await patch('/projects/p1', { address: null })).json();
      expect(cleared.addressResult).toBe('cleared');
      expect(cleared.project.address).toBeNull();
      expect('address' in JSON.parse(JSON.stringify(await stored('p1')))).toBe(false);
      tick(3);
      expect((await (await patch('/projects/p1', { address: '' })).json())).toMatchObject({ noop: true, addressResult: 'unchanged' });
    });
    draft('99 Typed Rd');
    expect((await (await patch('/projects/p1', { address: null })).json()).project.address).toBe('99 Typed Rd');
  });

  it('validation: non-string / over-long address, non-boolean overwriteAddress, overwriteAddress alone', async () => {
    const before = JSON.stringify(await board());
    const notString = await patch('/projects/p1', { address: 12 });
    expect(notString.status).toBe(400);
    expect((await notString.json()).error).toBe('address must be a string, or null to clear it');
    expect((await (await patch('/projects/p1', { address: 'x'.repeat(301) })).json()).error).toBe('address is 301 characters — the cap is 300');
    expect((await patch('/projects/p1', { address: '1 A St', overwriteAddress: 'yes' })).status).toBe(400);
    const alone = await patch('/projects/p1', { overwriteAddress: true });
    expect(alone.status).toBe(400);
    expect((await alone.json()).error).toBe('overwriteAddress needs an address to write');
    expect((await post('/projects', { name: 'Bad', address: ['a'] })).status).toBe(400);
    expect(JSON.stringify(await board())).toBe(before);
  });

  it('honours the row lock (dryRun too)', async () => {
    const res = await patch('/projects/p-done', { address: '1 A St' });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('row_locked');
    expect((await patch('/projects/p-done', { address: '1 A St', dryRun: true })).status).toBe(409);
  });

  it('POST /projects stores it (addressResult "filled"); dryRun writes nothing; sfAddress stays separate', async () => {
    const before = JSON.stringify(await board());
    const dry = await (await post('/projects', { name: 'Oak Job', address: '12 Oak St', dryRun: true })).json();
    expect(dry).toMatchObject({ dryRun: true, addressResult: 'filled', project: { address: '12 Oak St', addressSource: 'bot' } });
    expect(JSON.stringify(await board())).toBe(before);

    const res = await post('/projects', { name: 'Oak Job', address: '12 Oak St', sfAddress: '12 Oak Street' });
    expect(res.status).toBe(201);
    const made = await res.json();
    expect(made.addressResult).toBe('filled');
    expect(made.project).toMatchObject({ address: '12 Oak St', addressSource: 'bot', sfAddress: '12 Oak Street', addressMismatch: false });
    expect(await stored(made.project.id)).toMatchObject({ address: '12 Oak St', sfAddress: '12 Oak Street' });
    expect((await rowOf(made.project.id)).address).toBe('12 Oak St');
    // the duplicate 409 shows the card address too
    const dup = await (await post('/projects', { name: 'Oak Job' })).json();
    expect(dup.duplicates[0]).toMatchObject({ id: made.project.id, address: '12 Oak St' });
    // no address in the body → no addressResult, no stored key
    const plain = await (await post('/projects', { name: 'Elm Unrelated Job' })).json();
    expect('addressResult' in plain).toBe(false);
    expect('address' in (await stored(plain.project.id))).toBe(false);
  });
});
