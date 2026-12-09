// Notifications — the ONE place that decides who hears what, and how loudly
// (design "items 10 & 11", 11a).
//
// Called after a successful board write (board.mts PUT and bot.mts
// applyToBoard) with the board before and after. Everything above "storage"
// is pure and unit-tested; nothing here may ever fail the write that
// triggered it (see emitNotifications).
//
// Noise rules, in order: never your own action → only people on the card →
// per-type preference / project mute → bot changes quiet unless opted in →
// grouping and collapsing → quiet hours.

import type { BoardBlob } from './boardMerge';

/** `card`: archive / delete / restore / rename / designed-date — opt-in only. */
export type NotifyType = 'assigned' | 'status' | 'mention' | 'comment' | 'card';
export type Popup = 'instant' | 'digest' | 'off';
export const NOTIFY_TYPES: NotifyType[] = ['assigned', 'status', 'mention', 'comment', 'card'];

export interface NotifyPrefs {
  types: Record<NotifyType, { inbox: boolean; popup: Popup }>;
  mutedProjects: string[];
  quietHours: { enabled: boolean; start: string; end: string };
  /** IANA zone, for quiet hours. */
  timezone: string;
  /** Local hour (0-23) after which the digest pop-up may show. */
  digestHour: number;
  /** Opt in to pop-ups for changes the bot made (assignments pop regardless). */
  botChanges: boolean;
}

export type StoredPrefs = Partial<Omit<NotifyPrefs, 'types'>> & {
  types?: Partial<Record<NotifyType, Partial<{ inbox: boolean; popup: Popup }>>>;
};

export const BUILT_IN_PREFS: NotifyPrefs = {
  types: {
    assigned: { inbox: true, popup: 'instant' },
    status: { inbox: true, popup: 'instant' },
    mention: { inbox: true, popup: 'instant' },
    // Aboud 2026-12-09: every comment on my card is a notification. Digest
    // stays available as an opt-in. Computed when absent — no stored-pref migration.
    comment: { inbox: true, popup: 'instant' },
    card: { inbox: false, popup: 'off' },
  },
  mutedProjects: [],
  quietHours: { enabled: false, start: '19:00', end: '08:00' },
  timezone: 'Asia/Amman',
  digestHour: 9,
  botChanges: false,
};

/** The two top triggers are never digest-only: instant, or off by choice. */
const NEVER_DIGEST = new Set<NotifyType>(['assigned', 'status']);

/** Built-in defaults ← admin-wide defaults ← the person's own settings. */
export function resolvePrefs(...layers: (StoredPrefs | null | undefined)[]): NotifyPrefs {
  const out: NotifyPrefs = {
    ...BUILT_IN_PREFS,
    types: {
      assigned: { ...BUILT_IN_PREFS.types.assigned },
      status: { ...BUILT_IN_PREFS.types.status },
      mention: { ...BUILT_IN_PREFS.types.mention },
      comment: { ...BUILT_IN_PREFS.types.comment },
      card: { ...BUILT_IN_PREFS.types.card },
    },
  };
  for (const layer of layers) {
    if (!layer) continue;
    const { types, ...rest } = layer;
    Object.assign(out, rest);
    for (const t of NOTIFY_TYPES) Object.assign(out.types[t], types?.[t] ?? {});
  }
  for (const t of NEVER_DIGEST) if (out.types[t].popup === 'digest') out.types[t].popup = 'instant';
  return out;
}

export interface InboxItem {
  id: string;
  type: NotifyType;
  projectId: string;
  projectName: string;
  /** Every card a grouped item covers (projectId is the newest). */
  projectIds: string[];
  actor: string;
  bot: boolean;
  old?: string;
  new?: string;
  text: string;
  /** The reason note that came with a status change, or the comment body. */
  note?: string;
  at: string;
  firstAt: string;
  count: number;
  /** batchId / runId, for bulk grouping. */
  batch?: string;
  /** Activity / update ids already folded in — makes replays no-ops. */
  sources: string[];
  readAt?: string;
  popup: Popup;
  /** Quiet hours: hold the pop-up until this time. */
  popAfter?: string;
  /** The client pops once per distinct popKey. */
  popKey: string;
  target: 'thread' | 'activity';
}

