// @vitest-environment jsdom
// Connected attic + brick veneer (Aboud 2026-12-19) — the controls exist and
// drive the composed text. Both cards render over ONE record, next to the
// SVT text, the SOW text and the phone Drafts screen, so the shared brick
// veneer tick is proven to be one field rather than two copies.
//
// Phone: MobileDrafts is review-only and shows the SOW post (buildPostText)
// only. So the brick veneer sentence reaches the phone; the SVT pre-design
// text — and with it the connected-attic sentence — is not shown on the phone
// at all, exactly like every other SVT-only answer before this change.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { BRICK_VENEER_LINE } from '../lib/installNotes';
import { blankRecord } from '../lib/record';
import { defaultSettings } from '../lib/storage';
import { buildSvtPostText } from '../lib/svtPost';
import { buildPostText } from '../lib/template';
import type { PostRecord, Settings } from '../types';
import MobileDrafts from '../mobile/MobileDrafts';
import InstallNotesCard from './InstallNotesCard';
import SvtCard from './SvtCard';

const settings: Settings = defaultSettings();

function Both() {
  const [record, setRecord] = useState<PostRecord>(() => {
    const r = blankRecord('Aboud Yousef', settings);
    return { ...r, sf: { ...r.sf, customerName: 'Test Customer' } };
  });
  const shared = {
    record,
    settings,
    update: (updater: (r: PostRecord) => PostRecord) => setRecord((r) => updater(r)),
    onKeyDown: () => {},
    dropped: {},
    drift: {},
    onToggle: () => {},
    onClearDropped: () => {},
    onClearDrift: () => {},
  };
  return (
    <>
      <div data-testid="svt">
        <SvtCard {...shared} />
      </div>
      <div data-testid="sow">
        <InstallNotesCard {...shared} />
      </div>
      <pre data-testid="svt-text">{buildSvtPostText(record)}</pre>
      <pre data-testid="sow-text">{buildPostText(record, settings)}</pre>
      {/* The phone Drafts screen over the SAME record — review-only. */}
      <div data-testid="phone">
        <MobileDrafts
          drafts={[record]}
          settings={settings}
          ahjs={[]}
          openId={record.id}
          onOpenConsumed={() => {}}
          markPostedById={() => {}}
          duplicateDraft={() => {}}
          deleteRecord={() => {}}
          toast={() => {}}
          stampNoteCheck={() => {}}
        />
      </div>
    </>
  );
}

afterEach(cleanup);

const svt = () => within(screen.getByTestId('svt'));
const sow = () => within(screen.getByTestId('sow'));
const svtText = () => screen.getByTestId('svt-text').textContent ?? '';
const sowText = () => screen.getByTestId('sow-text').textContent ?? '';

describe('Connected attic? (SVT pre-design form)', () => {
  it('is a Yes/No select that starts unanswered and prints nothing', () => {
    render(<Both />);
    const select = svt().getByLabelText(/Connected attic\?/) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect([...select.options].map((o) => o.textContent)).toEqual(['—', 'Yes', 'No']);
    expect(svtText()).not.toMatch(/connected/i);
  });

  it('Yes / No / back to unanswered change the SVT text', () => {
    render(<Both />);
    const select = svt().getByLabelText(/Connected attic\?/);
    fireEvent.change(select, { target: { value: 'yes' } });
    expect(svtText()).toContain('*Site Conditions:* The attic is connected.');
    fireEvent.change(select, { target: { value: 'no' } });
    expect(svtText()).toContain('*Site Conditions:* The attic is not connected.');
    expect(svtText()).not.toContain('The attic is connected.');
    fireEvent.change(select, { target: { value: '' } });
    expect(svtText()).not.toMatch(/connected/i);
  });

  it('sits beside the existing attic questions without replacing them', () => {
    render(<Both />);
    expect(svt().getByLabelText(/Attic accessible\?/)).toBeTruthy();
    expect(svt().getByLabelText(/Detached buildings\?/)).toBeTruthy();
    fireEvent.change(svt().getByLabelText(/Detached buildings\?/), { target: { value: 'yes' } });
    expect(svt().getByLabelText(/Attics continuous between them\?/)).toBeTruthy();
    expect(svt().getByLabelText(/Connected attic\?/)).toBeTruthy();
  });

  it('is not on the SOW form', () => {
    render(<Both />);
    expect(sow().queryByLabelText(/Connected attic\?/)).toBeNull();
  });
});

describe('Wall is brick veneer? (both Compose forms)', () => {
  it('exists on both forms, unchecked, and adds nothing', () => {
    render(<Both />);
    const a = svt().getByLabelText('Wall is brick veneer?') as HTMLInputElement;
    const b = sow().getByLabelText('Wall is brick veneer?') as HTMLInputElement;
    expect(a.type).toBe('checkbox');
    expect(b.type).toBe('checkbox');
    expect(a.checked).toBe(false);
    expect(b.checked).toBe(false);
    expect(svtText()).not.toMatch(/brick/i);
    expect(sowText()).not.toMatch(/brick/i);
  });

  it('ticking it on the SVT form prints the sentence in BOTH posts and ticks the SOW box', () => {
    render(<Both />);
    fireEvent.click(svt().getByLabelText('Wall is brick veneer?'));
    expect(svtText()).toContain(`*Site Conditions:* ${BRICK_VENEER_LINE}`);
    expect(sowText()).toContain(`Battery Installation Analysis:* ${BRICK_VENEER_LINE}`);
    expect((sow().getByLabelText('Wall is brick veneer?') as HTMLInputElement).checked).toBe(true);
  });

  it('ticking it on the SOW form does the same, and unticking removes it everywhere', () => {
    render(<Both />);
    fireEvent.click(sow().getByLabelText('Wall is brick veneer?'));
    expect(sowText()).toContain(BRICK_VENEER_LINE);
    expect(svtText()).toContain(BRICK_VENEER_LINE);
    expect((svt().getByLabelText('Wall is brick veneer?') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(svt().getByLabelText('Wall is brick veneer?'));
    expect(sowText()).not.toMatch(/brick/i);
    expect(svtText()).not.toMatch(/brick/i);
    expect((sow().getByLabelText('Wall is brick veneer?') as HTMLInputElement).checked).toBe(false);
  });
});

describe('phone Drafts (review-only)', () => {
  it('shows the same SOW text, brick veneer sentence included, with no Compose controls', () => {
    render(<Both />);
    const phone = within(screen.getByTestId('phone'));
    expect(screen.getByTestId('phone').textContent ?? '').not.toMatch(/brick/i);
    fireEvent.click(sow().getByLabelText('Wall is brick veneer?'));
    expect(screen.getByTestId('phone').textContent ?? '').toContain(BRICK_VENEER_LINE);
    expect(phone.queryByLabelText('Wall is brick veneer?')).toBeNull();
    expect(phone.queryByLabelText(/Connected attic\?/)).toBeNull();
  });

  it('does not show the SVT pre-design text (pre-existing: the phone has no SVT preview)', () => {
    render(<Both />);
    fireEvent.change(svt().getByLabelText(/Connected attic\?/), { target: { value: 'no' } });
    expect(svtText()).toContain('The attic is not connected.');
    expect(screen.getByTestId('phone').textContent ?? '').not.toMatch(/attic is not connected|Pre-Design Analysis/);
  });
});
