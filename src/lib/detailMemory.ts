// What the Detail Library keeps outside React so a web <-> phone layout switch
// (which remounts the screen) does not lose the open entry or typed edits.
// Everything is keyed by the signed-in username, so a different person on the
// same tab can never see the previous one's entry or draft, even if a logout
// path forgets to call resetDetailMemory(). Kept in its own tiny module so
// main.tsx can reset it on logout without pulling the Detail Library chunk in.

import { loadSession } from './auth';
import type { Draft } from './useDetailLibrary';

export const userKey = (): string => loadSession()?.username ?? '';
export const draftKey = (id: string): string => `${userKey()}\u0000${id}`;

/** The open entry, per user. */
export const remembered = new Map<string, string | null>();

/**
 * Typed-but-unsaved edits. `base` is the server copy the edits were made on
 * (at `baseRev`): when the entry has moved on by the time it is reopened,
 * only the fields really changed are laid over the new copy.
 */
export const drafts = new Map<string, { baseRev: number; base: Draft; draft: Draft }>();

/** Forget the open entry and every kept edit. Called on logout (and by tests). */
export function resetDetailMemory(): void {
  remembered.clear();
  drafts.clear();
}
