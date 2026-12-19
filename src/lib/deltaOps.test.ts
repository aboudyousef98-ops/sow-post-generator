// Acceptance tests for the Phase 3 op model (src/lib/deltaOps.ts).
// Design: /workspace/sow/mobile_web_audit/phase3/plan.md §2.2.

import { describe, expect, it } from 'vitest';
import type { BoardState, BoardProject } from '../board/types';
import type { ExtraWorkState } from '../extrawork/types';
import type { Ahj, AhjPost, PostRecord, Settings } from '../types';
import {
  ACTIVITY_CAP as SERVER_ACTIVITY_CAP,
  PutSchema,
  mergeBoard as serverMergeBoard,
  type BoardBlob,
} from '../../netlify/functions/lib/boardMerge';
import { mergeAhjs } from './ahj';
import { activityEntry, emptyBoard, mergeBoard, newProject, nextPrefs, patchProject } from './board';
import { newRule } from './automations';
import { createField } from './boardFields';
import { setPerm } from './columnPerms';
import { newEntry, patchEntry } from './extraWork';
import { blankRecord } from './record';
import { deleteRequest, newRequest } from './requests';
import { deleteUpdate, editUpdate, newUpdate } from './updates';
import {
  ACTIVITY_CAP,
  MAX_FIELDS_PER_OP,
  MAX_KEY_LEN,
  ROW_COLLECTIONS,
  TOMBSTONE_FIELD,
  applyOps,
  applyTouched,
  coalesceInto,
  diffStore,
  emptyState,
  isTombstoned,
  isValidOp,
  jsonEqual,
  newOpId,
  nextStamp,
  opBytes,
  opStore,
  validateOp,
  type ActivityEntry,
  type DeltaStateMap,
  type DeltaStore,
  type Op,
  type SetOp,
} from './deltaOps';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const T0 = '2026-12-18T10:00:00.000Z';
const T1 = '2026-12-18T10:05:00.000Z';
const T2 = '2026-12-18T10:10:00.000Z';
const T3 = '2026-12-18T10:15:00.000Z';
const FUTURE = '2030-01-01T00:00:00.000Z';

const server = (now: string) => ({ now, mode: 'server' as const });
const local = (now: string) => ({ now, mode: 'local' as const });

let seq = 0;
const ids = () => `op-${++seq}`;

// ---- fixtures ----------------------------------------------------------------

function baseBoard(): BoardState {
  const b = emptyBoard();
  const p1 = { ...newProject('Alice Smith', 'Aboud', b.labels, T0), id: 'p1' };
  const p2 = { ...newProject('Bob Jones', 'Omar', b.labels, T0), id: 'p2', sfNotes: { scheduling: 'call first' } as Any };
  const p3 = { ...newProject('Carl Dead', 'Omar', b.labels, T0), id: 'p3', deletedAt: T0 };
  const p4 = { ...newProject('Dana Archived', 'Omar', b.labels, T0), id: 'p4', archivedAt: T0 };
  const u1 = newUpdate('p1', 'first note', 'Aboud', 'note', {}, T0, 'u1');
  const u2 = deleteUpdate(newUpdate('p1', 'gone', 'Aboud', 'note', {}, T0, 'u2'), 'Aboud', T0);
  const r1 = { ...newRequest('call before', 'p1', 'Aboud', T0), id: 'r1' };
  const rule = { ...newRule('Aboud', T0), id: 'rule1' };
  const field = { ...createField({ label: 'kW', type: 'number', unit: 'kW' } as Any, 'Aboud', T0), id: 'f_kw' };
  const perms = setPerm([], 'rating', { editors: ['refai'] }, 'Aboud', T0);
  return {
    ...b,
    projects: [p1, p2, p3, p4],
    updates: [u1, u2],
    requests: [r1],
    automations: [rule],
    fields: [field as Any],
    columnPerms: perms,
    prefs: nextPrefs(true, 'Aboud', T0),
    rotation: { order: ['A', 'B'], startDate: '2026-12-01', hour: '09:00', updatedAt: T0, updatedBy: 'Aboud' },
    rotationOverrides: [{ id: '2026-12-24', person: '', note: 'holiday', updatedAt: T0, updatedBy: 'Aboud' }],
    activity: [activityEntry('p1', 'Aboud', 'create', undefined, T0)],
  };
}

const settings = {
  authors: ['Aboud'],
  fixedTags: ['#sow'],
  regionLead: { HOU: null, DFW: null, OTHER: null },
  designers: [],
  clrAgents: [],
  projectManagers: [],
  utilities: [],
  defaults: { siteSurvey: '', design: '', homeowner: '' },
  chips: {},
  schemaVersion: 1,
} as Settings;

function baseRecords(): PostRecord[] {
  const a = { ...blankRecord('Aboud', settings), id: 'rec1', updatedAt: T0 };
  a.sf = { ...a.sf, customerName: 'Alice Smith', jurisdiction: 'Houston' } as Any;
  const b = { ...blankRecord('Omar', settings), id: 'rec2', updatedAt: T0, deletedAt: T0 };
  return [a, b];
}

function baseExtra(): ExtraWorkState {
  const owner = { username: 'aboud', person: 'Aboud' };
  const e1 = { ...newEntry(owner, { dateIso: '2026-12-13', hours: 2, description: 'site', dayTypeOverride: null }, T0), id: 'e1' };
  const e2 = { ...newEntry(owner, { dateIso: '2026-12-14', hours: 1, description: 'x', dayTypeOverride: null }, T0), id: 'e2', deletedAt: T0 };
  return { entries: [e1, e2] };
}

function post(id: string, text: string, extra: Partial<AhjPost> = {}): AhjPost {
  return { id, text, by: 'Aboud', at: T0, history: [], pinned: false, updatedAt: T0, ...extra };
}

function baseAhjs(): Ahj[] {
  return [
    {
      id: 'ahj1',
      name: 'Houston',
      aliases: ['City of Houston'],
      posts: [post('post1', 'needs rapid shutdown'), post('post2', 'old', { deleted: { at: T0, by: 'Aboud' } })],
      updatedAt: T0,
      schemaVersion: 1,
    },
    {
      id: 'ahj2',
      name: 'Dallas',
      aliases: [],
      posts: [post('post3', 'dead board post')],
      deleted: { at: T0, by: 'Aboud' },
      updatedAt: T0,
      schemaVersion: 1,
    },
  ];
}

const proj = (b: BoardState, id: string) => b.projects.find((p) => p.id === id) as BoardProject;
const replaceRow = <T extends { id: string }>(xs: T[], row: T) => xs.map((x) => (x.id === row.id ? row : x));

