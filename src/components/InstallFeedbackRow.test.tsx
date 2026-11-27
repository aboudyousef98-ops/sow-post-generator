// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { blankRecord } from '../lib/record';
import { defaultSettings } from '../lib/storage';
import type { PostRecord, Settings } from '../types';
import InstallFeedbackRow from './InstallFeedbackRow';

afterEach(() => cleanup());

function Harness({ settings }: { settings?: Settings }) {
  const [record, setRecord] = useState<PostRecord>(blankRecord('Aboud Yousef', defaultSettings()));
  return (
    <InstallFeedbackRow
      record={record}
      settings={settings ?? { ...defaultSettings(), lastAuthor: 'Omar Rajab' }}
      update={(updater) => setRecord((r) => updater(r))}
    />
  );
}

describe('InstallFeedbackRow', () => {
  it('"What changed" chips are hidden until an outcome other than "Went as designed" is picked', () => {
    render(<Harness />);
    expect(screen.queryByText('Panel layout')).toBeNull();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'minor-changes' } });
    expect(screen.getByText('Panel layout')).toBeTruthy();
  });

  it('picking "Went as designed" keeps the chips hidden', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'as-designed' } });
    expect(screen.queryByText('Panel layout')).toBeNull();
  });

  it('toggling a "what changed" chip stamps editedBy/editedAt', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'rework' } });
    fireEvent.click(screen.getByText('Conduit run'));
    expect(screen.getByText(/by Omar Rajab/)).toBeTruthy();
  });

  it('notes and link fields update the record', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'minor-changes' } });
    fireEvent.change(screen.getByPlaceholderText(/Crew moved/), { target: { value: 'Moved 2 panels west' } });
    fireEvent.change(screen.getByPlaceholderText('https://…'), { target: { value: 'https://workspace.slack.com/archives/C1/p1' } });
    expect(screen.getByDisplayValue('Moved 2 panels west')).toBeTruthy();
    expect(screen.getByDisplayValue('https://workspace.slack.com/archives/C1/p1')).toBeTruthy();
  });

  it('no byline shows until something has actually been saved', () => {
    render(<Harness />);
    expect(screen.queryByText(/^by /)).toBeNull();
  });

  it('falls back to the first roster author when lastAuthor is unset', () => {
    render(<Harness settings={{ ...defaultSettings(), authors: ['Sara Alnajjar'], lastAuthor: undefined }} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'rework' } });
    expect(screen.getByText(/by Sara Alnajjar/)).toBeTruthy();
  });
});
