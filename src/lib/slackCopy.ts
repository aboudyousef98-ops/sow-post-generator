// Shared "Copy for Slack" building blocks (2026-12-18, phone parity 1.7).
//
// The pre-post note check and the rich-text clipboard write used to live inside
// OutputColumn.tsx. The phone needs the identical behaviour, and a second copy
// of the rules would drift (the note check is a safety step), so both screens
// now call these. Behaviour is unchanged from the web's original inline code.

import { noteCheck } from './api';
import { eligibleNotes, keywordMatches, mergeHits, postHash, triggerIsGrounded, type NoteHit } from './noteMatch';
import { buildPostHtml, buildPostText } from './template';
import type { Ahj, PostRecord, Settings } from '../types';

export type NoteCheckOutcome =
  | { kind: 'clear' }
  | { kind: 'hits'; hits: NoteHit[]; source: 'ai' | 'keyword' };

/**
 * Synchronous pre-flight: does this post need the (async) check at all? Callers
 * that can copy immediately when it is false keep the clipboard write inside
 * the user gesture, exactly as before the extraction.
 */
export function noteCheckNeeded(record: PostRecord, text: string, ahjs: Ahj[] | undefined): boolean {
  // Already confirmed THIS exact post — don't nag twice.
  if (record.noteCheck?.postHash === postHash(text)) return false;
  return eligibleNotes(record, ahjs).length > 0; // else nothing on file for this project
}

/**
 * The pre-post note check (_PLAN_note_check.md). Never rejects: an AI failure
 * (off, offline, error, timeout) falls back to the local keyword pass, so the
 * team is never blocked from copying.
 */
export async function runNoteCheck(
  record: PostRecord,
  text: string,
  ahjs: Ahj[] | undefined,
): Promise<NoteCheckOutcome> {
  if (!noteCheckNeeded(record, text, ahjs)) return { kind: 'clear' };
  const notes = eligibleNotes(record, ahjs);

  let hits: NoteHit[];
  let source: 'ai' | 'keyword' = 'ai';
  try {
    const res = await noteCheck(
      text,
      notes.map((n) => ({ lineId: n.lineId, text: n.text })),
    );
    const byId = new Map(notes.map((n) => [n.lineId, n]));
    // AI ONLY when the AI answered (Aboud 2026-10-08: "i need it as AI not
    // only to match by keyword but to match by logic"). Unioning in keyword
    // hits put noise like 'matched "elevation"' — from the post's own
    // "elevation drawing" line — beside good reasoning, which made the whole
    // list look untrustworthy.
    hits = res.hits
      // Verify the model's EVIDENCE, not its judgement: the quoted trigger
      // must really appear in the project-specific part of the post. Without
      // this, always-true lines ("install date set, so NTP must exist")
      // surfaced on every routine post — see triggerIsGrounded().
      .filter((h) => triggerIsGrounded(text, h.trigger))
      .map((h) => {
        const n = byId.get(h.lineId);
        return n ? { ...n, why: h.why } : null;
      })
      .filter((h): h is NoteHit => h !== null);
  } catch {
    // AI down → fall back to the local keyword pass so the team is never
    // blocked by OpenAI being unavailable (Aboud's explicit choice).
    source = 'keyword';
    hits = mergeHits(keywordMatches(text, notes), []);
  }
  // Nothing to say → stay invisible, copy exactly as before.
  return hits.length === 0 ? { kind: 'clear' } : { kind: 'hits', hits, source };
}

/** The audit stamp stored on the record when a coordinator confirms the hits. */
export function noteCheckStamp(
  record: PostRecord,
  text: string,
  hits: NoteHit[],
  source: 'ai' | 'keyword',
): NonNullable<PostRecord['noteCheck']> {
  return {
    at: new Date().toISOString(),
    by: record.author,
    postHash: postHash(text),
    source,
    // Snapshot the text: editing the note later must not rewrite history.
    items: hits.map((h) => ({ noteId: h.lineId, board: h.board, text: h.text, why: h.why })),
  };
}

/** Rich (text/html) + plain text, falling back to plain text only. */
export async function writeRich(html: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      }),
    ]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

/**
 * Rich copy whose permission is decided LATER (the phone, 2026-12-18).
 *
 * iOS Safari only honours a clipboard write started inside the tap's user
 * gesture; awaiting the note check first (a network call) would lose it. So
 * the ClipboardItem is created synchronously — call this before any `await` in
 * the click handler — with promise-valued parts that resolve to the blobs once
 * `proceed` says yes. If `proceed` says no, the parts reject, nothing is put
 * on the clipboard and we report 'held' (the caller shows the warning sheet;
 * its own button then calls this again with an already-true gate, inside that
 * new tap).
 *
 * Browsers that cannot take promise-valued items fall back to waiting for the
 * gate and then writing normally (fine outside iOS, which has the promise API).
 */
export async function copyRichGated(
  html: string,
  text: string,
  proceed: Promise<boolean>,
): Promise<'copied' | 'held' | 'failed'> {
  let held = false;
  const gated = (data: string, type: string) =>
    proceed.then((ok) => {
      if (!ok) {
        held = true;
        throw new Error('note check holding the copy');
      }
      return new Blob([data], { type });
    });
  let item: ClipboardItem | undefined;
  try {
    const parts = { 'text/html': gated(html, 'text/html'), 'text/plain': gated(text, 'text/plain') };
    parts['text/html'].catch(() => {});
    parts['text/plain'].catch(() => {});
    item = new ClipboardItem(parts);
  } catch {
    item = undefined; // no ClipboardItem / no promise support
  }
  try {
    if (item) {
      await navigator.clipboard.write([item]);
      return 'copied';
    }
    if (!(await proceed)) return 'held';
    await writeRich(html, text);
    return 'copied';
  } catch {
    if (held) return 'held';
    if (!(await proceed.catch(() => false))) return 'held';
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      return 'failed';
    }
  }
}

/**
 * "Copy again" for a POSTED record (History, web and phone). Posted records
 * copy their FROZEN text/html (finalText/finalHtml). The rebuild fallbacks
 * (old records posted before finalHtml existed) never see live AHJ boards, so
 * History output can't drift after posting. No note check: the web's History
 * never ran one — the post already went out.
 */
export function postedCopyParts(rec: PostRecord, settings: Settings): { text: string; html: string } {
  const text = rec.finalText ?? buildPostText(rec, settings);
  return { text, html: rec.finalHtml ?? buildPostHtml(rec, settings) };
}

export async function copyPosted(rec: PostRecord, settings: Settings, rich: boolean): Promise<void> {
  const { text, html } = postedCopyParts(rec, settings);
  if (rich) await writeRich(html, text);
  else await navigator.clipboard.writeText(text);
}