/** Store state as JSON, rows sorted by id, `updatedAt` stripped from rows/posts/singles. */
function norm(store: DeltaStore, state: unknown): unknown {
  const s = JSON.parse(JSON.stringify(state ?? null));
  const rows = (xs: Any[] | undefined) =>
    (xs ?? [])
      .map((r) => {
        const o = { ...r };
        delete o.updatedAt;
        if (Array.isArray(o.posts)) o.posts = rows(o.posts);
        return o;
      })
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (store === 'records' || store === 'ahjs') return rows(s);
  if (store === 'extrawork') return { ...s, entries: rows(s.entries) };
  const out: Any = { ...s };
  for (const c of ROW_COLLECTIONS.board) if (out[c]) out[c] = rows(out[c]);
  for (const k of ['prefs', 'rotation']) {
    if (out[k]) {
      const o = { ...out[k] };
      delete o.updatedAt;
      if (Object.keys(o).length) out[k] = o;
      else delete out[k];
    }
  }
  if (out.activity)
    out.activity = [...out.activity].sort((a: Any, b: Any) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  return out;
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

const setOp = (store: DeltaStore, coll: string, rowId: string, set: Any[] = [], unset: Any[] = []): Op =>
  ({ id: ids(), store, kind: 'set', coll, rowId, ...(set.length ? { set } : {}), ...(unset.length ? { unset } : {}) }) as Op;

// ---- helpers ---------------------------------------------------------------------

describe('helpers', () => {
  it('ACTIVITY_CAP equals the server copy and the client mergeBoard cap', () => {
    expect(ACTIVITY_CAP).toBe(SERVER_ACTIVITY_CAP);
    // src/lib/board.ts does not export its cap: pin it by behaviour — one
    // entry over the cap must be truncated to exactly the cap.
    const activity = Array.from({ length: ACTIVITY_CAP + 1 }, (_, i) => ({
      id: `a${i}`,
      projectId: 'p',
      actor: 'x',
      action: 'update' as const,
      at: new Date(Date.parse(T0) + i * 1000).toISOString(),
    }));
    expect(mergeBoard(emptyBoard(), { activity }).activity).toHaveLength(ACTIVITY_CAP);
    expect(serverMergeBoard(null, { projects: [], labels: [], updates: [], activity }).activity).toHaveLength(ACTIVITY_CAP);
  });

  it('tombstone fields per collection', () => {
    expect(TOMBSTONE_FIELD).toEqual({
      projects: 'deletedAt',
      labels: null,
      updates: 'deleted',
      automations: 'deletedAt',
      requests: 'deleted',
      columnPerms: 'deletedAt',
      fields: 'deletedAt',
      rotationOverrides: 'deletedAt',
      records: 'deletedAt',
      entries: 'deletedAt',
      ahjs: 'deleted',
      posts: 'deleted',
    });
    expect(isTombstoned('projects', { id: 'x', deletedAt: T0 })).toBe(true);
    expect(isTombstoned('projects', { id: 'x', deletedAt: '' })).toBe(false);
    expect(isTombstoned('projects', { id: 'x', archivedAt: T0 })).toBe(false);
    expect(isTombstoned('labels', { id: 'x', archived: true })).toBe(false);
    expect(isTombstoned('updates', { id: 'x', deleted: { at: T0, by: 'a' } })).toBe(true);
    expect(isTombstoned('ahjs', { id: 'x', deleted: null })).toBe(false);
    expect(isTombstoned('posts', { id: 'x', deleted: false })).toBe(false);
    // An inherited member is never read as a tombstone.
    expect(isTombstoned('projects', Object.create({ deletedAt: T0 }))).toBe(false);
  });

  it('nextStamp is monotonic and tolerant', () => {
    expect(nextStamp(T0, T1)).toBe(T1);
    expect(nextStamp(T1, T1)).toBe('2026-12-18T10:05:00.001Z');
    expect(nextStamp(FUTURE, T1)).toBe('2030-01-01T00:00:00.001Z');
    expect(nextStamp(undefined, T1)).toBe(T1);
    expect(nextStamp('garbage', T1)).toBe(T1);
    // A non-canonical stamp that sorts after the result as a string.
    const s = nextStamp('2026-12-18T10:05:00Z', '2026-12-18T10:05:00.500Z');
    expect(s > '2026-12-18T10:05:00Z').toBe(true);
    expect(s).toBe('2026-12-18T10:05:01.000Z');
  });

  it('newOpId is unique; opStore / opBytes', () => {
    const a = new Set(Array.from({ length: 200 }, () => newOpId()));
    expect(a.size).toBe(200);
    const op = setOp('board', 'projects', 'p1', [[['name'], 'é']]);
    expect(opStore(op)).toBe('board');
    expect(opBytes(op)).toBe(JSON.stringify(op).length + 1); // é is 2 bytes in UTF-8
    expect(opBytes({ s: '😀' })).toBe(JSON.stringify({ s: '' }).length + 4);
  });

  it('jsonEqual: undefined ≡ missing, structure not identity', () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: [1, { x: 2 }] }, { a: [1, { x: 2 }] })).toBe(true);
    expect(jsonEqual({ a: null }, {})).toBe(false);
    expect(jsonEqual([1], { 0: 1 })).toBe(false);
  });

  it('emptyState per store', () => {
    expect(emptyState('records')).toEqual([]);
    expect(emptyState('extrawork')).toEqual({ entries: [] });
    expect(emptyState('board')).toEqual({ projects: [], labels: [], activity: [], updates: [] });
  });
});

// ---- diff -------------------------------------------------------------------------

