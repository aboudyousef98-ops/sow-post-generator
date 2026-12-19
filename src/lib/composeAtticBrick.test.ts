// Connected attic + brick veneer (Aboud 2026-12-19).
//
//   1. SVT pre-design only: "Connected attic?" Yes / No / unanswered.
//   2. BOTH Compose modes: "Wall is brick veneer?" — one shared tick
//      (`installNotes.brickVeneer`) printed by the SOW post, the SF
//      submission field and the SVT pre-design post.
//
// The sentences are pinned word for word: they are Aboud's wording, and the
// brick veneer one quotes what Solrite said.

import { describe, expect, it } from 'vitest';
import { answeredInstallNotes, makeRecord } from './__fixtures__/makeRecord';
import { BRICK_VENEER_LINE, batteryAnalysisLines, brickVeneerLines, emptyInstallNotes } from './installNotes';
import { blankRecord, hasContent } from './record';
import { buildSfSubmission } from './sfSubmission';
import { defaultSettings } from './storage';
import {
  ATTIC_CONNECTED_LINE,
  ATTIC_NOT_CONNECTED_LINE,
  buildSvtLines,
  buildSvtPostHtml,
  buildSvtPostText,
  buildSvtSfText,
} from './svtPost';
import { buildPostHtml, buildPostText } from './template';

const settings = defaultSettings();
const BRICK =
  'The proposed wall is brick veneer. As per Solrite, there is no need to mount the batteries using Unistruts, but we need Unistruts for the inverter mounting.';

describe('connected attic (SVT pre-design)', () => {
  it('pins the two sentences', () => {
    expect(ATTIC_CONNECTED_LINE).toBe('The attic is connected.');
    expect(ATTIC_NOT_CONNECTED_LINE).toBe('The attic is not connected.');
  });

  it('Yes prints "The attic is connected." under Site Conditions, in all three outputs', () => {
    const r = makeRecord({ svt: { atticConnected: true } });
    expect(buildSvtPostText(r)).toContain('*Site Conditions:* The attic is connected.');
    expect(buildSvtSfText(r)).toContain('Site Conditions\n---------------\n- The attic is connected.');
    expect(buildSvtPostHtml(r)).toContain('The attic is connected.');
    expect(buildSvtPostText(r)).not.toContain('not connected');
  });

  it('No prints "The attic is not connected."', () => {
    const r = makeRecord({ svt: { atticConnected: false } });
    expect(buildSvtPostText(r)).toContain('*Site Conditions:* The attic is not connected.');
    expect(buildSvtSfText(r)).toContain('- The attic is not connected.');
    expect(buildSvtPostHtml(r)).toContain('The attic is not connected.');
    expect(buildSvtPostText(r)).not.toContain('The attic is connected.');
  });

  it('unanswered prints nothing', () => {
    const r = makeRecord({ svt: {} });
    for (const out of [buildSvtPostText(r), buildSvtSfText(r), buildSvtPostHtml(r)]) {
      expect(out).not.toMatch(/connected/i);
      expect(out).not.toContain('Site Conditions');
    }
  });

  it('is separate from the existing attic questions and prints right after "accessible"', () => {
    const r = makeRecord({
      svt: { atticAccessible: true, atticConnected: false, detachedStructure: true, atticsContinuous: true },
    });
    const site = buildSvtLines(r).find((i) => i.label === 'Site Conditions');
    expect(site?.values).toEqual([
      'The attic is accessible, so wires can be routed through it.',
      'The attic is not connected.',
      'The property has detached buildings.',
      'The attics are continuous between the structures, so wires can be routed attic-to-attic.',
    ]);
    // The existing questions are untouched when the new one is unanswered.
    const old = makeRecord({ svt: { atticAccessible: false, detachedStructure: true, atticsContinuous: false } });
    expect(buildSvtLines(old).find((i) => i.label === 'Site Conditions')?.values).toEqual([
      'The attic is not accessible.',
      'The property has detached buildings.',
      'The attics are not continuous between the structures, so wires cannot run attic-to-attic.',
    ]);
  });

  it('never reaches the full SOW post', () => {
    const r = makeRecord({ svt: { atticConnected: true } });
    expect(buildPostText(r, settings)).not.toMatch(/attic is connected/i);
  });

  it('"No" alone keeps a draft from being discarded as empty', () => {
    const blank = blankRecord('Aboud Yousef', settings);
    expect(hasContent(blank)).toBe(false);
    expect(hasContent({ ...blank, svt: { atticConnected: false } })).toBe(true);
  });
});

