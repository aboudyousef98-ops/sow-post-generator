import { describe, expect, it } from 'vitest';
import { CATALOGUE, catalogueSize, UNSIZED_TYPES } from './catalogue';
import { FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN } from './fixtures';
import { boxesOverlap, dimLabel, LAYOUT_STYLE, layoutDetail, NTS_LONG_SIDE, sectionsValue, segmentHitsBox, stackColumn, textsOverlap, type Box, type Vec as Vec2, type DetailDrawing, type DrawDim, type DrawLeader, type DrawPolyline, type DrawText } from './layout';
import { LAYER_PREFIX } from './layers';
import type { DetailItem, DetailSpec } from './spec';

const poly = (d: DetailDrawing, id: string) => d.entities.find((e): e is DrawPolyline => e.kind === 'polyline' && e.itemId === id)!;
const boxOf = (p: DrawPolyline): Box => ({
  x0: Math.min(...p.points.map((q) => q[0])),
  y0: Math.min(...p.points.map((q) => q[1])),
  x1: Math.max(...p.points.map((q) => q[0])),
  y1: Math.max(...p.points.map((q) => q[1])),
});
const leaders = (d: DetailDrawing) => d.entities.filter((e): e is DrawLeader => e.kind === 'leader');
const dims = (d: DetailDrawing) => d.entities.filter((e): e is DrawDim => e.kind === 'dim');
const onGrid = (v: number) => Math.abs(v * 2 - Math.round(v * 2)) < 1e-9;

function base(items: DetailItem[], extra: Partial<DetailSpec> = {}): DetailSpec {
  return {
    version: 1,
    image: { width: 1000, height: 1000 },
    title: 't',
    summary: '',
    category: 'BOS',
    referenceProject: '',
    notes: [],
    scale: { pxPerInch: 10, source: 'user', basis: '' },
    items,
    leaders: [],
    dims: [],
    questions: [],
    ...extra,
  };
}
const rect = (id: string, type: DetailItem['type'], x: number, y: number, w: number, h: number, label = '', confidence = 0.9): DetailItem => ({
  id,
  kind: type === 'lb_condulet' || type === 'lr_condulet' || type === 'elbow' ? 'fitting' : 'equipment',
  type,
  shape: { kind: 'rect', x, y, w, h },
  label,
  confidence,
  hidden: false,
});

describe('layoutDetail — units, flip, snapping', () => {
  it('converts pixels to inches and flips y (image top = largest y)', () => {
    const d = layoutDetail(base([rect('m', 'meter', 100, 100, 140, 220)]));
    expect(boxOf(poly(d, 'm'))).toEqual({ x0: 10, x1: 24, y0: 100 - 32, y1: 90 });
    expect(d.photoFrame).toEqual({ x0: 0, y0: 0, x1: 100, y1: 100 });
  });

  it('snaps photo-sized shapes to a 0.5" grid', () => {
    const d = layoutDetail(base([rect('m', 'meter', 101, 103, 137, 219), rect('i', 'inverter', 403, 207, 199, 301)]));
    for (const id of ['m', 'i']) for (const p of poly(d, id).points) expect(p.every(onGrid), `${id} ${p}`).toBe(true);
  });

  it('keeps Tier C equipment at its photo size', () => {
    const d = layoutDetail(FIXTURE_BOS_WALL);
    const inv = boxOf(poly(d, 'inv'));
    expect([inv.x1 - inv.x0, inv.y1 - inv.y0]).toEqual([20, 30]);
    for (const t of UNSIZED_TYPES) expect(catalogueSize({ type: t, label: '' })).toBeNull();
  });

  it('squares near-axis conduit segments', () => {
    const c: DetailItem = { id: 'c', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[100, 500], [600, 520], [610, 900]], closed: false }, label: '', confidence: 0.9, hidden: false };
    const p = poly(layoutDetail(base([c])), 'c').points;
    expect(p[0][1]).toBe(p[1][1]);
    expect(p[1][0]).toBe(p[2][0]);
  });
});

