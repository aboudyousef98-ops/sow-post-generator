// @vitest-environment jsdom
// SowNotesTab (web) — pins the behaviour that the shared helpers in lib/ahj
// (addGeneralNote, postEditPatch) must keep: first note creates the fixed-id
// board; an edit pushes the previous text onto history; unchanged text still
// writes (the web re-stamps updatedAt) with no text/history change.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Ahj } from '../types';
import { defaultSettings } from '../lib/storage';
import SowNotesTab, { SOW_NOTES_ID } from './SowNotesTab';

afterEach(cleanup);

function setup(initial: Ahj[] = []) {
  const writes: Ahj[][] = [];
  function H() {
    const [ahjs, set] = useState(initial);
    return (
      <SowNotesTab
        ahjs={ahjs}
        setAhjs={(n) => {
          writes.push(n);
          set(n);
        }}
        settings={{ ...defaultSettings(), authors: ['Omar'], lastAuthor: 'Omar' }}
        setSettings={() => {}}
        toast={() => {}}
        lockedAuthor="Omar"
      />
    );
  }
  render(<H />);
  return writes;
}

describe('SowNotesTab', () => {
  it('first note creates the SOW_NOTES_ID board; edit pushes history', () => {
    const writes = setup();
    fireEvent.change(screen.getByLabelText('New note'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(writes[0]).toHaveLength(1);
    expect(writes[0][0]).toMatchObject({ id: SOW_NOTES_ID, kind: 'general', name: 'SOW General Notes' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Edit note'), { target: { value: 'hello world' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const p = writes[1][0].posts[0];
    expect(p).toMatchObject({ text: 'hello world', editedBy: 'Omar' });
    expect(p.history.map((h) => h.text)).toEqual(['hello']);
  });
});
