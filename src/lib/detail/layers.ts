// Detail Library — the SOW-DETAIL-* layers (colour, linetype, lineweight).
//
// One table shared by the layout model (layout.ts), the DXF writer (dxf.ts),
// the SVG preview and the seed generator (scripts/detail-dxf-seed.py keeps an
// identical copy; layers.test.ts pins the two equal).

export interface LayerDef {
  name: string;
  /** AutoCAD Color Index. */
  aci: number;
  /** The ACI colour as RGB, as AutoCAD shows it on a dark background. */
  rgb: string;
  /** A readable colour for a light (white) preview background. ACI 7 = black there. */
  previewRgb: string;
  linetype: 'Continuous' | 'HIDDEN';
  plot: boolean;
  /**
   * Layer lineweight in 1/100 mm (DXF group 370 on the LAYER record), e.g.
   * 35 = 0.35 mm. Equipment 0.35, conduit/cable 0.50, inner/hidden detail and
   * annotation thin. The SVG preview draws a matching stroke (previewStroke).
   */
  lineweight: number;
  holds: string;
}

export const DETAIL_LAYERS = [
  { name: 'SOW-DETAIL-GEOM-EQUIP', aci: 7, rgb: '#ffffff', previewRgb: '#1a1a1a', linetype: 'Continuous', plot: true, lineweight: 35, holds: 'Equipment outlines' },
  { name: 'SOW-DETAIL-GEOM-CONDUIT', aci: 30, rgb: '#ff7f00', previewRgb: '#e06c00', linetype: 'Continuous', plot: true, lineweight: 50, holds: 'Conduit runs and fittings' },
  { name: 'SOW-DETAIL-GEOM-WALL', aci: 8, rgb: '#808080', previewRgb: '#808080', linetype: 'Continuous', plot: true, lineweight: 25, holds: 'Wall, ground line, pad and other context' },
  { name: 'SOW-DETAIL-GEOM-HIDDEN', aci: 9, rgb: '#c0c0c0', previewRgb: '#9a9a9a', linetype: 'HIDDEN', plot: true, lineweight: 18, holds: 'Inferred or hidden edges' },
  { name: 'SOW-DETAIL-GEOM-FILL', aci: 253, rgb: '#adadad', previewRgb: '#c8c8c8', linetype: 'Continuous', plot: true, lineweight: 9, holds: 'Solid and hatch fills of closed shapes' },
  { name: 'SOW-DETAIL-LEADER', aci: 2, rgb: '#ffff00', previewRgb: '#a68b00', linetype: 'Continuous', plot: true, lineweight: 18, holds: 'Multileaders' },
  { name: 'SOW-DETAIL-TEXT', aci: 7, rgb: '#ffffff', previewRgb: '#1a1a1a', linetype: 'Continuous', plot: true, lineweight: 18, holds: 'Notes' },
  { name: 'SOW-DETAIL-DIM', aci: 3, rgb: '#00ff00', previewRgb: '#008f00', linetype: 'Continuous', plot: true, lineweight: 18, holds: 'Dimensions' },
  { name: 'SOW-DETAIL-TITLE', aci: 5, rgb: '#0000ff', previewRgb: '#0033cc', linetype: 'Continuous', plot: true, lineweight: 18, holds: 'Title, summary, category, source and date' },
  { name: 'SOW-DETAIL-PHOTO', aci: 251, rgb: '#5b5b5b', previewRgb: '#b0b0b0', linetype: 'Continuous', plot: false, lineweight: 13, holds: 'Photo frame at the drawing scale' },
  { name: 'SOW-DETAIL-REVIEW', aci: 1, rgb: '#ff0000', previewRgb: '#d00000', linetype: 'Continuous', plot: false, lineweight: 18, holds: 'Numbered review tags and the review legend' },
] as const satisfies readonly LayerDef[];

export type LayerName = (typeof DETAIL_LAYERS)[number]['name'];

export const LAYER_PREFIX = 'SOW-DETAIL-';

const BY_NAME = new Map<string, LayerDef>(DETAIL_LAYERS.map((l) => [l.name, l]));

export function layerDef(name: LayerName): LayerDef {
  return BY_NAME.get(name)!;
}

/** Preview stroke width in screen px for a lineweight in 1/100 mm (0.35 mm → 1.4 px). */
export function previewStroke(lineweight: number): number {
  return Math.max(0.6, Math.round(lineweight * 4) / 100);
}
