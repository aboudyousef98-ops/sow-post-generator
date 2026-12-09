// AHJ banner (2026-12-09) — reads the AHJ line SOW Bot writes as the first
// bullet of its "*SOW Bot notes*" update, for a display-only banner on top of
// the Compose form. Pure: no writes, no auto-fill.
//
// Shape (SOW Bot's own format):
//   • *AHJ*: <AHJ name> — CITY|COUNTY · Flood zone: <zone> · Source: <source>
// The em dash is also tolerated as " - " or an en dash; the separators are
// middle dots.

import { isSowBotNote } from './sowBotNotes';

export type AhjKind = 'CITY' | 'COUNTY';
export type FloodClass = 'flood' | 'minimal' | 'unknown';

export interface AhjBullet {
  name: string;
  kind: AhjKind;
  floodZone: string;
  floodClass: FloodClass;
  source: string;
}

// SFHA (special flood hazard area) zones — A/V families.
const FLOOD_ZONES = new Set(['A', 'AE', 'AO', 'AH', 'A99', 'AR', 'V', 'VE']);
const MINIMAL_ZONES = new Set(['X', 'X500', 'B', 'C', 'MINIMAL']);

export function classifyFloodZone(zone: string): FloodClass {
  const z = zone.trim().replace(/^zone\s+/i, '').toUpperCase();
  if (FLOOD_ZONES.has(z)) return 'flood';
  if (MINIMAL_ZONES.has(z)) return 'minimal';
  return 'unknown';
}

const BULLET_RE =
  /^\s*•\s*\*AHJ\*:\s*(.+?)\s+(?:—|–|-)\s+(CITY|COUNTY)\s*·\s*Flood zone:\s*(.+?)\s*·\s*Source:\s*(.+?)\s*$/i;

/** First "• *AHJ*:" bullet of a SOW Bot note, or null when absent/malformed. */
export function parseAhjBullet(noteText: string): AhjBullet | null {
  if (!isSowBotNote(noteText)) return null;
  const line = noteText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .find((l) => /^\s*•\s*\*AHJ\*:/.test(l));
  if (!line) return null;
  const m = BULLET_RE.exec(line);
  if (!m) return null;
  const [, name, kind, floodZone, source] = m;
  if (!name.trim() || !floodZone.trim() || !source.trim()) return null;
  return {
    name: name.trim(),
    kind: kind.toUpperCase() as AhjKind,
    floodZone: floodZone.trim(),
    floodClass: classifyFloodZone(floodZone),
    source: source.trim(),
  };
}
