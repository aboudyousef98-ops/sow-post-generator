// The board write pipeline's side effects, shared by BOTH board write lanes
// that humans use (Phase 3, 2026-12-18):
//   - board.mts  — the legacy whole-board PUT
//   - ops.mts    — the field-level ops endpoint (lib/opsApply.ts)
// Extracted from board.mts verbatim so the two lanes cannot drift: a status
// webhook, a bot request, a notification or a mention ping must happen the
// same way whichever lane saved the change.
//
// The contract, for every caller:
//   BEFORE the conditional write, on every attempt:  withBotRequestActivity
//   AFTER a write that succeeded, exactly once:       afterBoardWrite
// Never after a refused compare-and-swap attempt, never when nothing was
// written. (The bot API lane, bot.mts applyToBoard, keeps its own narrower
// pipeline — syncBotRequests + notifications only — and is not changed.)

import { ACTIVITY_CAP, type BoardBlob } from './boardMerge';
import { type Bot } from './bots';
import { loadBots, requestActivity, syncBotRequests } from './mentions';
import { notifyMentionWebhook } from './mentionWebhook';
import { emitNotifications } from './notify';
import { pushAfterWrite } from './push';
import { getSowpostStoreStrong } from './store';
import { sendWebhook } from './webhook';

/** The real Netlify Blobs store (tests pass an in-memory fake cast to it). */
export type EffectsStore = ReturnType<typeof getSowpostStoreStrong>;

interface IncomingActivity {
  projectId?: string;
  action?: string;
  actor?: string;
  changes?: Record<string, { old: string; new: string }>;
}

/**
 * Human status changes made in the browser board (Aboud 2026-11-30) — the
 * bot API's own PATCH path already fires `project.status_changed` when IT
 * changes a status; this is the other half, since a human's edit never
 * touched bot.mts at all and so never fired anything. `newActivity` must
 * already be filtered down to entries NOT on the previously-stored board —
 * the caller does this (the client resends its whole local activity list
 * every save, so an unfiltered scan would re-fire on every subsequent PUT
 * for the same old change, forever).
 */
export async function fireStatusChangeWebhooks(
  store: EffectsStore,
  newActivity: unknown[],
  projects: { id: string; name: string }[],
): Promise<void> {
  for (const raw of newActivity) {
    const entry = raw as IncomingActivity;
    if (entry.action !== 'update' || !entry.changes?.statusId || !entry.projectId) continue;
    const project = projects.find((p) => p.id === entry.projectId);
    await sendWebhook(store, 'project.status_changed', {
      project: { id: entry.projectId, name: project?.name ?? null, status: entry.changes.statusId.new },
      from: entry.changes.statusId.old,
      to: entry.changes.statusId.new,
      actor: entry.actor ?? null,
    });
  }
}

/**
 * BEFORE the write: a comment that newly says @bot is logged in the SAME
 * write. Prepends the `bot-request` entries to `merged.activity` (in place —
 * `merged` must be a fresh object owned by the caller, as both lanes build it)
 * and returns them plus the bot registry the after-write step needs.
 */
export async function withBotRequestActivity(
  store: EffectsStore,
  before: BoardBlob | null,
  merged: BoardBlob,
  now: string,
): Promise<{ bots: Bot[]; asked: ReturnType<typeof requestActivity> }> {
  const bots = await loadBots(store);
  const asked = requestActivity(before, merged, now, bots);
  if (asked.length) merged.activity = [...asked, ...merged.activity].slice(0, ACTIVITY_CAP);
  return { bots, asked };
}

/**
 * AFTER a successful write, exactly once: status webhooks for the NEW
 * activity entries only, bot request records, notifications + Web Push, and
 * the @sowbot mention webhook. Each step already swallows its own failures,
 * so a side effect can never fail the write it describes.
 */
export async function afterBoardWrite(
  store: EffectsStore,
  before: BoardBlob | null,
  after: BoardBlob,
  newActivity: unknown[],
  bots: Bot[],
): Promise<void> {
  await fireStatusChangeWebhooks(store, newActivity, after.projects as unknown as { id: string; name: string }[]);
  await syncBotRequests(store, before, after);
  await pushAfterWrite(await emitNotifications(store, before, after));
  // A new human @sowbot mention pings SOW Bot (bounded, never throws).
  await notifyMentionWebhook(store, before, after, bots);
}