describe('diffStore', () => {
  it('a single field change is one set op with only that field, never updatedAt', () => {
    const prev = baseBoard();
    const next = { ...prev, projects: replaceRow(prev.projects, patchProject(proj(prev, 'p1'), { rating: 4 }, 'Aboud', T1)) };
    const ops = diffStore('board', prev, next, { newId: ids });
    expect(ops).toHaveLength(1);
    // updatedBy rides along even though this device already showed 'Aboud'.
    expect(ops[0]).toMatchObject({
      store: 'board',
      kind: 'set',
      coll: 'projects',
      rowId: 'p1',
      set: [
        [['rating'], 4],
        [['updatedBy'], 'Aboud'],
      ],
    });
    expect((ops[0] as SetOp).unset).toBeUndefined();
    expect(JSON.stringify(ops)).not.toContain('updatedAt');
  });

  it('a bot-written structured ahj is never in the ops of an unrelated edit, and survives the round trip', () => {
    const ahj = { name: 'Harris County', type: 'COUNTY' as const, floodZone: 'AE', checkedAt: '2026-12-09' };
    const base = baseBoard();
    const prev = { ...base, projects: replaceRow(base.projects, { ...proj(base, 'p1'), ahj }) };
    const next = { ...prev, projects: replaceRow(prev.projects, patchProject(proj(prev, 'p1'), { rating: 4 }, 'Aboud', T1)) };
    expect(proj(next, 'p1').ahj).toEqual(ahj);
    const ops = diffStore('board', prev, next, { newId: ids });
    expect(ops).toHaveLength(1);
    expect(JSON.stringify(ops)).not.toContain('ahj');
    // Server applies it to its own copy (which has the ahj); the device merges the answer back.
    const applied = applyOps('board', prev, ops, server(T2));
    expect(proj(applied.state, 'p1')).toMatchObject({ ahj, rating: 4 });
    const merged = applyTouched('board', next, applied.touched);
    expect(proj(merged, 'p1')).toMatchObject({ ahj, rating: 4 });
    // A device that never had the ahj gets it from the same answer.
    const stale = applyTouched('board', base, applied.touched);
    expect(proj(stale, 'p1').ahj).toEqual(ahj);
  });

  it('emits updatedBy when it changes along with content', () => {
    const prev = baseBoard();
    const next = { ...prev, projects: replaceRow(prev.projects, patchProject(proj(prev, 'p2'), { rating: 2 }, 'Aboud', T1)) };
    const [op] = diffStore('board', prev, next) as SetOp[];
    expect(op.set).toEqual([
      [['rating'], 2],
      [['updatedBy'], 'Aboud'],
    ]);
  });

  it('nested plain objects become 2-key paths (changed and removed sub-keys)', () => {
    const prev = baseRecords();
    const r = prev[0];
    const nextRec = { ...r, sf: { ...r.sf, customerName: 'Alice Smyth' } as Any, updatedAt: T1 };
    delete nextRec.sf.jurisdiction;
    const ops = diffStore('records', prev, [nextRec, prev[1]]);
    expect(ops).toEqual([
      {
        id: expect.any(String),
        store: 'records',
        kind: 'set',
        coll: 'records',
        rowId: 'rec1',
        set: [[['sf', 'customerName'], 'Alice Smyth']],
        unset: [['sf', 'jurisdiction']],
      },
    ]);
  });

  it('two people editing two different team-defined sub-keys produce disjoint paths', () => {
    const prev = baseBoard();
    const p2 = proj(prev, 'p2');
    const next = { ...prev, projects: replaceRow(prev.projects, { ...p2, sfNotes: { scheduling: 'call first', ahj: 'x' } as Any }) };
    const [op] = diffStore('board', prev, next) as SetOp[];
    expect(op.set).toEqual([
      [['sfNotes', 'ahj'], 'x'],
      [['updatedBy'], 'Omar'],
    ]);
  });

  it('a removed field is an unset', () => {
    const prev = baseBoard();
    const p1 = { ...proj(prev, 'p1'), reviewer: 'Omar' };
    const withReviewer = { ...prev, projects: replaceRow(prev.projects, p1) };
    const without = { ...p1 } as Any;
    delete without.reviewer;
    const next = { ...withReviewer, projects: replaceRow(withReviewer.projects, without) };
    const [op] = diffStore('board', withReviewer, next) as SetOp[];
    expect(op.unset).toEqual([['reviewer']]);
    expect(op.set).toEqual([[['updatedBy'], 'Aboud']]);
  });

  it('a new id is a create carrying the full row', () => {
    const prev = baseBoard();
    const np = { ...newProject('New One', 'Aboud', prev.labels, T1), id: 'p9' };
    const ops = diffStore('board', prev, { ...prev, projects: [np, ...prev.projects] });
    expect(ops).toEqual([{ id: expect.any(String), store: 'board', kind: 'create', coll: 'projects', row: np }]);
  });

  it('arrays are replaced whole', () => {
    const prev = baseBoard();
    const p1 = { ...proj(prev, 'p1'), flagReasons: ['kw15'] };
    const a = { ...prev, projects: replaceRow(prev.projects, p1) };
    const b = { ...a, projects: replaceRow(a.projects, { ...p1, flagReasons: ['kw15', 'multi_story'] }) };
    const [op] = diffStore('board', a, b) as SetOp[];
    expect(op.set).toEqual([
      [['flagReasons'], ['kw15', 'multi_story']],
      [['updatedBy'], 'Aboud'],
    ]);
  });

  it('AHJ posts are child rows: create / edit, never an array replace', () => {
    const prev = baseAhjs();
    const a = prev[0];
    const edited = { ...a.posts[0], text: 'needs RSD', editedAt: T1, editedBy: 'Omar', updatedAt: T1 };
    const added = post('post9', 'new rule');
    const next = [{ ...a, name: 'Houston TX', posts: [edited, a.posts[1], added] }, prev[1]];
    const ops = diffStore('ahjs', prev, next);
    expect(ops.map((o) => o.kind)).toEqual(['set', 'childCreate', 'childSet']);
    expect(ops[0]).toMatchObject({ coll: 'ahjs', rowId: 'ahj1', set: [[['name'], 'Houston TX']] });
    expect(ops[1]).toMatchObject({ coll: 'posts', parent: 'ahj1', row: added });
    expect(ops[2]).toMatchObject({
      coll: 'posts',
      parent: 'ahj1',
      rowId: 'post1',
      set: [
        [['text'], 'needs RSD'],
        [['editedAt'], T1],
        [['editedBy'], 'Omar'],
      ],
    });
    expect(JSON.stringify(ops)).not.toContain('"posts"],');
  });

  it('an AHJ moved to Trash is set after its own post ops', () => {
    const prev = baseAhjs();
    const a = prev[0];
    const next = [{ ...a, deleted: { at: T1, by: 'Omar' }, posts: [{ ...a.posts[0], pinned: true }, a.posts[1]] }, prev[1]];
    const ops = diffStore('ahjs', prev, next);
    expect(ops.map((o) => o.kind)).toEqual(['childSet', 'set']);
  });

  it('activity: only entries not in prev, in one op', () => {
    const prev = baseBoard();
    const e1 = activityEntry('p1', 'Aboud', 'update', { rating: { old: '—', new: '4' } }, T1);
    const e2 = activityEntry('p2', 'Aboud', 'update', undefined, T2);
    const next = { ...prev, activity: [e2, e1, ...prev.activity] };
    const ops = diffStore('board', prev, next);
    expect(ops).toEqual([{ id: expect.any(String), store: 'board', kind: 'activity', entries: [e2, e1] }]);
  });

  it('prefs / rotation are single ops; a new single sets all its fields', () => {
    const prev = { ...baseBoard(), prefs: undefined };
    const next = { ...prev, prefs: nextPrefs(false, 'Omar', T1), rotation: { ...prev.rotation!, hour: '10:00', updatedAt: T1 } };
    const ops = diffStore('board', prev, next);
    expect(ops).toEqual([
      { id: expect.any(String), store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], false], [['updatedBy'], 'Omar']] },
      { id: expect.any(String), store: 'board', kind: 'single', key: 'rotation', set: [[['hour'], '10:00'], [['updatedBy'], 'Aboud']] },
    ]);
  });

  it('an updatedAt-only (or updatedAt + updatedBy only) change emits nothing', () => {
    const prev = baseBoard();
    const p1 = proj(prev, 'p1');
    const a = { ...prev, projects: replaceRow(prev.projects, { ...p1, updatedAt: T2 }) };
    expect(diffStore('board', prev, a)).toEqual([]);
    const b = { ...prev, projects: replaceRow(prev.projects, { ...p1, updatedAt: T2, updatedBy: 'Someone' }) };
    expect(diffStore('board', prev, b)).toEqual([]);
    const c = { ...prev, prefs: { ...prev.prefs!, updatedAt: T2, updatedBy: 'X' } };
    expect(diffStore('board', prev, c)).toEqual([]);
  });

  it('reference-equal fast path: same state, same collection, same row are never inspected', () => {
    const prev = baseBoard();
    expect(diffStore('board', prev, prev)).toEqual([]);
    const trap = new Proxy(proj(prev, 'p1'), {
      ownKeys() {
        throw new Error('row was inspected');
      },
      get(_t, k) {
        if (k === 'id') return 'p1';
        throw new Error(`row was read: ${String(k)}`);
      },
    });
    const a = { ...prev, projects: [trap, ...prev.projects.slice(1)] };
    // Same row reference in both → skipped; another collection changed.
    const b = { ...a, labels: [...a.labels] };
    expect(diffStore('board', a, b)).toEqual([]);
  });

  it('a row absent from next emits nothing (tombstones are field sets)', () => {
    const prev = baseBoard();
    expect(diffStore('board', prev, { ...prev, projects: prev.projects.slice(1) })).toEqual([]);
  });

  it('deterministic order: collections in order, creates before sets', () => {
    const prev = baseBoard();
    const np = { ...newProject('Z', 'Aboud', prev.labels, T1), id: 'pz' };
    const label = { ...prev.labels[0], color: '#000000' };
    const next = {
      ...prev,
      labels: replaceRow(prev.labels, label),
      projects: [...replaceRow(prev.projects, { ...proj(prev, 'p1'), rating: 5 as const }), np],
      updates: [...prev.updates, newUpdate('p1', 'hi', 'Aboud', 'note', {}, T1, 'u9')],
    };
    const ops = diffStore('board', prev, next);
    expect(ops.map((o) => `${o.kind}:${(o as Any).coll}`)).toEqual([
      'set:labels',
      'create:projects',
      'set:projects',
      'create:updates',
    ]);
    const again = diffStore('board', prev, next);
    expect(again.map((o) => ({ ...o, id: '' }))).toEqual(ops.map((o) => ({ ...o, id: '' })));
  });

  it('every emitted op passes validateOp', () => {
    const prev = baseBoard();
    const next = {
      ...prev,
      projects: replaceRow(prev.projects, { ...proj(prev, 'p1'), rating: 3 as const, f_kw: 7.2 }),
      prefs: nextPrefs(false, 'x', T1),
      activity: [activityEntry('p1', 'x', 'update', undefined, T1), ...prev.activity],
    };
    for (const op of diffStore('board', prev, next)) expect(validateOp(op, 'board')).toBeNull();
  });
});

// ---- apply: server rules ------------------------------------------------------------

