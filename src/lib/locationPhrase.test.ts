import { describe, expect, it } from 'vitest';
import { composeLocation, LOC_AREAS, parseLocation, type LocArea, type LocPlacement } from './locationPhrase';

// The battery-location dropdown composer (Aboud 2026-12-03): the dropdowns
// write canonical text into the same free-text fields the posts already
// read, and parseLocation() is the inverse used to reopen a draft. Pinned
// here so a reword of the phrasing has to be deliberate.

const WALL_AREAS: LocArea[] = ['north', 'south', 'east', 'west'];

describe('composeLocation', () => {
  it('composes every wall x placement combo', () => {
    expect(composeLocation('north')).toBe('on the north wall');
    expect(composeLocation('north', 'interior')).toBe('on the interior of the north wall');
    expect(composeLocation('north', 'exterior')).toBe('on the exterior of the north wall');
    expect(composeLocation('south', 'interior')).toBe('on the interior of the south wall');
    expect(composeLocation('east', 'exterior')).toBe('on the exterior of the east wall');
    expect(composeLocation('west')).toBe('on the west wall');
  });

  it('garage collapses undefined and interior to the same phrase', () => {
    expect(composeLocation('garage')).toBe('in the garage');
    expect(composeLocation('garage', 'interior')).toBe('in the garage');
    expect(composeLocation('garage', 'exterior')).toBe('on the exterior wall of the garage');
  });

  it('is lowercase throughout — spliced mid-sentence', () => {
    for (const area of LOC_AREAS) {
      expect(composeLocation(area.value)).toMatch(/^[a-z]/);
    }
  });
});

describe('parseLocation — round trip', () => {
  const combos: { area: LocArea; placement?: LocPlacement }[] = [
    ...WALL_AREAS.flatMap((area) => [
      { area },
      { area, placement: 'interior' as const },
      { area, placement: 'exterior' as const },
    ]),
    { area: 'garage' },
    { area: 'garage', placement: 'exterior' as const },
  ];

  it.each(combos)('round-trips %j', (combo) => {
    const text = composeLocation(combo.area, combo.placement);
    expect(parseLocation(text)).toEqual(combo);
  });

  it('garage + interior parses the same as garage + undefined', () => {
    const text = composeLocation('garage', 'interior');
    expect(parseLocation(text)).toEqual({ area: 'garage' });
  });

  it('tolerates a trailing period and a capitalized first letter', () => {
    expect(parseLocation('On the north wall.')).toEqual({ area: 'north' });
    expect(parseLocation('On the exterior wall of the garage.')).toEqual({ area: 'garage', placement: 'exterior' });
  });

  it('free text does not parse', () => {
    expect(parseLocation('next to the meter')).toBeUndefined();
  });

  it('empty text does not parse', () => {
    expect(parseLocation('')).toBeUndefined();
    expect(parseLocation('   ')).toBeUndefined();
  });
});
