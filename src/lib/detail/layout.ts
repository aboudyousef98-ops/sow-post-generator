// Detail Library — layout: drawing spec (pixels) → drawing model (inches).
//
// The model is the single source for the DXF writer (dxf.ts) AND the SVG
// preview: every line, text, leader and dimension is already placed here, in
// drawing units (inches, origin at the photo's bottom-left, y UP), with its
// layer. A renderer only has to draw what it is given — no layout decisions.
//
// What happens to the spec:
//   1. pixels → inches: x / pxPerInch, (imageHeight − y) / pxPerInch (y flipped).
//      With an ASSUMED scale the drawing is N.T.S.: pxPerInch is replaced so the
//      subject's long side is NTS_LONG_SIDE, with no catalogue sizes and no
//      dimensions (their values would be fake);
//   2. rectangles squared up and snapped to a 0.5" grid; near-horizontal /
//      near-vertical conduit segments made exact; points snapped to 0.5";
//   3. recognised equipment snapped to catalogue sizes (catalogue.ts), keeping
//      the centre (or the bottom for floor-standing batteries); conduit ends,
//      leader arrows and dimension points that sat on/near a resized box are
//      carried along with it, so connected runs still meet;
//   4. dimensions placed beside the geometry, clear of equipment and of each
//      other, showing the measured model distance rounded like SECTIONS does;
//   5. leader texts stacked in a left column, a right column or a row above
//      everything else (whichever crosses the least equipment), so labels
//      never overlap;
//   6. title, summary, notes, photo frame, numbered review tags and their legend added.
//
// Pure TypeScript and deterministic: no Date, no randomness; the date and the
// photo file name come in through LayoutOptions.

import { catalogueSize } from './catalogue';
import { DETAIL_LAYERS, type LayerDef, type LayerName } from './layers';
import { blockHeight, plainLine, textWidth, wrapText, type FontName } from './mtext';
import { LOW_CONFIDENCE, validateSpec, type DetailItem, type DetailShape, type DetailSpec, type DimSource, type LeaderSide, type ScaleSource } from './spec';

// ---- model types --------------------------------------------------------------

/** A point in drawing units (inches), y up. */
export type Vec = [number, number];

/** Axis-aligned box, x0 < x1, y0 < y1 (y up). */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** MTEXT attachment: Top/Middle/Bottom × Left/Center/Right (DXF 71 = 1..9). */
export type Attach = 'TL' | 'TC' | 'TR' | 'ML' | 'MC' | 'MR' | 'BL' | 'BC' | 'BR';

interface OnLayer {
  layer: LayerName;
}

export interface DrawLine extends OnLayer {
  kind: 'line';
  a: Vec;
  b: Vec;
}

export interface DrawPolyline extends OnLayer {
  kind: 'polyline';
  points: Vec[];
  closed: boolean;
  /** The spec item this outline draws, if any. */
  itemId?: string;
  /** Entity lineweight (1/100 mm, DXF 370) from the item's `weight`; absent = ByLayer. */
  lineweight?: number;
}

export interface DrawCircle extends OnLayer {
  kind: 'circle';
  center: Vec;
  r: number;
  itemId?: string;
  lineweight?: number;
}

/** A circular arc, y up: counter-clockwise from `start` to `end` (degrees), like a DXF ARC. */
export interface DrawArc extends OnLayer {
  kind: 'arc';
  center: Vec;
  r: number;
  start: number;
  end: number;
  itemId?: string;
  lineweight?: number;
}

/** A filled closed boundary (DXF HATCH on SOW-DETAIL-GEOM-FILL): solid, or the ANSI31 pattern. */
export interface DrawHatch extends OnLayer {
  kind: 'hatch';
  boundary: Vec[];
  pattern: 'solid' | 'hatch';
  itemId?: string;
}

export type TextRole = 'title' | 'meta' | 'summary' | 'notes' | 'questions' | 'photo' | 'verify';

/** A text block. `lines` are PLAIN text (not escaped); renderers escape. */
export interface DrawText extends OnLayer {
  kind: 'text';
  at: Vec;
  attach: Attach;
  height: number;
  lines: string[];
  font: FontName;
  /** Degrees, counter-clockwise. */
  angle: 0 | 90;
  /** Estimated extents (for overlap checks and SVG clipping). */
  box: Box;
  role: TextRole;
}

/**
 * A straight leader with a horizontal landing: arrow → elbow → landingEnd,
 * text beside landingEnd. Written as a MULTILEADER (or LEADER + MTEXT).
 */
export interface DrawLeader extends OnLayer {
  kind: 'leader';
  /** Arrow tip, on the thing being labelled. */
  arrow: Vec;
  /** Where the sloped line meets the horizontal landing. */
  elbow: Vec;
  /** Outer end of the landing; the text starts `landingGap` beyond it. */
  landingEnd: Vec;
  /** Where the label was placed: left column, right column, or the row above the drawing. */
  slot: 'left' | 'right' | 'top';
  /** Which way the landing points; the text is on this side. 'right' = text left-aligned. */
  side: 'left' | 'right';
  lines: string[];
  /** The label as given, before wrapping (so a shortened label never gains spaces where wrapping broke a word). */
  text?: string;
  textHeight: number;
  arrowSize: number;
  landingGap: number;
  /** Top corner of the text block next to the landing (top-left on the right side, top-right on the left). */
  textAt: Vec;
  textBox: Box;
  /** Closed filled arrowhead triangle (tip first). */
  arrowHead: Vec[];
}

/** A linear dimension in the SECTIONS style, with its rendered geometry. */
export interface DrawDim extends OnLayer {
  kind: 'dim';
  orientation: 'horizontal' | 'vertical';
  /** Measured points (extension line origins). */
  p1: Vec;
  p2: Vec;
  /** y of the dimension line (horizontal) or x (vertical). */
  linePos: number;
  /** Exact model distance. */
  measured: number;
  /** What SECTIONS shows: rounded to 0.5 (DIMRND), then to 0 decimals (DIMDEC). */
  shown: number;
  /** e.g. `48"`. */
  label: string;
  source: DimSource;
  /** Middle-centre of the text. */
  textAt: Vec;
  textAngle: 0 | 90;
  /** Text slid along the dimension line to clear a leader (DXF: user-positioned text). */
  textMoved: boolean;
  textHeight: number;
  textBox: Box;
  /**
   * Definition points for the DXF (groups 13/14): p1 / p2 moved across the
   * dimension by LAYOUT_STYLE.dimExtGap toward the dimension line, so the
   * extension lines stand clear of the object even when AutoCAD regenerates
   * them with the locked (tiny) DIMEXO. The measured length is unchanged.
   * Absent on drawings from older layouts: use p1 / p2.
   */
  defPoints?: [Vec, Vec];
  extLines: [Vec, Vec][];
  dimLines: [Vec, Vec][];
  /** Closed filled arrowhead triangles (tip first). */
  arrowHeads: Vec[][];
  /** Colour of the rendered dimension (SECTIONS DIMCLRD/E/T = 7). */
  aci: number;
}

export type DrawEntity = DrawLine | DrawPolyline | DrawCircle | DrawArc | DrawHatch | DrawText | DrawLeader | DrawDim;

export interface DetailDrawing {
  units: 'in';
  /** The SOW-DETAIL-* layers (colours for DXF and for a light preview). */
  layers: readonly LayerDef[];
  /** In drawing order: photo frame, geometry, dimensions, leaders, title, review marks. */
  entities: DrawEntity[];
  /** Everything, including non-plotting layers. */
  bounds: Box;
  /** The photo's extents at drawing scale ((0,0) = its bottom-left corner). */
  photoFrame: Box;
  /**
   * pxPerInch is the EFFECTIVE scale used for drawing. `nts` = not to scale:
   * the spec's scale was only assumed, so the drawing was sized to fit the
   * fixed text heights (subject long side = NTS_LONG_SIDE) instead.
   */
  scale: { pxPerInch: number; source: ScaleSource; basis: string; nts: boolean };
  /** The numbered review tags on the REVIEW layer, in number order (also listed in the title block legend). */
  review: ReviewMark[];
  /** Things the layout could not do cleanly (plain words). */
  warnings: string[];
}

/** One numbered review tag: what to check and why. */
export interface ReviewMark {
  n: number;
  what: string;
  reason: 'low confidence' | 'estimated';
  itemId?: string;
  /** Centre of the tag circle. */
  at: Vec;
}

export interface LayoutOptions {
  /** File name of the photo, shown with the photo frame. Default: derived from the title. */
  photoFileName?: string;
  /** Date shown in the title block, e.g. '2026-12-20'. Omitted when not given. */
  date?: string;
}

// ---- style constants (drawing units = inches) -----------------------------------

