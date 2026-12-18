// lib/boardEdit — the one edit path both boards share (Phase 0 item 0.10,
// 2026-12-18). These pin the STEPS; the boards' own tests pin the glue.

import { describe, expect, it } from 'vitest';
import type { AutomationRule, BoardLabel, BoardProject, BoardState, ProjectRequest } from '../board/types';
import { ACTOR, newRule } from './automations';
import { newProject, seedLabels } from './board';
import {
  applyProjectEdit,
  createProjectOnBoard,
  editGate,
  gatedEditPatch,
  mergedEditPatch,
  ruleGateCopy,
} from './boardEdit';
import { newUpdate, waitingPatch } from './updates';

const T0 = '2026-12-01T10:00:00.000Z';
const NOW = '2026-12-18T09:00:00.000Z';

const label = (id: string, name: string, over: Partial<BoardLabel> = {}): BoardLabel => ({
  id,
  columnKey: 'status',
  name,
  color: '#FDAB3D',
  sortOrder: 100,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: T0,
  ...over,
});

const LABELS: BoardLabel[] = [
  ...seedLabels(),
  label('s-installed', 'Installed'),
  label('s-pu', 'Pending Update'),
  label('s-ready', 'Ready to submit'),
];

const rule = (over: Partial<AutomationRule> = {}): AutomationRule => ({
  ...newRule('Aboud Yousef', T0),
  id: over.id ?? 'r1',
  trigger: { kind: 'status-to', statusId: 's-installed' },
  action: { kind: 'set-phase', phaseId: 'phase-schedule' },
  ...over,
});

const row = (over: Partial<BoardProject> = {}): BoardProject => ({
  ...newProject('Martha Thompson', 'Aboud Yousef', LABELS, T0),
  id: 'p1',
  ...over,
});

const boardWith = (rules: AutomationRule[], projects: BoardProject[] = [row()], extra: Partial<BoardState> = {}): BoardState => ({
  projects,
  labels: LABELS,
  activity: [],
  updates: [],
  automations: rules,
  ...extra,
});

describe('applyProjectEdit', () => {
  it('merges a rule follow-up into the SAME write, with one field-change entry', () => {
    const b = boardWith([rule()]);
    const out = applyProjectEdit(b, b.projects[0], { statusId: 's-installed' }, 'Omar Rajab', { now: NOW });
    expect(out.patched).toMatchObject({ statusId: 's-installed', phaseId: 'phase-schedule', updatedBy: 'Omar Rajab' });
    expect(out.board.projects[0]).toBe(out.patched);
    expect(out.board.activity).toHaveLength(1);
    expect(Object.keys(out.board.activity[0].changes ?? {}).sort()).toEqual(['phaseId', 'statusId']);
    expect(out.rules.map((r) => r.id)).toEqual(['r1']);
  });

  it('posts a rule update, with its own activity entry AFTER the field change', () => {
    const b = boardWith([
      rule({ id: 'post', action: { kind: 'post-update', text: 'Book the inspection' } }),
    ]);
    const out = applyProjectEdit(b, b.projects[0], { statusId: 's-installed' }, 'Omar Rajab', { now: NOW });
    expect(out.posts).toHaveLength(1);
    expect(out.board.updates).toMatchObject([{ projectId: 'p1', text: 'Book the inspection', kind: 'note', by: 'Omar Rajab' }]);
    expect(out.board.activity.map((a) => a.action)).toEqual(['update', 'update-post']);
  });

  it('postRuleUpdates: false keeps the follow-ups but posts nothing', () => {
    const b = boardWith([rule(), rule({ id: 'post', action: { kind: 'post-update', text: 'hi there' } })]);
    const out = applyProjectEdit(b, b.projects[0], { statusId: 's-installed' }, 'Omar', { postRuleUpdates: false });
    expect(out.patched.phaseId).toBe('phase-schedule');
    expect(out.board.updates).toEqual([]);
  });

  it('rules: [] is a plain write — nothing fires even when a rule matches', () => {
    const b = boardWith([rule()]);
    const out = applyProjectEdit(b, b.projects[0], { statusId: 's-installed' }, 'Omar', { rules: [] });
    expect(out.patched.phaseId).toBeNull();
    expect(out.rules).toEqual([]);
  });

  it('still seeds the Pre-Design sub-status — also when a RULE is what moved the row there', () => {
    const b = boardWith([rule({ action: { kind: 'set-status', statusId: 'status-predesign' } })]);
    const direct = applyProjectEdit(b, b.projects[0], { statusId: 'status-predesign' }, 'Omar', { rules: [] });
    expect(direct.patched.preDesignStatusId).toBe('predesign-working');
    const viaRule = applyProjectEdit(b, b.projects[0], { statusId: 's-installed' }, 'Omar');
    expect(viaRule.patched).toMatchObject({ statusId: 'status-predesign', preDesignStatusId: 'predesign-working' });
  });

  it('still clears the wait when the row leaves a waiting status', () => {
    const waiting = row({ statusId: 's-pu', waitingOn: 'the city', waitingSince: T0 });
    const b = boardWith([], [waiting]);
    const out = applyProjectEdit(b, waiting, { statusId: 's-installed' }, 'Omar');
    expect(out.patched.waitingOn).toBeUndefined();
    expect(out.patched.waitingSince).toBeUndefined();
    expect('waitingOn' in out.merged).toBe(true);
  });

  it('writes a gate note + its log entry in the order the desktop always did', () => {
    const b = boardWith([]);
    const note = newUpdate('p1', 'waiting on the AHJ', 'Omar', 'status');
    const post = { id: 'log-post', projectId: 'p1', actor: 'Omar', action: 'update-post', at: NOW } as const;
    const out = applyProjectEdit(b, b.projects[0], { statusId: 's-pu' }, 'Omar', { rules: [], withUpdate: note, alsoLog: post });
    expect(out.board.updates).toEqual([note]);
    expect(out.board.activity.map((a) => a.action)).toEqual(['update', 'update-post']);
    expect(out.board.activity[1]).toBe(post);
  });

  it('honours an explicit activity entry instead of the computed one', () => {
    const b = boardWith([]);
    const mine = { id: 'arch', projectId: 'p1', actor: 'Omar', action: 'archive', at: NOW } as const;
    const out = applyProjectEdit(b, b.projects[0], { archivedAt: NOW }, 'Omar', { rules: [], activity: mine });
    expect(out.board.activity).toEqual([mine]);
  });
});