describe('applyOps (server)', () => {
  it('two devices change DIFFERENT fields of one project from the same stale base → both survive', () => {
    const base = baseBoard();
    const p = proj(base, 'p1');
    const phone = { ...base, projects: replaceRow(base.projects, patchProject(p, { statusId: 'status-working' }, 'Aboud', T1)) };
    const laptop = { ...base, projects: replaceRow(base.projects, patchProject(p, { coordinator: 'Omar' }, 'Omar', T1)) };
    let s = applyOps('board', base, diffStore('board', base, phone), server(T2)).state;
    s = applyOps('board', s, diffStore('board', base, laptop), server(T3)).state;
    const out = proj(s, 'p1');
    expect(out.statusId).toBe('status-working');
    expect(out.coordinator).toBe('Omar');
    expect(out.updatedAt).toBe(T3);
  });

  it('two sub-keys of one plain-object field from two devices both survive', () => {
    const base = baseBoard();
    const p2 = proj(base, 'p2');
    const a = { ...base, projects: replaceRow(base.projects, { ...p2, sfNotes: { ...(p2.sfNotes as Any), ahj: 'A' } }) };
    const b = { ...base, projects: replaceRow(base.projects, { ...p2, sfNotes: { ...(p2.sfNotes as Any), utility: 'U' } }) };
    let s = applyOps('board', base, diffStore('board', base, a), server(T1)).state;
    s = applyOps('board', s, diffStore('board', base, b), server(T2)).state;
    expect(proj(s, 'p2').sfNotes).toEqual({ scheduling: 'call first', ahj: 'A', utility: 'U' });
  });

  it('same field twice → later application wins and the stamp increases', () => {
    const base = baseBoard();
    const r1 = applyOps('board', base, [setOp('board', 'projects', 'p1', [[['rating'], 2]])], server(T1));
    const r2 = applyOps('board', r1.state, [setOp('board', 'projects', 'p1', [[['rating'], 5]])], server(T1));
    expect(proj(r2.state, 'p1').rating).toBe(5);
    expect(proj(r1.state, 'p1').updatedAt).toBe(T1);
    expect(proj(r2.state, 'p1').updatedAt).toBe('2026-12-18T10:05:00.001Z');
  });

  it('monotonic stamp when the existing stamp is in the future', () => {
    const base = baseBoard();
    const fut = { ...base, projects: replaceRow(base.projects, { ...proj(base, 'p1'), updatedAt: FUTURE }) };
    const r = applyOps('board', fut, [setOp('board', 'projects', 'p1', [[['name'], 'X']])], server(T1));
    expect(proj(r.state, 'p1').updatedAt).toBe('2030-01-01T00:00:00.001Z');
  });

  it('create on an existing or tombstoned id → exists, nothing changes', () => {
    const base = baseBoard();
    const ops: Op[] = [
      { id: 'c1', store: 'board', kind: 'create', coll: 'projects', row: { ...proj(base, 'p1'), name: 'Overwrite' } as Any },
      { id: 'c2', store: 'board', kind: 'create', coll: 'projects', row: { ...proj(base, 'p3'), deletedAt: undefined, name: 'Back' } as Any },
    ];
    const r = applyOps('board', base, ops, server(T1));
    expect(r.results.map((x) => x.status)).toEqual(['exists', 'exists']);
    expect(r.state).toBe(base);
    expect(r.touched.rows.map((t) => t.row)).toEqual([proj(base, 'p1'), proj(base, 'p3')]);
  });

  it('create inserts with the server stamp', () => {
    const base = baseBoard();
    const row = { ...newProject('New', 'Aboud', base.labels, FUTURE), id: 'p9' };
    const r = applyOps('board', base, [{ id: 'c', store: 'board', kind: 'create', coll: 'projects', row: row as Any }], server(T1));
    expect(r.results[0].status).toBe('applied');
    expect(proj(r.state, 'p9')).toEqual({ ...row, updatedAt: T1 });
    expect(r.state.projects.slice(0, 4).every((p, i) => p === base.projects[i])).toBe(true);
  });

  it('set on a deleted project / update / request / automation / record / entry / AHJ / post → deleted, nothing changes', () => {
    const b0 = baseBoard();
    const board = {
      ...b0,
      requests: [deleteRequest(b0.requests![0], 'Aboud', T0)],
      automations: [{ ...b0.automations![0], deletedAt: T0 }],
    };
    const bOps = [
      setOp('board', 'projects', 'p3', [[['rating'], 3]]),
      setOp('board', 'updates', 'u2', [[['text'], 'edit']]),
      setOp('board', 'requests', 'r1', [[['text'], 'edit']]),
      setOp('board', 'automations', 'rule1', [[['enabled'], false]]),
    ];
    const rb = applyOps('board', board, bOps, server(T1));
    expect(rb.results.map((x) => x.status)).toEqual(['deleted', 'deleted', 'deleted', 'deleted']);
    expect(rb.state).toBe(board);
    expect(rb.touched.rows.map((t) => t.row.id)).toEqual(['p3', 'u2', 'r1', 'rule1']);

    const recs = baseRecords();
    const rr = applyOps('records', recs, [setOp('records', 'records', 'rec2', [[['notes', 'design'], 'x']])], server(T1));
    expect(rr.results[0].status).toBe('deleted');
    expect(rr.state).toBe(recs);

    const ew = baseExtra();
    const re = applyOps('extrawork', ew, [setOp('extrawork', 'entries', 'e2', [[['hours'], 5]])], server(T1));
    expect(re.results[0].status).toBe('deleted');
    expect(re.state).toBe(ew);

    const ahjs = baseAhjs();
    const ra = applyOps(
      'ahjs',
      ahjs,
      [
        setOp('ahjs', 'ahjs', 'ahj2', [[['name'], 'Dallas TX']]),
        { id: 'cs', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj1', rowId: 'post2', set: [[['text'], 'x']] },
        { id: 'cs2', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj2', rowId: 'post3', set: [[['text'], 'x']] },
        { id: 'cc', store: 'ahjs', kind: 'childCreate', coll: 'posts', parent: 'ahj2', row: post('p9', 'x') as Any },
      ],
      server(T1),
    );
    expect(ra.results.map((x) => x.status)).toEqual(['deleted', 'deleted', 'deleted', 'deleted']);
    expect(ra.state).toBe(ahjs);
    // The parent tombstone is handed back for the child ops under a deleted AHJ.
    expect(ra.touched.rows.map((t) => t.row.id)).toEqual(['ahj2']);
    expect(ra.touched.children.map((t) => t.row.id)).toEqual(['post2']);
  });

  it('a stale device re-sending the tombstone itself with another stamp is still deleted (no-op)', () => {
    const base = baseBoard();
    const r = applyOps('board', base, [setOp('board', 'projects', 'p3', [[['deletedAt'], T1]])], server(T2));
    expect(r.results[0].status).toBe('deleted');
    expect(r.state).toBe(base);
  });

  it('explicit restore works (deletedAt unset / null / "", deleted unset or null)', () => {
    const base = baseBoard();
    const r = applyOps(
      'board',
      base,
      [
        setOp('board', 'projects', 'p3', [[['rating'], 4]], [['deletedAt']]),
        setOp('board', 'updates', 'u2', [[['deleted'], null]]),
      ],
      server(T1),
    );
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied']);
    expect(proj(r.state, 'p3').deletedAt).toBeUndefined();
    expect(proj(r.state, 'p3').rating).toBe(4);
    expect(r.state.updates.find((u) => u.id === 'u2')!.deleted).toBeNull();

    const r2 = applyOps('board', base, [setOp('board', 'projects', 'p3', [[['deletedAt'], '']])], server(T1));
    expect(r2.results[0].status).toBe('applied');

    const recs = applyOps('records', baseRecords(), [setOp('records', 'records', 'rec2', [], [['deletedAt']])], server(T1));
    expect(recs.state.find((x) => x.id === 'rec2')!.deletedAt).toBeUndefined();

    const ahjs = applyOps(
      'ahjs',
      baseAhjs(),
      [
        setOp('ahjs', 'ahjs', 'ahj2', [], [['deleted']]),
        { id: 'x', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj1', rowId: 'post2', unset: [['deleted']] },
      ],
      server(T1),
    );
    expect(ahjs.results.map((x) => x.status)).toEqual(['applied', 'applied']);
    expect(ahjs.state[1].deleted).toBeUndefined();
    expect(ahjs.state[0].posts[1].deleted).toBeUndefined();
  });

  it('editing an archived project keeps archivedAt; an archived label stays archived', () => {
    const base = baseBoard();
    const labels = replaceRow(base.labels, { ...base.labels[0], archived: true, isSystem: false });
    const b = { ...base, labels };
    const r = applyOps(
      'board',
      b,
      [setOp('board', 'projects', 'p4', [[['rating'], 1]]), setOp('board', 'labels', labels[0].id, [[['color'], '#123456']])],
      server(T1),
    );
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied']);
    expect(proj(r.state, 'p4')).toMatchObject({ rating: 1, archivedAt: T0 });
    expect(r.state.labels[0]).toMatchObject({ archived: true, color: '#123456' });
  });

  it('a set that changes nothing is a noop: same state, same row, no stamp bump', () => {
    const base = baseBoard();
    const r = applyOps(
      'board',
      base,
      [setOp('board', 'projects', 'p1', [[['name'], 'Alice Smith'], [['coordinator'], '']], [['reviewer']])],
      server(T1),
    );
    expect(r.results[0].status).toBe('noop');
    expect(r.state).toBe(base);
    expect(r.touched.rows[0].row).toBe(proj(base, 'p1'));
  });

  it('a replayed op is harmless', () => {
    const base = baseBoard();
    const op = setOp('board', 'projects', 'p1', [[['rating'], 3]]);
    const r1 = applyOps('board', base, [op], server(T1));
    const r2 = applyOps('board', r1.state, [op], server(T2));
    expect(r2.results[0].status).toBe('noop');
    expect(r2.state).toBe(r1.state);
  });

  it('set on a missing row / child under a missing parent → missing', () => {
    const r = applyOps('board', baseBoard(), [setOp('board', 'projects', 'nope', [[['rating'], 3]])], server(T1));
    expect(r.results[0].status).toBe('missing');
    expect(r.touched.rows).toEqual([]);
    const a = applyOps(
      'ahjs',
      baseAhjs(),
      [
        { id: 'a', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'nope', rowId: 'post1', set: [[['text'], 'x']] },
        { id: 'b', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj1', rowId: 'nope', set: [[['text'], 'x']] },
      ],
      server(T1),
    );
    expect(a.results.map((x) => x.status)).toEqual(['missing', 'missing']);
  });

  it('child ops stamp the post only; the parent AHJ keeps its updatedAt and the legacy mergeAhjs takes the change', () => {
    const base = baseAhjs();
    const r = applyOps(
      'ahjs',
      base,
      [
        { id: 'a', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj1', rowId: 'post1', set: [[['text'], 'v2'], [['editedAt'], T1]] },
        { id: 'b', store: 'ahjs', kind: 'childCreate', coll: 'posts', parent: 'ahj1', row: post('post9', 'new') as Any },
      ],
      server(T2),
    );
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied']);
    const a = r.state[0];
    expect(a.updatedAt).toBe(T0);
    expect(a.posts[0]).toMatchObject({ text: 'v2', updatedAt: T2 });
    expect(a.posts[2]).toMatchObject({ id: 'post9', updatedAt: T2 });
    expect(a.posts[1]).toBe(base[0].posts[1]);
    expect(r.state[1]).toBe(base[1]);
    // A legacy client holding the old copy converges on the server's post.
    const merged = mergeAhjs(base, r.state);
    expect(merged[0].posts.find((p) => p.id === 'post1')!.text).toBe('v2');
    expect(merged[0].posts.find((p) => p.id === 'post9')).toBeDefined();
    expect(r.touched.children.map((c) => [c.parent, c.row.id])).toEqual([
      ['ahj1', 'post1'],
      ['ahj1', 'post9'],
    ]);
  });

  it('child create on an existing post id → exists', () => {
    const base = baseAhjs();
    const r = applyOps(
      'ahjs',
      base,
      [{ id: 'b', store: 'ahjs', kind: 'childCreate', coll: 'posts', parent: 'ahj1', row: post('post2', 'resurrect') as Any }],
      server(T1),
    );
    expect(r.results[0].status).toBe('exists');
    expect(r.state).toBe(base);
    expect(r.touched.children[0].row).toBe(base[0].posts[1]);
  });

  it('singles: created when absent, field-level set otherwise, monotonic stamp', () => {
    const base = { ...baseBoard(), prefs: undefined, rotation: { ...baseBoard().rotation!, updatedAt: FUTURE } };
    const r = applyOps(
      'board',
      base,
      [
        { id: 's1', store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], false], [['updatedBy'], 'Omar']] },
        { id: 's2', store: 'board', kind: 'single', key: 'rotation', set: [[['hour'], '11:00']] },
        { id: 's3', store: 'board', kind: 'single', key: 'rotation', set: [[['hour'], '11:00']] },
      ],
      server(T1),
    );
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'noop']);
    expect(r.state.prefs).toEqual({ autoSortByStatus: false, updatedBy: 'Omar', updatedAt: T1 });
    expect(r.state.rotation).toMatchObject({ hour: '11:00', order: ['A', 'B'], updatedAt: '2030-01-01T00:00:00.001Z' });
    expect(r.touched.singles.map((s) => s.key)).toEqual(['prefs', 'rotation']);
  });

  it('activity: union by id, existing entries never altered, newest first, capped, future at clamped', () => {
    const base = baseBoard();
    const existing = base.activity[0];
    const e1 = activityEntry('p1', 'a', 'update', undefined, T1) as Any as ActivityEntry;
    const fut = activityEntry('p1', 'a', 'update', undefined, FUTURE) as Any as ActivityEntry;
    const r = applyOps(
      'board',
      base,
      [{ id: 'a1', store: 'board', kind: 'activity', entries: [{ ...existing, actor: 'Hacker' } as Any, e1, fut, e1] }],
      server(T2),
    );
    expect(r.results[0].status).toBe('applied');
    expect(r.state.activity.map((e) => e.id)).toEqual([fut.id, e1.id, existing.id]);
    expect(r.state.activity[0].at).toBe(T2);
    expect(r.state.activity[2]).toBe(existing);
    // Local mode keeps the device's own `at`.
    const l = applyOps('board', base, [{ id: 'a1', store: 'board', kind: 'activity', entries: [fut] }], local(T2));
    expect(l.state.activity[0].at).toBe(FUTURE);
    // Nothing new → noop.
    const n = applyOps('board', base, [{ id: 'a2', store: 'board', kind: 'activity', entries: [existing as Any] }], server(T2));
    expect(n.results[0].status).toBe('noop');
    expect(n.state).toBe(base);
    // Cap.
    const many = Array.from({ length: ACTIVITY_CAP }, (_, i) => ({
      id: `m${i}`,
      at: new Date(Date.parse(T1) + i).toISOString(),
    }));
    const c = applyOps('board', base, [{ id: 'a3', store: 'board', kind: 'activity', entries: many.slice(0, 1000) }], server(T3));
    const c2 = applyOps(
      'board',
      c.state,
      [1, 2, 3, 4].map((k) => ({ id: `a${k}`, store: 'board' as const, kind: 'activity' as const, entries: many.slice(k * 1000, k * 1000 + 1000) })),
      server(T3),
    );
    expect(c2.state.activity).toHaveLength(ACTIVITY_CAP);
    expect(c2.state.activity.some((e) => e.id === existing.id)).toBe(false); // the oldest fell off
  });

  it('never mutates its inputs (deep-frozen state and ops)', () => {
    const base = deepFreeze(baseBoard());
    const ops = deepFreeze([
      setOp('board', 'projects', 'p1', [[['rating'], 4], [['sfNotes', 'x'], 'y']], [['coordinator']]),
      { id: 'c', store: 'board', kind: 'create', coll: 'projects', row: { id: 'p8', name: 'n' } },
      { id: 's', store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], false]] },
      { id: 'a', store: 'board', kind: 'activity', entries: [{ id: 'zz', at: T1 }] },
    ] as Op[]);
    expect(() => applyOps('board', base, ops, server(T2))).not.toThrow();
    const ahjs = deepFreeze(baseAhjs());
    expect(() =>
      applyOps(
        'ahjs',
        ahjs,
        [{ id: 'x', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj1', rowId: 'post1', set: [[['text'], 'q']] }],
        server(T2),
      ),
    ).not.toThrow();
  });

  it('tolerates a null state and malformed input in both modes', () => {
    for (const mode of ['server', 'local'] as const) {
      const r = applyOps(
        'board',
        null,
        [null, 7, 'x', { kind: 'set' }, { id: 'c', store: 'board', kind: 'create', coll: 'projects', row: { id: 'p1', name: 'n' } }],
        { now: T1, mode },
      );
      expect(r.results.map((x) => x.status)).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'applied']);
      expect(r.state.projects).toEqual([{ id: 'p1', name: 'n', updatedAt: T1 }]);
      expect(() => PutSchema.parse(r.state)).not.toThrow();
      const bad = applyOps('records', { not: 'an array' } as Any, [setOp('records', 'records', 'x', [[['a'], 1]])], { now: T1, mode });
      expect(bad.results[0].status).toBe('missing');
    }
  });
});

