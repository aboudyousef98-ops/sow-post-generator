import { describe, expect, it } from 'vitest';
import {
  FLAG_REASONS,
  FLAG_REASONS_MAX,
  FLAG_REASON_IDS,
  flagReasonLabel,
  flagReasonLabels,
  flagReasonsSummary,
  isFlagReasonId,
  parseFlagReasons,
  sameFlagReasons,
} from './botFlagReasons';

// The drift test. The server keeps its own copy of the list because functions
// must not import from src/ (the browser bundle) — this is the thing that
// catches the two drifting apart, exactly as rewriteSchema.test.ts pins
// POLISH_KEYS and MAX_NOTE_CHARS against their client originals.
describe('the flag-reason list stays in sync with the client', () => {
  it('matches FLAG_REASONS in src/lib/flagReasons.ts — ids AND labels, in order', async () => {
    const client = await import('../../../src/lib/flagReasons');
    expect([...FLAG_REASON_IDS]).toEqual([...client.FLAG_REASON_IDS]);
    // Labels too: a bot-written change and a human-written change land in the
    // same activity entry, so the bell must not show two vocabularies.
    expect(FLAG_REASONS.map((r) => ({ id: r.id, label: r.label }))).toEqual(
      client.FLAG_REASONS.map((r) => ({ id: r.id, label: r.label })),
    );
  });

  it('renders a list of reasons exactly like the client does', async () => {
    const client = await import('../../../src/lib/flagReasons');
    const cases: string[][] = [
      [],
      ['kw15'],
      ['svt_request', 'kw20', 'multi_story'],
      ['kw30', 'detached'],
    ];
    for (const ids of cases) {
      expect(flagReasonLabels(ids), ids.join('+')).toEqual(client.flagReasonLabels(ids));
    }
    expect(flagReasonLabel('kw30')).toBe(client.flagReasonLabel('kw30'));
  });

  it('the cap is the length of the list, so a seventh reason raises it deliberately', () => {
    expect(FLAG_REASONS_MAX).toBe(6);
    expect(FLAG_REASON_IDS.length).toBe(FLAG_REASONS_MAX);
  });
});

describe('botFlagReasons — isFlagReasonId / labels / summary', () => {
  it('knows the six ids and nothing else', () => {
    for (const id of FLAG_REASON_IDS) expect(isFlagReasonId(id)).toBe(true);
    expect(isFlagReasonId('kw30')).toBe(false);
    expect(isFlagReasonId('')).toBe(false);
    expect(isFlagReasonId('KW15')).toBe(false);
  });

  it('labels in display order, with unknown ids echoed back at the end', () => {
    expect(flagReasonLabels(['multi_story', 'kw15'])).toEqual(['≥15 kW', 'Multi-story']);
    expect(flagReasonLabels(['kw30', 'kw15'])).toEqual(['≥15 kW', 'kw30']);
    expect(flagReasonLabels(undefined)).toEqual([]);
  });

  it('summarises for the activity log, with — for none', () => {
    expect(flagReasonsSummary(['kw20', 'kw15'])).toBe('≥15 kW, ≥20 kW (big)');
    expect(flagReasonsSummary([])).toBe('—');
    expect(flagReasonsSummary(undefined)).toBe('—');
  });
});

describe('botFlagReasons — sameFlagReasons', () => {
  it('absent and [] are the same statement', () => {
    expect(sameFlagReasons(undefined, [])).toBe(true);
    expect(sameFlagReasons([], undefined)).toBe(true);
  });

  it('compares as a SET — order and duplicates do not matter', () => {
    expect(sameFlagReasons(['kw15', 'detached'], ['detached', 'kw15'])).toBe(true);
    expect(sameFlagReasons(['kw15', 'kw15'], ['kw15'])).toBe(true);
  });

  it('a real difference is a difference', () => {
    expect(sameFlagReasons(['kw15'], ['kw20'])).toBe(false);
    expect(sameFlagReasons(['kw15'], [])).toBe(false);
    expect(sameFlagReasons(['kw15'], ['kw15', 'detached'])).toBe(false);
  });
});

describe('botFlagReasons — parseFlagReasons', () => {
  it('accepts a list of known ids and returns them in canonical order', () => {
    const res = parseFlagReasons(['svt_request', 'kw15', 'multi_story']);
    expect(res).toEqual({ ok: true, reasons: ['kw15', 'multi_story', 'svt_request'] });
  });

  it('accepts all six', () => {
    const res = parseFlagReasons([...FLAG_REASON_IDS].reverse());
    expect(res.ok && res.reasons).toEqual([...FLAG_REASON_IDS]);
  });

  it('dedupes silently — a repeat is not an error', () => {
    const res = parseFlagReasons(['kw15', 'kw15', 'kw15', 'detached', 'kw15']);
    expect(res).toEqual({ ok: true, reasons: ['kw15', 'detached'] });
  });

  it('null and [] both clear', () => {
    expect(parseFlagReasons(null)).toEqual({ ok: true, reasons: [] });
    expect(parseFlagReasons([])).toEqual({ ok: true, reasons: [] });
  });

  it('rejects an unknown id, naming all six valid ones', () => {
    const res = parseFlagReasons(['kw15', 'kw30']);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('"kw30"');
    for (const id of FLAG_REASON_IDS) expect(res.error).toContain(id);
  });

  it('rejects a label instead of an id — the contract is the id', () => {
    const res = parseFlagReasons(['Multi-story']);
    expect(res.ok).toBe(false);
  });

  it('rejects a non-array, and a non-string element', () => {
    for (const bad of ['kw15', 42, {}, true]) {
      expect(parseFlagReasons(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(parseFlagReasons([null]).ok).toBe(false);
    expect(parseFlagReasons([42]).ok).toBe(false);
    expect(parseFlagReasons([['kw15']]).ok).toBe(false);
  });

  it('is case-sensitive — ids are frozen strings, not names to be guessed at', () => {
    expect(parseFlagReasons(['KW15']).ok).toBe(false);
    expect(parseFlagReasons([' kw15']).ok).toBe(false);
  });
});
