// Detail Library — canned drawing specs.
//
// Used three ways: (1) mock mode on the server (no Anthropic key → the
// generate function stores MOCK_SPEC instead of calling the API), (2) the DXF
// writer / preview tests, (3) the sample DXFs written for the AutoCAD check.
// These are invented layouts, not real installations.

import type { DetailSpec } from './spec';

/** BOS wall: meter, disconnect, gutter box, inverter, load center, two batteries. 10 px = 1 in. */
export const FIXTURE_BOS_WALL: DetailSpec = {
  version: 1,
  image: { width: 2000, height: 1500 },
  title: 'BOS wall with gutter box and two batteries',
  summary:
    'Meter and fused AC disconnect feed a 10X10X48 gutter box. The inverter and 125A solar load center sit to the right, with two floor-standing Duracell batteries at the end of the wall.',
  category: 'BOS',
  referenceProject: 'Sample (mock data)',
  notes: [
    'Draft from a photo. Verify every dimension on site before use.',
    'Maintain 36" working clearance in front of all equipment.',
  ],
  scale: { pxPerInch: 10, source: 'catalogue', basis: 'Gutter box taken as 48 in wide.' },
  items: [
    { id: 'ground', kind: 'ground', type: 'ground', shape: { kind: 'polyline', points: [[60, 1300], [1940, 1300]], closed: false }, label: '', confidence: 0.9, hidden: false },
    { id: 'meter', kind: 'equipment', type: 'meter', shape: { kind: 'rect', x: 200, y: 380, w: 140, h: 220 }, label: '200A Meter', confidence: 0.85, hidden: false },
    { id: 'disc', kind: 'equipment', type: 'ac_disconnect', shape: { kind: 'rect', x: 420, y: 400, w: 110, h: 180 }, label: '100A Fused AC Disconnect', confidence: 0.8, hidden: false },
    { id: 'gutter', kind: 'equipment', type: 'gutter_box', shape: { kind: 'rect', x: 180, y: 700, w: 480, h: 100 }, label: '10X10X48 GUTTER BOX', confidence: 0.9, hidden: false },
    { id: 'inv', kind: 'equipment', type: 'inverter', shape: { kind: 'rect', x: 760, y: 330, w: 200, h: 300 }, label: 'Duracell Inverter', confidence: 0.75, hidden: false },
    { id: 'lc', kind: 'equipment', type: 'load_center', shape: { kind: 'rect', x: 1040, y: 360, w: 145, h: 280 }, label: '125A Solar Load Center', confidence: 0.7, hidden: false },
    { id: 'bat1', kind: 'equipment', type: 'battery', shape: { kind: 'rect', x: 1280, y: 746, w: 236, h: 554 }, label: 'Duracell Battery', confidence: 0.9, hidden: false },
    { id: 'bat2', kind: 'equipment', type: 'battery', shape: { kind: 'rect', x: 1553, y: 746, w: 236, h: 554 }, label: 'Duracell Battery', confidence: 0.9, hidden: false },
    { id: 'c1', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[270, 600], [270, 700]], closed: false }, label: '2" EMT', confidence: 0.7, hidden: false },
    { id: 'c2', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[475, 580], [475, 700]], closed: false }, label: '', confidence: 0.7, hidden: false },
    { id: 'c3', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[660, 750], [860, 750], [860, 630]], closed: false }, label: '1-1/4" EMT', confidence: 0.65, hidden: false },
    { id: 'c4', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[960, 480], [1040, 480]], closed: false }, label: '', confidence: 0.7, hidden: false },
    { id: 'c5', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[1112, 640], [1112, 900], [1280, 900]], closed: false }, label: '', confidence: 0.55, hidden: false },
    { id: 'c6', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[1516, 900], [1553, 900]], closed: false }, label: '', confidence: 0.4, hidden: true },
  ],
  leaders: [
    { text: '200A Meter', at: [215, 400] },
    { text: '100A Fused AC Disconnect', at: [500, 420] },
    { text: '10X10X48 GUTTER BOX', at: [300, 780] },
    { text: 'Duracell Inverter', at: [900, 360] },
    { text: '125A Solar Load Center', at: [1150, 400] },
    { text: 'Duracell Battery', at: [1700, 800] },
    { text: '1-1/4" EMT', at: [760, 750] },
  ],
  dims: [
    { from: [180, 800], to: [660, 800], orientation: 'horizontal', source: 'catalogue' },
    { from: [1789, 746], to: [1789, 1300], orientation: 'vertical', source: 'catalogue' },
    { from: [200, 600], to: [200, 1300], orientation: 'vertical', source: 'estimated' },
    { from: [760, 330], to: [960, 330], orientation: 'horizontal', source: 'estimated' },
  ],
  questions: [
    'Inverter and load center sizes are estimated from the photo.',
    'The conduit between the two batteries is not visible; drawn as hidden.',
  ],
};