// ---- validation ----------------------------------------------------------------------

describe('validateOp', () => {
  const ok = setOp('board', 'projects', 'p1', [[['rating'], 4]]);

  it('accepts well-formed ops of every kind', () => {
    const all: Op[] = [
      ok,
      { id: 'c', store: 'board', kind: 'create', coll: 'projects', row: { id: 'p9' } },
      { id: 'cc', store: 'ahjs', kind: 'childCreate', coll: 'posts', parent: 'a', row: { id: 'x' } },
      { id: 'cs', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'a', rowId: 'x', unset: [['deleted']] },
      { id: 's', store: 'board', kind: 'single', key: 'rotation', set: [[['order'], ['a']]] },
      { id: 'a', store: 'board', kind: 'activity', entries: [{ id: 'e', at: T0 }] },
    ];
    for (const op of all) expect(validateOp(op)).toBeNull();
    expect(isValidOp(ok, 'board')).toBe(true);
  });

  it.each([
    ['not an object', 'x'],
    ['no id', { ...ok, id: '' }],
    ['unknown store', { ...ok, store: 'settings' }],
    ['unknown kind', { ...ok, kind: 'delete' }],
    ['collection of another store', { ...ok, coll: 'entries' }],
    ['path too deep', { ...ok, set: [[['a', 'b', 'c'], 1]] }],
    ['empty path', { ...ok, set: [[[], 1]] }],
    ['path not an array', { ...ok, set: [['rating', 1]] }],
    ['forbidden id', { ...ok, set: [[['id'], 'other']] }],
    ['client updatedAt (set)', { ...ok, set: [[['updatedAt'], FUTURE]] }],
    ['client updatedAt (unset)', { ...ok, set: undefined, unset: [['updatedAt']] }],
    ['__proto__ top', { ...ok, set: [[['__proto__'], {}]] }],
    ['__proto__ sub', { ...ok, set: [[['sfNotes', '__proto__'], {}]] }],
    ['constructor', { ...ok, set: [[['constructor', 'prototype'], {}]] }],
    ['prototype', { ...ok, unset: [['prototype']] }],
    ['key too long', { ...ok, set: [[['x'.repeat(MAX_KEY_LEN + 1)], 1]] }],
    ['undefined value', { ...ok, set: [[['rating'], undefined]] }],
    ['non-finite value', { ...ok, set: [[['rating'], Infinity]] }],
    ['function value', { ...ok, set: [[['rating'], () => 1]] }],
    ['too many fields', { ...ok, set: Array.from({ length: MAX_FIELDS_PER_OP + 1 }, (_, i) => [[`k${i}`], i]) }],
    ['posts path on an AHJ', { id: 'x', store: 'ahjs', kind: 'set', coll: 'ahjs', rowId: 'a', set: [[['posts'], []]] }],
    ['child op outside ahjs', { id: 'x', store: 'board', kind: 'childSet', coll: 'posts', parent: 'a', rowId: 'b' }],
    ['create without row id', { id: 'c', store: 'board', kind: 'create', coll: 'projects', row: { name: 'x' } }],
    ['activity entry without at', { id: 'a', store: 'board', kind: 'activity', entries: [{ id: 'e' }] }],
    ['single on another key', { id: 's', store: 'board', kind: 'single', key: 'settings', set: [] }],
    ['__proto__ inside a value', { ...ok, set: [[['sfNotes'], JSON.parse('{"__proto__":{"polluted":1}}')]] }],
  ])('rejects %s', (_name, op) => {
    expect(validateOp(op)).not.toBeNull();
  });

  it('rejects an op for another store when a store is given; one invalid op does not block the batch', () => {
    expect(validateOp(ok, 'records')).toMatch(/store/);
    const r = applyOps('board', baseBoard(), [{ ...ok, set: [[['updatedAt'], FUTURE]] }, ok], server(T1));
    expect(r.results.map((x) => x.status)).toEqual(['invalid', 'applied']);
    expect(r.results[0].reason).toBeTruthy();
    expect(proj(r.state, 'p1').updatedAt).toBe(T1);
  });

  it('a prototype-pollution attempt does not pollute Object.prototype', () => {
    const evil = JSON.parse(
      `[{"id":"e1","store":"board","kind":"set","coll":"projects","rowId":"p1","set":[[["__proto__","polluted"],1]]},
        {"id":"e2","store":"board","kind":"set","coll":"projects","rowId":"p1","set":[[["sfNotes"],{"__proto__":{"polluted":1}}]]},
        {"id":"e3","store":"board","kind":"create","coll":"projects","row":{"id":"px","__proto__":{"polluted":1}}},
        {"id":"e4","store":"board","kind":"single","key":"prefs","set":[[["constructor","prototype"],{"polluted":1}]]},
        {"id":"e5","store":"board","kind":"activity","entries":[{"id":"__proto__","at":"x"}]}]`,
    );
    const r = applyOps('board', baseBoard(), evil, server(T1));
    expect(r.results.map((x) => x.status)).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'invalid']);
    expect(({} as Any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });
});

