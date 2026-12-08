// Why a project was flagged for pre-design analysis (Aboud 2026-12-07, the
// SVT/Pre-Design collab). A short closed list, not team-defined labels: the
// whole point is that every flagged project is flagged for a reason the two
// teams already agree on.
//
// ⚠ THE IDS BELOW ARE AN API CONTRACT. SOW Bot sends them verbatim on
// `PATCH /api/bot/v1/projects/:id` (`flagReasons: ['kw15', …]`), so an id is
// FROZEN once shipped: rename a `label` freely, never an `id`. Adding a new
// pair is safe; removing one is not, because rows already carry it. Readers
// must tolerate an UNKNOWN id from a newer client or a newer bot — see
// `flagReasonLabel`, which echoes the id back rather than dropping it.

export const FLAG_REASONS = [
  { id: 'kw15', label: '≥15 kW' },
  { id: 'kw20', label: '≥20 kW (big)' },
  { id: 'multi_story', label: 'Multi-story' },
  { id: 'detached', label: 'Detached structure' },
  { id: 'complex_electrical', label: 'Complex electrical' },
  { id: 'svt_request', label: 'SVT request' },
] as const;

export type FlagReason = (typeof FLAG_REASONS)[number];
export type FlagReasonId = FlagReason['id'];

/** Every known id, in display order. */
export const FLAG_REASON_IDS: readonly FlagReasonId[] = FLAG_REASONS.map((r) => r.id);

export function isFlagReasonId(id: string): id is FlagReasonId {
  return FLAG_REASONS.some((r) => r.id === id);
}

/**
 * The human label for one id. An id this build has never heard of is echoed
 * back UNCHANGED rather than hidden: a chip reading "kw30" is a build that
 * needs updating, which is useful; a chip that silently vanished is data loss
 * that nobody notices.
 */
export function flagReasonLabel(id: string): string {
  return FLAG_REASONS.find((r) => r.id === id)?.label ?? id;
}

/**
 * The labels for a row's `flagReasons`, in the FLAG_REASONS display order so
 * two rows with the same reasons always read the same way, whatever order the
 * ids were written in. Unknown ids keep their stored order, at the end.
 */
export function flagReasonLabels(ids: readonly string[] | undefined): string[] {
  const known = FLAG_REASON_IDS.filter((id) => ids?.includes(id)).map(flagReasonLabel);
  const unknown = (ids ?? []).filter((id) => !isFlagReasonId(id)).map(flagReasonLabel);
  return [...known, ...unknown];
}