describe('layoutDetail — catalogue snapping', () => {
  it('gutter box → 48 x 10, battery → 23.57 x 55.38 standing on its bottom, junction box → 12 x 12', () => {
    const d = layoutDetail(FIXTURE_BOS_WALL);
    const g = boxOf(poly(d, 'gutter'));
    expect([g.x1 - g.x0, g.y1 - g.y0]).toEqual([48, 10]);
    const b = boxOf(poly(d, 'bat1'));
    expect(b.x1 - b.x0).toBeCloseTo(23.57, 6);
    expect(b.y1 - b.y0).toBeCloseTo(55.38, 6);
    expect(b.y0).toBe(20); // the photo's bottom (ground) is kept
    const e = layoutDetail(FIXTURE_EXTERNAL_RUN);
    const jb = boxOf(poly(e, 'jb'));
    expect([jb.x1 - jb.x0, jb.y1 - jb.y0]).toEqual([12, 12]);
    const lb = boxOf(poly(e, 'lb'));
    expect(lb.x1 - lb.x0).toBeCloseTo(10.83, 6);
    expect(lb.y1 - lb.y0).toBeCloseTo(5.07, 6);
  });

  it('reads the gutter size from its label and turns it to match the photo', () => {
    expect(catalogueSize({ type: 'gutter_box', label: '8X8X24 GUTTER BOX' })).toMatchObject({ w: 24, h: 8 });
    expect(catalogueSize({ type: 'gutter_box', label: '10 x 10 x 24' })).toMatchObject({ w: 24, h: 10 });
    expect(catalogueSize({ type: 'gutter_box', label: '' })).toMatchObject({ w: 48, h: 10 });
    expect(catalogueSize({ type: 'elbow', label: '1-1/4" PVC ELBOW' })).toMatchObject({ w: 8.6 });
    const d = layoutDetail(base([rect('g', 'gutter_box', 100, 100, 80, 400)])); // standing upright
    const g = boxOf(poly(d, 'g'));
    expect([g.x1 - g.x0, g.y1 - g.y0]).toEqual([10, 48]);
    for (const e of CATALOGUE) expect(['A', 'B']).toContain(e.tier);
  });

  it('carries conduit ends, leader arrows and dimension points along with a resized box', () => {
    // Junction box drawn far too big (300 px = 30"); catalogue makes it 12".
    const spec = base(
      [
        rect('jb', 'junction_box', 100, 100, 300, 300),
        { id: 'c', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[400, 250], [800, 250]], closed: false }, label: '', confidence: 0.9, hidden: false },
      ],
      {
        leaders: [{ text: 'JB', at: [390, 110] }],
        dims: [{ from: [100, 400], to: [400, 400], orientation: 'horizontal', source: 'catalogue' }],
      },
    );
    const d = layoutDetail(spec);
    const jb = boxOf(poly(d, 'jb'));
    expect(jb.x1 - jb.x0).toBe(12);
    const c = poly(d, 'c').points;
    expect(c[0][0]).toBe(jb.x1); // still touches the box
    expect(c[0][1]).toBe(c[1][1]); // still level
    const l = leaders(d)[0];
    expect(l.arrow[0]).toBeGreaterThanOrEqual(jb.x0);
    expect(l.arrow[0]).toBeLessThanOrEqual(jb.x1);
    expect(l.arrow[1]).toBeGreaterThanOrEqual(jb.y0);
    expect(l.arrow[1]).toBeLessThanOrEqual(jb.y1);
    const dim = dims(d)[0];
    expect(dim.measured).toBe(12);
    expect(dim.label).toBe('12"');
  });
});

describe('layoutDetail — dimensions', () => {
  it('shows what SECTIONS shows: rounded to 0.5, then 0 decimals, with "', () => {
    expect(sectionsValue(48)).toBe(48);
    expect(sectionsValue(55.38)).toBe(56); // 55.5 → 56
    expect(sectionsValue(36.24)).toBe(36);
    expect(sectionsValue(36.5)).toBe(37);
    expect(dimLabel(12)).toBe('12"');
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      for (const dim of dims(layoutDetail(spec))) {
        const exact = dim.orientation === 'horizontal' ? Math.abs(dim.p2[0] - dim.p1[0]) : Math.abs(dim.p2[1] - dim.p1[1]);
        expect(dim.measured).toBeCloseTo(exact, 6);
        expect(dim.label).toBe(`${sectionsValue(exact)}"`);
      }
    }
  });

  it('keeps dimension lines and texts off equipment and off each other', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      const d = layoutDetail(spec);
      const equip = d.entities.filter((e): e is DrawPolyline => e.kind === 'polyline' && e.closed && e.layer === 'SOW-DETAIL-GEOM-EQUIP').map(boxOf);
      const ds = dims(d);
      for (const dim of ds) {
        for (const b of equip) {
          expect(boxesOverlap(dim.textBox, b)).toBe(false);
          for (const [a, c] of dim.dimLines) expect(segmentHitsBox(a, c, b)).toBe(false);
        }
      }
      for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) expect(boxesOverlap(ds[i].textBox, ds[j].textBox)).toBe(false);
      expect(d.warnings).toEqual([]);
    }
  });

  it('marks estimated dimensions for review', () => {
    const d = layoutDetail(FIXTURE_BOS_WALL);
    const est = d.review.filter((m) => m.reason === 'estimated');
    expect(est).toHaveLength(FIXTURE_BOS_WALL.dims.filter((x) => x.source === 'estimated').length);
    for (const m of est) expect(m.what).toMatch(/^dimension \d+"$/);
  });
});

