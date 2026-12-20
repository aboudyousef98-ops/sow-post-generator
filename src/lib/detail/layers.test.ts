import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DXF_SEED } from './dxfSeed';
import { DETAIL_LAYERS, LAYER_PREFIX } from './layers';

describe('SOW-DETAIL layers', () => {
  it('are the ten planned layers', () => {
    expect(DETAIL_LAYERS.map((l) => [l.name, l.aci, l.linetype, l.plot])).toEqual([
      ['SOW-DETAIL-GEOM-EQUIP', 7, 'Continuous', true],
      ['SOW-DETAIL-GEOM-CONDUIT', 30, 'Continuous', true],
      ['SOW-DETAIL-GEOM-WALL', 8, 'Continuous', true],
      ['SOW-DETAIL-GEOM-HIDDEN', 9, 'HIDDEN', true],
      ['SOW-DETAIL-LEADER', 2, 'Continuous', true],
      ['SOW-DETAIL-TEXT', 7, 'Continuous', true],
      ['SOW-DETAIL-DIM', 3, 'Continuous', true],
      ['SOW-DETAIL-TITLE', 5, 'Continuous', true],
      ['SOW-DETAIL-PHOTO', 251, 'Continuous', false],
      ['SOW-DETAIL-REVIEW', 1, 'Continuous', false],
    ]);
    for (const l of DETAIL_LAYERS) expect(l.name.startsWith(LAYER_PREFIX)).toBe(true);
  });

  it('match the copy in the seed generator script', () => {
    const py = readFileSync(new URL('../../../scripts/detail-dxf-seed.py', import.meta.url), 'utf8');
    for (const l of DETAIL_LAYERS) {
      expect(py).toContain(`('${l.name}', ${l.aci}, '${l.linetype}', ${l.plot ? 'True' : 'False'},`);
    }
  });

  it('are the only layers in the seed besides 0', () => {
    const lines = DXF_SEED.split('\n');
    const names: string[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      if (lines[i].trim() === '100' && lines[i + 1] === 'AcDbLayerTableRecord') names.push(lines[i + 3]);
    }
    expect(names.sort()).toEqual(['0', ...DETAIL_LAYERS.map((l) => l.name)].sort());
  });
});