describe('createProjectOnBoard', () => {
  it('fires "when a project is added" rules: follow-ups in the row, posts on the thread', () => {
    const b = boardWith(
      [
        rule({ id: 'mine', trigger: { kind: 'project-created' }, action: { kind: 'set-coordinator', person: ACTOR } }),
        rule({ id: 'hello', trigger: { kind: 'project-created' }, action: { kind: 'post-update', text: 'Welcome aboard' } }),
        rule({ id: 'not-me' }), // a status rule — must not fire on create
      ],
      [],
    );
    const out = createProjectOnBoard(b, '  New   Customer ', 'Omar Rajab', NOW);
    expect(out.project).toMatchObject({ name: 'New Customer', coordinator: 'Omar Rajab', statusId: 'status-new', phaseId: null });
    expect(out.board.projects).toEqual([out.project]);
    expect(out.board.updates).toMatchObject([{ projectId: out.project.id, text: 'Welcome aboard' }]);
    expect(out.board.activity.map((a) => a.action)).toEqual(['create', 'update-post']);
    expect(out.board.activity[0].changes).toEqual({ name: { old: '—', new: 'New Customer' } });
    expect(out.rules.map((r) => r.id)).toEqual(['mine', 'hello']);
  });

  it('with no rules it is a plain unassigned row', () => {
    const out = createProjectOnBoard(boardWith([], []), 'Plain', 'Omar');
    expect(out.project.coordinator).toBe('');
    expect(out.posts).toEqual([]);
  });
});

describe('editGate — one order for both boards', () => {
  const gateRule = rule({ id: 'g', trigger: { kind: 'status-to', statusId: 's-ready' }, action: { kind: 'require-note' } });
  const ratingGateRule = rule({ id: 'gr', trigger: { kind: 'rating-at-least', rating: 4 }, action: { kind: 'require-note' } });
  const openReq: ProjectRequest = { id: 'q1', projectId: 'p1', text: 'swap the panel', addedBy: 'x', addedAt: T0, updatedAt: T0 };

  it('nothing to ask → null', () => {
    const b = boardWith([rule()]);
    expect(editGate(b, b.projects[0], { statusId: 's-installed' }, 'Omar')).toBeNull();
    expect(editGate(b, b.projects[0], { rating: 2 }, 'Omar')).toBeNull();
  });

  it('rating reason beats a team rule on the same change', () => {
    const b = boardWith([ratingGateRule]);
    const g = editGate(b, b.projects[0], { rating: 5 }, 'Omar');
    expect(g).toMatchObject({ type: 'rating', stars: 5, kind: 'rating' });
    expect(g!.rules.map((r) => r.id)).toEqual(['gr']);
  });

  it('open Slack requests beat a "needs a note" status and a team rule', () => {
    const b = boardWith([gateRule], [row()], { requests: [openReq] });
    expect(editGate(b, b.projects[0], { statusId: 's-ready' }, 'Omar')).toMatchObject({ type: 'requests', open: [openReq] });
  });

  it('a "needs a note" status beats a team rule', () => {
    const b = boardWith([rule({ id: 'g2', trigger: { kind: 'status-to', statusId: 's-pu' }, action: { kind: 'require-note' } })]);
    const g = editGate(b, b.projects[0], { statusId: 's-pu' }, 'Omar');
    expect(g).toMatchObject({ type: 'status-note', kind: 'status', label: { id: 's-pu' } });
  });

  it('a team "require an update first" rule gates last, carrying every matched rule', () => {
    const follow = rule({ id: 'f', trigger: { kind: 'status-to', statusId: 's-ready' } });
    const b = boardWith([gateRule, follow]);
    const g = editGate(b, b.projects[0], { statusId: 's-ready' }, 'Omar');
    expect(g).toMatchObject({ type: 'rule', kind: 'status', rule: { id: 'g' } });
    expect(g!.rules.map((r) => r.id).sort()).toEqual(['f', 'g']);
    if (g?.type === 'rule') expect(ruleGateCopy(g.rule, LABELS).title).toBe('This change needs an update');
  });
});

describe('gatedEditPatch', () => {
  it('held patch + captured follow-ups + wait fields, one patch', () => {
    const p = gatedEditPatch({ statusId: 's-installed' }, [rule()], 'Omar', waitingPatch(' the city ', NOW));
    expect(p).toEqual({ statusId: 's-installed', phaseId: 'phase-schedule', waitingOn: 'the city', waitingSince: NOW });
  });

  it('without wait fields, the follow-ups still ride along', () => {
    expect(gatedEditPatch({ rating: 5 }, [rule({ action: { kind: 'set-reviewer', person: ACTOR } })], 'Omar')).toEqual({
      rating: 5,
      reviewer: 'Omar',
    });
  });
});

describe('mergedEditPatch', () => {
  it('is the user patch when no rule fired and nothing built-in applies', () => {
    expect(mergedEditPatch(LABELS, row(), { coordinator: 'Omar' }, 'Omar', [])).toEqual({ coordinator: 'Omar' });
  });
});