// ---- round trips ------------------------------------------------------------------------

describe('round trip: applyOps(prev, diffStore(prev, next)) ≡ next (ignoring updatedAt)', () => {
  it('board', () => {
    const prev = baseBoard();
    const p1 = proj(prev, 'p1');
    const p2 = proj(prev, 'p2');
    const p2b = { ...patchProject(p2, { coordinator: 'Omar', flagReasons: ['kw15'], f_kw: 9.5 }, 'Omar', T1) } as Any;
    p2b.sfNotes = { ahj: 'new' };
    const next: BoardState = {
      ...prev,
      projects: [
        patchProject(p1, { rating: 5, deletedAt: T1 }, 'Aboud', T1),
        p2b,
        patchProject(proj(prev, 'p3'), { deletedAt: undefined }, 'Aboud', T1),
        proj(prev, 'p4'),
        { ...newProject('Eve New', 'Aboud', prev.labels, T1), id: 'p5' },
      ],
      labels: replaceRow(prev.labels, { ...prev.labels[1], name: 'Finished', updatedAt: T1 }),
      updates: [editUpdate(prev.updates[0], 'edited', 'Omar', T1), prev.updates[1], newUpdate('p2', 'new', 'Omar', 'note', {}, T1, 'u3')],
      requests: [deleteRequest(prev.requests![0], 'Omar', T1)],
      automations: [{ ...prev.automations![0], enabled: false, condition: { coordinator: 'Omar' }, updatedAt: T1 }],
      columnPerms: setPerm(prev.columnPerms, 'rating', { hiddenFor: ['khaled'] }, 'Aboud', T1),
      fields: [{ ...prev.fields![0], deletedAt: T1, updatedAt: T1 }],
      rotation: { ...prev.rotation!, order: ['B', 'A'], updatedAt: T1 },
      rotationOverrides: [...prev.rotationOverrides!, { id: '2026-12-25', person: 'A', updatedAt: T1, updatedBy: 'A' }],
      prefs: nextPrefs(false, 'Omar', T1),
      activity: [activityEntry('p2', 'Omar', 'update', { coordinator: { old: '—', new: 'Omar' } }, T1), ...prev.activity],
    };
    const ops = diffStore('board', prev, next);
    const out = applyOps('board', prev, ops, server(T2));
    expect(out.results.every((r) => r.status === 'applied')).toBe(true);
    expect(norm('board', out.state)).toEqual(norm('board', next));
    // Untouched rows keep identity.
    expect(proj(out.state, 'p4')).toBe(proj(prev, 'p4'));
    expect(out.state.labels[0]).toBe(prev.labels[0]);
    // Same in local mode.
    expect(norm('board', applyOps('board', prev, ops, local(T2)).state)).toEqual(norm('board', next));
  });

  it('records', () => {
    const prev = baseRecords();
    const r = prev[0];
    const fresh = { ...blankRecord('Omar', settings), id: 'rec3' };
    const next: PostRecord[] = [
      {
        ...r,
        sf: { ...r.sf, customerName: 'Alice B. Smith', utility: 'CenterPoint' } as Any,
        notes: { ...r.notes, design: 'moved array to south roof' },
        level: 2,
        tags: [...r.tags, '#extra'],
        usePolished: { design: false },
        internalNotes: 'call HO',
        updatedAt: T1,
      },
      { ...prev[1], deletedAt: undefined, updatedAt: T1 },
      fresh,
    ];
    const ops = diffStore('records', prev, next);
    const out = applyOps('records', prev, ops, server(T2));
    expect(norm('records', out.state)).toEqual(norm('records', next));
  });

  it('extrawork', () => {
    const prev = baseExtra();
    const e1 = patchEntry(prev.entries[0], { hours: 3.5, description: ' longer day ', dayTypeOverride: 'holiday' }, T1);
    const e3 = { ...newEntry({ username: 'omar', person: 'Omar' }, { dateIso: '2026-12-15', hours: 1, description: 'y', dayTypeOverride: null }, T1), id: 'e3' };
    const next = { entries: [e1, patchEntry(prev.entries[1], { deletedAt: undefined }, T1), e3] };
    const out = applyOps('extrawork', prev, diffStore('extrawork', prev, next), server(T2));
    expect(norm('extrawork', out.state)).toEqual(norm('extrawork', next));
  });

  it('ahjs', () => {
    const prev = baseAhjs();
    const [a, b] = prev;
    const next: Ahj[] = [
      {
        ...a,
        aliases: [...a.aliases, 'Houston TX'],
        posts: [
          { ...a.posts[0], text: 'edited', history: [{ text: a.posts[0].text, at: T1, by: 'Omar' }], editedAt: T1, editedBy: 'Omar', updatedAt: T1 },
          { ...a.posts[1], deleted: undefined, updatedAt: T1 },
          post('post7', 'brand new', { category: 'Setbacks' }),
        ],
        updatedAt: T1,
      },
      { ...b, deleted: undefined, name: 'Dallas County', updatedAt: T1 },
      { id: 'ahj3', name: 'Austin', aliases: [], posts: [post('post8', 'first')], kind: 'utility', updatedAt: T1, schemaVersion: 1 },
    ];
    const ops = diffStore('ahjs', prev, next);
    const out = applyOps('ahjs', prev, ops, server(T2));
    expect(out.results.every((r) => r.status === 'applied')).toBe(true);
    expect(norm('ahjs', out.state)).toEqual(norm('ahjs', next));
  });
});

// ---- rebase ---------------------------------------------------------------------------------

describe('rebase: applyOps(serverSnapshot, queue, local)', () => {
  it("keeps another device's change to a different field and re-applies ours", () => {
    const base = baseBoard();
    const mine = { ...base, projects: replaceRow(base.projects, patchProject(proj(base, 'p1'), { rating: 4 }, 'Aboud', T1)) };
    const queue = diffStore('board', base, mine);
    // Meanwhile another device changed the coordinator on the server.
    const snapshot = applyOps('board', base, [setOp('board', 'projects', 'p1', [[['coordinator'], 'Omar'], [['updatedBy'], 'Omar']])], server(T2)).state;
    const view = applyOps('board', snapshot, queue, local(T3));
    expect(proj(view.state, 'p1')).toMatchObject({ rating: 4, coordinator: 'Omar', updatedBy: 'Aboud' });
    // A row deleted elsewhere is not resurrected by our queued edit.
    const snap2 = applyOps('board', base, [setOp('board', 'projects', 'p1', [[['deletedAt'], T2]])], server(T2)).state;
    const v2 = applyOps('board', snap2, queue, local(T3));
    expect(v2.results[0].status).toBe('deleted');
    expect(proj(v2.state, 'p1').rating).toBeNull();
    expect(proj(v2.state, 'p1').deletedAt).toBe(T2);
  });
});

// ---- applyTouched ------------------------------------------------------------------------------

