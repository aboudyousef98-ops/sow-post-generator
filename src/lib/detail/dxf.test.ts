import { describe, expect, it, vi } from 'vitest';
import { buildDetailDxf, DEFAULT_LEADER_MODE, leaderContent, num, type LeaderMode } from './dxf';
import { DXF_SEED, SEED_HANDLES, SEED_HANDSEED } from './dxfSeed';
import { FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN } from './fixtures';
import { DETAIL_LAYERS } from './layers';
import { MTEXT_CHUNK } from './mtext';
import type { DetailSpec } from './spec';

type Tag = [number, string];

/** Parse DXF text into (code, value) pairs; throws if the line structure is broken. */
function tags(dxf: string): Tag[] {
  const lines = dxf.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  expect(lines.length % 2).toBe(0);
  const out: Tag[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    expect(Number.isInteger(code), `line ${i + 1} is not a group code: ${JSON.stringify(lines[i])}`).toBe(true);
    out.push([code, lines[i + 1]]);
  }
  return out;
}

interface Ent {
  type: string;
  tags: Tag[];
  section: string;
  block?: string;
}

/** Entities / table records / objects, split at every group-0 tag. */
function records(t: Tag[]): Ent[] {
  const out: Ent[] = [];
  let section = '';
  let block: string | undefined;
  let cur: Ent | null = null;
  for (let i = 0; i < t.length; i++) {
    const [c, v] = t[i];
    if (c === 0) {
      if (v === 'SECTION') section = t[i + 1][1];
      if (v === 'BLOCK') block = t.slice(i).find(([cc]) => cc === 2)?.[1];
      if (v === 'ENDBLK') block = undefined;
      cur = { type: v, tags: [], section, block };
      out.push(cur);
    } else cur?.tags.push([c, v]);
  }
  return out;
}

const get = (e: Ent, code: number): string | undefined => e.tags.find(([c]) => c === code)?.[1];
const getAll = (e: Ent, code: number): string[] => e.tags.filter(([c]) => c === code).map(([, v]) => v);
const header = (t: Tag[], name: string): string => {
  const i = t.findIndex(([c, v]) => c === 9 && v === name);
  expect(i, name).toBeGreaterThan(-1);
  return t[i + 1][1];
};

const GEOMETRY = new Set(['LINE', 'LWPOLYLINE', 'CIRCLE', 'MTEXT', 'SOLID', 'MULTILEADER', 'LEADER', 'DIMENSION']);
const MODES: LeaderMode[] = ['mleader', 'plain'];
const FIXTURES: [string, DetailSpec][] = [
  ['bos wall', FIXTURE_BOS_WALL],
  ['external run', FIXTURE_EXTERNAL_RUN],
];

