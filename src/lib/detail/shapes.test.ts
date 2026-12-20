// Richer shapes (cable, smooth polyline, arc, fill, weight, repeat, leader
// side) through validateSpec → layoutDetail → DXF, plus backward compatibility.
import { describe, expect, it } from 'vitest';
import { buildDetailDxf } from './dxf';
import { FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN } from './fixtures';
import { catmullRom, LAYOUT_STYLE, layoutDetail, type DrawArc, type DrawHatch, type DrawPolyline } from './layout';
import { SPEC_LIMITS, validateSpec, type DetailSpec } from './spec';

function spec(items: unknown[], extra: Record<string, unknown> = {}): DetailSpec {
  return validateSpec({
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
  });
}
const item = (shape: unknown, more: Record<string, unknown> = {}) => ({ id: 'a', kind: 'conduit', type: 'conduit', shape, label: '', confidence: 0.9, hidden: false, ...more });
const polys = (s: DetailSpec) => layoutDetail(s).entities.filter((e): e is DrawPolyline => e.kind === 'polyline' && !!e.itemId);
const onGrid = (v: number) => Math.abs(v * 2 - Math.round(v * 2)) < 1e-9;

/** DXF entity records of one type in ENTITIES: arrays of [code, value]. */
function dxfEntities(dxf: string, type: string): [number, string][][] {
  const lines = dxf.split('\n');
  const out: [number, string][][] = [];
  let inEnt = false;
  let cur: [number, string][] | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = Number(lines[i].trim());
    const v = lines[i + 1];
    if (c === 2 && lines[i - 1] === 'SECTION') inEnt = v === 'ENTITIES';
    if (c === 0) {
      cur = inEnt && v === type ? [] : null;
      if (cur) out.push(cur);
    } else cur?.push([c, v]);
  }
  return out;
}

describe('validateSpec — backward compatible, tolerant', () => {
  it('stored rect / polyline / circle specs validate to exactly the same object (no new keys)', () => {
    for (const f of [FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN]) {
      expect(validateSpec(f)).toEqual(validateSpec(JSON.parse(JSON.stringify(f))));
      const again = validateSpec(f);
      for (const it of again.items) {
        expect(it).not.toHaveProperty('weight');
        expect(it).not.toHaveProperty('repeat');
        expect(it.shape).not.toHaveProperty('fill');
        expect(it.shape).not.toHaveProperty('smooth');
      }
      for (const l of again.leaders) expect(l).not.toHaveProperty('side');
    }
  });

  it('accepts {x, y} points and infers a missing shape kind', () => {
    const s = spec([item({ points: [{ x: 1, y: 2 }, [3, 4]] }), item({ x: 0, y: 0, w: 5, h: 5 }), item({ cx: 1, cy: 1, r: 2 }), item({ points: [[0, 0], [9, 9]], width: 4 })]);
    expect(s.items.map((i) => i.shape.kind)).toEqual(['polyline', 'rect', 'circle', 'cable']);
    expect(s.items[0].shape).toMatchObject({ points: [[1, 2], [3, 4]] });
  });

  it('raises the limits to 200 items and 200 points', () => {
    expect(SPEC_LIMITS.items).toBe(200);
    expect(SPEC_LIMITS.points).toBe(200);
    const many = Array.from({ length: 250 }, (_, i) => item({ kind: 'rect', x: i, y: 0, w: 1, h: 1 }, { id: `r${i}` }));
    expect(spec(many).items).toHaveLength(200);
    const pts = Array.from({ length: 250 }, (_, i) => [i, i % 7]);
    const p = spec([item({ kind: 'polyline', points: pts, closed: false })]).items[0].shape;
    expect(p.kind === 'polyline' && p.points.length).toBe(200);
  });

  it('reads cable, smooth, arc, fill, weight, repeat and leader side; drops bad values', () => {
    const s = spec(
      [
        item({ kind: 'cable', points: [[0, 0], [10, 50], [0, 100]], width: 8, fill: 'solid' }, { weight: 'heavy', repeat: { count: 999, dx: 20, dy: 0 } }),
        item({ kind: 'polyline', points: [[0, 0], [5, 5]], closed: false, smooth: true, fill: 'solid' }, { weight: 'enormous', repeat: { count: 1, dx: 5 } }),
        item({ kind: 'arc', cx: 5, cy: 5, r: 3, start: -90, end: 450 }),
      ],
      { leaders: [{ text: 'x', at: [1, 1], side: 'top' }, { text: 'y', at: [1, 1], side: 'sideways' }] },
    );
    const [c, p, a] = s.items;
    expect(c.shape).toEqual({ kind: 'cable', points: [[0, 0], [10, 50], [0, 100]], width: 8, smooth: true, fill: 'solid' });
    expect(c.weight).toBe('heavy');
    expect(c.repeat).toEqual({ count: SPEC_LIMITS.repeat, dx: 20, dy: 0 });
    // fill on an open polyline means nothing; a bad weight / a 1-copy repeat are dropped.
    expect(p.shape).toEqual({ kind: 'polyline', points: [[0, 0], [5, 5]], closed: false, smooth: true });
    expect(p.weight).toBeUndefined();
    expect(p.repeat).toBeUndefined();
    expect(a.shape).toEqual({ kind: 'arc', cx: 5, cy: 5, r: 3, start: 270, end: 90 });
    expect(s.leaders.map((l) => l.side)).toEqual(['top', undefined]);
    expect(() => spec([item({ kind: 'cable', points: [[0, 0], [1, 1]], width: 0 })])).toThrow(/no width/);
    expect(() => spec([item({ kind: 'arc', cx: 0, cy: 0, r: 1, start: 10, end: 370 })])).toThrow(/empty arc/);
  });
});

