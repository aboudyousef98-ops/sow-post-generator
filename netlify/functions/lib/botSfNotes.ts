// Salesforce notes for the bot API (SOW Bot request, 2026-12-04).
//
// MUST MIRROR src/lib/sfNotes.ts — the five keys, their canonical order, the
// labels, and `sfNotesSummary`'s exact output. The activity log is shared
// between the two lanes: a bot-written `sfNotes` change and a human xlsx
// import land in the SAME `changes.sfNotes` map and are rendered by the SAME
// client code, so the summary string has to be byte-identical or the bell
// shows two different vocabularies for one field. Server functions
// deliberately do not import from src/ (see the botBoard.ts header for why) —
// hence a copy, not a shared module.
//
// Why the bot supplies the values at all: there is no server-side Salesforce
// access anywhere in this app, and none is being added. The board tab's
// "Import from Salesforce" .xlsx flow was the only writer; SOW Bot creates the
// weekday rows BEFORE anyone opens that file, so the Compose banner sat empty
// until a human remembered to import. The bot now sends the same five fields
// it already reads out of the Salesforce report.

export interface SfNotes {
  /** "Fulfillment: Scheduling Alerts!" */
  alerts?: string;
  /** "Fulfillment: Jurisdiction: Design/City Requirements" */
  ahjDesign?: string;
  /** "Fulfillment: Jurisdiction: Battery Requirements" */
  ahjBattery?: string;
  /** "Fulfillment: Utility Company: Requirements - Design" */
  utilityDesign?: string;
  /** "Fulfillment: Utility Company: Battery Requirements" */
  utilityBattery?: string;
}

export type SfNoteKey = keyof SfNotes;

/** Canonical order + the labels the team reads on Compose and in Activity. */
export const SF_NOTE_SECTIONS: { key: SfNoteKey; label: string }[] = [
  { key: 'alerts', label: 'Scheduling alerts' },
  { key: 'ahjDesign', label: 'AHJ — design requirements' },
  { key: 'ahjBattery', label: 'AHJ — battery requirements' },
  { key: 'utilityDesign', label: 'Utility — design requirements' },
  { key: 'utilityBattery', label: 'Utility — battery requirements' },
];

const SF_NOTE_KEYS: SfNoteKey[] = SF_NOTE_SECTIONS.map((s) => s.key);

/**
 * Per-section character cap. These are free-text Salesforce columns pasted by
 * a human, and the whole board lives in ONE blob — five unbounded strings per
 * row across 300+ rows is how a 1.2 MB board becomes a 20 MB board that every
 * 10-second poll has to move. 8,000 is far above anything seen in the real
 * export (longest observed section: a few hundred characters), so it bites
 * only on a paste accident or a malformed export.
 */
export const SF_NOTE_MAX_CHARS = 8000;

const text = (notes: SfNotes | undefined, key: SfNoteKey) => (notes?.[key] ?? '').trim();

/** The filled sections, canonical order — the basis of every summary below. */
function filledSections(notes: SfNotes | undefined): { key: SfNoteKey; label: string }[] {
  return SF_NOTE_SECTIONS.filter((s) => text(notes, s.key));
}

export function hasSfNotes(notes: SfNotes | undefined): boolean {
  return filledSections(notes).length > 0;
}

/**
 * Activity-log value: the section NAMES, never the (long) text itself —
 * exactly src/lib/sfNotes.sfNotesSummary. The log is capped and polled; it is
 * not a place to park kilobytes of AHJ prose, and the bell renders one line.
 */
export function sfNotesSummary(notes: SfNotes | undefined): string {
  const labels = filledSections(notes).map((s) => s.label);
  return labels.length ? labels.join(' · ') : '—';
}

export type SfNotesParse = { ok: true; notes: SfNotes } | { ok: false; error: string };

/**
 * Validate a request body's `sfNotes`. Strict, and deliberately so: this is
 * the one write path into a field the team READS as gospel on Compose before
 * a design goes out. Unknown keys are rejected rather than ignored, because a
 * silently-dropped `ahjNotes` typo reads to the bot's author as "the API
 * accepted my AHJ requirements" when nothing was stored.
 *
 * `null` — for the whole object or for one section — is refused, not treated
 * as "clear". The xlsx import stays the ONLY thing that may overwrite or
 * clear notes (SOW Bot's own rule, 2026-12-04); an API that can clear them
 * can lose a human's imported text to a bot bug, and there is no undo for
 * text the API never saw.
 */
export function parseSfNotes(input: unknown): SfNotesParse {
  if (input === null) {
    return {
      ok: false,
      error: 'sfNotes cannot be null — this API never clears or overwrites Salesforce notes, only fills empty sections',
    };
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: `sfNotes must be an object with the sections: ${SF_NOTE_KEYS.join(', ')}` };
  }
  const notes: SfNotes = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!SF_NOTE_KEYS.includes(key as SfNoteKey)) {
      return { ok: false, error: `unknown sfNotes section "${key}" — allowed sections: ${SF_NOTE_KEYS.join(', ')}` };
    }
    if (typeof value !== 'string') {
      const nullNote = value === null ? ' (null does not clear a section — this API never clears notes)' : '';
      return { ok: false, error: `sfNotes.${key} must be a string${nullNote}` };
    }
    const trimmed = value.trim();
    // Empty after trim = "I have nothing for this section", dropped rather
    // than stored as '' — the client's own emptiness rule (undefined, {} and
    // '' are all the same nothing, see sfNotesEqual).
    if (!trimmed) continue;
    if (trimmed.length > SF_NOTE_MAX_CHARS) {
      const label = SF_NOTE_SECTIONS.find((s) => s.key === key)!.label;
      return {
        ok: false,
        error: `sfNotes.${key} ("${label}") is ${trimmed.length} characters — the cap is ${SF_NOTE_MAX_CHARS} per section`,
      };
    }
    notes[key as SfNoteKey] = trimmed;
  }
  return { ok: true, notes };
}

export interface SfNotesFill {
  /** The notes object to store — `before` with the empty sections filled. */
  merged: SfNotes;
  /** Section keys written, canonical order. */
  filled: SfNoteKey[];
  /** Section keys left alone because the row already had text, canonical order. */
  skipped: SfNoteKey[];
}

/**
 * FILL-ONLY-EMPTY, per section (SOW Bot request, 2026-12-04). A section the
 * row already has text in is reported as skipped and left byte-identical —
 * the bot is filling a gap, not arbitrating. Whoever got there first wins,
 * which in practice means a human's xlsx import always beats the bot, and the
 * bot's morning fill beats nobody.
 *
 * Per-section, not all-or-nothing: a row that already carries AHJ design
 * requirements from an import but no scheduling alerts gets its alerts
 * filled, which is the common real case.
 */
export function fillEmptySfNotes(before: SfNotes | undefined, incoming: SfNotes): SfNotesFill {
  const merged: SfNotes = { ...(before ?? {}) };
  const filled: SfNoteKey[] = [];
  const skipped: SfNoteKey[] = [];
  // Canonical order, never Object.keys(incoming) order — the reported lists
  // and the summary must read the same way every time, whatever order the
  // bot's JSON happened to serialize in.
  for (const key of SF_NOTE_KEYS) {
    const value = (incoming[key] ?? '').trim();
    if (!value) continue;
    if (text(before, key)) {
      skipped.push(key);
      continue;
    }
    merged[key] = value;
    filled.push(key);
  }
  return { merged, filled, skipped };
}
