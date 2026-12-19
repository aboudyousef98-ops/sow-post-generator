// Structured AHJ per project for the bot API (2026-12-09).
//
// MUST MIRROR the `ProjectAhj` shape in src/board/types.ts. Server functions
// deliberately do not import from src/ (see the botBoard.ts header) — hence a
// copy of the type, same arrangement as botSfNotes.ts / sfNotes.ts.
//
// Stored on the board row as one whole object. A PATCH REPLACES it (never
// merges key by key) and `null` clears it by dropping the key. Optional, so
// rows written before this date need no migration: the board blob is merged
// whole-row, last-write-wins, with a `.loose()` schema (lib/boardMerge).

export type AhjType = 'CITY' | 'COUNTY';

export interface ProjectAhj {
  /** The AHJ's own name — "Harris County", "City of Houston". */
  name: string;
  type: AhjType;
  /** "AE", "X", "pending", "not checked" — free text, the bot's word. */
  floodZone?: string;
  /** Where the AHJ came from — "Census", "AHJ Registry", "AHJ helper". */
  source?: string;
  /** http(s) link backing `source`. */
  sourceUrl?: string;
  /** ISO date or date-time of the lookup. */
  checkedAt?: string;
}

export const AHJ_TYPES: readonly AhjType[] = ['CITY', 'COUNTY'];
export const AHJ_NAME_MAX = 120;
export const AHJ_FLOOD_ZONE_MAX = 40;
export const AHJ_SOURCE_MAX = 60;
export const AHJ_SOURCE_URL_MAX = 500;

/** Canonical key order — also the order the equality check walks. */
const AHJ_KEYS = ['name', 'type', 'floodZone', 'source', 'sourceUrl', 'checkedAt'] as const;

const ISO_RE = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function isIsoDateString(s: string): boolean {
  const m = ISO_RE.exec(s);
  if (!m) return false;
  // Reject a real-looking but impossible calendar date (2026-02-31).
  const day = new Date(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== m[1]) return false;
  return !Number.isNaN(Date.parse(s));
}

function boundedString(
  obj: Record<string, unknown>,
  key: string,
  max: number,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const raw = obj[key];
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'string') return { ok: false, error: `ahj.${key} must be a string (omit it when unknown)` };
  const v = raw.trim();
  if (!v) return { ok: false, error: `ahj.${key} must not be blank (omit it when unknown)` };
  if (v.length > max) return { ok: false, error: `ahj.${key} is ${v.length} characters — the cap is ${max}` };
  return { ok: true, value: v };
}

/**
 * Validate the body's `ahj`. `null` means "clear it" (→ `ahj: null`). Strict:
 * an unknown key inside the object, a wrong type, a blank or over-long string,
 * a non-http(s) link or an unparseable date is a 400 — never silently dropped.
 */
export function parseAhj(raw: unknown): { ok: true; ahj: ProjectAhj | null } | { ok: false; error: string } {
  if (raw === null) return { ok: true, ahj: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'ahj must be an object {name, type, floodZone?, source?, sourceUrl?, checkedAt?}, or null to clear it' };
  }
  const obj = raw as Record<string, unknown>;
  const unknownKeys = Object.keys(obj).filter((k) => !(AHJ_KEYS as readonly string[]).includes(k));
  if (unknownKeys.length) {
    return { ok: false, error: `unknown ahj key${unknownKeys.length > 1 ? 's' : ''} ${unknownKeys.map((k) => `"${k}"`).join(', ')} — allowed: ${AHJ_KEYS.join(', ')}` };
  }

  if (obj.name === undefined) return { ok: false, error: 'ahj.name is required' };
  const name = boundedString(obj, 'name', AHJ_NAME_MAX);
  if (!name.ok) return name;

  if (typeof obj.type !== 'string' || !AHJ_TYPES.includes(obj.type as AhjType)) {
    return { ok: false, error: `ahj.type must be one of: ${AHJ_TYPES.join(', ')}` };
  }

  const floodZone = boundedString(obj, 'floodZone', AHJ_FLOOD_ZONE_MAX);
  if (!floodZone.ok) return floodZone;
  const source = boundedString(obj, 'source', AHJ_SOURCE_MAX);
  if (!source.ok) return source;
  const sourceUrl = boundedString(obj, 'sourceUrl', AHJ_SOURCE_URL_MAX);
  if (!sourceUrl.ok) return sourceUrl;
  if (sourceUrl.value !== undefined) {
    let proto = '';
    try {
      proto = new URL(sourceUrl.value).protocol;
    } catch {
      /* not a URL */
    }
    if (proto !== 'http:' && proto !== 'https:') return { ok: false, error: 'ahj.sourceUrl must be an http:// or https:// link' };
  }
  const checkedAt = boundedString(obj, 'checkedAt', 40);
  if (!checkedAt.ok) return checkedAt;
  if (checkedAt.value !== undefined && !isIsoDateString(checkedAt.value)) {
    return { ok: false, error: 'ahj.checkedAt must be an ISO date (YYYY-MM-DD) or date-time (YYYY-MM-DDTHH:MM:SSZ)' };
  }

  return {
    ok: true,
    ahj: {
      name: name.value!,
      type: obj.type as AhjType,
      ...(floodZone.value !== undefined ? { floodZone: floodZone.value } : {}),
      ...(source.value !== undefined ? { source: source.value } : {}),
      ...(sourceUrl.value !== undefined ? { sourceUrl: sourceUrl.value } : {}),
      ...(checkedAt.value !== undefined ? { checkedAt: checkedAt.value } : {}),
    },
  };
}

/** Deep, key-order-independent equality; absent and null are the same "none". */
export function ahjEqual(a: ProjectAhj | null | undefined, b: ProjectAhj | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return AHJ_KEYS.every((k) => (a[k] ?? undefined) === (b[k] ?? undefined));
}

/** One-line display for the activity log / `wouldChange`: "Harris County (COUNTY) · flood pending". */
export function ahjSummary(a: ProjectAhj | null | undefined): string {
  if (!a || !a.name) return '—';
  return `${a.name} (${a.type})${a.floodZone ? ` · flood ${a.floodZone}` : ''}`;
}
