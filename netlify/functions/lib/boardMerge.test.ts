// Regression tests for the 2026-10-17 silent board-save failure.
//
// The Updates feature added a fourth collection to BoardState, but the server
// PutSchema stayed `.strict()` over three keys. Every client PUT carries
// `updates` (emptyBoard() seeds it to []), so zod rejected the whole body and
// the function answered 400 — for 37 hours, with no user-visible error.

import { describe, expect, test } from 'vitest';
import { PutSchema, mergeBoard, mergePrefs } from './boardMerge';

const project = (id: string, updatedAt: string) => ({ id, name: id, updatedAt });
const update = (id: string, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId: 'p1',
  text: id,
  by: 'Aboud Yousef',
  at: updatedAt,
  kind: 'note',
  updatedAt,
  ...extra,
});

describe('PutSchema', () => {
  test('accepts a body carrying the updates collection', () => {
    const body = { projects: [], labels: [], activity: [], updates: [update('u1', '2026-10-18T10:00:00Z')] };

    const parsed = PutSchema.safeParse(body);

    expect(parsed.success).toBe(true);
  });

  test('a browser board save keeps a project row\'s structured ahj (no strip, no 400)', () => {
    const ahj = { name: 'City of Sherman', type: 'CITY', floodZone: 'X', source: 'Census', checkedAt: '2026-12-09' };
    const body = { projects: [{ ...project('p1', '2026-12-09T10:00:00Z'), ahj }], labels: [], activity: [] };

    const parsed = PutSchema.safeParse(body);

    if (!parsed.success) throw new Error('PutSchema rejected a row carrying ahj');
    expect(parsed.data.projects[0]).toMatchObject({ ahj });
    expect(mergeBoard(null, parsed.data).projects[0]).toMatchObject({ ahj });
  });

  test('accepts a body with no updates key, as pre-2026-10-17 clients send', () => {
    const parsed = PutSchema.safeParse({ projects: [], labels: [], activity: [] });

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.updates).toEqual([]);
  });

  test('still rejects a genuinely unknown key', () => {
    const parsed = PutSchema.safeParse({ projects: [], labels: [], activity: [], nonsense: [] });

    expect(parsed.success).toBe(false);
  });

  test('a project row carrying svtPartner and flagReasons round-trips untouched', () => {
    // The strict schema is the TOP level only; `Stamped` is `.loose()`, which
    // is what lets a new row field ship with no server change at all. If this
    // ever fails, the board took no writes — the 2026-10-17 failure mode.
    const row = {
      ...project('p1', '2026-12-07T10:00:00Z'),
      svtPartner: 'Sara Al Najjar',
      flagReasons: ['kw15', 'multi_story'],
    };

    const parsed = PutSchema.safeParse({ projects: [row], labels: [], activity: [] });

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.projects[0]).toEqual(row);
  });
});

