// The pure half of the bot API's Salesforce-notes support (SOW Bot request,
// 2026-12-04): validation, the summary the activity log carries, and the
// fill-only-empty merge. Route-level behaviour is in bot.test.ts; this file
// pins the rules themselves, which is where the no-overwrite guarantee lives.

import { describe, expect, it } from 'vitest';
import {
  SF_NOTE_MAX_CHARS,
  SF_NOTE_SECTIONS,
  type SfNotes,
  fillEmptySfNotes,
  hasSfNotes,
  parseSfNotes,
  sfNotesSummary,
} from './botSfNotes';

describe('botSfNotes — mirror of src/lib/sfNotes', () => {
  it('keeps the five sections in the client\'s canonical order', () => {
    expect(SF_NOTE_SECTIONS.map((s) => s.key)).toEqual([
      'alerts',
      'ahjDesign',
      'ahjBattery',
      'utilityDesign',
      'utilityBattery',
    ]);
  });

  it('summarizes as section LABELS joined with " · ", em dash when empty', () => {
    expect(sfNotesSummary(undefined)).toBe('—');
    expect(sfNotesSummary({})).toBe('—');
    expect(sfNotesSummary({ alerts: '   ' })).toBe('—');
    expect(sfNotesSummary({ alerts: 'Tree trims.', utilityDesign: 'Main breaker.' })).toBe(
      'Scheduling alerts · Utility — design requirements',
    );
    // Canonical order, not the order the keys were written in.
    expect(sfNotesSummary({ utilityBattery: 'b', alerts: 'a' })).toBe(
      'Scheduling alerts · Utility — battery requirements',
    );
  });

  it('hasSfNotes ignores whitespace-only sections', () => {
    expect(hasSfNotes(undefined)).toBe(false);
    expect(hasSfNotes({ ahjBattery: '\n \t' })).toBe(false);
    expect(hasSfNotes({ ahjBattery: 'x' })).toBe(true);
  });
});

describe('botSfNotes — parseSfNotes validation', () => {
  it('accepts the five sections, trimmed, and drops the blank ones', () => {
    const res = parseSfNotes({ alerts: '  Tree trims.  ', ahjDesign: '   ', utilityBattery: 'Disconnect.' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.notes).toEqual({ alerts: 'Tree trims.', utilityBattery: 'Disconnect.' });
  });

  it('an empty object is valid and yields nothing — the caller decides what that means', () => {
    const res = parseSfNotes({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.notes).toEqual({});
  });

  it('rejects a non-object, an array, and null — null never clears', () => {
    expect(parseSfNotes('alerts').ok).toBe(false);
    expect(parseSfNotes(42).ok).toBe(false);
    expect(parseSfNotes([{ alerts: 'x' }]).ok).toBe(false);
    const nulled = parseSfNotes(null);
    expect(nulled.ok).toBe(false);
    if (nulled.ok) return;
    expect(nulled.error).toContain('null');
  });

  it('names the offending unknown key', () => {
    const res = parseSfNotes({ alerts: 'ok', ahjNotes: 'typo' });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('ahjNotes');
    expect(res.error).toContain('alerts');
  });

  it('rejects a non-string value, including null for one section', () => {
    expect(parseSfNotes({ alerts: 7 }).ok).toBe(false);
    const nulled = parseSfNotes({ alerts: null });
    expect(nulled.ok).toBe(false);
    if (nulled.ok) return;
    expect(nulled.error).toContain('sfNotes.alerts');
  });

  it('caps each section at 8000 characters, naming the section and the cap', () => {
    expect(parseSfNotes({ ahjDesign: 'x'.repeat(SF_NOTE_MAX_CHARS) }).ok).toBe(true);
    const res = parseSfNotes({ ahjDesign: 'x'.repeat(SF_NOTE_MAX_CHARS + 1) });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('ahjDesign');
    expect(res.error).toContain(String(SF_NOTE_MAX_CHARS));
  });

  it('a section that is only whitespace is dropped, not length-checked', () => {
    const res = parseSfNotes({ alerts: ' '.repeat(SF_NOTE_MAX_CHARS + 50) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.notes).toEqual({});
  });
});

describe('botSfNotes — fillEmptySfNotes (fill-only-empty)', () => {
  it('fills every section on a row that has no notes at all', () => {
    const res = fillEmptySfNotes(undefined, { alerts: 'A', ahjDesign: 'B' });
    expect(res.filled).toEqual(['alerts', 'ahjDesign']);
    expect(res.skipped).toEqual([]);
    expect(res.merged).toEqual({ alerts: 'A', ahjDesign: 'B' });
  });

  it('SKIPS a section that already has text and never alters it', () => {
    const before: SfNotes = { alerts: 'Already here, written by the xlsx import.' };
    const res = fillEmptySfNotes(before, { alerts: 'Bot version', ahjBattery: 'New' });
    expect(res.filled).toEqual(['ahjBattery']);
    expect(res.skipped).toEqual(['alerts']);
    expect(res.merged.alerts).toBe('Already here, written by the xlsx import.');
    expect(res.merged.ahjBattery).toBe('New');
    // The input object is never mutated.
    expect(before).toEqual({ alerts: 'Already here, written by the xlsx import.' });
  });

  it('treats a whitespace-only stored section as empty and fills it', () => {
    const res = fillEmptySfNotes({ alerts: '   \n' }, { alerts: 'Real text' });
    expect(res.filled).toEqual(['alerts']);
    expect(res.merged.alerts).toBe('Real text');
  });

  it('reports filled/skipped in canonical order, not body order', () => {
    const res = fillEmptySfNotes({ ahjDesign: 'kept', utilityDesign: 'kept' }, {
      utilityBattery: 'c',
      ahjDesign: 'a',
      alerts: 'b',
      utilityDesign: 'd',
    });
    expect(res.filled).toEqual(['alerts', 'utilityBattery']);
    expect(res.skipped).toEqual(['ahjDesign', 'utilityDesign']);
  });

  it('nothing provided = nothing filled, nothing skipped, merge untouched', () => {
    const res = fillEmptySfNotes({ alerts: 'x' }, {});
    expect(res.filled).toEqual([]);
    expect(res.skipped).toEqual([]);
    expect(res.merged).toEqual({ alerts: 'x' });
  });
});
