// Detail Library — the drawing spec contract (photo → CAD detail).
//
// This is the ONE shape shared by the AI call (netlify/functions), the stored
// blob, the SVG preview and the DXF writer. The AI fills it in; code owns
// styles, layers and layout. All coordinates are PIXELS on the image as sent
// to the model (origin top-left, y DOWN); `scale.pxPerInch` converts to inches
// and the writer flips y.
//
// Pure TypeScript, no DOM and no Node APIs: imported by the browser and by the
// Netlify functions alike.

export const DETAIL_CATEGORIES = ['EXTERNAL', 'BOS', 'SPECIAL CASES'] as const;
export type DetailCategory = (typeof DETAIL_CATEGORIES)[number];

export const ITEM_KINDS = ['equipment', 'conduit', 'fitting', 'wall', 'ground'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const ITEM_TYPES = [
  'gutter_box',
  'ac_disconnect',
  'meter',
  'main_panel',
  'sub_panel',
  'load_center',
  'inverter',
  'battery',
  'junction_box',
  'lb_condulet',
  'lr_condulet',
  'elbow',
  'conduit',
  'wall',
  'ground',
  'pad',
  'other',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export type Pt = [number, number];

export const FILLS = ['none', 'solid', 'hatch'] as const;
/** Fill of a closed shape: written as a DXF HATCH on SOW-DETAIL-GEOM-FILL. */
export type Fill = (typeof FILLS)[number];

/**
 * Shapes, in image pixels (origin top-left, y DOWN).
 *
 * - rect / circle / polyline: as before (stored specs keep drawing the same).
 *   `fill` applies to rect, circle, closed polyline and cable.
 * - polyline `smooth: true`: drawn as a fitted curve (Catmull-Rom through the
 *   points), never squared up or snapped to box edges.
 * - cable: a centre line plus a width; code draws the two parallel edges
 *   (smooth by default) and closes the ends. Also for double-line conduit.
 *   Never squared up or snapped.
 * - arc: centre, radius and two angles in DEGREES, measured on the IMAGE:
 *   0 = pointing right (+x), 90 = pointing DOWN (+y, image y is down), and the
 *   arc runs from `start` to `end` in increasing angle, i.e. CLOCKWISE as seen
 *   on the photo. (In the y-up DXF this becomes a counter-clockwise ARC from
 *   -end to -start.) start 0, end 180 = the lower half of a circle.
 */
export type DetailShape =
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill?: Fill }
  | { kind: 'polyline'; points: Pt[]; closed: boolean; smooth?: boolean; fill?: Fill }
  | { kind: 'circle'; cx: number; cy: number; r: number; fill?: Fill }
  | { kind: 'cable'; points: Pt[]; width: number; smooth: boolean; fill?: Fill }
  | { kind: 'arc'; cx: number; cy: number; r: number; start: number; end: number };

export const WEIGHTS = ['thin', 'medium', 'heavy'] as const;
/** Per-item line weight; default = the layer's. */
export type Weight = (typeof WEIGHTS)[number];

/** Draw `count` copies in all (the item itself first), each offset by dx/dy pixels from the previous. */
export interface Repeat {
  count: number;
  dx: number;
  dy: number;
}

export interface DetailItem {
  id: string;
  kind: ItemKind;
  type: ItemType;
  shape: DetailShape;
  /** The team's wording, e.g. "100A Fused AC Disconnect". May be ''. */
  label: string;
  /** 0..1. Below LOW_CONFIDENCE the item gets a VERIFY mark on the review layer. */
  confidence: number;
  /** Inferred / not visible in the photo → drawn on the HIDDEN layer. */
  hidden: boolean;
  /** Optional line weight (thin / medium / heavy); default = the layer's. */
  weight?: Weight;
  /** Optional repeat, e.g. a row of breakers or screws. */
  repeat?: Repeat;
}

export interface DetailLeader {
  text: string;
  /** The point the arrow touches (pixels). Code decides where the text sits. */
  at: Pt;
  /** Optional hint where the label should go; 'auto' (default) lets the layout choose. */
  side?: LeaderSide;
}

export const LEADER_SIDES = ['left', 'right', 'top', 'auto'] as const;
export type LeaderSide = (typeof LEADER_SIDES)[number];

export const DIM_SOURCES = ['catalogue', 'user', 'estimated'] as const;
export type DimSource = (typeof DIM_SOURCES)[number];

export interface DetailDim {
  from: Pt;
  to: Pt;
  orientation: 'horizontal' | 'vertical';
  /** Only 'catalogue' and 'user' are trustworthy; 'estimated' gets a VERIFY mark. */
  source: DimSource;
}

export const SCALE_SOURCES = ['user', 'catalogue', 'assumed'] as const;
export type ScaleSource = (typeof SCALE_SOURCES)[number];

export interface DetailScale {
  pxPerInch: number;
  source: ScaleSource;
  /** Plain words: what the scale was taken from. */
  basis: string;
}

export interface DetailSpec {
  version: 1;
  /** Size of the image the pixel coordinates refer to. */
  image: { width: number; height: number };
  title: string;
  summary: string;
  category: DetailCategory;
  referenceProject: string;
  notes: string[];
  scale: DetailScale;
  items: DetailItem[];
  leaders: DetailLeader[];
  dims: DetailDim[];
  /** Things the model could not determine. */
  questions: string[];
}

export const LOW_CONFIDENCE = 0.6;

// ---- library entry (the row in details/index) -------------------------------

export type DetailStatus = 'generating' | 'ready' | 'failed';

export interface DetailEntry {
  id: string;
  title: string;
  summary: string;
  category: DetailCategory;
  referenceProject: string;
  status: DetailStatus;
  approved: boolean;
  /** Set when status === 'failed'. Plain words, safe to show. */
  error?: string;
  /** What the admin typed, e.g. "gutter box = 48 in". */
  knownDimension?: string;
  /** What the admin said the detail is (max 500 chars). */
  description?: string;
  /** True when the spec came from mock mode (no AI call was made). */
  mock?: boolean;
  /** Display name of the admin who created it. */
  author: string;
  createdAt: string;
  updatedAt: string;
  /** Soft delete. */
  deletedAt?: string;
  /** Bumped on every spec/meta write. */
  rev: number;
}

// ---- limits + validation ----------------------------------------------------

export const SPEC_LIMITS = {
  items: 200,
  leaders: 60,
  dims: 40,
  notes: 20,
  questions: 20,
  points: 200,
  repeat: 40,
  title: 120,
  summary: 600,
  text: 200,
  imageEdge: 8000,
} as const;

export class SpecError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new SpecError(`${what} is not a number`);
  // Coordinates far outside the image are a model error, not a drawing.
  if (Math.abs(v) > 100000) throw new SpecError(`${what} is out of range`);
  return v;
}