describe('mergeBoard', () => {
  test('keeps updates posted by another client', () => {
    const current = { projects: [], labels: [], activity: [], updates: [update('u1', '2026-10-18T10:00:00Z')] };
    const incoming = { projects: [], labels: [], activity: [], updates: [update('u2', '2026-10-18T11:00:00Z')] };

    const merged = mergeBoard(current, incoming);

    expect(merged.updates.map((u) => u.id).sort()).toEqual(['u1', 'u2']);
  });

  test('resolves a conflicting update by updatedAt, newest wins', () => {
    const current = { projects: [], labels: [], activity: [], updates: [update('u1', '2026-10-18T10:00:00Z', { text: 'old' })] };
    const incoming = { projects: [], labels: [], activity: [], updates: [update('u1', '2026-10-18T12:00:00Z', { text: 'new' })] };

    const merged = mergeBoard(current, incoming);

    expect(merged.updates).toHaveLength(1);
    expect(merged.updates[0].text).toBe('new');
  });

  test('does not resurrect an update the newest writer tombstoned', () => {
    const current = { projects: [], labels: [], activity: [], updates: [update('u1', '2026-10-18T10:00:00Z')] };
    const tombstoned = update('u1', '2026-10-18T12:00:00Z', { deleted: { at: '2026-10-18T12:00:00Z', by: 'Aboud Yousef' } });
    const incoming = { projects: [], labels: [], activity: [], updates: [tombstoned] };

    const merged = mergeBoard(current, incoming);

    expect(merged.updates[0].deleted).toBeTruthy();
  });

  test('tolerates a board written before updates existed', () => {
    const legacy = { projects: [project('p1', '2026-10-16T10:00:00Z')], labels: [], activity: [] };
    const incoming = { projects: [], labels: [], activity: [], updates: [update('u1', '2026-10-18T10:00:00Z')] };

    const merged = mergeBoard(legacy as never, incoming);

    expect(merged.updates.map((u) => u.id)).toEqual(['u1']);
    expect(merged.projects.map((p) => p.id)).toEqual(['p1']);
  });

  test('still merges projects by updatedAt', () => {
    const current = { projects: [project('p1', '2026-10-16T10:00:00Z')], labels: [], activity: [], updates: [] };
    const incoming = { projects: [project('p1', '2026-10-18T10:00:00Z')], labels: [], activity: [], updates: [] };

    const merged = mergeBoard(current, incoming);

    expect(merged.projects).toHaveLength(1);
    expect(merged.projects[0].updatedAt).toBe('2026-10-18T10:00:00Z');
  });
});

// The server cap was left at 1000 when the client went to 5000 (2026-10-21) —
// every merge silently re-truncated history the client thought it had kept.
describe('ACTIVITY_CAP parity (2026-10-22)', () => {
  test('a merge holds well past the old 1000 cap', () => {
    const activity = Array.from({ length: 1500 }, (_, i) => ({
      id: `a${i}`,
      projectId: 'p1',
      actor: 'Aboud Yousef',
      action: 'update',
      at: new Date(1700000000000 + i * 1000).toISOString(),
    }));
    const merged = mergeBoard({ projects: [], labels: [], activity, updates: [] }, {
      projects: [],
      labels: [],
      activity: [],
      updates: [],
    });
    expect(merged.activity).toHaveLength(1500);
  });
});

// Finding from the 2026-10-22 pre-deploy audit: PutSchema kept max(2000) when
// the cap went to 5000. Clients PUT the whole board, so past 2000 entries EVERY
// board save (projects included) would 400 — total silent write failure.
describe('PutSchema admits a full capped activity list', () => {
  test('a board PUT carrying 5000 activity entries parses', () => {
    const activity = Array.from({ length: 5000 }, (_, i) => ({ id: `a${i}`, at: '2026-10-22T00:00:00Z' }));
    const parsed = PutSchema.safeParse({ projects: [], labels: [], activity, updates: [] });
    expect(parsed.success).toBe(true);
  });
});