describe('layoutDetail — leaders', () => {
  const crowded = base(
    Array.from({ length: 6 }, (_, i) => rect(`e${i}`, 'meter', 100 + i * 140, 300, 100, 200, `Box ${i}`)),
    {
      leaders: Array.from({ length: 30 }, (_, i) => ({
        text: i % 5 === 0 ? `A much longer label number ${i} that has to wrap onto more than one line of text` : `Label ${i}`,
        at: [120 + (i % 6) * 140 + (i % 3) * 10, 320 + (i % 4) * 30] as [number, number],
      })),
    },
  );

  for (const [name, spec] of [
    ['bos wall', FIXTURE_BOS_WALL],
    ['external run', FIXTURE_EXTERNAL_RUN],
    ['30 crowded labels', crowded],
  ] as const) {
    it(`never overlaps two labels, or a label and equipment (${name})`, () => {
      const d = layoutDetail(spec);
      const ls = leaders(d);
      expect(ls).toHaveLength(spec.leaders.length);
      for (let i = 0; i < ls.length; i++) {
        for (let j = i + 1; j < ls.length; j++) expect(boxesOverlap(ls[i].textBox, ls[j].textBox), `${ls[i].lines[0]} / ${ls[j].lines[0]}`).toBe(false);
      }
      const equip = d.entities.filter((e): e is DrawPolyline => e.kind === 'polyline' && e.closed && e.layer === 'SOW-DETAIL-GEOM-EQUIP').map(boxOf);
      for (const l of ls) for (const b of equip) expect(boxesOverlap(l.textBox, b)).toBe(false);
      for (const l of ls) {
        expect(l.textHeight).toBe(2);
        expect(l.arrowSize).toBe(2);
        expect(l.elbow[1]).toBe(l.landingEnd[1]); // horizontal landing
      }
    });
  }

  it('no leader line crosses equipment in the fixtures', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      const d = layoutDetail(spec);
      const equip = d.entities.filter((e): e is DrawPolyline => e.kind === 'polyline' && e.closed && e.layer === 'SOW-DETAIL-GEOM-EQUIP').map(boxOf);
      for (const l of leaders(d)) {
        for (const b of equip) {
          const inside = l.arrow[0] >= b.x0 && l.arrow[0] <= b.x1 && l.arrow[1] >= b.y0 && l.arrow[1] <= b.y1;
          if (!inside) expect(segmentHitsBox(l.arrow, l.elbow, b), l.lines[0]).toBe(false);
        }
      }
    }
  });

  it('wraps long labels', () => {
    const l = leaders(layoutDetail(crowded)).find((x) => x.lines[0].startsWith('A much'))!;
    expect(l.lines.length).toBeGreaterThan(1);
  });

  it('stackColumn keeps order, removes overlaps and leaves free labels in place', () => {
    expect(stackColumn([{ desiredTop: 10, len: 2 }, { desiredTop: 0, len: 2 }])).toEqual([10, 0]);
    const t = stackColumn([{ desiredTop: 10, len: 4 }, { desiredTop: 10, len: 4 }, { desiredTop: 9, len: 4 }]);
    expect(t[0] - t[1]).toBeGreaterThanOrEqual(4 - 1e-9);
    expect(t[1] - t[2]).toBeGreaterThanOrEqual(4 - 1e-9);
  });
});