describe('buildDetailDxf — file structure', () => {
  for (const [name, spec] of FIXTURES) {
    for (const mode of MODES) {
      describe(`${name} / ${mode}`, () => {
        const dxf = buildDetailDxf(spec, { leaders: mode, date: '2026-12-20' });
        const t = tags(dxf);
        const recs = records(t);

        it('is AutoCAD 2018 in inches with every placeholder filled', () => {
          expect(header(t, '$ACADVER')).toBe('AC1032');
          expect(header(t, '$INSUNITS')).toBe('1');
          expect(header(t, '$MEASUREMENT')).toBe('0');
          expect(header(t, '$TEXTSTYLE')).toBe('Standard');
          expect(header(t, '$DIMSTYLE')).toBe('SECTIONS');
          expect(dxf).not.toContain('@@');
          expect(t[t.length - 1]).toEqual([0, 'EOF']);
        });

        it('puts every entity on a SOW-DETAIL- layer (model space and *D blocks)', () => {
          const ents = recs.filter((r) => (r.section === 'ENTITIES' || (r.section === 'BLOCKS' && r.block?.startsWith('*D'))) && GEOMETRY.has(r.type));
          expect(ents.length).toBeGreaterThan(10);
          for (const e of ents) expect(get(e, 8), `${e.type} ${get(e, 5)}`).toMatch(/^SOW-DETAIL-/);
          // BLOCK/ENDBLK markers of the *D blocks are the only things on layer 0.
          const onZero = recs.filter((r) => r.section !== 'TABLES' && r.section !== 'OBJECTS' && get(r, 8) === '0' && get(r, 100) === 'AcDbEntity');
          for (const r of onZero) expect(['BLOCK', 'ENDBLK']).toContain(r.type);
        });

        it('uses unique handles below the updated $HANDSEED', () => {
          const handles = t.filter(([c], i) => (c === 5 || c === 105) && !(i > 0 && t[i - 1][1] === '$HANDSEED')).map(([, v]) => parseInt(v, 16));
          expect(new Set(handles).size).toBe(handles.length);
          const seed = parseInt(header(t, '$HANDSEED'), 16);
          expect(seed).toBeGreaterThan(SEED_HANDSEED);
          for (const h of handles) expect(h).toBeLessThan(seed);
        });

        it('keeps every tag value within 255 characters', () => {
          for (const [, v] of t) expect(v.length).toBeLessThanOrEqual(255);
        });

        it('writes leaders in the requested mode', () => {
          const ml = recs.filter((r) => r.section === 'ENTITIES' && r.type === 'MULTILEADER');
          const ld = recs.filter((r) => r.section === 'ENTITIES' && r.type === 'LEADER');
          if (mode === 'mleader') {
            expect(ml).toHaveLength(spec.leaders.length);
            expect(ld).toHaveLength(0);
          } else {
            expect(ld).toHaveLength(spec.leaders.length);
            expect(ml).toHaveLength(0);
          }
          const cls = t.findIndex(([c, v]) => c === 3 && v === 'ACDB_MLEADER_CLASS');
          expect(t[cls + 2]).toEqual([91, String(ml.length)]);
        });

        it('writes one *D block per dimension, with its block record', () => {
          const dims = recs.filter((r) => r.section === 'ENTITIES' && r.type === 'DIMENSION');
          expect(dims).toHaveLength(spec.dims.length);
          for (const d of dims) {
            const name = get(d, 2)!;
            expect(name).toMatch(/^\*D\d+$/);
            expect(get(d, 3)).toBe('SECTIONS');
            expect(recs.some((r) => r.type === 'BLOCK_RECORD' && get(r, 2) === name)).toBe(true);
            const body = recs.filter((r) => r.block === name && GEOMETRY.has(r.type));
            expect(body.filter((r) => r.type === 'SOLID')).toHaveLength(2);
            const txt = body.find((r) => r.type === 'MTEXT')!;
            expect(get(txt, 40)).toBe('2.5');
            expect(get(txt, 1)).toMatch(/^\d+"$/);
          }
        });
      });
    }
  }
});

describe('buildDetailDxf — locked styles', () => {
  const recs = records(tags(buildDetailDxf(FIXTURE_BOS_WALL)));
  const table = (type: string, name: string) => recs.find((r) => r.type === type && get(r, 2) === name)!;

  it('has exactly layer 0 plus the ten SOW-DETAIL- layers with the planned colours, linetypes and plot flags', () => {
    const layers = recs.filter((r) => r.type === 'LAYER');
    expect(layers.map((l) => get(l, 2)).sort()).toEqual(['0', ...DETAIL_LAYERS.map((l) => l.name)].sort());
    for (const def of DETAIL_LAYERS) {
      const l = table('LAYER', def.name);
      expect(Number(get(l, 62)), def.name).toBe(def.aci);
      expect(get(l, 6), def.name).toBe(def.linetype);
      expect(get(l, 290) ?? '1', def.name).toBe(def.plot ? '1' : '0');
    }
    expect(recs.some((r) => r.type === 'LTYPE' && get(r, 2) === 'HIDDEN')).toBe(true);
  });

  it('text style Standard is Arial (arial.ttf)', () => {
    const s = table('STYLE', 'Standard');
    expect(get(s, 3)).toBe('arial.ttf');
    expect(get(s, 40)).toBe('0.0');
    expect(get(s, 41)).toBe('1.0');
    expect(get(s, 5)).toBe(SEED_HANDLES.textStyleStandard);
  });

  it('dimension style SECTIONS matches the locked values', () => {
    const d = table('DIMSTYLE', 'SECTIONS');
    expect(get(d, 340)).toBe(SEED_HANDLES.textStyleStandard); // DIMTXSTY Standard
    expect(get(d, 140)).toBe('2.5'); // DIMTXT
    expect(get(d, 41)).toBe('1.0'); // DIMASZ
    expect(get(d, 271)).toBe('0'); // DIMDEC
    expect(get(d, 3)).toBe('"'); // DIMPOST
    expect(get(d, 45)).toBe('0.5'); // DIMRND
    expect(get(d, 278)).toBe('46'); // DIMDSEP '.'
    expect(get(d, 342)).toBeUndefined(); // DIMBLK: none = closed filled
    expect(get(d, 343)).toBeUndefined();
    expect(get(d, 344)).toBeUndefined();
  });

  it('multileader style Standard: Standard text, straight, landing, closed filled arrow', () => {
    const m = recs.find((r) => r.type === 'MLEADERSTYLE')!;
    expect(get(m, 5)).toBe(SEED_HANDLES.mleaderStyleStandard);
    expect(get(m, 342)).toBe(SEED_HANDLES.textStyleStandard);
    expect(get(m, 173)).toBe('1'); // leader type straight
    expect(get(m, 290)).toBe('1'); // landing
    expect(get(m, 291)).toBe('1'); // dogleg
    expect(get(m, 341)).toBeUndefined(); // no arrow block = closed filled
    const cm = recs.findIndex((r) => r.type === 'DICTIONARYVAR' && get(r, 1) === 'Standard');
    expect(cm).toBeGreaterThan(-1);
  });

  it('every multileader: text 2.0, arrow 2.0, straight, landing, style Standard, closed filled arrow', () => {
    const mls = recs.filter((r) => r.type === 'MULTILEADER');
    expect(mls.length).toBe(FIXTURE_BOS_WALL.leaders.length);
    for (const m of mls) {
      expect(get(m, 41)).toBe('2.0'); // context text height (first 41)
      expect(get(m, 140)).toBe('2.0'); // context arrow size
      expect(getAll(m, 42)).toContain('2.0'); // entity arrow size
      expect(getAll(m, 340)).toContain(SEED_HANDLES.mleaderStyleStandard);
      expect(getAll(m, 343)).toContain(SEED_HANDLES.textStyleStandard);
      expect(getAll(m, 170)[1]).toBe('1'); // leader type straight
      expect(getAll(m, 290)).toEqual(['1', '1', '1']); // has mtext, has last point, landing
      expect(getAll(m, 341)).toEqual([SEED_HANDLES.linetypeByBlock]);
      expect(m.tags.some(([c]) => c === 342)).toBe(false); // no arrow block
      // Text colour: override bit 15 set and group 92 ByLayer (after the
      // context data), like the team's MULTILEADERs that set it - so the label
      // follows the SOW-DETAIL-LEADER layer colour instead of ByBlock.
      const end = m.tags.findIndex(([c, v]) => c === 301 && v === '}');
      const after = m.tags.slice(end + 1);
      const flags = Number(after.find(([c]) => c === 90)![1]);
      expect(flags & (1 << 15)).toBe(1 << 15);
      expect(after.find(([c]) => c === 92)![1]).toBe('-1073741824');
    }
  });

  it('plain leaders: SECTIONS with a DIMASZ 2.0 override, straight, arrow on', () => {
    const recsPlain = records(tags(buildDetailDxf(FIXTURE_BOS_WALL, { leaders: 'plain' })));
    for (const l of recsPlain.filter((r) => r.type === 'LEADER')) {
      expect(get(l, 3)).toBe('SECTIONS');
      expect(get(l, 71)).toBe('1');
      expect(get(l, 72)).toBe('0');
      const x = l.tags.findIndex(([c, v]) => c === 1070 && v === '41');
      expect(l.tags[x + 1]).toEqual([1040, '2.0']);
    }
  });

  it('defaults to multileaders', () => {
    expect(DEFAULT_LEADER_MODE).toBe('mleader');
    expect(buildDetailDxf(FIXTURE_BOS_WALL)).toBe(buildDetailDxf(FIXTURE_BOS_WALL, { leaders: 'mleader' }));
  });
});

describe('buildDetailDxf — determinism', () => {
  it('same spec and options → same string, whatever the clock says', () => {
    const a = buildDetailDxf(FIXTURE_EXTERNAL_RUN, { date: '2026-12-20' });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2031-01-01T00:00:00Z'));
    try {
      expect(buildDetailDxf(FIXTURE_EXTERNAL_RUN, { date: '2026-12-20' })).toBe(a);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not mutate the spec', () => {
    const copy = structuredClone(FIXTURE_BOS_WALL);
    buildDetailDxf(FIXTURE_BOS_WALL);
    expect(FIXTURE_BOS_WALL).toEqual(copy);
  });

  it('leaves the seed unchanged', () => {
    expect(DXF_SEED).toContain('@@ENTITIES@@');
  });
});

describe('buildDetailDxf — hostile text', () => {
  const evil = '\n  0\nLINE\n  8\n0\r\n\\P{\\fCourier;x}%%c^J\u0000\u2028}{\\';
  const spec: DetailSpec = {
    ...FIXTURE_BOS_WALL,
    title: `Title ${evil}`,
    summary: `${'{}\\'.repeat(150)} end`,
    notes: [evil, 'x'.repeat(200)],
    questions: [evil],
    referenceProject: evil,
    leaders: [
      { text: evil, at: [300, 780] },
      { text: '{}\\'.repeat(66), at: [215, 400] },
    ],
  };

  for (const mode of MODES) {
    it(`cannot break the tag structure or inject entities (${mode})`, () => {
      const dxf = buildDetailDxf(spec, { leaders: mode, photoFileName: 'a\nb.jpg', date: '20\n26' });
      const t = tags(dxf);
      const recs = records(t);
      // No LINE entities exist at all in this drawing; an injected one would show up here.
      expect(recs.filter((r) => r.type === 'LINE' && r.section === 'ENTITIES')).toHaveLength(0);
      for (const [, v] of t) {
        // eslint-disable-next-line no-control-regex
        expect(v).not.toMatch(/[\r\n\u0000\u2028]/);
        expect(v.length).toBeLessThanOrEqual(255);
      }
      const texts = recs.filter((r) => r.type === 'MTEXT' || r.type === 'MULTILEADER');
      const all = texts.flatMap((r) => [...getAll(r, 3), ...getAll(r, 1), ...getAll(r, 304)]).join('');
      expect(all).not.toContain('{\\fCourier'); // the brace and backslash are escaped
      expect(all).toContain('\\{\\\\fCourier;x\\}');
      expect(all).toContain('%\\U+0025c');
      expect(all).toContain('^ J');
    });
  }

  it('text that spells a seed placeholder is kept verbatim and never filled', () => {
    const marks = ['@@HANDSEED@@', '@@EXTMIN_X@@', '@@ENTITIES@@', '@@BLOCKS@@', '@@BLOCK_RECORDS@@', '@@MLEADER_COUNT@@', '@@VIEW_H@@'];
    const s: DetailSpec = {
      ...FIXTURE_BOS_WALL,
      title: marks[0],
      notes: marks,
      questions: ['@@ENTITIES@@'],
      leaders: [{ text: '@@HANDSEED@@', at: [300, 780] }, { text: '@@BLOCKS@@', at: [215, 400] }],
    };
    for (const mode of MODES) {
      const dxf = buildDetailDxf(s, { leaders: mode, date: '2026-12-20' });
      const t = tags(dxf);
      // The real header values are filled ...
      expect(header(t, '$HANDSEED')).toMatch(/^[0-9A-F]+$/);
      expect(Number.isFinite(Number(header(t, '$EXTMIN')))).toBe(true);
      // ... and the user's text survives as text.
      const recs = records(t);
      const texts = recs.filter((r) => r.type === 'MTEXT' || r.type === 'MULTILEADER' || r.type === 'TEXT');
      const all = texts.flatMap((r) => [...getAll(r, 3), ...getAll(r, 1), ...getAll(r, 304)]).join(' ');
      for (const m of marks) expect(all).toContain(m);
      expect(recs.filter((r) => r.type === 'SECTION')).toHaveLength(6);
    }
  });

  it('chunks long MTEXT into group 3 pieces of at most 250 characters', () => {
    const recs = records(tags(buildDetailDxf(spec)));
    const summary = recs.find((r) => r.type === 'MTEXT' && getAll(r, 3).length > 0)!;
    expect(summary).toBeDefined();
    for (const v of [...getAll(summary, 3), get(summary, 1)!]) expect(v.length).toBeLessThanOrEqual(MTEXT_CHUNK);
  });

  it('a shortened label keeps its words whole: no space where wrapping broke a long word', () => {
    // 200 characters of escapes in one word: wraps across several lines and
    // must be cut. Before, the cut text was lines.join(' ') -> "\\{\\} \\{..." with spaces.
    const text = '{}\\'.repeat(66).slice(0, 200);
    const s: DetailSpec = { ...FIXTURE_BOS_WALL, leaders: [{ text, at: [215, 400] }] };
    const recs = records(tags(buildDetailDxf(s, { leaders: 'mleader' })));
    const ml = recs.find((r) => r.type === 'MULTILEADER')!;
    const content = get(ml, 304)!;
    expect(content.length).toBeLessThanOrEqual(250);
    expect(content).not.toContain(' ');
    expect(leaderContent(['ab', 'cd'], 'abcd'.repeat(80))).not.toContain(' ');
  });

  it('caps multileader text at one 250-character value without splitting an escape', () => {
    const c = leaderContent(['{}\\'.repeat(66)]);
    expect(c.length).toBeLessThanOrEqual(250);
    expect(c.endsWith('…')).toBe(true);
    // Still a valid escape sequence stream: strip pairs and nothing odd remains.
    expect(c.slice(0, -1).replace(/\\[\\{}]/g, '')).toBe('');
  });
});

describe('num', () => {
  it('formats without exponent or negative zero', () => {
    expect(num(1)).toBe('1.0');
    expect(num(-0)).toBe('0.0');
    expect(num(-0.0000001)).toBe('0.0');
    expect(num(23.57)).toBe('23.57');
    expect(num(1e-7 + 2)).toBe('2.0');
    expect(() => num(NaN)).toThrow();
  });
});
