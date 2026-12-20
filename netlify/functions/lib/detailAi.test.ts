// The model is told about the richer shapes (cable, smooth, arc, fill, weight,
// repeat, leader side), and what it returns in that schema validates cleanly.
import { describe, expect, it } from 'vitest';
import { layoutDetail } from '../../../src/lib/detail/layout';
import { validateSpec } from '../../../src/lib/detail/spec';
import { DETAIL_OUTPUT_SCHEMA, SYSTEM_PROMPT, mockSpec } from './detailAi';

type Node = { properties?: Record<string, Node>; items?: Node; anyOf?: Node[]; enum?: string[] };
const S = DETAIL_OUTPUT_SCHEMA as unknown as Node;
const item = S.properties!.items.items!;

describe('detailAi — richer shapes in the schema and the prompt', () => {
  it('offers rect, polyline, circle, cable and arc, with fill / smooth / weight / repeat / side', () => {
    const shapes = item.properties!.shape.anyOf!;
    const byKind = Object.fromEntries(shapes.map((s) => [s.properties!.kind.enum![0], s]));
    expect(Object.keys(byKind)).toEqual(['rect', 'polyline', 'circle', 'cable', 'arc']);
    expect(Object.keys(byKind.cable.properties!)).toEqual(['kind', 'points', 'width', 'smooth', 'fill']);
    expect(Object.keys(byKind.arc.properties!)).toEqual(['kind', 'cx', 'cy', 'r', 'start', 'end']);
    expect(byKind.polyline.properties!.smooth).toBeTruthy();
    for (const k of ['rect', 'polyline', 'circle', 'cable']) expect(byKind[k].properties!.fill.enum).toEqual(['none', 'solid', 'hatch']);
    expect(item.properties!.weight.enum).toEqual(['default', 'thin', 'medium', 'heavy']);
    expect(Object.keys(item.properties!.repeat.properties!)).toEqual(['count', 'dx', 'dy']);
    expect(S.properties!.leaders.items!.properties!.side.enum).toEqual(['left', 'right', 'top', 'auto']);
  });

  it('the prompt describes every new shape and option, with the arc angle convention', () => {
    for (const s of ['- cable:', '- arc:', 'smooth true', 'fill (', 'weight (', 'repeat (', 'side is', '90 points DOWN', 'clockwise as seen on the photo', '"kind":"cable"'])
      expect(SYSTEM_PROMPT).toContain(s);
    expect(SYSTEM_PROMPT).not.toContain('one open polyline per edge');
  });

  it('a schema-shaped answer with neutral values validates to the plain spec (defaults dropped) and lays out', () => {
    const raw = {
      version: 1,
      image: { width: 1000, height: 1000 },
      title: 't',
      summary: '',
      category: 'BOS',
      referenceProject: '',
      notes: [],
      scale: { pxPerInch: 10, source: 'user', basis: 'b' },
      items: [
        { id: 'a', kind: 'equipment', type: 'other', shape: { kind: 'rect', x: 0, y: 0, w: 100, h: 100, fill: 'none' }, label: '', confidence: 0.9, hidden: false, weight: 'default', repeat: { count: 1, dx: 0, dy: 0 } },
        { id: 'b', kind: 'conduit', type: 'other', shape: { kind: 'cable', points: [[200, 0], [260, 400]], width: 40, smooth: true, fill: 'solid' }, label: '', confidence: 0.9, hidden: false, weight: 'heavy', repeat: { count: 3, dx: 80, dy: 0 } },
        { id: 'c', kind: 'equipment', type: 'other', shape: { kind: 'arc', cx: 500, cy: 500, r: 50, start: 0, end: 180 }, label: '', confidence: 0.9, hidden: false, weight: 'default', repeat: { count: 1, dx: 0, dy: 0 } },
      ],
      leaders: [{ text: 'x', at: [50, 50], side: 'auto' }],
      dims: [],
      questions: [],
    };
    const s = validateSpec(raw);
    expect(s.items[0]).toEqual({ id: 'a', kind: 'equipment', type: 'other', shape: { kind: 'rect', x: 0, y: 0, w: 100, h: 100 }, label: '', confidence: 0.9, hidden: false });
    expect(s.items[1]).toMatchObject({ weight: 'heavy', repeat: { count: 3, dx: 80, dy: 0 } });
    expect(s.leaders[0]).toEqual({ text: 'x', at: [50, 50] });
    const d = layoutDetail(s);
    expect(d.entities.filter((e) => e.kind === 'hatch')).toHaveLength(3);
    expect(d.entities.filter((e) => e.kind === 'arc')).toHaveLength(1);
  });

  it('mock mode still returns a valid spec', () => {
    const s = mockSpec(800, 600, '');
    expect(validateSpec(s)).toEqual(s);
    expect(() => layoutDetail(s)).not.toThrow();
  });
});
