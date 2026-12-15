import { describe, expect, it } from 'vitest';
import { ahjFromProject, classifyFloodZone, parseAhjBullet, resolveAhj } from './ahjBanner';

describe('ahjFromProject / resolveAhj', () => {
  const NOTE = '*SOW Bot notes*\n• *AHJ*: City of Houston — CITY · Flood zone: X · Source: Census';
  it('maps project.ahj to the bullet shape via the same classifier', () => {
    expect(ahjFromProject({ name: 'Harris County', type: 'COUNTY', floodZone: 'AE', source: 'Census' })).toEqual({
      name: 'Harris County',
      kind: 'COUNTY',
      floodZone: 'AE',
      floodClass: 'flood',
      source: 'Census',
    });
    expect(ahjFromProject({ name: 'A', type: 'CITY' })).toEqual({ name: 'A', kind: 'CITY', floodZone: '', floodClass: 'unknown', source: '' });
    expect(ahjFromProject({ name: 'A', type: 'STATE' as never })).toBeNull();
  });
  it('prefers project.ahj, falls back to the note, else null', () => {
    expect(resolveAhj({ name: 'Harris County', type: 'COUNTY' }, NOTE)?.name).toBe('Harris County');
    expect(resolveAhj(undefined, NOTE)?.name).toBe('City of Houston');
    expect(resolveAhj(null, null)).toBeNull();
  });
});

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

  it('parses the live bullet with no Source segment (source = "")', () => {
    expect(parseAhjBullet(note('• *AHJ*: City of Sherman — CITY · Flood zone: X'))).toEqual({
      name: 'City of Sherman',
      kind: 'CITY',
      floodZone: 'X',
      floodClass: 'minimal',
      source: '',
    });
    expect(parseAhjBullet(note('• *AHJ*: Grayson County — COUNTY · Flood zone: pending'))).toMatchObject({
      floodZone: 'pending',
      floodClass: 'unknown',
      source: '',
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