describe('layoutDetail — new shapes', () => {
  it('cables and smooth polylines are not squared up or snapped (no kinks), and cables get two edges', () => {
    // 5° off vertical: a plain polyline is squared to exactly vertical; these must not be.
    const pts = [[500, 100], [510, 214], [520, 328]];
    const plain = polys(spec([item({ kind: 'polyline', points: pts, closed: false })]))[0];
    expect(plain.points.every((p) => p[0] === plain.points[0][0])).toBe(true);
    const smooth = polys(spec([item({ kind: 'polyline', points: pts, closed: false, smooth: true })]))[0];
    expect(new Set(smooth.points.map((p) => p[0])).size).toBeGreaterThan(2);
    expect(smooth.points.length).toBe((pts.length - 1) * LAYOUT_STYLE.smoothSamples + 1);
    expect(smooth.points.some((p) => !onGrid(p[0]))).toBe(true);
    const cable = polys(spec([item({ kind: 'cable', points: pts, width: 20 })]))[0];
    expect(cable.closed).toBe(true);
    // Edges ±1" (20 px / 10 px/in / 2) either side of the centre line: the end cap is 2" across.
    const n = cable.points.length / 2;
    const width = Math.hypot(cable.points[0][0] - cable.points[cable.points.length - 1][0], cable.points[0][1] - cable.points[cable.points.length - 1][1]);
    expect(width).toBeCloseTo(2, 6);
    expect(n).toBe(smooth.points.length);
  });

  it('a cable end next to a box is not pulled onto the box edge', () => {
    const s = spec([item({ kind: 'rect', x: 400, y: 400, w: 200, h: 200 }, { id: 'box', kind: 'equipment', type: 'junction_box' }), item({ kind: 'cable', points: [[505, 100], [505, 395]], width: 20, smooth: false }, { id: 'c' })]);
    const c = polys(s).find((p) => p.itemId === 'c')!;
    // The end stays at y = (1000 - 395) / 10 = 60.5 (a conduit end would be snapped onto the box top).
    expect(Math.min(...c.points.map((p) => p[1]))).toBeCloseTo(60.5, 6);
  });

  it('catmullRom passes through every input point', () => {
    const pts: [number, number][] = [[0, 0], [10, 5], [20, -5], [30, 0]];
    const out = catmullRom(pts, false, 4);
    pts.forEach((p, i) => expect(out[i * 4]).toEqual(p));
  });

  it('an arc keeps its image angle convention (clockwise on the photo) as a y-up CCW arc', () => {
    const d = layoutDetail(spec([item({ kind: 'arc', cx: 500, cy: 500, r: 100, start: 0, end: 90 })]));
    const a = d.entities.find((e): e is DrawArc => e.kind === 'arc')!;
    expect(a.center).toEqual([50, 50]);
    expect(a.r).toBe(10);
    // Image 0→90 (right → down) = y-up 270→360.
    expect([a.start, a.end]).toEqual([270, 0]);
  });

  it('fills closed shapes on SOW-DETAIL-GEOM-FILL, drawn before the outlines; open polylines never fill', () => {
    const d = layoutDetail(
      spec([
        item({ kind: 'rect', x: 0, y: 0, w: 100, h: 100, fill: 'hatch' }, { id: 'r', kind: 'equipment', type: 'other' }),
        item({ kind: 'circle', cx: 500, cy: 500, r: 50, fill: 'solid' }, { id: 'c' }),
        item({ kind: 'cable', points: [[200, 200], [300, 600]], width: 30, fill: 'solid' }, { id: 'k' }),
        item({ kind: 'polyline', points: [[0, 900], [100, 900], [50, 800]], closed: true, fill: 'solid' }, { id: 'p' }),
        item({ kind: 'polyline', points: [[0, 0], [100, 900]], closed: false, fill: 'solid' }, { id: 'o' }),
      ]),
    );
    const fills = d.entities.filter((e): e is DrawHatch => e.kind === 'hatch');
    expect(fills.map((f) => [f.itemId, f.pattern, f.layer])).toEqual([
      ['r', 'hatch', 'SOW-DETAIL-GEOM-FILL'],
      ['c', 'solid', 'SOW-DETAIL-GEOM-FILL'],
      ['k', 'solid', 'SOW-DETAIL-GEOM-FILL'],
      ['p', 'solid', 'SOW-DETAIL-GEOM-FILL'],
    ]);
    const firstGeom = d.entities.findIndex((e) => e.kind === 'polyline' && e.itemId);
    expect(d.entities.findIndex((e) => e.kind === 'hatch')).toBeLessThan(firstGeom);
  });

  it('weight → entity lineweight; repeat → copies offset by dx/dy, reviewed once', () => {
    const d = layoutDetail(spec([item({ kind: 'circle', cx: 100, cy: 100, r: 10 }, { id: 's', weight: 'heavy', confidence: 0.3, repeat: { count: 4, dx: 50, dy: 0 } })]));
    const circles = d.entities.filter((e) => e.kind === 'circle' && e.itemId);
    expect(circles).toHaveLength(4);
    expect(circles.map((c) => c.kind === 'circle' && c.center[0])).toEqual([10, 15, 20, 25]);
    for (const c of circles) expect(c.kind === 'circle' && c.lineweight).toBe(LAYOUT_STYLE.weights.heavy);
    expect(d.review).toHaveLength(1);
  });

  it('a leader side hint is followed when it costs nothing', () => {
    const s = spec([item({ kind: 'rect', x: 450, y: 450, w: 100, h: 100 }, { kind: 'equipment', type: 'other' })], {
      leaders: [
        { text: 'L', at: [460, 500], side: 'right' },
        { text: 'T', at: [540, 500], side: 'left' },
      ],
    });
    const ls = layoutDetail(s).entities.filter((e) => e.kind === 'leader');
    expect(ls.map((l) => l.kind === 'leader' && l.slot)).toEqual(['right', 'left']);
  });
});