export interface NotifyEvent {
  /** 'unassigned' never creates an item; it withdraws a fresh 'assigned' one. */
  kind: NotifyType | 'unassigned';
  recipient: string; // username
  projectId: string;
  projectName: string;
  actor: string;
  bot: boolean;
  old?: string;
  new?: string;
  role?: string;
  note?: string;
  batch?: string;
  source: string;
  at: string;
  /** A reply to something you asked for: bot or not, it is not noise. */
  direct?: boolean;
}

export interface NotifyUser {
  username: string;
  displayName?: string;
  role?: string;
  deletedAt?: string;
}

interface Row {
  id: string;
  name?: string;
  coordinator?: string;
  reviewer?: string;
  svtPartner?: string;
  statusId?: string | null;
  preDesignStatusId?: string | null;
  designedDate?: string | null;
  fields?: Record<string, unknown>;
  archivedAt?: string;
  deletedAt?: string;
}
interface Act {
  id: string;
  projectId?: string;
  actor?: string;
  action?: string;
  changes?: Record<string, unknown>;
  batchId?: string;
  runId?: string;
  source?: string;
  updateId?: string;
  at: string;
}
interface Note {
  id: string;
  projectId: string;
  text?: string;
  by?: string;
  at: string;
  kind?: string;
  deleted?: unknown;
  mentions?: { username?: string }[];
}

export const STALE_MS = 48 * 60 * 60 * 1000;
export const COLLAPSE_MS = 10 * 60 * 1000;
export const BULK_MS = 5 * 60 * 1000;
export const INBOX_CAP = 500;
export const INBOX_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export function isBotActor(actor: string | undefined, source?: string): boolean {
  // Deliberately NOT "owns an API token": a person with a token is still a person.
  const n = key(actor);
  return source === 'api' || n === 'sow_bot' || n.startsWith('sow bot');
}

/** Who is on a card: coordinator, reviewer, SVT partner and every Person column. */
function peopleOn(row: Row | undefined, peopleFields: { id: string; label: string }[]): Map<string, string> {
  const out = new Map<string, string>(); // role label → name
  if (!row) return out;
  if (row.coordinator) out.set('coordinator', row.coordinator);
  if (row.reviewer) out.set('reviewer', row.reviewer);
  if (row.svtPartner) out.set('SVT partner', row.svtPartner);
  for (const f of peopleFields) {
    const v = row.fields?.[f.id];
    const names = Array.isArray(v) ? v : [v];
    names.forEach((n, i) => {
      if (typeof n === 'string' && n) out.set(i ? `${f.label} ${i + 1}` : f.label, n);
    });
  }
  return out;
}