describe('layoutDetail — review, title, layers, determinism', () => {
  it('marks low-confidence items on the review layer', () => {
    const d = layoutDetail(FIXTURE_BOS_WALL);
    const low = FIXTURE_BOS_WALL.items.filter((i) => i.confidence < 0.6);
    expect(d.review.filter((m) => m.reason === 'low confidence').map((m) => m.itemId)).toEqual(low.map((i) => i.id));
  });

  it('review marks are small numbered tags beside the item, never a box around it, with one compact legend', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      const d = layoutDetail(spec);
      const onReview = d.entities.filter((e) => e.layer === 'SOW-DETAIL-REVIEW');
      // Only tag circles, their numbers and the legend: no outline boxes.
      expect(onReview.filter((e) => e.kind === 'polyline')).toHaveLength(0);
      const circles = onReview.filter((e) => e.kind === 'circle');
      const nums = onReview.filter((e): e is DrawText => e.kind === 'text' && e.role === 'verify');
      expect(circles).toHaveLength(d.review.length);
      expect(nums.map((t) => t.lines[0])).toEqual(d.review.map((m) => String(m.n)));
      for (const c of circles) if (c.kind === 'circle') expect(c.r).toBe(LAYOUT_STYLE.reviewTagRadius);
      // The tag sits outside its item's outline.
      for (const m of d.review) {
        if (!m.itemId) continue;
        const e = d.entities.find((x) => (x.kind === 'polyline' || x.kind === 'circle') && x.itemId === m.itemId)!;
        if (e.kind === 'polyline' && e.closed) {
          const b = boxOf(e);
          expect(m.at[0] < b.x0 || m.at[0] > b.x1 || m.at[1] < b.y0 || m.at[1] > b.y1).toBe(true);
        }
      }
      const legend = onReview.filter((e): e is DrawText => e.kind === 'text' && e.role === 'questions');
      expect(legend).toHaveLength(1);
      const all = legend[0].lines.join(' ');
      expect(all).toContain('REVIEW (not plotted): 1 ');
      expect(all).not.toContain('VERIFY');
      if (spec.questions.length) expect(all).toContain(`${spec.questions.length} open question`);
      for (const q of spec.questions) expect(all).not.toContain(q);
    }
  });

  it('draws hidden items on the HIDDEN layer and everything on SOW-DETAIL- layers', () => {
    const d = layoutDetail(FIXTURE_BOS_WALL);
    expect(poly(d, 'c6').layer).toBe('SOW-DETAIL-GEOM-HIDDEN');
    expect(poly(d, 'c1').layer).toBe('SOW-DETAIL-GEOM-CONDUIT');
    expect(poly(d, 'ground').layer).toBe('SOW-DETAIL-GEOM-WALL');
    for (const e of d.entities) expect(e.layer.startsWith(LAYER_PREFIX)).toBe(true);
  });

  it('puts the title block below the drawing with the date and photo name from options', () => {
    const d = layoutDetail(FIXTURE_BOS_WALL, { date: '2026-12-20', photoFileName: 'p.jpg' });
    const title = d.entities.find((e) => e.kind === 'text' && e.role === 'title')!;
    expect(title.kind === 'text' && title.height).toBe(3.67);
    expect(title.kind === 'text' && title.box.y1).toBeLessThan(d.photoFrame.y0);
    const meta = d.entities.find((e) => e.kind === 'text' && e.role === 'meta');
    expect(meta?.kind === 'text' && meta.lines.join(' ')).toContain('2026-12-20');
    expect(meta?.kind === 'text' && meta.font).toBe('Calibri');
    expect(meta?.kind === 'text' && meta.height).toBe(2.42);
    const photo = d.entities.find((e) => e.kind === 'text' && e.role === 'photo');
    expect(photo?.kind === 'text' && photo.lines.join(' ')).toContain('p.jpg');
  });

  it('bounds contain every entity', () => {
    const d = layoutDetail(FIXTURE_EXTERNAL_RUN);
    for (const e of d.entities) {
      if (e.kind === 'leader' || e.kind === 'text') {
        const b = e.kind === 'leader' ? e.textBox : e.box;
        expect(b.x0).toBeGreaterThanOrEqual(d.bounds.x0 - 1e-6);
        expect(b.x1).toBeLessThanOrEqual(d.bounds.x1 + 1e-6);
      }
    }
  });

  it('is deterministic', () => {
    expect(JSON.stringify(layoutDetail(FIXTURE_BOS_WALL))).toBe(JSON.stringify(layoutDetail(FIXTURE_BOS_WALL)));
  });
});

