// @mentions in comments (item 10), browser side. A mention is STORED on the
// update ({username, label}); the text keeps "@label" so it reads normally in
// Slack copies and search. Only what is typed now becomes a mention: an old
// plain-text "@name" stays plain, even when that note is edited.

import type { BoardActivity, Mention, ProjectUpdate } from '../board/types';
import type { TeamUser } from '../types';
import { loadCachedUsers } from './auth';
import { isSowBotAuthor } from './sowBotNotes';

export type { Mention };

/** Reserved handle for SOW Bot — mirrors BOT_HANDLE in netlify/functions/lib/mentions.ts. */
export const BOT_HANDLE = 'bot';

export interface MentionOption extends Mention {
  hint?: string;
}

/** People first, then the one bot entry (bot accounts are never listed themselves). */
export function mentionRoster(users: TeamUser[] = loadCachedUsers()): MentionOption[] {
  const people = users
    .filter((u) => !u.deletedAt && u.username !== BOT_HANDLE && !isSowBotAuthor(u.displayName || u.username))
    .map((u) => ({ username: u.username, label: u.displayName || u.username }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [...people, { username: BOT_HANDLE, label: BOT_HANDLE, hint: 'Ask SOW Bot' }];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches "@label" as a whole word, in any script. */
export const mentionPattern = (labels: string[]): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_@])@(?:${[...labels]
      .sort((a, b) => b.length - a.length) // "@Omar Rajab" before "@Omar"
      .map(escape)
      .join('|')})(?![\\p{L}\\p{N}_])`,
    'giu',
  );

function labelsIn(text: string, labels: string[]): Set<string> {
  if (!labels.length) return new Set();
  return new Set((text.match(mentionPattern(labels)) ?? []).map((m) => m.slice(1).toLowerCase()));
}

/**
 * The mentions to store for `text`. With `previous` (an edit): keep the ones
 * still written, and add only names that were not already in the old text.
 */
export function mentionsIn(
  text: string,
  roster: Mention[],
  previous?: { text: string; mentions?: Mention[] },
): Mention[] {
  const kept = (previous?.mentions ?? []).filter((m) => labelsIn(text, [m.label]).size);
  const labels = roster.map((r) => r.label);
  const now = labelsIn(text, labels);
  const before = labelsIn(previous?.text ?? '', labels);
  const added = roster.filter(
    (r) =>
      now.has(r.label.toLowerCase()) &&
      !before.has(r.label.toLowerCase()) &&
      !kept.some((k) => k.username === r.username),
  );
  return [...kept, ...added.map(({ username, label }) => ({ username, label }))];
}

export function withMentions(update: ProjectUpdate, mentions: Mention[]): ProjectUpdate {
  const next = { ...update };
  if (mentions.length) next.mentions = mentions;
  else delete next.mentions;
  return next;
}

/** The "@que" being typed at the caret, if any. */
export function mentionQuery(text: string, caret: number): { from: number; query: string } | null {
  const m = /(?:^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_.-]{0,30})$/u.exec(text.slice(0, caret));
  return m ? { from: caret - m[1].length - 1, query: m[1] } : null;
}

/** Options whose name, any word of it, or username starts with the query. */
export function matchOptions(roster: MentionOption[], query: string): MentionOption[] {
  const q = query.toLowerCase();
  return roster
    .filter((r) => [r.label, r.username, ...r.label.split(/\s+/)].some((s) => s.toLowerCase().startsWith(q)))
    .slice(0, 8);
}

export type BotRequestState = 'answered' | 'waiting' | null;

/** What the chip under an "@bot" comment says. */
export function botRequestState(update: ProjectUpdate, activity: BoardActivity[] | undefined): BotRequestState {
  if (!update.mentions?.some((m) => m.username === BOT_HANDLE)) return null;
  const log = activity ?? [];
  if (log.some((a) => a.action === 'bot-answered' && a.updateId === update.id)) return 'answered';
  // Older than everything the (capped) log still holds: unknown, so say nothing.
  const oldest = log.reduce((min, a) => (a.at < min ? a.at : min), '9999');
  return log.length >= 5000 && update.at < oldest ? null : 'waiting';
}