/** Exterior run: junction box, LB condulet through the wall, elbow down to a disconnect. 8 px = 1 in. */
export const FIXTURE_EXTERNAL_RUN: DetailSpec = {
  version: 1,
  image: { width: 1600, height: 1200 },
  title: 'Exterior conduit run from junction box to AC disconnect',
  summary:
    'Roof conduit drops into a 12X12 junction box, runs along the wall to an LB condulet, then down through a 90 degree elbow into the AC disconnect.',
  category: 'EXTERNAL',
  referenceProject: 'Sample (mock data)',
  notes: ['Draft from a photo. Verify every dimension on site before use.', 'Strap conduit within 3 ft of each box.'],
  scale: { pxPerInch: 8, source: 'catalogue', basis: 'Junction box taken as 12 in square.' },
  items: [
    { id: 'wall', kind: 'wall', type: 'wall', shape: { kind: 'polyline', points: [[1300, 80], [1300, 1100]], closed: false }, label: '', confidence: 0.8, hidden: false },
    { id: 'ground', kind: 'ground', type: 'ground', shape: { kind: 'polyline', points: [[80, 1100], [1520, 1100]], closed: false }, label: '', confidence: 0.9, hidden: false },
    { id: 'jb', kind: 'equipment', type: 'junction_box', shape: { kind: 'rect', x: 200, y: 240, w: 96, h: 96 }, label: '12X12 JUNCTION BOX', confidence: 0.9, hidden: false },
    { id: 'drop', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[248, 80], [248, 240]], closed: false }, label: '', confidence: 0.7, hidden: false },
    { id: 'run', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[296, 288], [820, 288]], closed: false }, label: '1" EMT', confidence: 0.8, hidden: false },
    { id: 'lb', kind: 'fitting', type: 'lb_condulet', shape: { kind: 'rect', x: 820, y: 268, w: 87, h: 41 }, label: 'LB CONDULET', confidence: 0.7, hidden: false },
    { id: 'down', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[907, 288], [1000, 288], [1000, 620]], closed: false }, label: '', confidence: 0.6, hidden: false },
    { id: 'strap', kind: 'fitting', type: 'other', shape: { kind: 'circle', cx: 560, cy: 288, r: 10 }, label: 'Strap', confidence: 0.5, hidden: false },
    { id: 'disc', kind: 'equipment', type: 'ac_disconnect', shape: { kind: 'rect', x: 940, y: 620, w: 120, h: 190 }, label: '60A Non-Fused AC Disconnect', confidence: 0.8, hidden: false },
    { id: 'thru', kind: 'conduit', type: 'conduit', shape: { kind: 'polyline', points: [[1060, 715], [1300, 715]], closed: false }, label: '', confidence: 0.4, hidden: true },
  ],
  leaders: [
    { text: '12X12 JUNCTION BOX', at: [215, 255] },
    { text: '1" EMT', at: [440, 288] },
    { text: 'LB CONDULET', at: [860, 275] },
    { text: '60A Non-Fused AC Disconnect', at: [1040, 650] },
    { text: 'Conduit strap', at: [560, 298] },
  ],
  dims: [
    { from: [200, 336], to: [296, 336], orientation: 'horizontal', source: 'catalogue' },
    { from: [296, 288], to: [820, 288], orientation: 'horizontal', source: 'estimated' },
    { from: [940, 810], to: [940, 1100], orientation: 'vertical', source: 'user' },
  ],
  questions: ['Could not read the disconnect nameplate; rating assumed 60A.'],
};

/** What mock mode returns for every photo. */
export const MOCK_SPEC: DetailSpec = FIXTURE_BOS_WALL;
