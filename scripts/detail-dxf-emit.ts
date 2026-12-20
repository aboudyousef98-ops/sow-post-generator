// Write the Detail Library sample DXFs (both fixtures × both leader modes).
//
//   npx vite-node scripts/detail-dxf-emit.ts -- <outDir>
//
// Then validate + render them with scripts/detail-dxf-check.py. No new
// dependencies: vite-node ships with vitest.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildDetailDxf, DEFAULT_LEADER_MODE, type LeaderMode } from '../src/lib/detail/dxf';
import { FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN } from '../src/lib/detail/fixtures';
import { layoutDetail } from '../src/lib/detail/layout';
import type { DetailSpec } from '../src/lib/detail/spec';

const args = process.argv.slice(2).filter((a) => a !== '--');
const outDir = resolve(args[0] ?? 'detail-dxf-out');
mkdirSync(outDir, { recursive: true });

const samples: [string, DetailSpec][] = [
  ['sample_bos_wall', FIXTURE_BOS_WALL],
  ['sample_external_run', FIXTURE_EXTERNAL_RUN],
];
const date = '2026-12-20';

for (const [name, spec] of samples) {
  const modes: [string, LeaderMode][] = [
    ['', DEFAULT_LEADER_MODE],
    [DEFAULT_LEADER_MODE === 'mleader' ? '_plainleaders' : '_mleaders', DEFAULT_LEADER_MODE === 'mleader' ? 'plain' : 'mleader'],
  ];
  for (const [suffix, leaders] of modes) {
    const file = join(outDir, `${name}${suffix}.dxf`);
    writeFileSync(file, buildDetailDxf(spec, { leaders, date, photoFileName: `${name}.jpg` }));
    console.log(`${file}  (${leaders})`);
  }
  const model = layoutDetail(spec, { date, photoFileName: `${name}.jpg` });
  for (const w of model.warnings) console.log(`  warning: ${w}`);
}