/** Diff one board write into per-recipient events. Pure. */
export function deriveEvents(
  before: BoardBlob | null,
  after: BoardBlob,
  users: NotifyUser[],
  now: Date = new Date(),
): NotifyEvent[] {
  const live = users.filter((u) => !u.deletedAt);
  const usersNamed = (name: string | undefined) =>
    key(name) ? live.filter((u) => key(u.displayName) === key(name) || key(u.username) === key(name)) : [];
  const isSelf = (u: NotifyUser, actor: string) => key(actor) === key(u.displayName) || key(actor) === key(u.username);
  const fresh = (at: string) => now.getTime() - Date.parse(at) <= STALE_MS;

  const oldRows = new Map(((before?.projects ?? []) as unknown as Row[]).map((p) => [p.id, p]));
  const rows = new Map((after.projects as unknown as Row[]).map((p) => [p.id, p]));
  const labels = new Map((after.labels as unknown as { id: string; name?: string }[]).map((l) => [l.id, l.name ?? '']));
  const peopleFields = ((after.fields ?? []) as unknown as { id: string; label?: string; type?: string; deletedAt?: string }[])
    .filter((f) => f.type === 'people' && !f.deletedAt)
    .map((f) => ({ id: f.id, label: f.label ?? 'person' }));

  const seenActivity = new Set((before?.activity ?? []).map((a) => a.id));
  const newActs = (after.activity as unknown as Act[])
    .filter((a) => !seenActivity.has(a.id) && a.projectId && fresh(a.at))
    .sort((a, b) => b.at.localeCompare(a.at));
  const actsByProject = new Map<string, Act[]>();
  for (const a of newActs) {
    const list = actsByProject.get(a.projectId!) ?? [];
    list.push(a);
    actsByProject.set(a.projectId!, list);
  }

  const out: NotifyEvent[] = [];
  /** `${projectId}:${actor}` → the status events, so a reason note can fold in. */
  const statusEvents = new Map<string, NotifyEvent[]>();

  // --- "SOW Bot answered your @bot request"
  /** `${projectId}:${username}` told by an answer — not told again as a comment. */
  const answeredFor = new Set<string>();
  const noteById = new Map(((after.updates ?? []) as unknown as Note[]).map((u) => [u.id, u]));
  for (const a of newActs) {
    if (a.action !== 'bot-answered' || !a.updateId) continue;
    const asked = noteById.get(a.updateId);
    const row = rows.get(a.projectId!);
    if (!asked || !row || row.deletedAt) continue;
    for (const u of usersNamed(asked.by)) {
      if (isSelf(u, a.actor ?? '')) continue;
      answeredFor.add(`${a.projectId}:${u.username}`);
      out.push({
        kind: 'mention',
        recipient: u.username,
        projectId: a.projectId!,
        projectName: row.name ?? 'Untitled',
        actor: a.actor ?? '',
        bot: true,
        direct: true,
        new: 'answered',
        note: (asked.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 280),
        source: `${a.id}:answered`,
        at: a.at,
      });
    }
  }

  for (const [projectId, acts] of actsByProject) {
    const row = rows.get(projectId);
    if (!row) continue;
    const prev = oldRows.get(projectId);
    // The field-change entry that best explains this diff, else the newest one.
    const explain = (...fields: string[]) =>
      acts.find((a) => fields.some((f) => f in (a.changes ?? {}))) ??
      acts.find((a) => a.action === 'create' || a.action === 'update');
    const base = (a: Act) => ({
      projectId,
      projectName: row.name ?? 'Untitled',
      actor: a.actor ?? '',
      bot: isBotActor(a.actor, a.source),
      batch: a.runId ?? a.batchId,
      at: a.at,
    });

    // --- archive / delete / restore / rename / designed date (opt-in `card`)
    if (prev) {
      const changed: [boolean, string, string, string?][] = [
        [!prev.deletedAt && !!row.deletedAt, 'deletedAt', 'deleted'],
        [!prev.archivedAt && !!row.archivedAt && !row.deletedAt, 'archivedAt', 'archived'],
        [!!prev.archivedAt && !row.archivedAt, 'archivedAt', 'restored'],
        [prev.name !== row.name, 'name', 'renamed', `${prev.name} → ${row.name}`],
        [(prev.designedDate ?? null) !== (row.designedDate ?? null), 'designedDate', 'changed the designed date on', `${prev.designedDate ?? '—'} → ${row.designedDate ?? '—'}`],
      ];
      for (const [happened, field, verb, detail] of changed) {
        const a = happened ? (acts.find((x) => field in (x.changes ?? {})) ?? acts[0]) : undefined;
        if (!a) continue;
        for (const person of new Set([...peopleOn(row, peopleFields).values()].map(key))) {
          for (const u of usersNamed(person)) {
            if (isSelf(u, a.actor ?? '')) continue;
            out.push({ ...base(a), kind: 'card', recipient: u.username, new: verb, ...(detail ? { note: detail } : {}), source: `${a.id}:${verb}` });
          }
        }
      }
    }
    if (row.deletedAt) continue;

    // --- assignments
    const had = peopleOn(prev, peopleFields);
    const has = peopleOn(row, peopleFields);
    const onBefore = new Set([...had.values()].map(key));
    const onAfter = new Set([...has.values()].map(key));
    const newlyAssigned = new Set<string>();
    const assignAct = explain('coordinator', 'reviewer', 'svtPartner');
    if (assignAct) {
      for (const [role, name] of has) {
        if (key(had.get(role)) === key(name)) continue;
        for (const u of usersNamed(name)) {
          if (isSelf(u, assignAct.actor ?? '') || newlyAssigned.has(u.username)) continue;
          newlyAssigned.add(u.username);
          out.push({ ...base(assignAct), kind: 'assigned', recipient: u.username, role, old: had.get(role), new: name, source: `${assignAct.id}:assigned` });
        }
      }
      for (const name of onBefore) {
        if (onAfter.has(name)) continue;
        for (const u of usersNamed(name)) {
          out.push({ ...base(assignAct), kind: 'unassigned', recipient: u.username, source: `${assignAct.id}:unassigned` });
        }
      }
    }

    // --- status / pre-design status
    if (!prev) continue;
    for (const field of ['statusId', 'preDesignStatusId'] as const) {
      if ((prev[field] ?? null) === (row[field] ?? null)) continue;
      const a = explain(field);
      if (!a) continue;
      const name = (id: string | null | undefined) => (id ? labels.get(id) || '—' : '—');
      for (const person of onAfter) {
        for (const u of usersNamed(person)) {
          if (isSelf(u, a.actor ?? '') || newlyAssigned.has(u.username)) continue;
          const ev: NotifyEvent = { ...base(a), kind: 'status', recipient: u.username, old: name(prev[field]), new: name(row[field]), source: `${a.id}:${field}` };
          out.push(ev);
          const k = `${projectId}:${key(ev.actor)}`;
          statusEvents.set(k, [...(statusEvents.get(k) ?? []), ev]);
        }
      }
    }
  }

  // --- comments and mentions
  const oldNotes = new Map(((before?.updates ?? []) as unknown as Note[]).map((u) => [u.id, u]));
  for (const note of (after.updates ?? []) as unknown as Note[]) {
    if (note.deleted || !note.by) continue;
    const prior = oldNotes.get(note.id);
    const row = rows.get(note.projectId);
    if (!row || row.deletedAt) continue;
    const text = (note.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 280);
    const base = {
      projectId: note.projectId,
      projectName: row.name ?? 'Untitled',
      actor: note.by,
      bot: isBotActor(note.by),
      note: text,
      at: prior ? now.toISOString() : note.at,
    };
    // Mention hook (item 10 writes `mentions`): only NEWLY added ones notify.
    const already = new Set((prior?.mentions ?? []).map((m) => key(m.username)));
    const mentioned = new Set<string>();
    for (const m of note.mentions ?? []) {
      const u = live.find((x) => key(x.username) === key(m.username));
      // "@bot" is the request handle, never a person (see lib/mentions).
      if (!u || u.username === 'bot' || already.has(key(u.username)) || isSelf(u, note.by) || (!prior && !fresh(note.at))) continue;
      mentioned.add(u.username);
      out.push({ ...base, kind: 'mention', recipient: u.username, source: `${note.id}:mention` });
    }
    if (prior || !fresh(note.at)) continue; // edits are not new comments

    const folded = statusEvents.get(`${note.projectId}:${key(note.by)}`) ?? [];
    const isReason = note.kind === 'status' || note.kind === 'pending-info';
    if (isReason) for (const ev of folded) ev.note = text;

    for (const person of new Set([...peopleOn(row, peopleFields).values()].map(key))) {
      for (const u of usersNamed(person)) {
        if (isSelf(u, note.by) || mentioned.has(u.username)) continue;
        if (isReason && folded.some((ev) => ev.recipient === u.username)) continue;
        if (base.bot && answeredFor.has(`${note.projectId}:${u.username}`)) continue;
        out.push({ ...base, kind: 'comment', recipient: u.username, source: `${note.id}:comment` });
      }
    }
  }

  return out;
}