// Same shape of hazard as the 2026-10-17 outage above, one key later: the
// shared auto-sort switch (Aboud 2026-11-05) adds `prefs` to BoardState, and
// api.putSharedBoard sends JSON.stringify(board) — the WHOLE object. A strict
// schema that did not declare it would 400 every board save again.
describe('PutSchema admits the shared prefs object', () => {
  const prefs = { autoSortByStatus: true, updatedAt: '2026-11-05T10:00:00.000Z', updatedBy: 'Aboud Yousef' };

  test('a body carrying prefs is accepted', () => {
    const parsed = PutSchema.safeParse({ projects: [], labels: [], activity: [], updates: [], prefs });
    expect(parsed.success).toBe(true);
  });

  test('a body without prefs is still accepted — absent is a real state', () => {
    const parsed = PutSchema.safeParse({ projects: [], labels: [], activity: [], updates: [] });
    expect(parsed.success).toBe(true);
    // No default: "no prefs" must survive the round trip, because the client
    // reads absent as auto-sort ON.
    expect(parsed.success && parsed.data.prefs).toBeUndefined();
  });

  test('prefs without an updatedAt is rejected — the merge could not resolve it', () => {
    const parsed = PutSchema.safeParse({
      projects: [],
      labels: [],
      activity: [],
      updates: [],
      prefs: { autoSortByStatus: true },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('mergePrefs mirrors the client', () => {
  const older = { autoSortByStatus: false, updatedAt: '2026-11-05T10:00:00.000Z' };
  const newer = { autoSortByStatus: true, updatedAt: '2026-11-05T11:00:00.000Z' };

  test('newer updatedAt wins, whichever side it arrives on', () => {
    expect(mergePrefs(older, newer)).toEqual(newer);
    expect(mergePrefs(newer, older)).toEqual(newer);
  });

  test('a side that has prefs beats a side that does not', () => {
    expect(mergePrefs(undefined, older)).toEqual(older);
    expect(mergePrefs(older, undefined)).toEqual(older);
  });

  test('neither side having prefs invents nothing', () => {
    expect(mergePrefs(undefined, undefined)).toBeUndefined();
  });

  test('a board merge carries prefs through without touching the collections', () => {
    const merged = mergeBoard(
      { projects: [project('p1', '2026-11-01T00:00:00.000Z')], labels: [], activity: [], updates: [] },
      { projects: [], labels: [], activity: [], updates: [], prefs: newer },
    );
    expect(merged.prefs).toEqual(newer);
    expect(merged.projects).toHaveLength(1);
  });
});

describe('requests (Slack-captured, 2026-11-15)', () => {
  test('accepts the key, merges by id/updatedAt, and tolerates its absence', () => {
    const a = { id: 'r1', updatedAt: '2026-11-15T10:00:00.000Z', text: 'order the wires' };
    const b = { id: 'r1', updatedAt: '2026-11-15T11:00:00.000Z', text: 'order the wires', resolvedAt: 'x' };
    const base = { projects: [], labels: [], activity: [], updates: [] };
    expect(PutSchema.parse({ ...base, requests: [a] }).requests).toEqual([a]);
    expect(PutSchema.parse(base).requests).toEqual([]); // old client omits the key
    const merged = mergeBoard({ ...base, requests: [a] }, { ...base, requests: [b] });
    expect(merged.requests).toEqual([b]);
  });
});

// The rotation config and its one-off overrides (Aboud 2026-12-09,
// _PLAN_rotation.md). Two keys, not one, because the merge contracts differ:
// the config is ONE object resolved by updatedAt (the `prefs` contract) and
// the overrides are an id-keyed list with tombstones (the `columnPerms`
// contract). Both must be declared here or the `.strict()` schema 400s EVERY
// board save — the 2026-10-17 failure this whole file exists to prevent.
describe('PutSchema admits the rotation keys', () => {
  const rotation = {
    order: ['Aboud Yousef', 'Omar Rajab'],
    startDate: '2026-12-07',
    hour: '10:00',
    updatedAt: '2026-12-09T10:00:00.000Z',
    updatedBy: 'Aboud Yousef',
  };
  const ovr = {
    id: '2026-12-10',
    person: 'Omar Rajab',
    updatedAt: '2026-12-09T10:00:00.000Z',
    updatedBy: 'Aboud Yousef',
  };

  test('a body carrying rotation and rotationOverrides is accepted', () => {
    const parsed = PutSchema.safeParse({
      projects: [],
      labels: [],
      activity: [],
      updates: [],
      rotation,
      rotationOverrides: [ovr],
    });

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.rotation).toEqual(rotation);
    expect(parsed.success && parsed.data.rotationOverrides).toEqual([ovr]);
  });

  test('a body without either key is still accepted — older clients omit them', () => {
    const parsed = PutSchema.safeParse({ projects: [], labels: [], activity: [], updates: [] });

    expect(parsed.success).toBe(true);
    // No default for the config: "no rotation set up yet" is a real state that
    // must survive the round trip, exactly like `prefs`.
    expect(parsed.success && parsed.data.rotation).toBeUndefined();
    expect(parsed.success && parsed.data.rotationOverrides).toEqual([]);
  });

  test('a rotation without an updatedAt is rejected — the merge could not resolve it', () => {
    const parsed = PutSchema.safeParse({
      projects: [],
      labels: [],
      activity: [],
      updates: [],
      rotation: { order: ['Aboud Yousef'], startDate: '2026-12-07', hour: '10:00' },
    });

    expect(parsed.success).toBe(false);
  });

  test('a full board survives a parse then a merge with both keys intact', () => {
    // The guard that matters: parse the body the client actually sends, feed
    // the parsed result to the merge, and prove neither step drops the keys.
    const body = {
      projects: [project('p1', '2026-12-09T00:00:00.000Z')],
      labels: [],
      activity: [],
      updates: [],
      rotation,
      rotationOverrides: [ovr],
    };

    const parsed = PutSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    const merged = mergeBoard(null, parsed.success ? parsed.data : body);

    expect(merged.rotation).toEqual(rotation);
    expect(merged.rotationOverrides).toEqual([ovr]);
    expect(merged.projects).toHaveLength(1);
  });
});

describe('rotation merge mirrors the client', () => {
  const older = { order: ['A'], startDate: '2026-12-07', hour: '10:00', updatedAt: '2026-12-09T10:00:00.000Z', updatedBy: 'A' };
  const newer = { order: ['A', 'B'], startDate: '2026-12-07', hour: '11:00', updatedAt: '2026-12-09T11:00:00.000Z', updatedBy: 'B' };
  const board = (extra: Record<string, unknown>) => ({
    projects: [],
    labels: [],
    activity: [],
    updates: [],
    ...extra,
  });

  test('the newer config wins outright, whichever side it arrives on', () => {
    expect(mergeBoard(board({ rotation: older }), board({ rotation: newer })).rotation).toEqual(newer);
    expect(mergeBoard(board({ rotation: newer }), board({ rotation: older })).rotation).toEqual(newer);
  });

  test('a side that has a config beats a side that does not', () => {
    expect(mergeBoard(board({}), board({ rotation: older })).rotation).toEqual(older);
    expect(mergeBoard(board({ rotation: older }), board({})).rotation).toEqual(older);
  });

  test('two different days of override both survive — neither clobbers the other', () => {
    // This is WHY the overrides are a separate key. Inside the config object
    // they would resolve by whole-object LWW and one swap would vanish.
    const mine = { id: '2026-12-10', person: 'Lozi', updatedAt: '2026-12-09T10:00:00.000Z', updatedBy: 'A' };
    const theirs = { id: '2026-12-11', person: 'Anas', updatedAt: '2026-12-09T10:00:30.000Z', updatedBy: 'B' };

    const merged = mergeBoard(board({ rotationOverrides: [mine] }), board({ rotationOverrides: [theirs] }));

    expect(merged.rotationOverrides?.map((o) => o.id).sort()).toEqual(['2026-12-10', '2026-12-11']);
  });

  test('an override tombstone propagates rather than being resurrected', () => {
    const live = { id: '2026-12-10', person: 'Lozi', updatedAt: '2026-12-09T10:00:00.000Z', updatedBy: 'A' };
    const killed = { ...live, deletedAt: '2026-12-09T11:00:00.000Z', updatedAt: '2026-12-09T11:00:00.000Z' };

    expect(mergeBoard(board({ rotationOverrides: [live] }), board({ rotationOverrides: [killed] })).rotationOverrides).toEqual([killed]);
    expect(mergeBoard(board({ rotationOverrides: [killed] }), board({ rotationOverrides: [live] })).rotationOverrides).toEqual([killed]);
  });
});