function str(v: unknown, max: number): string {
  // Control characters would break DXF group values (one value per line).
  // eslint-disable-next-line no-control-regex
  return (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function oneOf<T extends string>(v: unknown, list: readonly T[], fallback: T): T {
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : fallback;
}

function pt(v: unknown, what: string): Pt {
  // Tolerant: {x, y} objects are accepted too (hand-written specs).
  if (isObj(v) && 'x' in v && 'y' in v) return [num(v.x, what), num(v.y, what)];
  if (!Array.isArray(v) || v.length !== 2) throw new SpecError(`${what} is not a point`);
  return [num(v[0], what), num(v[1], what)];
}

function arr(v: unknown, max: number): unknown[] {
  return Array.isArray(v) ? v.slice(0, max) : [];
}

/** Optional fill: only kept when it is a real fill (absent = none, as before). */
function withFill<T extends object>(base: T, v: Record<string, unknown>): T & { fill?: Fill } {
  const fill = oneOf(v.fill, FILLS, 'none');
  return fill === 'none' ? base : { ...base, fill };
}

/** Degrees, normalised to [0, 360). */
function deg(v: unknown, what: string): number {
  const d = num(v, what) % 360;
  return d < 0 ? d + 360 : d;
}

function shape(v: unknown, what: string): DetailShape {
  if (!isObj(v)) throw new SpecError(`${what} has no shape`);
  // Tolerant: a missing kind is inferred from the fields that are there.
  const kind =
    typeof v.kind === 'string'
      ? v.kind
      : 'w' in v && 'h' in v
        ? 'rect'
        : 'start' in v && 'end' in v
          ? 'arc'
          : 'r' in v
            ? 'circle'
            : 'width' in v && 'points' in v
              ? 'cable'
              : 'points' in v
                ? 'polyline'
                : '';
  if (kind === 'rect') {
    const w = num(v.w, what);
    const h = num(v.h, what);
    if (w <= 0 || h <= 0) throw new SpecError(`${what} has an empty rectangle`);
    return withFill({ kind: 'rect' as const, x: num(v.x, what), y: num(v.y, what), w, h }, v);
  }
  if (kind === 'circle') {
    const r = num(v.r, what);
    if (r <= 0) throw new SpecError(`${what} has an empty circle`);
    return withFill({ kind: 'circle' as const, cx: num(v.cx, what), cy: num(v.cy, what), r }, v);
  }
  if (kind === 'polyline') {
    const points = arr(v.points, SPEC_LIMITS.points).map((p) => pt(p, what));
    if (points.length < 2) throw new SpecError(`${what} polyline needs two points`);
    const closed = v.closed === true;
    const out: DetailShape = { kind: 'polyline', points, closed };
    if (v.smooth === true) out.smooth = true;
    return closed ? withFill(out, v) : out;
  }
  if (kind === 'cable') {
    const points = arr(v.points, SPEC_LIMITS.points).map((p) => pt(p, what));
    if (points.length < 2) throw new SpecError(`${what} cable needs two points`);
    const width = num(v.width, what);
    if (width <= 0) throw new SpecError(`${what} has a cable with no width`);
    return withFill({ kind: 'cable' as const, points, width, smooth: v.smooth !== false }, v);
  }
  if (kind === 'arc') {
    const r = num(v.r, what);
    if (r <= 0) throw new SpecError(`${what} has an empty arc`);
    const start = deg(v.start, what);
    const end = deg(v.end, what);
    if (Math.abs(start - end) < 1e-9) throw new SpecError(`${what} has an empty arc (start = end)`);
    return { kind: 'arc', cx: num(v.cx, what), cy: num(v.cy, what), r, start, end };
  }
  throw new SpecError(`${what} has an unknown shape`);
}

function repeat(v: unknown, what: string): Repeat | undefined {
  if (!isObj(v)) return undefined;
  const count = typeof v.count === 'number' && Number.isFinite(v.count) ? Math.min(SPEC_LIMITS.repeat, Math.floor(v.count)) : 0;
  if (count < 2) return undefined;
  const dx = typeof v.dx === 'number' ? num(v.dx, what) : 0;
  const dy = typeof v.dy === 'number' ? num(v.dy, what) : 0;
  if (dx === 0 && dy === 0) return undefined;
  return { count, dx, dy };
}

/**
 * Checks and normalises an untrusted spec (AI output, or an edit coming back
 * from a browser). Throws SpecError on anything structurally wrong; trims and
 * clamps everything else. The result is safe to store and to draw.
 */
export function validateSpec(raw: unknown): DetailSpec {
  if (!isObj(raw)) throw new SpecError('spec is not an object');
  const image = isObj(raw.image) ? raw.image : {};
  const width = num(image.width, 'image.width');
  const height = num(image.height, 'image.height');
  if (width < 1 || height < 1 || width > SPEC_LIMITS.imageEdge || height > SPEC_LIMITS.imageEdge) {
    throw new SpecError('image size is out of range');
  }
  const sc = isObj(raw.scale) ? raw.scale : {};
  const pxPerInch = typeof sc.pxPerInch === 'number' && Number.isFinite(sc.pxPerInch) ? sc.pxPerInch : 0;
  const scale: DetailScale =
    pxPerInch >= 0.1 && pxPerInch <= 1000
      ? { pxPerInch, source: oneOf(sc.source, SCALE_SOURCES, 'assumed'), basis: str(sc.basis, SPEC_LIMITS.text) }
      : { pxPerInch: 10, source: 'assumed', basis: 'No usable scale; assumed 10 px per inch.' };

  const seen = new Set<string>();
  const items = arr(raw.items, SPEC_LIMITS.items).map((v, i): DetailItem => {
    if (!isObj(v)) throw new SpecError(`item ${i + 1} is not an object`);
    let id = str(v.id, 40) || `i${i + 1}`;
    while (seen.has(id)) id = `${id}_${i + 1}`;
    seen.add(id);
    const confidence = typeof v.confidence === 'number' && Number.isFinite(v.confidence) ? v.confidence : 0.5;
    const item: DetailItem = {
      id,
      kind: oneOf(v.kind, ITEM_KINDS, 'equipment'),
      type: oneOf(v.type, ITEM_TYPES, 'other'),
      shape: shape(v.shape, `item ${i + 1}`),
      label: str(v.label, SPEC_LIMITS.text),
      confidence: Math.min(1, Math.max(0, confidence)),
      hidden: v.hidden === true,
    };
    // Optional fields only when set, so stored specs round-trip unchanged.
    if (typeof v.weight === 'string' && (WEIGHTS as readonly string[]).includes(v.weight)) item.weight = v.weight as Weight;
    const rep = repeat(v.repeat, `item ${i + 1} repeat`);
    if (rep) item.repeat = rep;
    return item;
  });

  const leaders = arr(raw.leaders, SPEC_LIMITS.leaders)
    .map((v, i): DetailLeader => {
      if (!isObj(v)) throw new SpecError(`leader ${i + 1} is not an object`);
      const l: DetailLeader = { text: str(v.text, SPEC_LIMITS.text), at: pt(v.at, `leader ${i + 1}`) };
      const side = oneOf(v.side, LEADER_SIDES, 'auto');
      if (side !== 'auto') l.side = side;
      return l;
    })
    .filter((l) => l.text);

  const dims = arr(raw.dims, SPEC_LIMITS.dims).map((v, i): DetailDim => {
    if (!isObj(v)) throw new SpecError(`dimension ${i + 1} is not an object`);
    return {
      from: pt(v.from, `dimension ${i + 1}`),
      to: pt(v.to, `dimension ${i + 1}`),
      orientation: oneOf(v.orientation, ['horizontal', 'vertical'] as const, 'horizontal'),
      source: oneOf(v.source, DIM_SOURCES, 'estimated'),
    };
  });

  const lines = (v: unknown, max: number): string[] =>
    arr(v, max)
      .map((s) => str(s, SPEC_LIMITS.text))
      .filter(Boolean);

  return {
    version: 1,
    image: { width, height },
    title: str(raw.title, SPEC_LIMITS.title) || 'Untitled detail',
    summary: str(raw.summary, SPEC_LIMITS.summary),
    category: oneOf(raw.category, DETAIL_CATEGORIES, 'BOS'),
    referenceProject: str(raw.referenceProject, SPEC_LIMITS.text),
    notes: lines(raw.notes, SPEC_LIMITS.notes),
    scale,
    items,
    leaders,
    dims,
    questions: lines(raw.questions, SPEC_LIMITS.questions),
  };
}