/** When quiet hours cover `now`, the instant they end; otherwise null. */
export function quietUntil(prefs: NotifyPrefs, now: Date): Date | null {
  const q = prefs.quietHours;
  if (!q?.enabled) return null;
  const minutes = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + (m || 0);
  };
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', { timeZone: prefs.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  } catch {
    return null; // unknown zone — better loud than silently held forever
  }
  const at = Number(parts.find((p) => p.type === 'hour')?.value) * 60 + Number(parts.find((p) => p.type === 'minute')?.value);
  const start = minutes(q.start);
  const end = minutes(q.end);
  const inside = start <= end ? at >= start && at < end : at >= start || at < end;
  if (!inside) return null;
  const wait = (end - at + 1440) % 1440;
  return new Date(Math.floor(now.getTime() / 60000) * 60000 + wait * 60000);
}

export function itemText(it: Pick<InboxItem, 'type' | 'actor' | 'projectName' | 'old' | 'new' | 'projectIds'>, role?: string): string {
  const many = it.projectIds.length > 1 ? it.projectIds.length : 0;
  switch (it.type) {
    case 'assigned':
      if (many) return `${it.actor} assigned you to ${many} cards`;
      return `${it.actor} assigned you to ${it.projectName}${role ? ` (${role}${it.old ? `, was ${it.old}` : ''})` : ''}`;
    case 'status':
      if (many) return `${it.actor} moved ${many} cards → ${it.new}`;
      return `${it.actor} moved ${it.projectName}: ${it.old} → ${it.new}`;
    case 'mention':
      if (it.new === 'answered') return `${it.actor} answered your request on ${it.projectName}`;
      return `${it.actor} mentioned you on ${it.projectName}`;
    case 'comment':
      return `${it.actor} commented on ${it.projectName}`;
    case 'card':
      return `${it.actor} ${it.new} ${it.projectName}`;
  }
}

