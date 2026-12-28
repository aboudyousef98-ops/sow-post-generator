// WOLIS catalog in team settings (Aboud 2026-12-29) — merge semantics + the
// client/server MIRROR PIN. mergeWolis is mergeRoster's idea applied to an
// object list: merged BY ID, and an item is only replaced when THIS edit
// actually changed it versus its base (so two admins editing different items
// both land). An absent `current` (a server copy from before the catalog
// existed) takes the edit's full list verbatim — the first-write seed path.
import { describe, expect, it } from 'vitest';
import type { WolisItem } from '../types';
import { mergeWolis as mergeWolisServer } from '../../netlify/functions/lib/teamSettings';
import { STARTER_WOLIS } from './implementationPlan';
import { applyPatch, diffSettings, mergeWolis, normaliseTeam, toTeam, fullPatch } from './teamSettings';
import { defaultSettings } from './storage';

const w = (id: string, hours = 1, name = id, cat: WolisItem['cat'] = 'elec'): WolisItem => ({
  id,
  name,
  cat,
  hours,
  diff: 'M',
});

const A = w('a'), B = w('b'), C = w('c');

describe('mergeWolis', () => {
  it('clean edit (current === base) → next verbatim, order included', () => {
    expect(mergeWolis([A, B], [A, B], [B, A])).toEqual([B, A]);
  });

  it('no base → replace whole', () => {
    expect(mergeWolis([A, B], undefined, [C])).toEqual([C]);
  });

  it('absent current (pre-catalog server copy) → next verbatim', () => {
    expect(mergeWolis(undefined, STARTER_WOLIS, [A])).toEqual([A]);
  });

  it('concurrent adds both land', () => {
    // current has X added by someone else; this edit (base [A]) adds C.
    const X = w('x');
    expect(mergeWolis([A, X], [A], [A, C])).toEqual([A, X, C]);
  });

  it("this edit's removal lands; the other admin's edit survives", () => {
    // Other admin changed B's hours in current; this edit removes A.
    const B2 = w('b', 9);
    expect(mergeWolis([A, B2], [A, B], [B])).toEqual([B2]);
  });

  it('modify-in-place keeps position and only overwrites what THIS edit changed', () => {
    // Other admin set A.hours=5 (current). This edit (from base) changed only B.
    const A5 = w('a', 5);
    const Bmine = w('b', 7);
    expect(mergeWolis([A5, B], [A, B], [A, Bmine])).toEqual([A5, Bmine]);
  });

  it('does not resurrect an item someone else deleted when this edit only modified it', () => {
    // Other admin deleted A (current = [B]); this edit changed A's hours.
    expect(mergeWolis([B], [A, B], [w('a', 3), B])).toEqual([B]);
  });
});

describe('mirror pin — client and server mergeWolis are the same function', () => {
  const scenarios: Array<[WolisItem[] | undefined, WolisItem[] | undefined, WolisItem[]]> = [
    [[A, B], [A, B], [B, A]],
    [[A, B], undefined, [C]],
    [undefined, STARTER_WOLIS, [A]],
    [[A, w('x')], [A], [A, C]],
    [[A, w('b', 9)], [A, B], [B]],
    [[w('a', 5), B], [A, B], [A, w('b', 7)]],
  ];
  it('identical output on every scenario', () => {
    for (const [cur, base, next] of scenarios) {
      expect(mergeWolisServer(cur, base, next)).toEqual(mergeWolis(cur, base, next));
    }
  });
});

describe('team settings integration', () => {
  it('defaultSettings seeds the starter catalog', () => {
    expect(defaultSettings().wolis).toEqual(STARTER_WOLIS);
  });

  it('normaliseTeam falls back to the starter on a copy without wolis and drops garbage', () => {
    const t = normaliseTeam({} as never);
    expect(t.wolis).toEqual(STARTER_WOLIS);
    const bad = normaliseTeam({ wolis: [{ id: 'ok', name: 'OK', cat: 'elec', hours: 1, diff: 'M' }, { id: '', name: '', cat: 'nope' }] } as never);
    expect(bad.wolis).toEqual([{ id: 'ok', name: 'OK', cat: 'elec', hours: 1, diff: 'M' }]);
  });

  it('diffSettings emits wolis + base.wolis only when the catalog changed', () => {
    const prev = normaliseTeam(defaultSettings());
    expect(diffSettings(prev, prev).wolis).toBeUndefined();
    const next = { ...prev, wolis: [...(prev.wolis ?? []), C] };
    const p = diffSettings(prev, next);
    expect(p.wolis).toEqual(next.wolis);
    expect(p.base?.wolis).toEqual(prev.wolis);
  });

  it('applyPatch routes wolis through mergeWolis (concurrent edits both land)', () => {
    const base = normaliseTeam(defaultSettings());
    const otherAdded = { ...base, wolis: [...(base.wolis ?? []), w('x')] };
    const myNext = { ...base, wolis: [...(base.wolis ?? []), C] };
    const merged = applyPatch(otherAdded, diffSettings(base, myNext));
    const ids = (merged.wolis ?? []).map((i) => i.id);
    expect(ids).toContain('x');
    expect(ids).toContain('c');
  });

  it('fullPatch and toTeam carry the catalog', () => {
    const team = normaliseTeam(defaultSettings());
    expect(fullPatch(team).wolis).toEqual(team.wolis);
    expect(toTeam(defaultSettings()).wolis).toEqual(team.wolis);
  });
});