describe('layoutDetail — no text on text (leader labels, dimension text, VERIFY marks, title block)', () => {
  interface T {
    what: string;
    box: Box;
  }
  const textsOf = (d: DetailDrawing): T[] =>
    d.entities.flatMap((e): T[] => {
      if (e.kind === 'leader') return [{ what: `leader "${e.lines.join(' ')}"`, box: e.textBox }];
      if (e.kind === 'dim') return [{ what: `dim ${e.label}`, box: e.textBox }];
      if (e.kind === 'text') return [{ what: `${e.role} "${e.lines[0]}"`, box: e.box }];
      return [];
    });
  /** Every pair of texts, checked with the font margin (a wider fallback font still fits). */
  function overlaps(d: DetailDrawing): string[] {
    const ts = textsOf(d);
    const out: string[] = [];
    for (let i = 0; i < ts.length; i++) {
      for (let j = i + 1; j < ts.length; j++) {
        // Title-block lines are stacked by the title block itself, line under line.
        const title = (t: T) => /^(title|meta|summary|notes|questions|photo) /.test(t.what);
        if (title(ts[i]) && title(ts[j])) continue;
        if (textsOverlap(ts[i].box, ts[j].box)) out.push(`${ts[i].what} x ${ts[j].what}`);
      }
    }
    return out;
  }
  /** Leader labels and VERIFY marks sitting on a dimension line or extension line. */
  function onDimLines(d: DetailDrawing): string[] {
    const segs = dims(d).flatMap((x) => [...x.dimLines, ...x.extLines]);
    return textsOf(d)
      .filter((t) => t.what.startsWith('leader') || t.what.startsWith('verify'))
      .filter((t) => segs.some(([a, b]) => segmentHitsBox(a, b, t.box)))
      .map((t) => t.what);
  }
  /** Leader lines crossing a dimension line. */
  function legsOverDims(d: DetailDrawing): string[] {
    const segs = dims(d).flatMap((x) => x.dimLines);
    const cross = (a: Vec2, b: Vec2, c: Vec2, e: Vec2) => {
      const o = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
      return o(a, b, c) * o(a, b, e) < 0 && o(c, e, a) * o(c, e, b) < 0;
    };
    return leaders(d)
      .filter((l) => segs.some(([p, q]) => cross(l.arrow, l.elbow, p, q)))
      .map((l) => l.lines.join(' '));
  }

  // Leader lines crossing a dimension line cost the router extra, so they
  // happen only when every other route is worse. The audit's two cases
  // ("Conduit strap" over the 66" dim, "Duracell Battery" over the 56" dim)
  // are gone. One remains on the BOS wall: the gutter box sits right of the
  // 70" dimension and below the meter and disconnect, so every route to it
  // crosses either that dimension line or a box; crossing the thin line wins.
  for (const [name, spec, allowedCrossings] of [
    ['bos wall', FIXTURE_BOS_WALL, ['10X10X48 GUTTER BOX']],
    ['external run', FIXTURE_EXTERNAL_RUN, []],
  ] as const) {
    it(`${name}: no two texts overlap, no label or VERIFY mark on a dimension line, leaders cross dimensions only where unavoidable`, () => {
      const d = layoutDetail(spec);
      expect(overlaps(d)).toEqual([]);
      expect(onDimLines(d)).toEqual([]);
      expect(legsOverDims(d)).toEqual(allowedCrossings);
      expect(d.warnings).toEqual([]);
    });
  }

  it('each estimated dimension gets a review tag beside its text, clear of the line', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      const d = layoutDetail(spec);
      const marks = d.review.filter((m) => m.reason === 'estimated');
      expect(marks).toHaveLength(dims(d).filter((x) => x.source === 'estimated').length);
      const segs = dims(d).flatMap((x) => [...x.dimLines, ...x.extLines]);
      const R = LAYOUT_STYLE.reviewTagRadius;
      for (const m of marks) expect(segs.some(([a, b]) => segmentHitsBox(a, b, { x0: m.at[0] - R, y0: m.at[1] - R, x1: m.at[0] + R, y1: m.at[1] + R }))).toBe(false);
    }
  });

  it('extension lines stand clear of the object: definition points are moved off it, the length is unchanged', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      for (const dim of dims(layoutDetail(spec))) {
        const [q1, q2] = dim.defPoints!;
        const ax = dim.orientation === 'horizontal' ? 0 : 1; // along
        expect(Math.abs(q2[ax] - q1[ax])).toBeCloseTo(Math.abs(dim.p2[ax] - dim.p1[ax]), 9);
        for (const [p, q] of [
          [dim.p1, q1],
          [dim.p2, q2],
        ]) {
          const gap = Math.abs(q[1 - ax] - p[1 - ax]);
          // Moved toward the line (by the full gap unless the line is closer).
          if (Math.abs(dim.linePos - p[1 - ax]) > LAYOUT_STYLE.dimExtGap + 1) expect(gap).toBeCloseTo(LAYOUT_STYLE.dimExtGap, 9);
        }
        for (const [a] of dim.extLines) {
          const fromObj = Math.min(Math.abs(a[1 - ax] - dim.p1[1 - ax]), Math.abs(a[1 - ax] - dim.p2[1 - ax]));
          expect(fromObj).toBeGreaterThanOrEqual(LAYOUT_STYLE.dimExtGap - 1e-9);
        }
      }
    }
  });

  // Random crowded specs, as the audit used: up to the documented cap no text
  // ever overlaps; beyond it the layout says so in a warning.
  const words = ['100A', 'Fused', 'AC', 'Disconnect', 'GUTTER', 'BOX', '1-1/4"', 'EMT', 'Duracell', 'Battery', 'Inverter', 'METER', 'LB', 'CONDULET', 'strap'];
  function randomSpec(n: number, seed: number): DetailSpec {
    let s = seed;
    const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    const items = Array.from({ length: n }, (_, i) => rect(`i${i}`, 'other', rnd() * 1700, rnd() * 1200, 80 + rnd() * 200, 80 + rnd() * 200, 'x'));
    const ls = items.map((it) => ({
      text: Array.from({ length: 2 + Math.floor(rnd() * 6) }, () => words[Math.floor(rnd() * words.length)]).join(' '),
      at: [(it.shape as { x: number }).x + 20, (it.shape as { y: number }).y + 20] as [number, number],
    }));
    return base(items, { image: { width: 2000, height: 1500 }, leaders: ls });
  }
  it(`${LAYOUT_STYLE.leaderCap} leaders (the cap) on random specs: no two texts overlap`, () => {
    const bad: string[] = [];
    for (let t = 0; t < 40; t++) {
      const o = overlaps(layoutDetail(randomSpec(LAYOUT_STYLE.leaderCap, 7 + t * 131)));
      if (o.length) bad.push(`seed ${t}: ${o[0]}`);
    }
    expect(bad).toEqual([]);
  });
  it('more leaders than the cap: a warning says labels may crowd', () => {
    const d = layoutDetail(randomSpec(LAYOUT_STYLE.leaderCap + 5, 99));
    expect(d.warnings.join(' ')).toMatch(/more than 40/);
  });
});