/** Fold events into one person's inbox (newest first). Pure. */
export function applyEvents(items: InboxItem[], events: NotifyEvent[], prefs: NotifyPrefs, now: Date = new Date()): InboxItem[] {
  const out = items.slice();
  const nowMs = now.getTime();
  const held = quietUntil(prefs, now)?.toISOString();

  for (const ev of events) {
    const recent = (it: InboxItem, windowMs: number) => !it.readAt && key(it.actor) === key(ev.actor) && nowMs - Date.parse(it.at) <= windowMs;

    if (ev.kind === 'unassigned') {
      // Assigned and taken back before it was read: nothing happened.
      const i = out.findIndex((it) => it.type === 'assigned' && it.projectIds.includes(ev.projectId) && recent(it, COLLAPSE_MS));
      if (i < 0) continue;
      const projectIds = out[i].projectIds.filter((p) => p !== ev.projectId);
      if (!projectIds.length) out.splice(i, 1);
      else {
        const it = { ...out[i], projectIds, count: projectIds.length, projectId: projectIds[projectIds.length - 1] };
        out[i] = { ...it, text: itemText(it) };
      }
      continue;
    }

    const type: NotifyType = ev.kind;
    const pref = prefs.types[type];
    if (!pref.inbox || prefs.mutedProjects.includes(ev.projectId)) continue;
    if (out.some((it) => it.sources.includes(ev.source))) continue;
    const popup: Popup = ev.bot && !prefs.botChanges && type !== 'assigned' && !ev.direct ? 'off' : pref.popup;

    // Same card, same kind, same person, still unread → one line, updated.
    let i = out.findIndex(
      (it) => it.type === type && it.projectIds.length === 1 && it.projectId === ev.projectId && recent(it, COLLAPSE_MS),
    );
    // A bulk run (same batch/run id, or the same move within 5 minutes).
    if (i < 0 && (type === 'assigned' || type === 'status')) {
      i = out.findIndex(
        (it) =>
          it.type === type &&
          ((ev.batch && it.batch === ev.batch && !it.readAt && key(it.actor) === key(ev.actor)) ||
            recent(it, BULK_MS)) &&
          (type === 'assigned' || it.new === ev.new),
      );
    }

    if (i < 0) {
      const draft = {
        type,
        actor: ev.actor,
        projectName: ev.projectName,
        old: ev.old,
        new: ev.new,
        projectIds: [ev.projectId],
      };
      const id = `n_${ev.source}`;
      out.unshift({
        ...draft,
        id,
        projectId: ev.projectId,
        bot: ev.bot,
        text: itemText(draft, ev.role),
        ...(ev.note ? { note: ev.note } : {}),
        at: now.toISOString(),
        firstAt: now.toISOString(),
        count: 1,
        ...(ev.batch ? { batch: ev.batch } : {}),
        sources: [ev.source],
        popup,
        ...(held && popup !== 'off' ? { popAfter: held } : {}),
        popKey: ev.bot ? id : `${id}:${ev.new ?? ''}`,
        target: type === 'comment' || type === 'mention' ? 'thread' : 'activity',
      });
      continue;
    }

    const cur = out[i];
    const sameCard = cur.projectIds.length === 1 && cur.projectId === ev.projectId;
    // Moved and moved back (an Undo): the line goes away.
    if (type === 'status' && sameCard && cur.old === ev.new) {
      out.splice(i, 1);
      continue;
    }
    const projectIds = cur.projectIds.includes(ev.projectId) ? cur.projectIds : [...cur.projectIds, ev.projectId];
    const next: InboxItem = {
      ...cur,
      projectId: ev.projectId,
      projectName: ev.projectName,
      projectIds,
      new: ev.new,
      old: projectIds.length === 1 ? cur.old : undefined,
      at: now.toISOString(),
      count: type === 'comment' || type === 'mention' ? cur.count + 1 : projectIds.length,
      sources: [...cur.sources, ev.source].slice(-100),
      ...(ev.note ? { note: ev.note } : {}),
      // A bot run pops once; a person's further change pops again.
      // A comment has no `new` value, so its own source tells the pushes apart:
      // every further comment on the card pops, even folded into one line.
      popKey: cur.bot ? cur.popKey : `${cur.id}:${ev.new ?? ev.source}`,
    };
    next.text = itemText(next, projectIds.length === 1 ? ev.role : undefined);
    out.splice(i, 1);
    out.unshift(next);
  }

  return out.filter((it) => nowMs - Date.parse(it.at) <= INBOX_MAX_AGE_MS).slice(0, INBOX_CAP);
}

