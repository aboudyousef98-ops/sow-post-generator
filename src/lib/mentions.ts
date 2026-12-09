// @mentions in comments (item 10), browser side. A mention is STORED on the
// update ({username, label}); the text keeps "@label" so it reads normally in
// Slack copies and search. Only what is typed now becomes a mention: an old
// plain-text "@name" stays plain, even when that note is edited.

import type { BoardActivity, Mention, ProjectUpdate } from '../board/types';
import type { TeamUser } from '../types';
import { loadCachedUsers } from './auth';
import { type Bot, LEGACY_ALIASES } from '../../netlify/functions/lib/bots';
import { canonicalHandle, loadCachedBots } from './bots';
import { isSowBotAuthor } from './sowBotNotes';

export type { Mention };

export interface MentionOption extends Mention {
  hint?: string;
  /** A bot, not a person: the list shows a "bot" badge. */
  bot?: boolean;
  /** An old spelling (`@bot`): recognised when typed, never offered. */
  alias?: boolean;
}

/**
 * People first, then every bot by handle (bot accounts are never listed as
 * people), then the aliases — which only exist so a typed "@bot" is still a
 * request to @sowbot.
 */
export function mentionRoster(users: TeamUser[] = loadCachedUsers(), bots: Bot[] = loadCachedBots()): MentionOption[] {
  const botUsers = new Set(bots.map((b) => b.username));
  const people = users
    .filter((u) => !u.deletedAt && !botUsers.has(u.username) && !isSowBotAuthor(u.displayName || u.username))
    .map((u) => ({ username: u.username, label: u.displayName || u.username }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const handles: MentionOption[] = bots.map((b) => ({ username: b.handle, label: b.handle, hint: b.name, bot: true }));
  const aliases: MentionOption[] = Object.entries(LEGACY_ALIASES)
    .filter(([, target]) => bots.some((b) => b.handle === target))
    .map(([alias, target]) => ({ username: target, label: alias, bot: true, alias: true }));
  return [...people, ...handles, ...aliases];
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
  // "@bot @sowbot" is one request to one bot.
  const unique = added.filter((r, i) => added.findIndex((o) => o.username === r.username) === i);
  return [...kept, ...unique.map(({ username, label }) => ({ username, label }))];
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

/** Options whose name, any word of it, or username starts with the query. Aliases are never offered. */
export function matchOptions(roster: MentionOption[], query: string): MentionOption[] {
  const q = query.toLowerCase();
  return roster
    .filter((r) => !r.alias && [r.label, r.username, ...r.label.split(/\s+/)].some((s) => s.toLowerCase().startsWith(q)))
    .slice(0, 8);
}

export type BotRequestState = 'answered' | 'waiting';

/** One chip per bot a comment asks: waiting, or answered. */
export function botRequestStates(
  update: ProjectUpdate,
  activity: BoardActivity[] | undefined,
  bots: Bot[] = loadCachedBots(),
): { bot: Bot; state: BotRequestState }[] {
  const log = activity ?? [];
  // Older than everything the (capped) log still holds: unknown, so say nothing.
  const oldest = log.reduce((min, a) => (a.at < min ? a.at : min), '9999');
  const unknown = log.length >= 5000 && update.at < oldest;
  const handles = new Set((update.mentions ?? []).map((m) => canonicalHandle(m.username, bots)).filter((h): h is string => !!h));
  return bots
    .filter((b) => handles.has(b.handle))
    .flatMap((bot): { bot: Bot; state: BotRequestState }[] => {
      // An answer with no `bot` predates handles: it is @sowbot's.
      const answered = log.some((a) => a.action === 'bot-answered' && a.updateId === update.id && (a.bot ?? 'sowbot') === bot.handle);
      if (answered) return [{ bot, state: 'answered' }];
      return unknown ? [] : [{ bot, state: 'waiting' }];
    });
}
