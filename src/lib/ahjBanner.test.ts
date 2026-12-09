import { describe, expect, it } from 'vitest';
import { classifyFloodZone, parseAhjBullet } from './ahjBanner';

const note = (bullet: string) => `*SOW Bot notes*\n${bullet}\n• *Next*: Pending: planset`;

describe('parseAhjBullet', () => {
  it('parses the canonical em-dash bullet', () => {
    expect(
      parseAhjBullet(note('• *AHJ*: City of Houston — CITY · Flood zone: AE · Source: Census')),
    ).toEqual({ name: 'City of Houston', kind: 'CITY', floodZone: 'AE', floodClass: 'flood', source: 'Census' });
  });

  it('tolerates " - " and en dash, and hyphenated names', () => {
    expect(parseAhjBullet(note('• *AHJ*: Harris County - COUNTY · Flood zone: X · Source: AHJ Registry'))).toMatchObject({
      name: 'Harris County',
      kind: 'COUNTY',
      floodClass: 'minimal',
      source: 'AHJ Registry',
    });
    expect(parseAhjBullet(note('• *AHJ*: Dallas-Fort Worth – CITY · Flood zone: Zone VE · Source: AHJ helper'))).toMatchObject({
      name: 'Dallas-Fort Worth',
      floodZone: 'Zone VE',
      floodClass: 'flood',
    });
  });

  it('classifies pending / not checked as unknown', () => {
    expect(parseAhjBullet(note('• *AHJ*: Katy — CITY · Flood zone: pending AHJ helper · Source: AHJ helper'))?.floodClass).toBe('unknown');
    expect(parseAhjBullet(note('• *AHJ*: Katy — CITY · Flood zone: Not checked · Source: Census'))?.floodClass).toBe('unknown');
  });

  it('returns null when missing or malformed', () => {
    expect(parseAhjBullet('')).toBeNull();
    expect(parseAhjBullet('• *AHJ*: Katy — CITY · Flood zone: X · Source: Census')).toBeNull(); // no header
    expect(parseAhjBullet(note('• *Status*: fine'))).toBeNull();
    expect(parseAhjBullet(note('• *AHJ*: Katy — TOWN · Flood zone: X · Source: Census'))).toBeNull();
    expect(parseAhjBullet(note('• *AHJ*: Katy — CITY · Source: Census'))).toBeNull();
    expect(parseAhjBullet(note('• *AHJ*: Katy CITY · Flood zone: X · Source: Census'))).toBeNull();
  });
});

describe('classifyFloodZone', () => {
  it.each([
    ['A', 'flood'], ['ae', 'flood'], ['AO', 'flood'], ['AH', 'flood'], ['A99', 'flood'], ['AR', 'flood'],
    ['V', 'flood'], ['Zone VE', 'flood'],
    ['X', 'minimal'], ['x500', 'minimal'], ['B', 'minimal'], ['C', 'minimal'], ['minimal', 'minimal'], ['Zone X', 'minimal'],
    ['pending AHJ helper', 'unknown'], ['Not checked', 'unknown'], ['D', 'unknown'], ['', 'unknown'],
  ])('%s → %s', (zone, cls) => {
    expect(classifyFloodZone(zone)).toBe(cls);
  });
});
