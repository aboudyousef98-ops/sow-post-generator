// GET/PUT /api/<token>/board — shared Project Board (projects + labels +
// activity + updates). Same architecture as records.mts: Netlify Blobs (store
// "sowpost", key "board"), merge by id/updatedAt so concurrent pushes from
// three designers converge, etag compare-and-swap against lost updates.
//
// Activity is append-only: union by id, newest first, capped — the client
// writes entries alongside each edit and they can never be altered here.
//
// The payload schema and merge live in lib/boardMerge.ts so they can be
// unit-tested. Keep them there: an untested `.strict()` schema that had gone
// out of sync with BoardState rejected every write for 37 hours on
// 2026-10-17 and nothing surfaced it.

import { jsonResponse, readGuardConfig, readJsonBody } from './lib/guard';
import { guardSession } from './lib/sessionGuard';
import { ACTIVITY_CAP, type BoardBlob, PutSchema, mergeBoard } from './lib/boardMerge';
import { loadBots, requestActivity, syncBotRequests } from './lib/mentions';
import { notifyMentionWebhook } from './lib/mentionWebhook';
import { emitNotifications } from './lib/notify';
import { pushAfterWrite } from './lib/push';
import { MAX_WRITE_ATTEMPTS, pauseAfterConflict } from './lib/retry';
import { getSowpostStoreStrong } from './lib/store';
import { sendWebhook } from './lib/webhook';

type Store = ReturnType<typeof getSowpostStoreStrong>;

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
async function fireStatusChangeWebhooks(store: Store, newActivity: unknown[], projects: { id: string; name: string }[]): Promise<void> {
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

export default async (req: Request): Promise<Response> => {
  const cfg = readGuardConfig(process.env);
  const guard = await guardSession(cfg, req);
  if (!guard.ok) return jsonResponse(guard.status, { error: guard.error }, guard.corsOrigin);
  const cors = guard.corsOrigin;

  // Strong reads (2026-12-18): an eventual read can return a copy older than
  // the last write, so the etag below never matches and the PUT 503s, and a
  // second device's poll can miss a save. guardSession already reads strong on
  // every one of these requests, so this adds no new environment requirement.
  const store = getSowpostStoreStrong();

  if (req.method === 'GET') {
    const board = ((await store.get('board', { type: 'json' })) as BoardBlob | null) ?? {
      projects: [],
      labels: [],
      activity: [],
      updates: [],
    };
    return jsonResponse(200, { board }, cors);
  }

  if (req.method === 'PUT') {
    const body = await readJsonBody(req);
    if (body === 'too-large') return jsonResponse(413, { error: 'payload too large' }, cors);
    const parsed = PutSchema.safeParse(body);
    if (!parsed.success) return jsonResponse(400, { error: 'bad payload' }, cors);

    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const existing = (await store.getWithMetadata('board', { type: 'json' })) as
        | { data: BoardBlob | null; etag?: string }
        | null;
      // The client PUTs its whole local activity list every save (same as
      // projects/labels) — an id already on the stored board is a replay,
      // not a new change, and must never re-fire a webhook for it.
      const existingActivityIds = new Set((existing?.data?.activity ?? []).map((a) => a.id));
      const newActivity = parsed.data.activity.filter((a) => !existingActivityIds.has(a.id));
      const merged = mergeBoard(existing?.data ?? null, parsed.data);
      // A comment that newly says @bot is logged in the same write.
      const bots = await loadBots(store);
      const asked = requestActivity(existing?.data ?? null, merged, new Date().toISOString(), bots);
      if (asked.length) merged.activity = [...asked, ...merged.activity].slice(0, ACTIVITY_CAP);
      const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
      const res = await store.setJSON('board', merged, cond);
      if (res.modified || (existing && !existing.etag)) {
        console.log(
          JSON.stringify({
            at: new Date().toISOString(),
            endpoint: 'board',
            putProjects: parsed.data.projects.length,
            totalProjects: merged.projects.length,
            putUpdates: parsed.data.updates.length,
            totalUpdates: merged.updates.length,
            attempt,
          }),
        );
        await fireStatusChangeWebhooks(store, newActivity, merged.projects as unknown as { id: string; name: string }[]);
        await syncBotRequests(store, existing?.data ?? null, merged);
        await pushAfterWrite(await emitNotifications(store, existing?.data ?? null, merged));
        // A new human @sowbot mention pings SOW Bot (bounded, never throws).
        await notifyMentionWebhook(store, existing?.data ?? null, merged, bots);
        // `etag` lets the pusher's pollsync skip re-downloading its own write.
        return jsonResponse(200, { board: merged, etag: res.etag }, cors);
      }
      // Refused write: give the competing writer a moment to commit.
      await pauseAfterConflict(attempt, MAX_WRITE_ATTEMPTS);
    }
    return jsonResponse(503, { error: 'conflict, retry' }, cors);
  }

  return jsonResponse(405, { error: 'method not allowed' }, cors);
};