describe('layoutDetail — N.T.S. when the scale is only assumed', () => {
  const assumed = (items: DetailItem[], extra: Partial<DetailSpec> = {}) =>
    base(items, { scale: { pxPerInch: 60, source: 'assumed', basis: 'guess' }, ...extra });

  it('sizes the subject to NTS_LONG_SIDE, ignoring the guessed pxPerInch', () => {
    const d = layoutDetail(assumed([rect('a', 'other', 100, 100, 400, 200), rect('b', 'other', 100, 500, 100, 100)]));
    // Subject: x 100..500, y 100..600 → long side 500 px → 180".
    expect(d.scale.nts).toBe(true);
    expect(d.scale.pxPerInch).toBeCloseTo(500 / NTS_LONG_SIDE, 6);
    const a = boxOf(poly(d, 'a'));
    expect(a.x1 - a.x0).toBeCloseTo(144, 0);
  });

  it('falls back to the image when there are no items', () => {
    const d = layoutDetail(assumed([]));
    expect(d.scale.pxPerInch).toBeCloseTo(1000 / NTS_LONG_SIDE, 6);
  });

  it('prints SCALE: N.T.S., drops the loud SCALE ASSUMED line, and leaves dimensions out with a warning', () => {
    const d = layoutDetail(
      assumed([rect('g', 'gutter_box', 100, 100, 600, 150)], {
        dims: [{ from: [100, 250], to: [700, 250], orientation: 'horizontal', source: 'estimated' }],
      }),
    );
    const text = d.entities.flatMap((e) => (e.kind === 'text' ? e.lines : [])).join('\n');
    expect(text).toContain('SCALE: N.T.S.');
    expect(text).not.toContain('SCALE ASSUMED');
    expect(text).not.toContain('1:1 model space');
    expect(dims(d)).toHaveLength(0);
    expect(d.warnings.join(' ')).toMatch(/not to scale.*1 dimension left out/);
  });

  it('does not snap equipment to catalogue sizes', () => {
    // A gutter box would be snapped to its catalogue size at a real scale.
    const d = layoutDetail(assumed([rect('g', 'gutter_box', 0, 0, 900, 300)]));
    const g = boxOf(poly(d, 'g'));
    expect(g.x1 - g.x0).toBeCloseTo(180, 0);
    expect(g.y1 - g.y0).toBeCloseTo(60, 0);
  });

  it('keeps the real scale and behaviour for user and catalogue sources', () => {
    for (const source of ['user', 'catalogue'] as const) {
      const d = layoutDetail(base([rect('m', 'meter', 100, 100, 140, 220)], { scale: { pxPerInch: 10, source, basis: '' } }));
      expect(d.scale).toMatchObject({ pxPerInch: 10, nts: false });
      expect(d.entities.flatMap((e) => (e.kind === 'text' ? e.lines : [])).join('\n')).toContain('1:1 model space');
    }
  });
});

