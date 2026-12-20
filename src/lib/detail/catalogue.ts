// Detail Library — equipment catalogue: sizes we trust enough to snap to.
//
// Source: _STUDY_equipment_widths_dxf.md (measured from the team's
// Elevation Drawing template). Only Tier A (measured from BOS_* block
// geometry) and Tier B (size stated in the drawing's own labels) are here.
// Tier C — Duracell inverter, 125A load center, 200A meter, AC disconnect,
// panels — is deliberately absent: those keep their photo-derived size.
//
// Sizes are elevation (front) views in inches: w = horizontal, h = vertical.

import type { DetailItem, ItemType } from './spec';

export interface CatalogueSize {
  w: number;
  h: number;
  /** Which point of the photo rectangle is kept when the size changes. */
  anchor: 'center' | 'bottom';
  /** Upright parts are never turned sideways to match the photo's aspect. */
  upright: boolean;
  tier: 'A' | 'B';
  /** Where the number comes from. */
  source: string;
}

interface Entry extends CatalogueSize {
  type: ItemType;
  /** Optional label test; the first matching entry of a type wins. */
  label?: RegExp;
}

const ENTRIES: Entry[] = [
  { type: 'battery', w: 23.57, h: 55.38, anchor: 'bottom', upright: true, tier: 'A', source: 'BOS_DURACELL_BATTERY block' },

  { type: 'gutter_box', label: /\b8\s*X\s*8\s*X\s*24\b/i, w: 24, h: 8, anchor: 'center', upright: false, tier: 'B', source: '8X8X24 GUTTER BOX label' },
  { type: 'gutter_box', label: /\b8\s*X\s*8\s*X\s*48\b/i, w: 48, h: 8, anchor: 'center', upright: false, tier: 'B', source: '8X8X48 GUTTER BOX label' },
  { type: 'gutter_box', label: /\b10\s*X\s*10\s*X\s*24\b/i, w: 24, h: 10, anchor: 'center', upright: false, tier: 'B', source: '10X10X24 GUTTER BOX label' },
  { type: 'gutter_box', w: 48, h: 10, anchor: 'center', upright: false, tier: 'A', source: 'BOS_GUTTER_BOX block (10X10X48)' },

  { type: 'junction_box', w: 12, h: 12, anchor: 'center', upright: false, tier: 'A', source: 'BOS_JUNCTION_BOX block' },

  { type: 'lb_condulet', w: 10.83, h: 5.07, anchor: 'center', upright: false, tier: 'A', source: 'BOS_LB_CONDULET_EXTERNAL block' },
  { type: 'lr_condulet', w: 11.83, h: 5.07, anchor: 'center', upright: false, tier: 'A', source: 'BOS_LR_CONDULET_EXTERNAL block' },

  { type: 'elbow', label: /1\s*-\s*1\/4|1\.25|1¼/i, w: 8.6, h: 8.6, anchor: 'center', upright: false, tier: 'A', source: 'BOS_ELBOW90_114PVC block' },
  { type: 'elbow', w: 12.29, h: 12.29, anchor: 'center', upright: false, tier: 'A', source: 'BOS_ELBOW90_2PVC block' },
];

/** Catalogue size for an item, or null when the type has no trusted size. */
export function catalogueSize(item: Pick<DetailItem, 'type' | 'label'>): CatalogueSize | null {
  for (const e of ENTRIES) {
    if (e.type !== item.type) continue;
    if (e.label && !e.label.test(item.label)) continue;
    return { w: e.w, h: e.h, anchor: e.anchor, upright: e.upright, tier: e.tier, source: e.source };
  }
  return null;
}

/** Every catalogue entry (for tests and for showing the list in the UI). */
export const CATALOGUE: readonly Readonly<Entry>[] = ENTRIES;

/** Types that are known but have no trusted size yet (Tier C). */
export const UNSIZED_TYPES: readonly ItemType[] = ['inverter', 'load_center', 'meter', 'ac_disconnect', 'main_panel', 'sub_panel'];
