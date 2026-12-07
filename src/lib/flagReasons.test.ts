// The flag-reason ids are an API contract — SOW Bot sends them verbatim — so
// the first test here is a FROZEN list. If it fails because an id was renamed
// rather than added, the rename is the bug: rows already carry the old id and
// the bot already sends it.

import { describe, expect, it } from 'vitest';
import {
  FLAG_REASONS,
  FLAG_REASON_IDS,
  flagReasonLabel,
  flagReasonLabels,
  isFlagReasonId,
} from './flagReasons';

describe('FLAG_REASONS', () => {
  it('pins the six ids the bot sends (adding is safe, renaming is not)', () => {
    expect([...FLAG_REASON_IDS]).toEqual([
      'kw15',
      'kw20',
      'multi_story',
      'detached',
      'complex_electrical',
      'svt_request',
    ]);
  });

  it('every id is unique and every label is non-empty', () => {
    expect(new Set(FLAG_REASON_IDS).size).toBe(FLAG_REASONS.length);
    for (const r of FLAG_REASONS) expect(r.label.trim().length).toBeGreaterThan(0);
  });

  it('isFlagReasonId knows its own list and nothing else', () => {
    expect(isFlagReasonId('kw15')).toBe(true);
    expect(isFlagReasonId('kw30')).toBe(false);
    expect(isFlagReasonId('')).toBe(false);
  });
});

describe('flagReasonLabel', () => {
  it('resolves a known id to its words', () => {
    expect(flagReasonLabel('kw20')).toBe('≥20 kW (big)');
    expect(flagReasonLabel('svt_request')).toBe('SVT request');
  });

  it('ECHOES an unknown id back rather than hiding it', () => {
    // A chip reading "kw30" says "this build is old". A chip that vanished
    // says nothing at all, which is the worse failure.
    expect(flagReasonLabel('kw30')).toBe('kw30');
  });
});

describe('flagReasonLabels', () => {
  it('absent and empty both read as nothing', () => {
    expect(flagReasonLabels(undefined)).toEqual([]);
    expect(flagReasonLabels([])).toEqual([]);
  });

  it('always lists in FLAG_REASONS order, whatever order the ids arrived in', () => {
    expect(flagReasonLabels(['svt_request', 'kw15'])).toEqual(['≥15 kW', 'SVT request']);
    expect(flagReasonLabels(['kw15', 'svt_request'])).toEqual(['≥15 kW', 'SVT request']);
  });

  it('collapses a duplicated id', () => {
    expect(flagReasonLabels(['kw15', 'kw15'])).toEqual(['≥15 kW']);
  });

  it('keeps unknown ids, at the end', () => {
    expect(flagReasonLabels(['kw30', 'kw15'])).toEqual(['≥15 kW', 'kw30']);
  });
});
