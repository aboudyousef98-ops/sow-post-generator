// Phase 2.1 shared helpers: the post-edit rule and the first-note board
// creation, extracted from AhjTab / SowNotesTab. The "web" reference below is
// a verbatim copy of the original inline code, so a drift in the helper shows.

import { describe, expect, it } from 'vitest';
import type { Ahj, AhjPost } from '../types';
import { SOW_NOTES_ID, addGeneralNote, editPostText, postEditPatch, REQUIREMENT_KIND_LABELS } from './ahj';

const base = (extra: Partial<AhjPost> = {}): AhjPost => ({
  id: 'p', text: 'old', by: 'Anas', at: '2026-12-01T10:00:00.000Z', history: [], pinned: false,
  updatedAt: '2026-12-01T10:00:00.000Z', ...extra,
});

// Original AhjTab.saveEdit / SowNotesTab.saveEdit patch + mutPost wrapper.
const lastAct = (p: AhjPost) => p.editedAt ?? p.at;
const lastBy = (p: AhjPost) => p.editedBy ?? p.by;
function webEdit(p: AhjPost, text: string, author: string, now: string): AhjPost {
  const patch: Partial<AhjPost> =
    p.text === text
      ? {}
      : { text, editedAt: now, editedBy: author, history: [{ text: p.text, at: lastAct(p), by: lastBy(p) }, ...p.history] };
  return { ...p, ...patch, updatedAt: now };
}

describe('editPostText', () => {
  const now = '2026-12-18T09:00:00.000Z';
  const cases: [string, AhjPost, string][] = [
    ['first edit', base(), 'new'],
    ['already edited', base({ editedAt: '2026-12-02T00:00:00.000Z', editedBy: 'Hisham', history: [{ text: 'older', at: '2026-12-01T10:00:00.000Z', by: 'Anas' }] }), 'newer'],
  ];
  it.each(cases)('matches the web result: %s', (_n, p, text) => {
    expect(editPostText(p, text, 'Omar', now)).toEqual(webEdit(p, text, 'Omar', now));
  });
  it('first edit pushes the original text with its own time/author', () => {
    const r = editPostText(base(), 'new', 'Omar', now);
    expect(r.history).toEqual([{ text: 'old', at: '2026-12-01T10:00:00.000Z', by: 'Anas' }]);
    expect(r).toMatchObject({ text: 'new', editedAt: now, editedBy: 'Omar', updatedAt: now });
  });
  it('unchanged text: empty patch and the same object back', () => {
    const p = base();
    expect(postEditPatch(p, 'old', 'Omar', now)).toEqual({});
    expect(editPostText(p, 'old', 'Omar', now)).toBe(p);
  });
  it('does not mutate its input', () => {
    const p = base();
    const snap = JSON.parse(JSON.stringify(p));
    editPostText(p, 'new', 'Omar', now);
    expect(p).toEqual(snap);
  });
});

describe('addGeneralNote', () => {
  const now = '2026-12-18T09:00:00.000Z';
  const note = base({ id: 'n' });
  it('creates the SOW_NOTES_ID board exactly as the web did', () => {
    const other: Ahj = { id: 'a', name: 'X', aliases: [], posts: [], updatedAt: now, schemaVersion: 1 };
    expect(addGeneralNote([other], note, now)).toEqual([
      other,
      { id: SOW_NOTES_ID, name: 'SOW General Notes', aliases: [], kind: 'general', posts: [note], updatedAt: now, schemaVersion: 1 },
    ]);
  });
  it('appends to the first live general board, ignoring deleted/duplicate ones', () => {
    const dead: Ahj = { id: 'g0', name: 'old', aliases: [], kind: 'general', posts: [], updatedAt: now, schemaVersion: 1, deleted: { at: now, by: 'x' } };
    const live: Ahj = { id: 'g1', name: 'n', aliases: [], kind: 'general', posts: [base({ id: 'e' })], updatedAt: now, schemaVersion: 1 };
    const dup: Ahj = { ...live, id: 'g2', posts: [] };
    const out = addGeneralNote([dead, live, dup], note, now);
    expect(out.find((a) => a.id === 'g1')!.posts.map((p) => p.id)).toEqual(['e', 'n']);
    expect(out.find((a) => a.id === 'g2')!.posts).toEqual([]);
    expect(out).toHaveLength(3);
  });
});

it('REQUIREMENT_KIND_LABELS covers all four kinds', () => {
  expect(Object.keys(REQUIREMENT_KIND_LABELS).sort()).toEqual(['ahj', 'funding', 'general', 'utility']);
});
