// Battery-location phrase composer (Aboud 2026-12-03): the SVT form's
// location dropdowns write CANONICAL text into the same free-text fields the
// posts already read (installNotes.batteryLocation, svt.altNLocation) — the
// pick IS the text, so no new record keys, no migration, and the post
// builders don't change. parse() is the inverse: reopening a draft derives
// the dropdown state from the text; anything non-canonical is custom text.

export const LOC_AREAS = [
  { value: 'north', label: 'North wall', wall: 'the north wall' },
  { value: 'south', label: 'South wall', wall: 'the south wall' },
  { value: 'east', label: 'East wall', wall: 'the east wall' },
  { value: 'west', label: 'West wall', wall: 'the west wall' },
  { value: 'garage', label: 'Garage', wall: null },
] as const;
export type LocArea = (typeof LOC_AREAS)[number]['value'];
export type LocPlacement = 'interior' | 'exterior';

/** The placement order compose/parse check in, fixed so parse() is deterministic. */
const PLACEMENTS: (LocPlacement | undefined)[] = [undefined, 'interior', 'exterior'];

/**
 * area + placement -> the lowercase mid-sentence phrase. Lowercase on
 * purpose — `leadSentence()` in installNotes.ts splices it mid-sentence
 * ("Batteries will be installed on the …") and the alternatives line does too.
 */
export function composeLocation(area: LocArea, placement?: LocPlacement): string {
  const def = LOC_AREAS.find((a) => a.value === area)!;
  if (area === 'garage') {
    return placement === 'exterior' ? 'on the exterior wall of the garage' : 'in the garage';
  }
  const wall = def.wall as string;
  if (placement === 'interior') return `on the interior of ${wall}`;
  if (placement === 'exterior') return `on the exterior of ${wall}`;
  return `on ${wall}`;
}

/**
 * The inverse of `composeLocation`. Normalizes (trim, strip one trailing
 * period, lowercase), then compares against every composed combination in a
 * fixed order (area order above; placement order undefined/interior/exterior)
 * — the first match wins, so `'in the garage'` always parses as
 * `{ area: 'garage', placement: undefined }`. Anything else, including an
 * empty string, is custom text and returns undefined.
 */
export function parseLocation(text: string): { area: LocArea; placement?: LocPlacement } | undefined {
  const norm = text.trim().replace(/\.$/, '').toLowerCase();
  if (!norm) return undefined;
  for (const def of LOC_AREAS) {
    for (const placement of PLACEMENTS) {
      if (composeLocation(def.value, placement) === norm) {
        return placement === undefined ? { area: def.value } : { area: def.value, placement };
      }
    }
  }
  return undefined;
}
