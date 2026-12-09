import { describe, expect, it } from 'vitest';
import { ahjEqual, ahjSummary, parseAhj } from './botAhj';
import { mergeBoard, PutSchema } from './boardMerge';

const ok = (raw: unknown) => {
  const r = parseAhj(raw);
  if (!r.ok) throw new Error(r.error);
  return r.ahj;
};
const bad = (raw: unknown) => {
  const r = parseAhj(raw);
  if (r.ok) throw new Error('expected a 400');
  return r.error;
};

describe('parseAhj — valid', () => {
  it('accepts the minimal shape and the full shape, trimmed', () => {
    expect(ok({ name: ' Harris County ', type: 'COUNTY' })).toEqual({ name: 'Harris County', type: 'COUNTY' });
    expect(
      ok({
        name: 'City of Houston',
        type: 'CITY',
        floodZone: ' AE ',
        source: 'Census',
        sourceUrl: 'https://geocoding.geo.census.gov/x',
        checkedAt: '2026-12-09T06:30:00Z',
      }),
    ).toEqual({
      name: 'City of Houston',
      type: 'CITY',
      floodZone: 'AE',
      source: 'Census',
      sourceUrl: 'https://geocoding.geo.census.gov/x',
      checkedAt: '2026-12-09T06:30:00Z',
    });
  });
  it('accepts http:// links, a bare date, and date-times with offsets/millis', () => {
    expect(ok({ name: 'A', type: 'CITY', sourceUrl: 'http://x.test' })?.sourceUrl).toBe('http://x.test');
    expect(ok({ name: 'A', type: 'CITY', checkedAt: '2026-12-09' })?.checkedAt).toBe('2026-12-09');
    expect(ok({ name: 'A', type: 'CITY', checkedAt: '2026-12-09T06:30:00.123-06:00' })).toBeTruthy();
  });
  it('null clears', () => {
    expect(ok(null)).toBeNull();
  });
  it('accepts the length caps exactly', () => {
    expect(ok({ name: 'n'.repeat(120), type: 'CITY', floodZone: 'f'.repeat(40), source: 's'.repeat(60) })).toBeTruthy();
    expect(ok({ name: 'A', type: 'CITY', sourceUrl: `https://x.test/${'p'.repeat(500 - 15)}` })).toBeTruthy();
  });
});

describe('parseAhj — each bad case is a clear 400', () => {
  it.each([
    ['not an object', 'Harris County', /ahj must be an object/],
    ['an array', [], /ahj must be an object/],
    ['missing name', { type: 'CITY' }, /ahj.name is required/],
    ['blank name', { name: '   ', type: 'CITY' }, /ahj.name must not be blank/],
    ['non-string name', { name: 5, type: 'CITY' }, /ahj.name must be a string/],
    ['name too long', { name: 'n'.repeat(121), type: 'CITY' }, /ahj.name is 121 characters — the cap is 120/],
    ['missing type', { name: 'A' }, /ahj.type must be one of: CITY, COUNTY/],
    ['bad type', { name: 'A', type: 'STATE' }, /ahj.type must be one of/],
    ['lowercase type', { name: 'A', type: 'city' }, /ahj.type must be one of/],
    ['floodZone too long', { name: 'A', type: 'CITY', floodZone: 'f'.repeat(41) }, /ahj.floodZone is 41/],
    ['blank floodZone', { name: 'A', type: 'CITY', floodZone: ' ' }, /ahj.floodZone must not be blank/],
    ['null floodZone', { name: 'A', type: 'CITY', floodZone: null }, /ahj.floodZone must be a string/],
    ['source too long', { name: 'A', type: 'CITY', source: 's'.repeat(61) }, /ahj.source is 61/],
    ['sourceUrl not http(s)', { name: 'A', type: 'CITY', sourceUrl: 'ftp://x.test' }, /http:\/\/ or https:\/\//],
    ['sourceUrl not a URL', { name: 'A', type: 'CITY', sourceUrl: 'census' }, /http:\/\/ or https:\/\//],
    ['sourceUrl too long', { name: 'A', type: 'CITY', sourceUrl: `https://x.test/${'p'.repeat(500)}` }, /cap is 500/],
    ['checkedAt not ISO', { name: 'A', type: 'CITY', checkedAt: '12/09/2026' }, /ahj.checkedAt must be an ISO date/],
    ['checkedAt impossible date', { name: 'A', type: 'CITY', checkedAt: '2026-02-31' }, /ahj.checkedAt must be an ISO date/],
  ])('%s', (_label, raw, msg) => {
    expect(bad(raw)).toMatch(msg);
  });
  it('rejects unknown keys inside ahj, naming them and the allowed set', () => {
    const e = bad({ name: 'A', type: 'CITY', zone: 'AE', notes: 'x' });
    expect(e).toContain('"zone", "notes"');
    expect(e).toContain('allowed: name, type, floodZone, source, sourceUrl, checkedAt');
  });
});

describe('ahjEqual / ahjSummary', () => {
  it('compares deeply and key-order-independently; absent = null', () => {
    expect(ahjEqual({ name: 'A', type: 'CITY', floodZone: 'X' }, { floodZone: 'X', type: 'CITY', name: 'A' })).toBe(true);
    expect(ahjEqual({ name: 'A', type: 'CITY', floodZone: 'X' }, { name: 'A', type: 'CITY' })).toBe(false);
    expect(ahjEqual(undefined, null)).toBe(true);
    expect(ahjEqual(undefined, { name: 'A', type: 'CITY' })).toBe(false);
  });
  it('summarises as "Name (TYPE) · flood <zone>"', () => {
    expect(ahjSummary({ name: 'Harris County', type: 'COUNTY', floodZone: 'pending' })).toBe('Harris County (COUNTY) · flood pending');
    expect(ahjSummary({ name: 'City of Houston', type: 'CITY' })).toBe('City of Houston (CITY)');
    expect(ahjSummary(undefined)).toBe('—');
  });
});

describe('ahj survives the server row merge', () => {
  it('PutSchema keeps the key and mergeBoard carries it whole (newer row wins)', () => {
    const ahj = { name: 'Harris County', type: 'COUNTY', floodZone: 'AE' };
    const body = { projects: [{ id: 'p1', updatedAt: '2026-12-09T10:00:00Z', name: 'X', ahj }], labels: [], activity: [] };
    const parsed = PutSchema.parse(body);
    expect((parsed.projects[0] as Record<string, unknown>).ahj).toEqual(ahj);
    const current = { projects: [{ id: 'p1', updatedAt: '2026-12-09T09:00:00Z', name: 'X' }], labels: [], activity: [], updates: [] };
    const merged = mergeBoard(current, parsed);
    expect((merged.projects[0] as Record<string, unknown>).ahj).toEqual(ahj);
  });
});