describe('brick veneer (both Compose modes)', () => {
  const brick = () => makeRecord({ installNotes: { ...emptyInstallNotes(), brickVeneer: true } });

  it('pins the sentence', () => {
    expect(BRICK_VENEER_LINE).toBe(BRICK);
    expect(brickVeneerLines({ ...emptyInstallNotes(), brickVeneer: true })).toEqual([BRICK]);
    expect(brickVeneerLines(emptyInstallNotes())).toEqual([]);
    expect(brickVeneerLines(undefined)).toEqual([]);
  });

  it('SOW post: checked prints it under Battery Installation Analysis (text + HTML)', () => {
    const text = buildPostText(brick(), settings);
    expect(text).toContain(`Battery Installation Analysis:* ${BRICK}`);
    expect(text.split(BRICK).length - 1).toBe(1);
    expect(buildPostHtml(brick(), settings)).toContain(BRICK);
  });

  it('SOW post: unchecked adds nothing', () => {
    const text = buildPostText(makeRecord(), settings);
    expect(text).not.toMatch(/brick/i);
    expect(text).not.toContain('Battery Installation Analysis');
    expect(buildPostHtml(makeRecord(), settings)).not.toMatch(/brick/i);
  });

  it('SF submission (SOW): checked prints it in the Battery Installation Analysis section, unchecked nothing', () => {
    const all = (r: ReturnType<typeof makeRecord>) =>
      buildSfSubmission(r, settings)
        .map((f) => f.value)
        .join('\n');
    expect(all(brick())).toContain(`Battery Installation Analysis\n-----------------------------\n- ${BRICK}`);
    expect(all(makeRecord())).not.toMatch(/brick/i);
  });

  it('SVT pre-design post: checked prints it under Site Conditions, in all three outputs', () => {
    const r = brick();
    expect(buildSvtPostText(r)).toContain(`*Site Conditions:* ${BRICK}`);
    expect(buildSvtSfText(r)).toContain(`Site Conditions\n---------------\n- ${BRICK}`);
    expect(buildSvtPostHtml(r)).toContain(BRICK);
    expect(buildSvtPostText(r).split(BRICK).length - 1).toBe(1);
  });

  it('SVT pre-design post: unchecked adds nothing', () => {
    const r = makeRecord({ svt: { atticAccessible: true } });
    for (const out of [buildSvtPostText(r), buildSvtSfText(r), buildSvtPostHtml(r)]) {
      expect(out).not.toMatch(/brick/i);
    }
  });

  it('SVT: it closes the Site Conditions bullet, after the other site facts', () => {
    const r = makeRecord({
      installNotes: { ...emptyInstallNotes(), brickVeneer: true },
      svt: { atticAccessible: true, atticConnected: true, batteryStacks: 2 },
    });
    expect(buildSvtLines(r).find((i) => i.label === 'Site Conditions')?.values).toEqual([
      'The attic is accessible, so wires can be routed through it.',
      'The attic is connected.',
      'Sold with 2 battery stacks (40 kWh).',
      BRICK,
    ]);
  });

  it('one shared field: the same draft prints it in both posts', () => {
    const r = brick();
    expect(buildPostText(r, settings)).toContain(BRICK);
    expect(buildSvtPostText(r)).toContain(BRICK);
  });

  it('does not change the existing Unistruts sentences — both print when both are answered', () => {
    // Reported to Aboud as an open decision: an uneven wall says unistruts
    // WILL support the batteries, brick veneer says Solrite needs none.
    const n = answeredInstallNotes({ wallEven: false, batteryPushFromWall: true, brickVeneer: true });
    expect(batteryAnalysisLines(n, makeRecord())).toEqual([
      'The batteries will be wall-mounted at an elevation of 48 in above the garage floor.',
      'The supporting wall is not even — unistruts with spring nuts will be used, and additional unistruts will push the batteries further from the wall.',
      BRICK,
    ]);
    // …and without the tick the block is exactly what it was.
    expect(batteryAnalysisLines({ ...n, brickVeneer: undefined }, makeRecord())).toEqual([
      'The batteries will be wall-mounted at an elevation of 48 in above the garage floor.',
      'The supporting wall is not even — unistruts with spring nuts will be used, and additional unistruts will push the batteries further from the wall.',
    ]);
  });

  it('prints before the "anything else" battery lines', () => {
    const n = answeredInstallNotes({ brickVeneer: true, batteryOther: 'Keep the hose bib clear' });
    const lines = batteryAnalysisLines(n, makeRecord());
    expect(lines.indexOf(BRICK)).toBe(lines.length - 2);
  });

  it('the tick alone keeps a draft from being discarded as empty', () => {
    const blank = blankRecord('Aboud Yousef', settings);
    expect(hasContent({ ...blank, installNotes: { ...emptyInstallNotes(), brickVeneer: true } })).toBe(true);
  });
});
