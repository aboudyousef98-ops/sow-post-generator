// Pause between attempts of a read -> merge -> conditional-write loop
// (2026-12-18). Five back-to-back attempts raced the same competing writer in
// a few milliseconds; a short growing pause with jitter lets that writer's
// commit land before we re-read. Worst case over the four pauses a 5-attempt
// loop takes is 40+80+120+160 = 400 ms plus at most 4 x 20 ms jitter, well
// inside the function's time budget.

export const MAX_WRITE_ATTEMPTS = 5;
export const CONFLICT_PAUSE_BASE_MS = 40;
export const CONFLICT_PAUSE_JITTER_MS = 20;

/** Milliseconds to wait after failed attempt number `attempt` (0-based). */
export function conflictPauseMs(attempt: number, random: () => number = Math.random): number {
  return CONFLICT_PAUSE_BASE_MS * (attempt + 1) + Math.floor(random() * CONFLICT_PAUSE_JITTER_MS);
}

/**
 * Call only AFTER a conditional write was refused. Skips the pause after the
 * last attempt: nothing is left to retry, so waiting would only delay the 503.
 */
export async function pauseAfterConflict(attempt: number, maxAttempts: number): Promise<void> {
  if (attempt >= maxAttempts - 1) return;
  await new Promise((resolve) => setTimeout(resolve, conflictPauseMs(attempt)));
}