describe('layoutDetail — title block width follows the drawing', () => {
  const widest = (d: DetailDrawing) => Math.max(...d.entities.filter((e): e is DrawText => e.kind === 'text' && e.role !== 'verify').map((t) => t.box.x1 - t.box.x0));
  const long = 'A long summary sentence that keeps going so that it has to wrap onto several lines in the title block. '.repeat(3);
  it('a small drawing gets a narrow title block, a wide one a wide block', () => {
    const small = layoutDetail(base([rect('m', 'other', 100, 100, 300, 300)], { summary: long }));
    const big = layoutDetail(base([rect('m', 'other', 0, 100, 2400, 300)], { summary: long, image: { width: 2500, height: 1000 } }));
    expect(widest(small)).toBeLessThanOrEqual(LAYOUT_STYLE.titleMinWidth + 1);
    expect(widest(big)).toBeGreaterThan(200);
    expect(widest(big)).toBeLessThanOrEqual(LAYOUT_STYLE.titleMaxWidth + 1);
  });
});

describe('layoutDetail — short, straight leaders', () => {
  const cable = (id: string, x: number): DetailItem => ({ id, kind: 'conduit', type: 'conduit', shape: { kind: 'cable', points: [[x, 50], [x + 40, 500], [x, 900]], width: 60, smooth: true, fill: 'solid' }, label: '', confidence: 0.9, hidden: false });
  const crowded = base([cable('c1', 300), cable('c2', 500), cable('c3', 700), rect('lug', 'other', 560, 700, 60, 60), rect('lug2', 'other', 360, 760, 60, 60)], {
    leaders: [
      { text: 'Lug A', at: [590, 730] },
      { text: 'Lug B', at: [390, 790] },
      { text: 'Cable 2', at: [540, 500] },
    ],
  });

  it('top-row labels only take near-vertical drops (fixtures and a cable-heavy close-up)', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN, crowded]) {
      for (const l of leaders(layoutDetail(spec))) {
        if (l.slot !== 'top') continue;
        expect(Math.abs(l.elbow[0] - l.arrow[0]), l.lines.join(' ')).toBeLessThanOrEqual(Math.abs(l.elbow[1] - l.arrow[1]) * LAYOUT_STYLE.leaderTopSlope + 1e-6);
      }
    }
  });

  it('an estimated dimension’s review tag sits right next to its own text', () => {
    for (const spec of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      const d = layoutDetail(spec);
      const est = dims(d).filter((x) => x.source === 'estimated');
      const tags = d.review.filter((m) => m.reason === 'estimated');
      est.forEach((x, i) => {
        const t = x.textBox;
        const gap = Math.max(t.x0 - tags[i].at[0], tags[i].at[0] - t.x1, t.y0 - tags[i].at[1], tags[i].at[1] - t.y1);
        expect(gap, x.label).toBeLessThanOrEqual(LAYOUT_STYLE.reviewTagRadius + 1.3);
      });
    }
  });
});