describe('applyTouched', () => {
  it('patches authoritative rows in by id, inserts new ones, keeps identity of equal rows', () => {
    const client = baseBoard();
    const serverRes = applyOps(
      'board',
      client,
      [
        setOp('board', 'projects', 'p1', [[['rating'], 3]]),
        setOp('board', 'projects', 'p3', [[['rating'], 3]]), // deleted → tombstone handed back
        { id: 'c', store: 'board', kind: 'create', coll: 'projects', row: { id: 'p9', name: 'x' } },
        { id: 's', store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], false]] },
        { id: 'a', store: 'board', kind: 'activity', entries: [{ id: 'act9', at: FUTURE }] },
      ],
      server(T1),
    );
    const wire = JSON.parse(JSON.stringify(serverRes.touched));
    const patched = applyTouched('board', client, wire);
    expect(proj(patched, 'p1')).toEqual(proj(serverRes.state, 'p1'));
    expect(proj(patched, 'p9')).toEqual({ id: 'p9', name: 'x', updatedAt: T1 });
    expect(proj(patched, 'p3')).toBe(proj(client, 'p3')); // JSON-equal → same reference
    expect(proj(patched, 'p2')).toBe(proj(client, 'p2'));
    expect(patched.prefs).toEqual({ autoSortByStatus: false, updatedAt: T1, updatedBy: 'Aboud' });
    expect(patched.activity[0]).toEqual({ id: 'act9', at: T1 }); // the server's clamped copy
    expect(norm('board', patched)).toEqual(norm('board', serverRes.state));
    // Patching the same answer again changes nothing.
    expect(applyTouched('board', patched, wire)).toBe(patched);
    expect(applyTouched('board', client, null)).toBe(client);
  });

  it('children: replace / insert under the parent; skipped when the parent is unknown', () => {
    const client = baseAhjs();
    const r = applyOps(
      'ahjs',
      client,
      [
        { id: 'a', store: 'ahjs', kind: 'childSet', coll: 'posts', parent: 'ahj1', rowId: 'post1', set: [[['pinned'], true]] },
        { id: 'b', store: 'ahjs', kind: 'childCreate', coll: 'posts', parent: 'ahj1', row: post('post9', 'n') as Any },
      ],
      server(T1),
    );
    const patched = applyTouched('ahjs', client, JSON.parse(JSON.stringify(r.touched)));
    expect(norm('ahjs', patched)).toEqual(norm('ahjs', r.state));
    expect(patched[0].posts[0].updatedAt).toBe(T1);
    expect(patched[1]).toBe(client[1]);
    const orphan = applyTouched('ahjs', client, { children: [{ parent: 'nope', coll: 'posts', row: { id: 'z' } }] });
    expect(orphan).toBe(client);
  });

  it('records and extrawork', () => {
    const recs = baseRecords();
    const row = { ...recs[0], level: 3, updatedAt: T2 } as Any;
    const out = applyTouched('records', recs, { rows: [{ coll: 'records', row }] });
    expect(out[0]).toBe(row);
    expect(out[1]).toBe(recs[1]);
    const ew = baseExtra();
    const e = applyTouched('extrawork', ew, { rows: [{ coll: 'entries', row: { id: 'e7', hours: 1 } }, { coll: 'projects', row: { id: 'x' } }] });
    expect(e.entries.map((x) => x.id)).toEqual(['e1', 'e2', 'e7']);
  });
});

// ---- legacy compatibility --------------------------------------------------------------------

describe('legacy compatibility of a server-mode result', () => {
  it('passes the strict PutSchema and wins newest-wins merges on both sides', () => {
    const base = baseBoard();
    const legacyLocal = JSON.parse(JSON.stringify(base)) as BoardState; // a legacy client's cache
    // The legacy client's row carries a FAST clock stamp.
    legacyLocal.projects = replaceRow(legacyLocal.projects, { ...proj(legacyLocal, 'p1'), updatedAt: '2026-12-18T10:20:00.000Z' });
    const serverBase = { ...base, projects: replaceRow(base.projects, proj(legacyLocal, 'p1')) };
    const ops: Op[] = [
      setOp('board', 'projects', 'p1', [[['rating'], 5], [['sfNotes', 'ahj'], 'x']]),
      { id: 'c', store: 'board', kind: 'create', coll: 'projects', row: { ...newProject('N', 'Aboud', base.labels, T1), id: 'p9' } as Any },
      { id: 'cc', store: 'board', kind: 'create', coll: 'requests', row: { ...newRequest('t', 'p1', 'Aboud', T1), id: 'r2' } as Any },
      { id: 's', store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], false]] },
      { id: 'a', store: 'board', kind: 'activity', entries: [activityEntry('p1', 'Aboud', 'update', undefined, T1) as Any] },
    ];
    const out = applyOps('board', serverBase, ops, server(T1)).state;
    expect(() => PutSchema.parse(out)).not.toThrow();
    const row = proj(out, 'p1');
    expect(row.updatedAt > '2026-12-18T10:20:00.000Z').toBe(true);
    // Legacy client pulls the server board.
    const merged = mergeBoard(legacyLocal, out);
    expect(proj(merged, 'p1')).toEqual(row);
    expect(proj(merged, 'p9')).toBeDefined();
    expect(merged.prefs!.autoSortByStatus).toBe(false);
    // Legacy client PUTs its stale copy: the server merge keeps the op result.
    const putBody = PutSchema.parse(legacyLocal) as BoardBlob;
    const serverMerged = serverMergeBoard(out as unknown as BoardBlob, putBody);
    expect(serverMerged.projects.find((p) => p.id === 'p1')).toEqual(row);
    expect(serverMerged.prefs).toEqual(out.prefs);
  });
});

// ---- coalesce -----------------------------------------------------------------------------------

