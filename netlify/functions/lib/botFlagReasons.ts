// Flag reasons for the bot API (Aboud 2026-12-07, the SVT/Pre-Design collab).
//
// MUST MIRROR src/lib/flagReasons.ts — the six ids, their order, their labels,
// and the `flagReasonLabels` output. Two reasons it has to be byte-identical
// rather than merely compatible:
//
//  1. The ids are an API CONTRACT. SOW Bot sends them verbatim on
//     `POST`/`PATCH /projects`, so an id is FROZEN once shipped: rename a label
//     freely, never an id. `botFlagReasons.test.ts` pins this file against the
//     client list, so a rename there fails the suite instead of turning every
//     bot write into a 400.
//  2. The activity log is SHARED between the two lanes. A flag-reason change
//     written here and one written by a human on the board land in the same
//     `changes.flagReasons` map and are rendered by the same bell, so the
//     displayed value has to come out of the same vocabulary — exactly the
//     rule botSfNotes.ts already follows for `sfNotesSummary`.
//
// Server functions deliberately do not import from src/ (see the botBoard.ts
// header for why) — hence a copy, not a shared module.
//
// These fields power SVT (site-survey verification) pre-design routing: a
// flagged project queues in Pre-Design for an SVT partner, and the bot is the
// first thing that sees the kW, the stories and the electrical, so it is the
// natural writer of the reasons.

export const FLAG_REASONS = [
  { id: 'kw15', label: '≥15 kW' },
  { id: 'kw20', label: '≥20 kW (big)' },
  { id: 'multi_story', label: 'Multi-story' },
  { id: 'detached', label: 'Detached structure' },
  { id: 'complex_electrical', label: 'Complex electrical' },
  { id: 'svt_request', label: 'SVT request' },
] as const;

export type FlagReasonId = (typeof FLAG_REASONS)[number]['id'];

/** Every known id, in display order. */
export const FLAG_REASON_IDS: readonly FlagReasonId[] = FLAG_REASONS.map((r) => r.id);

/**
 * How many reasons one row may carry: all of them, and no more. A closed list
 * plus the dedupe in `parseFlagReasons` already makes a longer list
 * unreachable; the constant is here so the ceiling is STATED rather than
 * emergent, and so adding a seventh pair raises it deliberately.
 */
export const FLAG_REASONS_MAX = FLAG_REASONS.length;

export function isFlagReasonId(id: string): id is FlagReasonId {
  return FLAG_REASONS.some((r) => r.id === id);
}

/**
 * The human label for one id. An id this build has never heard of is echoed
 * back UNCHANGED — the client's own rule: a chip reading "kw30" says "this
 * build is old", a chip that vanished says nothing at all. Writes reject an
 * unknown id (see `parseFlagReasons`); READS, and the activity log's `old`
 * side, must still survive one that a newer client stored.
 */
export function flagReasonLabel(id: string): string {
  return FLAG_REASONS.find((r) => r.id === id)?.label ?? id;
}

/**
 * The labels for a row's `flagReasons`, in FLAG_REASONS display order so two
 * rows with the same reasons always read the same way, whatever order the ids
 * were written in. Unknown ids keep their stored order, at the end.
 */
export function flagReasonLabels(ids: readonly string[] | undefined): string[] {
  const known = FLAG_REASON_IDS.filter((id) => ids?.includes(id)).map(flagReasonLabel);
  const unknown = (ids ?? []).filter((id) => !isFlagReasonId(id)).map(flagReasonLabel);
  return [...known, ...unknown];
}

/**
 * Activity-log value — the reasons in WORDS, or '—' for none. Mirrors
 * src/lib/board.displayValue's `flagReasons` branch, which is what the bell
 * renders for a human's own edit of the same field. An EMPTY list is "no
 * reasons", which is the same statement as an absent one.
 */
export function flagReasonsSummary(ids: readonly string[] | undefined): string {
  const words = flagReasonLabels(ids);
  return words.length ? words.join(', ') : '—';
}

/**
 * Same reasons, whatever the order and however they were spelled absent —
 * server mirror of src/lib/board.sameReasons. `undefined` and `[]` are the
 * SAME value here, and the comparison is a SET comparison: an array compares
 * by reference, so without this every write of an unchanged list would log a
 * fresh "Flag reasons" change forever.
 */
export function sameFlagReasons(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...new Set(a ?? [])].sort();
  const right = [...new Set(b ?? [])].sort();
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

export type FlagReasonsParse = { ok: true; reasons: FlagReasonId[] } | { ok: false; error: string };

/**
 * Validate a request body's `flagReasons`. A CLOSED list, unlike most of this
 * API's string fields: the whole point of the SVT agreement is that every
 * flagged project is flagged for a reason the two teams already settled on, so
 * an id nobody agreed to is a 400 naming the six valid ones rather than a
 * stored value that renders as itself on somebody's board.
 *
 * `null` and `[]` both CLEAR — the opposite of `sfNotes`, and deliberately:
 * there is no human text to lose here, a reason that stopped being true has to
 * be removable, and the board's own control will clear them the same way.
 *
 * Duplicates are dropped SILENTLY (`['kw15','kw15']` is not a mistake worth
 * failing a morning run over) and the result is in canonical FLAG_REASONS
 * order, so the stored array, the activity summary and the serialized row all
 * read the same way whatever order the bot's JSON happened to arrive in.
 */
export function parseFlagReasons(input: unknown): FlagReasonsParse {
  if (input === null) return { ok: true, reasons: [] };
  if (!Array.isArray(input)) {
    return { ok: false, error: `flagReasons must be an array of flag-reason ids — valid ids: ${FLAG_REASON_IDS.join(', ')}` };
  }
  const seen = new Set<FlagReasonId>();
  for (const raw of input) {
    if (typeof raw !== 'string' || !isFlagReasonId(raw)) {
      return {
        ok: false,
        error: `unknown flag reason ${JSON.stringify(raw)} — valid ids: ${FLAG_REASON_IDS.join(', ')}`,
      };
    }
    seen.add(raw);
  }
  // Canonical order, never the caller's.
  const reasons = FLAG_REASON_IDS.filter((id) => seen.has(id));
  // Structurally unreachable while every element must be a known id and the
  // list is deduped above — kept as the explicit statement of the contract, so
  // that adding a seventh id never silently raises the ceiling.
  if (reasons.length > FLAG_REASONS_MAX) {
    return { ok: false, error: `too many flagReasons (${reasons.length}) — the cap is ${FLAG_REASONS_MAX}` };
  }
  return { ok: true, reasons: [...reasons] };
}