describe('buildDetailDxf — new shapes', () => {
  const s = spec([
    item({ kind: 'arc', cx: 500, cy: 500, r: 100, start: 0, end: 180 }, { id: 'a', weight: 'thin' }),
    item({ kind: 'rect', x: 0, y: 0, w: 100, h: 100, fill: 'hatch' }, { id: 'r', kind: 'equipment', type: 'other' }),
    item({ kind: 'cable', points: [[200, 200], [300, 600]], width: 30, fill: 'solid' }, { id: 'k' }),
  ]);
  const dxf = buildDetailDxf(s);

  it('writes a real ARC with y-up CCW angles and the item lineweight', () => {
    const [arc] = dxfEntities(dxf, 'ARC');
    const g = (c: number) => arc.find(([k]) => k === c)?.[1];
    expect([g(50), g(51)]).toEqual(['180.0', '0.0']);
    expect(g(40)).toBe('10.0');
    expect(g(370)).toBe(String(LAYOUT_STYLE.weights.thin));
  });

  it('writes HATCH (SOLID and ANSI31) on SOW-DETAIL-GEOM-FILL with one closed polyline boundary', () => {
    const hs = dxfEntities(dxf, 'HATCH');
    expect(hs).toHaveLength(2);
    const g = (h: [number, string][], c: number) => h.find(([k]) => k === c)?.[1];
    expect(hs.map((h) => [g(h, 8), g(h, 2), g(h, 70)])).toEqual([
      ['SOW-DETAIL-GEOM-FILL', 'ANSI31', '0'],
      ['SOW-DETAIL-GEOM-FILL', 'SOLID', '1'],
    ]);
    for (const h of hs) {
      expect(g(h, 91)).toBe('1');
      expect(g(h, 73)).toBe('1');
      expect(Number(g(h, 93))).toBe(h.filter(([k]) => k === 10).length - 1); // + the elevation point
    }
  });

  it('items without weight write no entity lineweight (ByLayer)', () => {
    for (const p of dxfEntities(buildDetailDxf(FIXTURE_BOS_WALL), 'LWPOLYLINE')) expect(p.some(([k]) => k === 370)).toBe(false);
  });
});