describe('coalesceInto', () => {
  it('merges a later set into an unfrozen set of the same row; later value wins; fresh id', () => {
    const a = setOp('board', 'projects', 'p1', [[['rating'], 1], [['name'], 'A']]);
    const b = setOp('board', 'projects', 'p1', [[['rating'], 2]], [['reviewer']]);
    const q = coalesceInto([a], b, 0);
    expect(q).toHaveLength(1);
    expect(q[0].id).not.toBe(a.id);
    expect(q[0]).toMatchObject({ set: [[['name'], 'A'], [['rating'], 2]], unset: [['reviewer']] });
  });

  it('a set after an unset of the same path cancels the unset, and vice versa', () => {
    const a = setOp('board', 'projects', 'p1', [], [['reviewer']]);
    const b = setOp('board', 'projects', 'p1', [[['reviewer'], 'Omar']]);
    const q = coalesceInto([a], b, 0) as SetOp[];
    expect(q[0].set).toEqual([[['reviewer'], 'Omar']]);
    expect(q[0].unset).toBeUndefined();
    const c = setOp('board', 'projects', 'p1', [], [['reviewer']]);
    const q2 = coalesceInto(q, c, 0) as SetOp[];
    expect(q2[0].unset).toEqual([['reviewer']]);
    expect(q2[0].set).toBeUndefined();
  });

  it('a sub-key write after a whole-field write folds into the value', () => {
    const a = setOp('board', 'projects', 'p1', [[['sfNotes'], { a: 1 }]]);
    const b = setOp('board', 'projects', 'p1', [[['sfNotes', 'b'], 2]]);
    expect((coalesceInto([a], b, 0)[0] as SetOp).set).toEqual([[['sfNotes'], { a: 1, b: 2 }]]);
    expect((a as SetOp).set).toEqual([[['sfNotes'], { a: 1 }]]); // not mutated
  });

  it('frozen ops are never modified; ops on other rows commute; related ops in between block', () => {
    const a = setOp('board', 'projects', 'p1', [[['rating'], 1]]);
    const other = setOp('board', 'projects', 'p2', [[['rating'], 1]]);
    const b = setOp('board', 'projects', 'p1', [[['rating'], 2]]);
    const frozen = coalesceInto([a, other], b, 1);
    expect(frozen).toHaveLength(3);
    expect(frozen[0]).toBe(a);
    expect(frozen[1]).toBe(other);
    const merged = coalesceInto([a, other], b, 0);
    expect(merged).toHaveLength(2);
    expect(merged[1]).toBe(other);
    // A delete in between: not merged.
    const del = setOp('board', 'projects', 'p1', [[['deletedAt'], T1]]);
    expect(coalesceInto([a, del], b, 0)).toHaveLength(3);
    expect(coalesceInto([del], b, 0)).toHaveLength(2);
    // Other store: unrelated.
    expect(coalesceInto([setOp('records', 'records', 'p1', [[['a'], 1]])], b, 0)).toHaveLength(2);
  });

  it('creates are never merged; sets fold into a create only with foldIntoCreate', () => {
    const c: Op = { id: 'c', store: 'records', kind: 'create', coll: 'records', row: { id: 'r9', notes: { design: '' } } };
    const s1 = setOp('records', 'records', 'r9', [[['notes', 'design'], 'a']]);
    const s2 = setOp('records', 'records', 'r9', [[['notes', 'design'], 'ab']]);
    let q = coalesceInto([c], s1, 0);
    q = coalesceInto(q, s2, 0);
    expect(q).toHaveLength(2); // create + one merged set: an offline hour of typing stays two ops
    expect((q[1] as SetOp).set).toEqual([[['notes', 'design'], 'ab']]);
    const f = coalesceInto([c], s1, 0, { foldIntoCreate: true });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: 'create', row: { id: 'r9', notes: { design: 'a' } } });
    expect(coalesceInto([c], c, 0)).toHaveLength(2);
  });

  it('activity ops merge (union by id); singles merge per key', () => {
    const a1: Op = { id: 'a1', store: 'board', kind: 'activity', entries: [{ id: 'x', at: T0 }] };
    const a2: Op = { id: 'a2', store: 'board', kind: 'activity', entries: [{ id: 'x', at: T1 }, { id: 'y', at: T1 }] };
    const q = coalesceInto([a1], a2, 0);
    expect(q).toHaveLength(1);
    expect((q[0] as Any).entries).toEqual([{ id: 'x', at: T0 }, { id: 'y', at: T1 }]);
    const s1: Op = { id: 's1', store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], true]] };
    const s2: Op = { id: 's2', store: 'board', kind: 'single', key: 'prefs', set: [[['autoSortByStatus'], false]] };
    const s3: Op = { id: 's3', store: 'board', kind: 'single', key: 'rotation', set: [[['hour'], '1']] };
    expect(coalesceInto([s1], s2, 0)).toHaveLength(1);
    expect(coalesceInto([s1], s3, 0)).toHaveLength(2);
  });

  it('does not merge past the bounds or with an invalid op', () => {
    const big = setOp('board', 'projects', 'p1', Array.from({ length: MAX_FIELDS_PER_OP }, (_, i) => [[`k${i}`], i]));
    expect(coalesceInto([big], setOp('board', 'projects', 'p1', [[['extra'], 1]]), 0)).toHaveLength(2);
    const bad = setOp('board', 'projects', 'p1', [[['updatedAt'], T1]]);
    expect(coalesceInto([bad], setOp('board', 'projects', 'p1', [[['rating'], 1]]), 0)).toHaveLength(2);
  });

  // ---- randomised equivalence ----------------------------------------------------

  function rng(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const VALUES: unknown[] = [1, 2, 'x', '', null, true, [1, 2], { x: 1 }, { x: 2, y: 3 }, {}];
  const KEYS = ['a', 'b', 'c', 'archivedAt'];
  const SUBS = ['x', 'y'];

  function randFields(r: () => number, tomb: string, tombValues: unknown[]) {
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    const set: Any[] = [];
    const unset: Any[] = [];
    const n = 1 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) {
      const roll = r();
      if (roll < 0.1) {
        if (r() < 0.5) set.push([[tomb], pick(tombValues)]);
        else unset.push([tomb]);
        continue;
      }
      const path = r() < 0.4 ? [pick(KEYS), pick(SUBS)] : [pick(KEYS)];
      if (r() < 0.25) unset.push(path);
      else set.push([path, pick(VALUES)]);
    }
    return { ...(set.length ? { set } : {}), ...(unset.length ? { unset } : {}) };
  }

  function randBoardOp(r: () => number, createOnce: Set<string> | null): Op {
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    const roll = r();
    const rowId = pick(['p1', 'p2', 'p3', 'p4', 'n1', 'n2', 'n3']);
    if (roll < 0.12) {
      let id = pick(['n1', 'n2', 'n3', 'p1']);
      if (createOnce) {
        id = ['n1', 'n2', 'n3'].find((x) => !createOnce.has(x)) ?? 'n1';
        if (createOnce.has(id)) return { id: ids(), store: 'board', kind: 'activity', entries: [{ id: `e${ids()}`, at: T1 }] };
        createOnce.add(id);
      }
      const row: Any = { id, a: pick(VALUES) };
      if (r() < 0.3) row.b = { x: 1 };
      return { id: ids(), store: 'board', kind: 'create', coll: 'projects', row };
    }
    if (roll < 0.2) {
      return { id: ids(), store: 'board', kind: 'single', key: pick(['prefs', 'rotation'] as const), ...randFields(r, 'zz', ['q']) };
    }
    if (roll < 0.27) {
      const n = 1 + Math.floor(r() * 3);
      return {
        id: ids(),
        store: 'board',
        kind: 'activity',
        entries: Array.from({ length: n }, () => ({ id: pick(['e1', 'e2', 'e3', 'e4']), at: pick([T0, T1, T2]), k: pick(VALUES) as Any })),
      };
    }
    return { id: ids(), store: 'board', kind: 'set', coll: 'projects', rowId, ...randFields(r, 'deletedAt', [T1, null, '']) } as Op;
  }

  function randAhjOp(r: () => number): Op {
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    const parent = pick(['ahj1', 'ahj2', 'ahjX']);
    const roll = r();
    const tombs = [{ at: T1, by: 'u' }, null];
    if (roll < 0.25) return { id: ids(), store: 'ahjs', kind: 'set', coll: 'ahjs', rowId: parent, ...randFields(r, 'deleted', tombs) } as Op;
    if (roll < 0.35)
      return { id: ids(), store: 'ahjs', kind: 'childCreate', coll: 'posts', parent, row: { id: pick(['post1', 'post9']), text: 't' } };
    return {
      id: ids(),
      store: 'ahjs',
      kind: 'childSet',
      coll: 'posts',
      parent,
      rowId: pick(['post1', 'post2', 'post3', 'post9']),
      ...randFields(r, 'deleted', tombs),
    } as Op;
  }

  function boardBase(r: () => number): BoardState {
    const b = baseBoard();
    // Give rows plain-object / array / primitive values under the random keys.
    const projects = b.projects.map((p) => ({ ...p, a: VALUES[Math.floor(r() * VALUES.length)], b: { x: 1 } }) as Any);
    return { ...b, projects, prefs: r() < 0.5 ? undefined : b.prefs };
  }

  function check(store: DeltaStore, base: Any, raw: Op[], r: () => number, foldIntoCreate = false) {
    let q: Op[] = [];
    let frozen = 0;
    for (const op of raw) {
      if (r() < 0.2) frozen = Math.min(q.length, frozen + 1 + Math.floor(r() * 2));
      const before = q;
      q = coalesceInto(q, op, frozen, { foldIntoCreate });
      for (let i = 0; i < frozen; i++) expect(q[i]).toBe(before[i]);
      expect(q.length === before.length || q.length === before.length + 1).toBe(true);
    }
    for (const mode of ['server', 'local'] as const) {
      const a = applyOps(store as Any, base, raw, { now: T2, mode }).state;
      const b = applyOps(store as Any, base, q, { now: T2, mode }).state;
      expect(norm(store, b)).toEqual(norm(store, a));
    }
    return raw.length - q.length;
  }

  it('randomised: board queues give the same final state coalesced or not', () => {
    let saved = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed);
      const base = boardBase(r);
      const raw = Array.from({ length: 2 + Math.floor(r() * 14) }, () => randBoardOp(r, null));
      saved += check('board', base, raw, r);
    }
    expect(saved).toBeGreaterThan(200); // the merge actually happens a lot
  });

  it('randomised: AHJ queues (rows + child posts + tombstones) give the same final state', () => {
    let saved = 0;
    for (let seed = 1000; seed <= 1400; seed++) {
      const r = rng(seed);
      const raw = Array.from({ length: 2 + Math.floor(r() * 14) }, () => randAhjOp(r));
      saved += check('ahjs', baseAhjs(), raw, r);
    }
    expect(saved).toBeGreaterThan(200);
  });

  it('randomised: foldIntoCreate is equivalent when every create inserts a fresh id once', () => {
    for (let seed = 2000; seed <= 2300; seed++) {
      const r = rng(seed);
      const once = new Set<string>();
      const raw = Array.from({ length: 2 + Math.floor(r() * 14) }, () => randBoardOp(r, once));
      check('board', boardBase(r), raw, r, true);
    }
  });

  it('randomised: diff → coalesce → apply reproduces the final state of a sequence of edits', () => {
    for (let seed = 3000; seed <= 3100; seed++) {
      const r = rng(seed);
      const start = boardBase(r);
      let cur = start;
      let q: Op[] = [];
      for (let step = 0; step < 8; step++) {
        const op = randBoardOp(r, null);
        if (op.kind === 'activity') continue;
        const next = applyOps('board', cur, [op], local(T1)).state;
        for (const d of diffStore('board', cur, next)) q = coalesceInto(q, d, 0);
        cur = next;
      }
      expect(norm('board', applyOps('board', start, q, server(T2)).state)).toEqual(norm('board', cur));
    }
  });
});

// Keep the type map honest for callers.
const _typecheck: DeltaStateMap['extrawork'] = baseExtra();
void _typecheck;