export const LAYOUT_STYLE = {
  snap: 0.5,
  leaderTextHeight: 2.0,
  leaderArrowSize: 2.0,
  /** Landing length. The template's style says 0.36; 2.0 keeps the landing visible at 2.0 text. */
  leaderDogleg: 2.0,
  /** MLEADERSTYLE Standard landing gap. */
  leaderLandingGap: 0.09,
  leaderMaxWidth: 50,
  leaderColumnGap: 8,
  leaderSpacing: 1.0,
  /** Clear space between two labels in the row above the drawing. */
  leaderRowGap: 5,
  dimTextHeight: 2.5,
  dimArrowSize: 1.0,
  dimExo: 0.04,
  dimExe: 0.04,
  /**
   * Visible gap between the object and its extension lines. Not a style
   * value (SECTIONS keeps DIMEXO 0.04): the definition points themselves are
   * placed this far off the object (DrawDim.defPoints).
   */
  dimExtGap: 1.5,
  /** Nearest a dimension line may sit to the outside of what it measures. */
  dimMinOffset: 10,
  dimRound: 0.5,
  dimColor: 7,
  titleHeight: 3.67,
  /** Title block column width = drawing width, clamped to these. */
  titleMinWidth: 80,
  titleMaxWidth: 260,
  bodyHeight: 2.42,
  reviewHeight: 1.5,
  /** Numbered review tag: circle radius and number height. */
  reviewTagRadius: 1.2,
  reviewTagHeight: 1.4,
  /**
   * Collision margin for text. Layout measures Arial; a viewer that falls
   * back to a wider font (DejaVu Sans in the ezdxf/PNG check, ~12% wider)
   * must still show no overlap, so text boxes are compared with this much
   * extra size on every side (fraction of the box size, plus clearance).
   */
  textFit: 0.08,
  textClear: 0.4,
  /**
   * Leader labels the layout guarantees to place without any text overlap
   * (tested with random specs). The spec allows up to 60; past this cap a
   * crowded drawing can still overlap and gets a warning.
   */
  leaderCap: 40,
  /** Leader cost per inch of sloped line. */
  leaderLengthCost: 0.5,
  /** A top-row label is fine only while the line falls within this run/rise (≈ 17° off vertical). */
  leaderTopSlope: 0.3,
  /** Cost of a slanted top-row leader (plus 10 per inch of sideways run). */
  leaderTopSlantCost: 800,
  /** Top-row targets deeper than this below the top of the drawing cost leaderTopDepthCost per inch. */
  leaderTopReach: 20,
  leaderTopDepthCost: 0,
  /** Cost per filled-shape / cable edge a leader line crosses. */
  leaderFillCrossCost: 250,
  /** Linetype scale for the HIDDEN layer (pattern is 0.375 long). */
  hiddenLtScale: 8,
  /** Item `weight` → entity lineweight (1/100 mm). */
  weights: { thin: 13, medium: 35, heavy: 70 },
  /** Catmull-Rom samples per segment for smooth polylines and cables. */
  smoothSamples: 8,
  /** Pattern scale of the 'hatch' fill (ANSI31: 0.125 spacing × scale). */
  hatchScale: 8,
} as const;

const S = LAYOUT_STYLE;

/**
 * Not-to-scale sizing: with an ASSUMED scale the model's pxPerInch is a guess
 * (a close-up at 60 px/in came out 20" tall under 2" labels). The subject is
 * drawn with its long side this many inches instead, so the fixed text
 * heights read right (the BOS sample that looks right is ~200 wide), and the
 * drawing is marked N.T.S.
 */
export const NTS_LONG_SIDE = 180;

/** Pixel extents of the items (the subject); the whole image when there are none. */
export function subjectPxBox(spec: DetailSpec): Box {
  const b = emptyBox();
  for (const it of spec.items) {
    const s = it.shape;
    if (s.kind === 'rect') {
      addPt(b, [s.x, s.y]);
      addPt(b, [s.x + s.w, s.y + s.h]);
    } else if (s.kind === 'circle' || s.kind === 'arc') {
      addPt(b, [s.cx - s.r, s.cy - s.r]);
      addPt(b, [s.cx + s.r, s.cy + s.r]);
    } else {
      const hw = s.kind === 'cable' ? s.width / 2 : 0;
      for (const p of s.points) {
        addPt(b, [p[0] - hw, p[1] - hw]);
        addPt(b, [p[0] + hw, p[1] + hw]);
      }
    }
  }
  if (!Number.isFinite(b.x0) || Math.max(b.x1 - b.x0, b.y1 - b.y0) < 1) return { x0: 0, y0: 0, x1: spec.image.width, y1: spec.image.height };
  return b;
}

/** The px-per-inch a drawing is laid out at: the spec's, or the N.T.S. fit when assumed. */
export function effectiveScale(spec: DetailSpec): { pxPerInch: number; nts: boolean } {
  if (spec.scale.source !== 'assumed') return { pxPerInch: spec.scale.pxPerInch, nts: false };
  const b = subjectPxBox(spec);
  const long = Math.max(b.x1 - b.x0, b.y1 - b.y0);
  return { pxPerInch: long / NTS_LONG_SIDE, nts: true };
}

// ---- small geometry helpers ----------------------------------------------------