// ---- storage ---------------------------------------------------------------

export interface NotifyStore {
  get(key: string, opts?: unknown): Promise<unknown>;
  getWithMetadata(key: string, opts?: unknown): Promise<unknown>;
  setJSON(key: string, value: unknown, opts?: unknown): Promise<unknown>;
}

export const inboxKey = (username: string) => `inbox:${username}`;
export const prefsKey = (username: string) => `notify-prefs:${username}`;
export const DEFAULTS_KEY = 'notify-defaults';

/** Compare-and-swap one person's inbox. `change` may return null for "no write". */
export async function updateInbox(
  store: NotifyStore,
  username: string,
  change: (items: InboxItem[]) => InboxItem[] | null,
): Promise<InboxItem[]> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await store.getWithMetadata(inboxKey(username), { type: 'json' })) as
      | { data: InboxItem[] | null; etag?: string }
      | null;
    const items = existing?.data ?? [];
    const next = change(items);
    if (!next) return items;
    const cond = existing ? (existing.etag ? { onlyIfMatch: existing.etag } : {}) : { onlyIfNew: true };
    const res = (await store.setJSON(inboxKey(username), next, cond)) as { modified?: boolean };
    if (res.modified || (existing && !existing.etag)) return next;
  }
  throw new Error('inbox write conflict');
}

export async function loadPrefs(store: NotifyStore, username: string): Promise<NotifyPrefs> {
  const [defaults, own] = await Promise.all([
    store.get(DEFAULTS_KEY, { type: 'json' }),
    store.get(prefsKey(username), { type: 'json' }),
  ]);
  return resolvePrefs(defaults as StoredPrefs | null, own as StoredPrefs | null);
}

/**
 * The hook both write lanes call. Swallows every failure: a notification is
 * never worth losing (or erroring) the board write it describes.
 * Returns whose inbox changed, for the Web Push step that follows.
 */
export async function emitNotifications(
  store: NotifyStore,
  before: BoardBlob | null,
  after: BoardBlob,
  now: Date = new Date(),
): Promise<string[]> {
  const changed: string[] = [];
  try {
    // A board seen for the first time is an import, not news.
    if (!before) return changed;
    const users = ((await store.get('users', { type: 'json' })) as NotifyUser[] | null) ?? [];
    if (!users.length) return changed;
    const byUser = new Map<string, NotifyEvent[]>();
    for (const ev of deriveEvents(before, after, users, now)) {
      byUser.set(ev.recipient, [...(byUser.get(ev.recipient) ?? []), ev]);
    }
    await Promise.all(
      [...byUser].map(async ([username, events]) => {
        try {
          const prefs = await loadPrefs(store, username);
          let wrote = false;
          await updateInbox(store, username, (items) => {
            const next = applyEvents(items, events, prefs, now);
            wrote = JSON.stringify(next) !== JSON.stringify(items);
            return wrote ? next : null;
          });
          if (wrote) changed.push(username);
        } catch (e) {
          console.error(JSON.stringify({ at: now.toISOString(), endpoint: 'notify', error: String(e) }));
        }
      }),
    );
  } catch (e) {
    console.error(JSON.stringify({ at: now.toISOString(), endpoint: 'notify', error: String(e) }));
  }
  return changed;
}
