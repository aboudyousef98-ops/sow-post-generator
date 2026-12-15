// AHJ banner (2026-12-09) — reads the AHJ line SOW Bot writes as the first
// bullet of its "*SOW Bot notes*" update, for a display-only banner on top of
// the Compose form. Pure: no writes, no auto-fill.
//
// Shape (SOW Bot's own format):
//   • *AHJ*: <AHJ name> — CITY|COUNTY · Flood zone: <zone> · Source: <source>
// The em dash is also tolerated as " - " or an en dash; the separators are
// middle dots.

import type { ProjectAhj } from '../board/types';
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

// "· Source: …" is OPTIONAL: live SOW Bot notes write the bullet without it
// ("• *AHJ*: City of Sherman — CITY · Flood zone: X"); the banner then simply
// shows no Source.
const BULLET_RE =
  /^\s*•\s*\*AHJ\*:\s*(.+?)\s+(?:—|–|-)\s+(CITY|COUNTY)\s*·\s*Flood zone:\s*(.+?)(?:\s*·\s*Source:\s*(.+?))?\s*$/i;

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
  const [, name, kind, floodZone, source = ''] = m;
  if (!name.trim() || !floodZone.trim()) return null;
  return {
    name: name.trim(),
    kind: kind.toUpperCase() as AhjKind,
    floodZone: floodZone.trim(),
    floodClass: classifyFloodZone(floodZone),
    source: source.trim(),
  };
}

/** The structured `BoardProject.ahj` (bot API, 2026-12-09), mapped to the
 *  same shape the bullet parser returns. Missing optional fields become ''
 *  (the banner hides an empty flood pill / source). Null for a blank name or
 *  an unknown type — a row written by a newer client must not crash Compose. */
export function ahjFromProject(ahj: ProjectAhj | null | undefined): AhjBullet | null {
  if (!ahj || typeof ahj.name !== 'string' || !ahj.name.trim()) return null;
  const kind = typeof ahj.type === 'string' ? ahj.type.toUpperCase() : '';
  if (kind !== 'CITY' && kind !== 'COUNTY') return null;
  const floodZone = typeof ahj.floodZone === 'string' ? ahj.floodZone.trim() : '';
  return {
    name: ahj.name.trim(),
    kind,
    floodZone,
    floodClass: floodZone ? classifyFloodZone(floodZone) : 'unknown',
    source: typeof ahj.source === 'string' ? ahj.source.trim() : '',
  };
}

/** Banner source of truth: the project's structured `ahj` when present,
 *  else the SOW Bot note's "• *AHJ*:" bullet, else nothing. */
export function resolveAhj(
  projectAhj: ProjectAhj | null | undefined,
  noteText: string | null | undefined,
): AhjBullet | null {
  return ahjFromProject(projectAhj) ?? (noteText ? parseAhjBullet(noteText) : null);
}