const clean = (v: number): number => {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};
const snap = (v: number): number => clean(Math.round(v / S.snap) * S.snap);
const snapV = (p: Vec): Vec => [snap(p[0]), snap(p[1])];
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function emptyBox(): Box {
  return { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
}

function addPt(b: Box, p: Vec): void {
  b.x0 = Math.min(b.x0, p[0]);
  b.y0 = Math.min(b.y0, p[1]);
  b.x1 = Math.max(b.x1, p[0]);
  b.y1 = Math.max(b.y1, p[1]);
}

function addBox(b: Box, o: Box): void {
  if (!Number.isFinite(o.x0)) return;
  addPt(b, [o.x0, o.y0]);
  addPt(b, [o.x1, o.y1]);
}

const grow = (b: Box, d: number): Box => ({ x0: b.x0 - d, y0: b.y0 - d, x1: b.x1 + d, y1: b.y1 + d });

export function boxesOverlap(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/**
 * A text box as collision checks see it: grown along its long side by
 * LAYOUT_STYLE.textFit of its length (a wider fallback font) and by
 * textClear on every side.
 */
export function textInk(b: Box): Box {
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const dx = (w >= h ? w * S.textFit : 0) + S.textClear;
  const dy = (h > w ? h * S.textFit : 0) + S.textClear;
  return { x0: b.x0 - dx, x1: b.x1 + dx, y0: b.y0 - dy, y1: b.y1 + dy };
}

/** Two texts too close to read apart (see textInk). */
export function textsOverlap(a: Box, b: Box): boolean {
  return boxesOverlap(textInk(a), textInk(b));
}

function distOutside(p: Vec, b: Box): number {
  const dx = Math.max(b.x0 - p[0], 0, p[0] - b.x1);
  const dy = Math.max(b.y0 - p[1], 0, p[1] - b.y1);
  return Math.hypot(dx, dy);
}

/** Does segment a→b pass through the open box? (Liang–Barsky clip.) */
export function segmentHitsBox(a: Vec, b: Vec, box: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const tests: [number, number][] = [
    [-dx, a[0] - box.x0],
    [dx, box.x1 - a[0]],
    [-dy, a[1] - box.y0],
    [dy, box.y1 - a[1]],
  ];
  for (const [p, q] of tests) {
    if (p === 0) {
      if (q <= 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t1 - t0 > 1e-9;
}

function polyBox(points: Vec[]): Box {
  const b = emptyBox();
  for (const p of points) addPt(b, p);
  return b;
}

/** Closed filled arrowhead: tip, then the two base corners (length = size, width = size/3). */
export function arrowTriangle(tip: Vec, dir: Vec, size: number): Vec[] {
  const len = Math.hypot(dir[0], dir[1]) || 1;
  const ux = dir[0] / len;
  const uy = dir[1] / len;
  const bx = tip[0] - ux * size;
  const by = tip[1] - uy * size;
  const hw = size / 6;
  return [tip, [clean(bx - uy * hw), clean(by + ux * hw)], [clean(bx + uy * hw), clean(by - ux * hw)]];
}

/** Box of an MTEXT block given its attachment point. */
export function textBox(at: Vec, attach: Attach, width: number, height: number, angle: 0 | 90 = 0): Box {
  const col = attach[1];
  const row = attach[0];
  // Local frame: u along the text, v up the text.
  const u0 = col === 'L' ? 0 : col === 'C' ? -width / 2 : -width;
  const v1 = row === 'T' ? 0 : row === 'M' ? height / 2 : height;
  const local = { u0, u1: u0 + width, v0: v1 - height, v1 };
  if (angle === 0) return { x0: at[0] + local.u0, x1: at[0] + local.u1, y0: at[1] + local.v0, y1: at[1] + local.v1 };
  // 90°: u → +y, v → −x
  return { x0: at[0] - local.v1, x1: at[0] - local.v0, y0: at[1] + local.u0, y1: at[1] + local.u1 };
}

function makeText(
  layer: LayerName,
  role: TextRole,
  at: Vec,
  attach: Attach,
  height: number,
  lines: string[],
  font: FontName,
  angle: 0 | 90 = 0,
): DrawText {
  const width = Math.max(0, ...lines.map((l) => textWidth(l, height, font)));
  return { kind: 'text', layer, role, at, attach, height, lines, font, angle, box: textBox(at, attach, width, blockHeight(lines.length, height), angle) };
}

// ---- curves, offsets, repeats ---------------------------------------------------

/** Uniform Catmull-Rom through the points, sampled densely (ends kept exactly). */
export function catmullRom(pts: Vec[], closed = false, n: number = S.smoothSamples): Vec[] {
  if (pts.length < 3 && !closed) return pts.map((p) => [clean(p[0]), clean(p[1])]);
  const N = pts.length;
  const at = (i: number): Vec => (closed ? pts[((i % N) + N) % N] : pts[clamp(i, 0, N - 1)]);
  const out: Vec[] = [];
  const segs = closed ? N : N - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([clean(f(p0[0], p1[0], p2[0], p3[0])), clean(f(p0[1], p1[1], p2[1], p3[1]))]);
    }
  }
  if (!closed) out.push([clean(pts[N - 1][0]), clean(pts[N - 1][1])]);
  return out;
}

/** The two edges of a centre line offset by ±hw (normals from the averaged tangent). */
export function offsetEdges(c: Vec[], hw: number): { left: Vec[]; right: Vec[] } {
  const left: Vec[] = [];
  const right: Vec[] = [];
  for (let i = 0; i < c.length; i++) {
    const a = c[Math.max(0, i - 1)];
    const b = c[Math.min(c.length - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / len;
    const ny = (b[0] - a[0]) / len;
    left.push([clean(c[i][0] + nx * hw), clean(c[i][1] + ny * hw)]);
    right.push([clean(c[i][0] - nx * hw), clean(c[i][1] - ny * hw)]);
  }
  return { left, right };
}

/** Points along an arc (y up, CCW from start to end, degrees). */
export function arcPoints(center: Vec, r: number, start: number, end: number, step = 6): Vec[] {
  let sweep = end - start;
  while (sweep <= 0) sweep += 360;
  const n = Math.max(2, Math.ceil(sweep / step));
  const out: Vec[] = [];
  for (let k = 0; k <= n; k++) {
    const a = ((start + (sweep * k) / n) * Math.PI) / 180;
    out.push([clean(center[0] + r * Math.cos(a)), clean(center[1] + r * Math.sin(a))]);
  }
  return out;
}

function moveShape(s: DetailShape, dx: number, dy: number): DetailShape {
  const mv = (p: readonly [number, number]): [number, number] => [p[0] + dx, p[1] + dy];
  switch (s.kind) {
    case 'rect':
      return { ...s, x: s.x + dx, y: s.y + dy };
    case 'circle':
    case 'arc':
      return { ...s, cx: s.cx + dx, cy: s.cy + dy };
    case 'polyline':
    case 'cable':
      return { ...s, points: s.points.map(mv) };
  }
}

/** Items with `repeat` expanded into copies (ids `<id>~2`, `<id>~3`, ...). Copy ids are added to `copies`. */
export function expandRepeats(items: DetailItem[], copies: Set<string>): DetailItem[] {
  const taken = new Set(items.map((i) => i.id));
  const out: DetailItem[] = [];
  for (const it of items) {
    out.push(it);
    if (!it.repeat) continue;
    for (let k = 1; k < it.repeat.count; k++) {
      let id = `${it.id}~${k + 1}`;
      while (taken.has(id)) id = `${id}_`;
      taken.add(id);
      copies.add(id);
      out.push({ ...it, id, repeat: undefined, shape: moveShape(it.shape, it.repeat.dx * k, it.repeat.dy * k) });
    }
  }
  return out;
}

// ---- layout ---------------------------------------------------------------------

interface RectMap {
  itemId: string;
  old: Box;
  neu: Box;
}

function layerFor(item: DetailItem): LayerName {
  if (item.hidden) return 'SOW-DETAIL-GEOM-HIDDEN';
  if (item.kind === 'equipment') return 'SOW-DETAIL-GEOM-EQUIP';
  if (item.kind === 'conduit' || item.kind === 'fitting') return 'SOW-DETAIL-GEOM-CONDUIT';
  return 'SOW-DETAIL-GEOM-WALL';
}

/** What SECTIONS displays for a distance: DIMRND 0.5, then DIMDEC 0 (half up). */
export function sectionsValue(measured: number): number {
  const r = Math.round(measured / S.dimRound) * S.dimRound;
  return Math.floor(r + 0.5);
}

export function dimLabel(measured: number): string {
  return `${sectionsValue(measured)}"`;
}

function slug(s: string): string {
  return (
    plainLine(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'detail'
  );
}

/** Default photo file name for a spec (matches the DXF name the UI will offer). */
export function defaultPhotoFileName(title: string): string {
  return `${slug(title)}.jpg`;
}

/**
 * Lay out a drawing spec. The spec is re-validated first (cheap, idempotent),
 * so anything that reaches the DXF writer has passed validateSpec.
 */
export function layoutDetail(input: DetailSpec, opts: LayoutOptions = {}): DetailDrawing {
  const valid = validateSpec(input);
  // Repeats become real items (copies) before anything else sees them.
  const copies = new Set<string>();
  const spec: DetailSpec = { ...valid, items: expandRepeats(valid.items, copies) };
  const { pxPerInch: ppi, nts } = effectiveScale(spec);
  const H = spec.image.height;
  const toIn = (p: readonly [number, number]): Vec => [p[0] / ppi, (H - p[1]) / ppi];
  const tol = Math.max(1, 12 / ppi);
  const warnings: string[] = [];

  const photoFrame: Box = { x0: 0, y0: 0, x1: clean(spec.image.width / ppi), y1: clean(H / ppi) };

  // 1. rectangles: square, snap, catalogue size.
  const rects: RectMap[] = [];
  for (const item of spec.items) {
    if (item.shape.kind !== 'rect' || item.kind === 'wall' || item.kind === 'ground') continue;
    const s = item.shape;
    const old: Box = { x0: s.x / ppi, x1: (s.x + s.w) / ppi, y0: (H - s.y - s.h) / ppi, y1: (H - s.y) / ppi };
    let neu: Box = { x0: snap(old.x0), x1: snap(old.x1), y0: snap(old.y0), y1: snap(old.y1) };
    if (neu.x1 - neu.x0 < S.snap) neu.x1 = neu.x0 + S.snap;
    if (neu.y1 - neu.y0 < S.snap) neu.y1 = neu.y0 + S.snap;
    // N.T.S.: inches are not real, so catalogue sizes would distort the drawing.
    const cat = !nts && (item.kind === 'equipment' || item.kind === 'fitting' ) ? catalogueSize(item) : null;
    if (cat) {
      let { w, h } = cat;
      const photoWide = old.x1 - old.x0 >= old.y1 - old.y0;
      if (!cat.upright && photoWide !== w >= h) [w, h] = [h, w];
      const cx = snap((old.x0 + old.x1) / 2);
      if (cat.anchor === 'bottom') {
        const by = snap(old.y0);
        neu = { x0: clean(cx - w / 2), x1: clean(cx + w / 2), y0: by, y1: clean(by + h) };
      } else {
        const cy = snap((old.y0 + old.y1) / 2);
        neu = { x0: clean(cx - w / 2), x1: clean(cx + w / 2), y0: clean(cy - h / 2), y1: clean(cy + h / 2) };
      }
    }
    rects.push({ itemId: item.id, old, neu });
  }
  const rectById = new Map(rects.map((r) => [r.itemId, r]));

  /**
   * Carry a point along with the box it sits in or next to. With `toEdge`,
   * a point within `tol` of the box outline lands exactly on the new outline
   * (conduit ends, dimension points). Returns the point and whether it was
   * attached to a box (attached points keep their exact catalogue edge).
   */
  const remap = (p: Vec, toEdge: boolean): { p: Vec; attached: boolean } => {
    let best: RectMap | null = null;
    let bestScore = Infinity;
    for (const r of rects) {
      const d = distOutside(p, r.old);
      if (d > tol) continue;
      const area = (r.old.x1 - r.old.x0) * (r.old.y1 - r.old.y0);
      const score = d > 0 ? 1e12 + d : area;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    if (!best) return { p: snapV(p), attached: false };
    const { old, neu } = best;
    const u = clamp((p[0] - old.x0) / (old.x1 - old.x0), 0, 1);
    const v = clamp((p[1] - old.y0) / (old.y1 - old.y0), 0, 1);
    let x = neu.x0 + u * (neu.x1 - neu.x0);
    let y = neu.y0 + v * (neu.y1 - neu.y0);
    let onX = u === 0 || u === 1;
    let onY = v === 0 || v === 1;
    if (toEdge && !onX && !onY) {
      // Inside: move to the nearest edge if it is within tol.
      const dists: [number, 'x0' | 'x1' | 'y0' | 'y1'][] = [
        [p[0] - old.x0, 'x0'],
        [old.x1 - p[0], 'x1'],
        [p[1] - old.y0, 'y0'],
        [old.y1 - p[1], 'y1'],
      ];
      dists.sort((a, b) => a[0] - b[0]);
      if (dists[0][0] <= tol) {
        const e = dists[0][1];
        if (e === 'x0' || e === 'x1') {
          x = neu[e];
          onX = true;
        } else {
          y = neu[e];
          onY = true;
        }
      }
    }
    // Snap the coordinate that runs along an edge; keep the edge coordinate exact.
    if (!onX) x = clamp(snap(x), neu.x0, neu.x1);
    if (!onY) y = clamp(snap(y), neu.y0, neu.y1);
    return { p: [clean(x), clean(y)], attached: true };
  };

  // 2. geometry entities.
  const geom: DrawEntity[] = [];
  const obstacleBoxes: Box[] = []; // equipment / fittings
  const segments: [Vec, Vec][] = []; // every geometry segment
  const geomBox = emptyBox();

  const fills: DrawHatch[] = [];
  const addFill = (item: DetailItem, boundary: Vec[]) => {
    const f = 'fill' in item.shape ? item.shape.fill : undefined;
    if (f === 'solid' || f === 'hatch') fills.push({ kind: 'hatch', layer: 'SOW-DETAIL-GEOM-FILL', boundary, pattern: f, itemId: item.id });
  };
  for (const item of spec.items) {
    const layer = layerFor(item);
    const s = item.shape;
    const lw = item.weight ? { lineweight: S.weights[item.weight] } : {};
    if (s.kind === 'arc') {
      const c: Vec = [clean(s.cx / ppi), clean((H - s.cy) / ppi)];
      const r = clean(s.r / ppi);
      // Image angles run clockwise on the photo (y down); flipped to y up they
      // run counter-clockwise from -end to -start.
      const start = clean((360 - s.end) % 360);
      const end = clean((360 - s.start) % 360);
      geom.push({ kind: 'arc', layer, center: c, r, start, end, itemId: item.id, ...lw });
      const pts = arcPoints(c, r, start, end);
      for (let i = 0; i + 1 < pts.length; i++) segments.push([pts[i], pts[i + 1]]);
      addBox(geomBox, polyBox(pts));
      continue;
    }
    if (s.kind === 'cable' || (s.kind === 'polyline' && s.smooth)) {
      // Free-form: never squared up or snapped to box edges (cables kinked and
      // were pulled off their tape bands when they were).
      const raw = s.points.map((p) => toIn(p));
      const closedLine = s.kind === 'polyline' && s.closed && raw.length > 2;
      const smooth = s.kind === 'cable' ? s.smooth : true;
      const centre = smooth ? catmullRom(raw, closedLine) : raw.map((p): Vec => [clean(p[0]), clean(p[1])]);
      let outline: Vec[];
      let closed: boolean;
      if (s.kind === 'cable') {
        const { left, right } = offsetEdges(centre, s.width / ppi / 2);
        outline = [...left, ...right.reverse()]; // closed: the ends are the caps
        closed = true;
      } else {
        outline = centre;
        closed = closedLine;
      }
      geom.push({ kind: 'polyline', layer, points: outline, closed, itemId: item.id, ...lw });
      for (let i = 0; i + 1 < outline.length; i++) segments.push([outline[i], outline[i + 1]]);
      if (closed) {
        segments.push([outline[outline.length - 1], outline[0]]);
        addFill(item, outline);
      }
      addBox(geomBox, polyBox(outline));
      continue;
    }
    if (s.kind === 'rect') {
      const r = rectById.get(item.id);
      const b: Box = r
        ? r.neu
        : (() => {
            const raw = { x0: s.x / ppi, x1: (s.x + s.w) / ppi, y0: (H - s.y - s.h) / ppi, y1: (H - s.y) / ppi };
            return { x0: snap(raw.x0), x1: Math.max(snap(raw.x1), snap(raw.x0) + S.snap), y0: snap(raw.y0), y1: Math.max(snap(raw.y1), snap(raw.y0) + S.snap) };
          })();
      const pts: Vec[] = [
        [b.x0, b.y0],
        [b.x1, b.y0],
        [b.x1, b.y1],
        [b.x0, b.y1],
      ];
      geom.push({ kind: 'polyline', layer, points: pts, closed: true, itemId: item.id, ...lw });
      addFill(item, pts);
      if (item.kind === 'equipment' || item.kind === 'fitting') obstacleBoxes.push(b);
      for (let i = 0; i < 4; i++) segments.push([pts[i], pts[(i + 1) % 4]]);
      addBox(geomBox, b);
    } else if (s.kind === 'circle') {
      const c = snapV(toIn([s.cx, s.cy]));
      const r = Math.max(S.snap, snap(s.r / ppi));
      geom.push({ kind: 'circle', layer, center: c, r, itemId: item.id, ...lw });
      addFill(item, arcPoints(c, r, 0, 360, 5).slice(0, -1));
      const b = { x0: c[0] - r, y0: c[1] - r, x1: c[0] + r, y1: c[1] + r };
      if (item.kind === 'equipment' || item.kind === 'fitting') obstacleBoxes.push(b);
      addBox(geomBox, b);
    } else {
      const raw = s.points.map((p) => toIn(p));
      const attached = raw.map(() => false);
      const pts: Vec[] = raw.map((p, i) => {
        const isEnd = i === 0 || i === raw.length - 1;
        if (isEnd && (item.kind === 'conduit' || item.kind === 'fitting')) {
          const m = remap(p, true);
          attached[i] = m.attached;
          return m.p;
        }
        return snapV(p);
      });
      squareUp(pts, attached);
      const dedup: Vec[] = [];
      for (const p of pts) {
        const last = dedup[dedup.length - 1];
        if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[1] - p[1]) > 1e-6) dedup.push(p);
      }
      if (dedup.length < 2) {
        warnings.push(`Item "${item.id}" collapsed to a point after snapping and was left out.`);
        continue;
      }
      const closed = s.closed && dedup.length > 2;
      geom.push({ kind: 'polyline', layer, points: dedup, closed, itemId: item.id, ...lw });
      if (closed) addFill(item, dedup);
      for (let i = 0; i + 1 < dedup.length; i++) segments.push([dedup[i], dedup[i + 1]]);
      if (closed) segments.push([dedup[dedup.length - 1], dedup[0]]);
      addBox(geomBox, polyBox(dedup));
    }
  }
  if (!Number.isFinite(geomBox.x0)) addBox(geomBox, photoFrame);

  // 3. dimensions.
  const dims: DrawDim[] = [];
  const dimArgs: { p1: Vec; p2: Vec; horizontal: boolean; side: number; source: DimSource; measured: number }[] = [];
  const placedDimBoxes: Box[] = [];
  // Leader targets: a horizontal dimension line ABOVE a target is crossed by
  // that label's line on its way to the row of labels above the drawing, so
  // when the other side has fewer such targets, dimension from that side.
  const leaderTargets = spec.leaders.map((l) => remap(toIn(l.at), false).p);
  const crossedTargets = (p1: Vec, p2: Vec, horizontal: boolean, L: number): number => {
    if (!horizontal) return 0;
    const u1 = Math.min(p1[0], p2[0]);
    const u2 = Math.max(p1[0], p2[0]);
    return leaderTargets.filter((t) => t[0] > u1 && t[0] < u2 && t[1] < L).length;
  };
  // N.T.S.: every measured value would be fake, so no dimensions are printed.
  if (nts && spec.dims.length) {
    warnings.push(`Drawing is not to scale (no known size): ${spec.dims.length} dimension${spec.dims.length === 1 ? '' : 's'} left out. Give a known dimension to get real sizes.`);
  }
  (nts ? [] : spec.dims).forEach((d, i) => {
    const p1 = remap(toIn(d.from), true).p;
    const p2 = remap(toIn(d.to), true).p;
    const horizontal = d.orientation === 'horizontal';
    const measured = clean(Math.abs(horizontal ? p2[0] - p1[0] : p2[1] - p1[1]));
    if (measured < S.snap) {
      warnings.push(`Dimension ${i + 1} measures less than 0.5" and was left out.`);
      return;
    }
    const across = (p: Vec) => (horizontal ? p[1] : p[0]);
    const lo = Math.min(across(p1), across(p2));
    const hi = Math.max(across(p1), across(p2));
    const firm = preferredDimSide(p1, p2, horizontal, rects, geomBox);
    let pref = firm.side;
    if (!firm.edge && crossedTargets(p1, p2, horizontal, pref > 0 ? lo - S.dimMinOffset : hi + S.dimMinOffset) < crossedTargets(p1, p2, horizontal, pref > 0 ? hi + S.dimMinOffset : lo - S.dimMinOffset)) {
      pref = pref > 0 ? -1 : 1;
    }
    let chosen: DrawDim | null = null;
    let chosenSide: number = pref;
    for (const side of [pref, -pref]) {
      for (let off = S.dimMinOffset; off <= 44 && !chosen; off += 2) {
        const L = side > 0 ? hi + off : lo - off;
        const cand = buildDim(p1, p2, horizontal, L, side, d.source, measured);
        if (!dimCollides(cand, obstacleBoxes, segments, placedDimBoxes)) {
          chosen = cand;
          chosenSide = side;
        }
      }
      if (chosen) break;
    }
    if (!chosen) {
      warnings.push(`Dimension ${i + 1} overlaps other geometry; check its position.`);
      chosen = buildDim(p1, p2, horizontal, pref > 0 ? hi + S.dimMinOffset : lo - S.dimMinOffset, pref, d.source, measured);
    }
    dims.push(chosen);
    dimArgs.push({ p1, p2, horizontal, side: chosenSide, source: d.source, measured });
    placedDimBoxes.push(dimBox(chosen));
  });

  const cableIds = new Set(spec.items.filter((i) => i.shape.kind === 'cable').map((i) => i.id));
  // 4. leaders: left column, right column or a row above the drawing.
  const inner = emptyBox();
  addBox(inner, geomBox);
  for (const b of placedDimBoxes) addBox(inner, b);
  const runs = geom.filter((g): g is DrawPolyline => g.kind === 'polyline' && !g.closed && g.layer !== 'SOW-DETAIL-GEOM-WALL').map((g) => g.points);
  const dimSegs: [Vec, Vec][] = dims.flatMap((d) => [...d.dimLines, ...d.extLines]);
  const leaders = placeLeaders(
    spec.leaders.map((l) => ({ text: l.text, arrow: remap(toIn(l.at), false).p, side: l.side })),
    inner,
    [...obstacleBoxes, ...dims.map((d) => d.textBox)],
    runs,
    dimSegs,
    dims.map((d) => d.textBox),
    // Filled shapes and cable outlines: a leader across one is hard to read.
    [
      ...fills.flatMap((f) => ringSegs(f.boundary)),
      ...geom.flatMap((g) => (g.kind === 'polyline' && g.closed && cableIds.has(g.itemId ?? '') && !fills.some((f) => f.itemId === g.itemId) ? ringSegs(g.points) : [])),
    ],
  );
  if (leaders.length > S.leaderCap) {
    warnings.push(`${leaders.length} labels is more than ${S.leaderCap}; some may crowd each other. Check the labels.`);
  }

  // A leader through a dimension's text: slide the text along its line.
  dims.forEach((d, k) => {
    const legs = leaders.flatMap((l): [Vec, Vec][] => [
      [l.arrow, l.elbow],
      [l.elbow, l.landingEnd],
    ]);
    const hit = (dd: DrawDim) => legs.some(([a, b]) => segmentHitsBox(a, b, grow(dd.textBox, 0.3)));
    if (!hit(d)) return;
    const a = dimArgs[k];
    for (let step = 1; step <= 12; step++) {
      for (const sign of [1, -1]) {
        const cand = buildDim(a.p1, a.p2, a.horizontal, d.linePos, a.side, a.source, a.measured, sign * step);
        const span = Math.abs(a.horizontal ? a.p2[0] - a.p1[0] : a.p2[1] - a.p1[1]);
        const room = span / 2 - textWidth(cand.label, S.dimTextHeight) / 2 - S.dimArrowSize - 0.5;
        if (step > room || !cand.textMoved) continue;
        if (!hit(cand)) {
          dims[k] = cand;
          return;
        }
      }
    }
  });

  // 5. review marks: a small numbered tag (circle + number, REVIEW layer)
  // BESIDE each low-confidence item and each estimated dimension, never a box
  // around it. What each number means goes in one compact legend in the title
  // block (and DetailDrawing.review). Each tag tries a list of positions and
  // takes the first that overlaps no other text and crosses no dimension or
  // leader line; geometry lines are avoided too when possible.
  const review: DrawEntity[] = [];
  const reviewMarks: ReviewMark[] = [];
  const takenText: Box[] = [...leaders.map((l) => l.textBox), ...dims.map((d) => d.textBox)];
  const hardSegs: [Vec, Vec][] = [
    ...dims.flatMap((d) => [...d.dimLines, ...d.extLines]),
    ...leaders.flatMap((l): [Vec, Vec][] => [
      [l.arrow, l.elbow],
      [l.elbow, l.landingEnd],
    ]),
  ];
  const softSegs: [Vec, Vec][] = [...segments];
  const R = S.reviewTagRadius;
  const tag = (cands: Vec[], mark: Omit<ReviewMark, 'n' | 'at'>): void => {
    const n = reviewMarks.length + 1;
    const boxAt = (c: Vec): Box => ({ x0: c[0] - R, y0: c[1] - R, x1: c[0] + R, y1: c[1] + R });
    const free = (c: Vec, segs: [Vec, Vec][]) => {
      const b = boxAt(c);
      return !takenText.some((t) => textsOverlap(b, t)) && !segs.some(([p, q]) => segmentHitsBox(p, q, grow(b, 0.2)));
    };
    const pick = cands.find((c) => free(c, [...hardSegs, ...softSegs])) ?? cands.find((c) => free(c, hardSegs));
    if (!pick) warnings.push(`Review tag ${n} could not be placed clear of other text; check it.`);
    const c: Vec = pick ? [clean(pick[0]), clean(pick[1])] : [clean(cands[0][0]), clean(cands[0][1])];
    takenText.push(boxAt(c));
    review.push({ kind: 'circle', layer: 'SOW-DETAIL-REVIEW', center: c, r: R });
    review.push(makeText('SOW-DETAIL-REVIEW', 'verify', c, 'MC', S.reviewTagHeight, [String(n)], 'Arial'));
    reviewMarks.push({ n, ...mark, at: c });
  };
  /** Tag centres just outside a box: corners first, then side middles, then further out. */
  const beside = (g: Box): Vec[] => {
    const out: Vec[] = [];
    for (const k of [0, 1, 2, 3]) {
      const d = R + 0.4 + k * (2 * R + 0.4);
      const cx = (g.x0 + g.x1) / 2;
      const cy = (g.y0 + g.y1) / 2;
      out.push(
        [g.x1 + d, g.y1 + d],
        [g.x0 - d, g.y1 + d],
        [g.x1 + d, g.y0 - d],
        [g.x0 - d, g.y0 - d],
        [g.x1 + d, cy],
        [g.x0 - d, cy],
        [cx, g.y1 + d],
        [cx, g.y0 - d],
      );
    }
    return out;
  };
  for (const item of spec.items) {
    if (item.confidence >= LOW_CONFIDENCE || copies.has(item.id)) continue;
    const e = geom.find((g) => (g.kind === 'polyline' || g.kind === 'circle' || g.kind === 'arc') && g.itemId === item.id);
    if (!e) continue;
    const what = item.label || item.type.replace(/_/g, ' ');
    if (e.kind === 'polyline' && (!e.closed || spec.items.find((i) => i.id === item.id)?.shape.kind === 'cable')) {
      // A run (or a cable outline): beside the middle of its longest segment, off to either side.
      let best: [Vec, Vec] = [e.points[0], e.points[1]];
      for (let k = 0; k + 1 < e.points.length; k++) {
        const sg: [Vec, Vec] = [e.points[k], e.points[k + 1]];
        if (Math.hypot(sg[1][0] - sg[0][0], sg[1][1] - sg[0][1]) > Math.hypot(best[1][0] - best[0][0], best[1][1] - best[0][1])) best = sg;
      }
      const len = Math.hypot(best[1][0] - best[0][0], best[1][1] - best[0][1]) || 1;
      const nx = -(best[1][1] - best[0][1]) / len;
      const ny = (best[1][0] - best[0][0]) / len;
      const cands: Vec[] = [];
      for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const m: Vec = [best[0][0] + t * (best[1][0] - best[0][0]), best[0][1] + t * (best[1][1] - best[0][1])];
        for (const k of [1, 2, 3]) {
          const d = k * (R + 0.6);
          cands.push([m[0] + nx * d, m[1] + ny * d], [m[0] - nx * d, m[1] - ny * d]);
        }
      }
      tag(cands, { what, reason: 'low confidence', itemId: item.id });
      continue;
    }
    tag(beside(entityBox(e)), { what, reason: 'low confidence', itemId: item.id });
  }
  dims.forEach((d) => {
    if (d.source !== 'estimated') return;
    // Next to its own text first (across the dimension line from the middle
    // of the text), so the tag is never read as belonging to another dimension.
    const t = d.textBox;
    const cx = (t.x0 + t.x1) / 2;
    const cy = (t.y0 + t.y1) / 2;
    // Clear of the text's collision margin (textInk on both boxes).
    const g = R + 1.2;
    const near: Vec[] =
      d.orientation === 'vertical'
        ? [[t.x0 - g, cy], [t.x1 + g, cy], [cx, t.y1 + g], [cx, t.y0 - g]]
        : [[t.x1 + g, cy], [t.x0 - g, cy], [cx, t.y1 + g], [cx, t.y0 - g]];
    tag([...near, ...beside(t)], { what: `dimension ${d.label}`, reason: 'estimated' });
  });

  // 6. title block below everything that plots, and below the photo frame.
  const content = emptyBox();
  addBox(content, inner);
  for (const l of leaders) {
    addBox(content, l.textBox);
    addPt(content, l.arrow);
  }
  for (const r of review) addBox(content, entityBox(r));
  const x0 = clean(Math.floor(content.x0));
  // Title block text column: as wide as the drawing (so it lines up with a
  // small or a large drawing), within readable limits for 2.42" body text.
  const width = clean(clamp(content.x1 - x0, LAYOUT_STYLE.titleMinWidth, LAYOUT_STYLE.titleMaxWidth));
  let y = clean(Math.floor(Math.min(content.y0, photoFrame.y0)) - 10);
  const titleBlock: DrawEntity[] = [];
  const put = (layer: LayerName, role: TextRole, lines: string[], height: number, font: FontName, after: number) => {
    if (!lines.length) return;
    const t = makeText(layer, role, [x0, y], 'TL', height, lines, font);
    titleBlock.push(t);
    y = clean(t.box.y0 - after);
  };
  const body = (s: string) => wrapText(s, S.bodyHeight, width, 'Calibri');
  const photoName = plainLine(opts.photoFileName ?? '') || defaultPhotoFileName(spec.title);

  put('SOW-DETAIL-TITLE', 'title', wrapText(spec.title, S.titleHeight, width, 'Arial'), S.titleHeight, 'Arial', 1.5);
  const meta = [
    `CATEGORY: ${spec.category}${spec.referenceProject ? `     REFERENCE PROJECT: ${spec.referenceProject}` : ''}`,
    nts
      ? `SCALE: N.T.S. (no known size; drawn to fit, not to scale). Basis: ${spec.scale.basis || 'not stated'}`
      : `SCALE: 1:1 model space, inches. Basis (${spec.scale.source}): ${spec.scale.basis || 'not stated'}`,
    `SOURCE: SOW Bot draft from photo ${photoName}${opts.date ? `     DATE: ${plainLine(opts.date)}` : ''}`,
  ].flatMap(body);
  put('SOW-DETAIL-TITLE', 'meta', meta, S.bodyHeight, 'Calibri', 1.5);
  if (spec.summary) put('SOW-DETAIL-TITLE', 'summary', body(spec.summary), S.bodyHeight, 'Calibri', 1.5);
  if (spec.notes.length) {
    put('SOW-DETAIL-TEXT', 'notes', ['NOTES:', ...spec.notes.flatMap((n, i) => body(`${i + 1}. ${n}`))], S.bodyHeight, 'Calibri', 1.5);
  }
  put(
    'SOW-DETAIL-PHOTO',
    'photo',
    body(`PHOTO (not plotted): attach ${photoName} at 0,0 with width ${clean(photoFrame.x1)}" to fill the photo frame.`),
    S.bodyHeight,
    'Calibri',
    1.5,
  );
  // One compact review legend (not plotted). The open questions themselves
  // live in the app; the drawing only says how many there are.
  const legend: string[] = reviewMarks.map((m) => `${m.n} ${m.what} (${m.reason})`);
  if (spec.questions.length) legend.push(`${spec.questions.length} open question${spec.questions.length === 1 ? '' : 's'}: see the app`);
  if (legend.length) put('SOW-DETAIL-REVIEW', 'questions', body(`REVIEW (not plotted): ${legend.join('; ')}.`), S.reviewHeight * 1.2, 'Calibri', 0);

  const photo: DrawEntity[] = [{ kind: 'polyline', layer: 'SOW-DETAIL-PHOTO', points: boxPoints(photoFrame), closed: true }];

  const entities: DrawEntity[] = [...photo, ...fills, ...geom, ...dims, ...leaders, ...titleBlock, ...review];
  const bounds = emptyBox();
  for (const e of entities) addBox(bounds, entityBox(e));

  return {
    units: 'in',
    layers: DETAIL_LAYERS,
    entities,
    bounds: { x0: clean(bounds.x0), y0: clean(bounds.y0), x1: clean(bounds.x1), y1: clean(bounds.y1) },
    photoFrame,
    scale: { ...spec.scale, pxPerInch: clean(ppi), nts },
    review: reviewMarks,
    warnings,
  };
}

function boxPoints(b: Box): Vec[] {
  return [
    [clean(b.x0), clean(b.y0)],
    [clean(b.x1), clean(b.y0)],
    [clean(b.x1), clean(b.y1)],
    [clean(b.x0), clean(b.y1)],
  ];
}

/** Extents of any model entity. */
export function entityBox(e: DrawEntity): Box {
  switch (e.kind) {
    case 'line':
      return polyBox([e.a, e.b]);
    case 'polyline':
      return polyBox(e.points);
    case 'circle':
      return { x0: e.center[0] - e.r, y0: e.center[1] - e.r, x1: e.center[0] + e.r, y1: e.center[1] + e.r };
    case 'arc':
      return polyBox(arcPoints(e.center, e.r, e.start, e.end));
    case 'hatch':
      return polyBox(e.boundary);
    case 'text':
      return e.box;
    case 'leader': {
      const b = polyBox([e.arrow, e.elbow, e.landingEnd, ...e.arrowHead]);
      addBox(b, e.textBox);
      return b;
    }
    case 'dim':
      return dimBox(e);
  }
}

// Make near-axis segments exact. Moves the free end, never an attached one.
function squareUp(pts: Vec[], attached: boolean[]): void {
  const TAN = Math.tan((10 * Math.PI) / 180);
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = Math.abs(b[0] - a[0]);
    const dy = Math.abs(b[1] - a[1]);
    if (dx === 0 || dy === 0) continue;
    // 1: near-horizontal, make y equal; 0: near-vertical, make x equal.
    const axis: 0 | 1 | null = dy <= dx * TAN ? 1 : dx <= dy * TAN ? 0 : null;
    if (axis === null) continue;
    if (attached[i + 1] && !attached[i]) a[axis] = b[axis];
    else if (!attached[i + 1]) b[axis] = a[axis];
  }
}

// ---- dimensions -------------------------------------------------------------------

/** Which side to dimension from; `edge` = decided by a box edge (firm), else a centre guess. */
function preferredDimSide(p1: Vec, p2: Vec, horizontal: boolean, rects: RectMap[], geomBox: Box): { side: 1 | -1; edge: boolean } {
  const side = edgeDimSide(p1, p2, horizontal, rects);
  if (side) return { side, edge: true };
  const ax = horizontal ? 1 : 0;
  const mid = (p1[ax] + p2[ax]) / 2;
  const centre = horizontal ? (geomBox.y0 + geomBox.y1) / 2 : (geomBox.x0 + geomBox.x1) / 2;
  return { side: mid < centre ? -1 : 1, edge: false };
}

function edgeDimSide(p1: Vec, p2: Vec, horizontal: boolean, rects: RectMap[]): 1 | -1 | 0 {
  const ax = horizontal ? 1 : 0; // the coordinate across the dimension line
  const v1 = p1[ax];
  const v2 = p2[ax];
  for (const r of rects) {
    const lo = horizontal ? r.neu.y0 : r.neu.x0;
    const hi = horizontal ? r.neu.y1 : r.neu.x1;
    // Both points on one edge of the same box: dimension that edge from outside.
    if (Math.abs(v1 - lo) < 1e-6 && Math.abs(v2 - lo) < 1e-6) return -1;
    if (Math.abs(v1 - hi) < 1e-6 && Math.abs(v2 - hi) < 1e-6) return 1;
  }
  for (const r of rects) {
    const lo = horizontal ? r.neu.y0 : r.neu.x0;
    const hi = horizontal ? r.neu.y1 : r.neu.x1;
    const along = horizontal ? 0 : 1;
    const inside = (p: Vec) => p[along] >= (horizontal ? r.neu.x0 : r.neu.y0) - 1e-6 && p[along] <= (horizontal ? r.neu.x1 : r.neu.y1) + 1e-6;
    for (const p of [p1, p2]) {
      if (!inside(p)) continue;
      if (Math.abs(p[ax] - lo) < 1e-6) return -1;
      if (Math.abs(p[ax] - hi) < 1e-6) return 1;
    }
  }
  return 0;
}

function buildDim(p1: Vec, p2: Vec, horizontal: boolean, L: number, side: number, source: DimSource, measured: number, shift = 0): DrawDim {
  const W = (u: number, w: number): Vec => (horizontal ? [clean(u), clean(w)] : [clean(w), clean(u)]);
  const along = (p: Vec) => (horizontal ? p[0] : p[1]);
  const across = (p: Vec) => (horizontal ? p[1] : p[0]);
  const u1 = Math.min(along(p1), along(p2));
  const u2 = Math.max(along(p1), along(p2));
  const span = u2 - u1;
  const asz = S.dimArrowSize;
  const th = S.dimTextHeight;
  const label = dimLabel(measured);
  const tw = textWidth(label, th);

  const extLines: [Vec, Vec][] = [];
  const defs: Vec[] = [];
  for (const p of [p1, p2]) {
    const w = across(p);
    const dir = Math.sign(L - w);
    // Definition point off the object by dimExtGap (never past the line).
    const gap = Math.min(S.dimExtGap, Math.max(0, Math.abs(L - w) - S.dimExo - 0.5));
    const wd = w + dir * gap;
    defs.push(W(along(p), wd));
    if (dir === 0 || Math.abs(L - wd) <= S.dimExo) continue;
    extLines.push([W(along(p), wd + dir * S.dimExo), W(along(p), L + dir * S.dimExe)]);
  }

  const arrowsInside = span >= 2 * asz + 0.5;
  const textInside = span >= tw + 2 * asz + 1.5;
  const mid = (u1 + u2) / 2;
  const dimLines: [Vec, Vec][] = [];
  const arrowHeads: Vec[][] = [];
  const toDir = (du: number): Vec => (horizontal ? [du, 0] : [0, du]);
  if (arrowsInside) {
    arrowHeads.push(arrowTriangle(W(u1, L), toDir(-1), asz), arrowTriangle(W(u2, L), toDir(1), asz));
  } else {
    arrowHeads.push(arrowTriangle(W(u1, L), toDir(1), asz), arrowTriangle(W(u2, L), toDir(-1), asz));
  }
  let textAt: Vec;
  if (textInside) {
    const gap = tw / 2 + 0.5;
    const tm = mid + shift;
    dimLines.push([W(u1, L), W(tm - gap, L)], [W(tm + gap, L), W(u2, L)]);
    textAt = W(tm, L);
  } else {
    dimLines.push([W(arrowsInside ? u1 : u1 - 2 * asz, L), W(arrowsInside ? u2 : u2 + 2 * asz, L)]);
    textAt = W(mid, L + side * (th / 2 + 1));
  }
  const angle: 0 | 90 = horizontal ? 0 : 90;
  return {
    kind: 'dim',
    layer: 'SOW-DETAIL-DIM',
    orientation: horizontal ? 'horizontal' : 'vertical',
    p1,
    p2,
    defPoints: [defs[0], defs[1]],
    linePos: clean(L),
    measured,
    shown: sectionsValue(measured),
    label,
    source,
    textAt,
    textAngle: angle,
    textMoved: textInside && shift !== 0,
    textHeight: th,
    textBox: textBox(textAt, 'MC', tw, th, angle),
    extLines,
    dimLines,
    arrowHeads,
    aci: S.dimColor,
  };
}

function dimBox(d: DrawDim): Box {
  const b = polyBox(d.dimLines.flat());
  addBox(b, d.textBox);
  for (const a of d.arrowHeads) addBox(b, polyBox(a));
  return b;
}

function dimCollides(d: DrawDim, boxes: Box[], segments: [Vec, Vec][], placed: Box[]): boolean {
  const tb = grow(d.textBox, 0.5);
  for (const b of boxes) {
    if (boxesOverlap(tb, b)) return true;
    for (const [a, c] of d.dimLines) if (segmentHitsBox(a, c, grow(b, 0.25))) return true;
  }
  for (const [a, c] of segments) {
    if (segmentHitsBox(a, c, tb)) return true;
    // A dimension line lying along a geometry line is unreadable.
    for (const [p, q] of d.dimLines) if (parallelOverlap(a, c, p, q, 1)) return true;
  }
  const own = dimBox(d);
  for (const b of placed) if (boxesOverlap(grow(own, 1), b)) return true;
  return false;
}

function parallelOverlap(a: Vec, b: Vec, p: Vec, q: Vec, dist: number): boolean {
  if (a[1] === b[1] && p[1] === q[1] && Math.abs(a[1] - p[1]) < dist) {
    return Math.min(Math.max(a[0], b[0]), Math.max(p[0], q[0])) > Math.max(Math.min(a[0], b[0]), Math.min(p[0], q[0]));
  }
  if (a[0] === b[0] && p[0] === q[0] && Math.abs(a[0] - p[0]) < dist) {
    return Math.min(Math.max(a[1], b[1]), Math.max(p[1], q[1])) > Math.max(Math.min(a[1], b[1]), Math.min(p[1], q[1]));
  }
  return false;
}

// ---- leaders ----------------------------------------------------------------------

interface LeaderIn {
  text: string;
  arrow: Vec;
  /** Optional slot hint: preferred (costs extra to leave), never forced. */
  side?: LeaderSide;
}

type LeaderSlot = 'left' | 'right' | 'top';

/** Points along a run where a leader arrow may land instead (quarter points of each segment). */
function runCandidates(arrow: Vec, runs: Vec[][], boxes: Box[]): Vec[] {
  if (boxes.some((b) => distOutside(arrow, b) === 0)) return [arrow]; // points into a box: keep
  let best: Vec[] | null = null;
  let bestD = 1.5;
  for (const run of runs) {
    for (let i = 0; i + 1 < run.length; i++) {
      const d = distToSegment(arrow, run[i], run[i + 1]);
      if (d <= bestD) {
        bestD = d;
        best = run;
      }
    }
  }
  if (!best) return [arrow];
  const out: Vec[] = [arrow];
  for (let i = 0; i + 1 < best.length; i++) {
    for (const t of [0.25, 0.5, 0.75]) {
      const p: Vec = [clean(best[i][0] + t * (best[i + 1][0] - best[i][0])), clean(best[i][1] + t * (best[i + 1][1] - best[i][1]))];
      if (!boxes.some((b) => distOutside(p, b) === 0)) out.push(p);
    }
  }
  return out.slice(0, 16);
}

function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function ringSegs(pts: Vec[]): [Vec, Vec][] {
  return pts.map((p, i): [Vec, Vec] => [p, pts[(i + 1) % pts.length]]);
}

function placeLeaders(
  input: LeaderIn[],
  inner: Box,
  boxes: Box[],
  runs: Vec[][],
  dimSegs: [Vec, Vec][] = [],
  dimTexts: Box[] = [],
  /** Edges of filled shapes and cables: crossing one costs (each edge crossed counts). */
  fillSegs: [Vec, Vec][] = [],
): DrawLeader[] {
  const fillBoxes = fillSegs.map(([a, b]) => polyBox([a, b]));
  const h = S.leaderTextHeight;
  const elbowX = { left: clean(Math.floor(inner.x0) - S.leaderColumnGap), right: clean(Math.ceil(inner.x1) + S.leaderColumnGap) };
  const rowY = clean(Math.ceil(inner.y1) + S.leaderColumnGap);
  const labels = input.map((l, idx) => {
    const lines = wrapText(l.text, h, S.leaderMaxWidth, 'Arial');
    const cands = runCandidates(l.arrow, runs, boxes);
    return { ...l, idx, cands, lines, width: Math.max(...lines.map((s) => textWidth(s, h))), height: blockHeight(lines.length, h) };
  });
  // Which candidate arrow point each label uses (0 = where the spec put it).
  const pick: number[] = labels.map(() => 0);
  const arrowOf = (i: number): Vec => labels[i].cands[pick[i]];
  const clear = boxes.map((b) => grow(b, 1));

  /** Boxes (with 1" clearance) a segment crosses, ignoring the box the arrow points into. */
  const crossings = (from: Vec, to: Vec): number => {
    let n = 0;
    boxes.forEach((b, i) => {
      if (distOutside(from, b) === 0) return;
      if (segmentHitsBox(from, to, clear[i])) n++;
    });
    return n;
  };

  const make = (l: (typeof labels)[number], slot: LeaderSlot, elbow: Vec): DrawLeader => {
    const arrow = arrowOf(l.idx);
    const side = slot === 'left' ? 'left' : 'right';
    const dir = side === 'right' ? 1 : -1;
    const landingEnd: Vec = [clean(elbow[0] + dir * S.leaderDogleg), elbow[1]];
    const tx = landingEnd[0] + dir * S.leaderLandingGap;
    const textAt: Vec = [clean(tx), clean(elbow[1] + h / 2)];
    const tb: Box = side === 'right' ? { x0: tx, x1: tx + l.width, y0: textAt[1] - l.height, y1: textAt[1] } : { x0: tx - l.width, x1: tx, y0: textAt[1] - l.height, y1: textAt[1] };
    return {
      kind: 'leader',
      layer: 'SOW-DETAIL-LEADER',
      slot,
      arrow,
      elbow,
      landingEnd,
      side,
      lines: l.lines,
      text: l.text,
      textHeight: h,
      arrowSize: S.leaderArrowSize,
      landingGap: S.leaderLandingGap,
      textAt,
      textBox: { x0: clean(tb.x0), y0: clean(tb.y0), x1: clean(tb.x1), y1: clean(tb.y1) },
      arrowHead: arrowTriangle(arrow, [arrow[0] - elbow[0], arrow[1] - elbow[1]], S.leaderArrowSize),
    };
  };

  const place = (assign: LeaderSlot[]): DrawLeader[] => {
    const out: DrawLeader[] = new Array(labels.length);
    const pad = S.leaderSpacing / 2;
    for (const slot of ['left', 'right'] as const) {
      const list = labels
        .filter((_, i) => assign[i] === slot)
        .sort((a, b) => arrowOf(b.idx)[1] - arrowOf(a.idx)[1] || arrowOf(a.idx)[0] - arrowOf(b.idx)[0] || a.idx - b.idx);
      // Column: top = landing y + h/2 + pad; length = block height + spacing.
      const tops = stackColumn(list.map((l) => ({ desiredTop: arrowOf(l.idx)[1] + h / 2 + pad, len: l.height + S.leaderSpacing })));
      list.forEach((l, i) => {
        out[l.idx] = make(l, slot, [elbowX[slot], clean(tops[i] - pad - h / 2)]);
      });
    }
    // Row above the drawing: elbows wanted straight above the arrows, text to the right.
    const row = labels.filter((_, i) => assign[i] === 'top').sort((a, b) => arrowOf(a.idx)[0] - arrowOf(b.idx)[0] || a.idx - b.idx);
    // The text measured with the font margin, so a wider fallback font still clears the next label.
    const slotLen = (l: (typeof labels)[number]) => S.leaderDogleg + S.leaderLandingGap + l.width * (1 + 2 * S.textFit) + S.leaderRowGap;
    const lefts = stackColumn(row.map((l) => ({ desiredTop: -arrowOf(l.idx)[0], len: slotLen(l) }))).map((t) => -t);
    row.forEach((l, i) => {
      out[l.idx] = make(l, 'top', [clean(lefts[i]), rowY]);
    });
    return out;
  };

  // Cost: boxes crossed by the sloped lines (heavy), overlapping texts (heavy),
  // leader lines crossing each other, then total line length (light).
  const cost = (ls: DrawLeader[]): number => {
    let c = 0;
    ls.forEach((l, i) => {
      c += crossings(l.arrow, l.elbow) * 1000;
      const dx = Math.abs(l.elbow[0] - l.arrow[0]);
      const dy = Math.abs(l.elbow[1] - l.arrow[1]);
      // Short leaders read best (was 0.01: long diagonals were almost free).
      c += Math.hypot(dx, dy) * S.leaderLengthCost;
      // Top row: only for a near-vertical drop. A long slanted line from the
      // top row down into the drawing is the worst-looking leader there is.
      if (l.slot === 'top' && dx > dy * S.leaderTopSlope) c += S.leaderTopSlantCost + dx * 10;
      // ... and only for targets near the top: a deep drop runs over the whole drawing.
      if (l.slot === 'top') c += Math.max(0, inner.y1 - l.arrow[1] - S.leaderTopReach) * S.leaderTopDepthCost;
      // Side columns: a steep sloped line costs a little too (prefer flat).
      if (l.slot !== 'top' && dy > dx * 0.5) c += dy * 2;
      // Crossing filled shapes / cables.
      if (fillSegs.length) {
        const lb = polyBox([l.arrow, l.elbow]);
        let n = 0;
        fillSegs.forEach(([p, q], k) => {
          if (boxesOverlap(grow(lb, 0.01), grow(fillBoxes[k], 0.01)) && segmentsCross(l.arrow, l.elbow, p, q)) n++;
        });
        c += n * S.leaderFillCrossCost;
      }
      // Moving an arrow along its run is allowed, but costs a little.
      c += Math.hypot(l.arrow[0] - labels[i].arrow[0], l.arrow[1] - labels[i].arrow[1]) * 0.05;
      for (let j = i + 1; j < ls.length; j++) {
        if (segmentsCross(l.arrow, l.elbow, ls[j].arrow, ls[j].elbow)) c += 100;
        if (textsOverlap(l.textBox, ls[j].textBox)) c += 1000;
      }
      const ink = textInk(l.textBox);
      for (const b of boxes) if (boxesOverlap(ink, b)) c += 1000;
      for (const b of dimTexts) if (textsOverlap(l.textBox, b)) c += 1000;
      // A side hint from the spec: honoured unless it costs a crossing or an overlap.
      const hint = labels[i].side;
      if (hint && hint !== 'auto' && hint !== l.slot) c += 50;
      // Dimension lines: a leader crossing one is hard to read; text on one is unreadable.
      for (const [p, q] of dimSegs) {
        if (segmentsCross(l.arrow, l.elbow, p, q) || segmentsCross(l.elbow, l.landingEnd, p, q)) c += 300;
        if (segmentHitsBox(p, q, ink)) c += 1000;
      }
    });
    return c;
  };

  // First guess: the nearer column. Then greedy moves to another slot while the cost drops.
  const assign: LeaderSlot[] = labels.map((l) => (l.side && l.side !== 'auto' ? l.side : l.arrow[0] - inner.x0 < inner.x1 - l.arrow[0] ? 'left' : 'right'));
  let best = place(assign);
  let bestCost = cost(best);
  const SLOTS: LeaderSlot[] = ['left', 'right', 'top'];
  for (let round = 0; round < 6; round++) {
    let improved = false;
    for (let i = 0; i < labels.length; i++) {
      // Try every (slot, arrow point) for this label; keep the best one.
      const was: [LeaderSlot, number] = [assign[i], pick[i]];
      let keep: [LeaderSlot, number] = was;
      for (const s of SLOTS) {
        for (let k = 0; k < labels[i].cands.length; k++) {
          if (s === was[0] && k === was[1]) continue;
          assign[i] = s;
          pick[i] = k;
          const cand = place(assign);
          const c = cost(cand);
          if (c < bestCost - 1e-9) {
            best = cand;
            bestCost = c;
            keep = [s, k];
          }
        }
      }
      [assign[i], pick[i]] = keep;
      if (keep !== was) improved = true;
    }
    if (!improved) break;
  }
  return best;
}

/** Proper crossing of segments a-b and c-d (shared end points do not count). */
function segmentsCross(a: Vec, b: Vec, c: Vec, d: Vec): boolean {
  const o = (p: Vec, q: Vec, r: Vec) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

/**
 * 1-D label stacking: items in top-to-bottom order, each wanting its top at
 * desiredTop and occupying `len` downwards. Returns tops with no overlaps and
 * the least squared displacement (clusters are merged and centred).
 */
export function stackColumn(items: { desiredTop: number; len: number }[]): number[] {
  interface Cluster {
    first: number;
    last: number;
    top: number;
    len: number;
  }
  const clusters: Cluster[] = [];
  const offsetIn = (c: Cluster, i: number): number => {
    let o = 0;
    for (let k = c.first; k < i; k++) o += items[k].len;
    return o;
  };
  const best = (c: Cluster): number => {
    let sum = 0;
    for (let k = c.first; k <= c.last; k++) sum += items[k].desiredTop + offsetIn(c, k);
    return sum / (c.last - c.first + 1);
  };
  items.forEach((it, i) => {
    clusters.push({ first: i, last: i, top: it.desiredTop, len: it.len });
    while (clusters.length > 1) {
      const cur = clusters[clusters.length - 1];
      const prev = clusters[clusters.length - 2];
      if (prev.top - prev.len >= cur.top - 1e-9) break;
      const merged: Cluster = { first: prev.first, last: cur.last, top: 0, len: prev.len + cur.len };
      merged.top = best(merged);
      clusters.splice(clusters.length - 2, 2, merged);
    }
  });
  const tops: number[] = [];
  for (const c of clusters) for (let k = c.first; k <= c.last; k++) tops.push(c.top - offsetIn(c, k));
  return tops;
}
