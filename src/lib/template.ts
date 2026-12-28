// Canonical post template + clipboard formats — spec/06-output-template.md.

import type { BoardProject } from '../board/types';
import type { Ahj, PostRecord, PostValue, Settings } from '../types';
import { boardsOfKind, groupByCategory, isPostable, livePosts, matchAhj } from './ahj';
import { LEVEL_INFO, LEVEL_NAMES } from './classify';
import { isoToUs, weekdayName } from './dates';
import { batteryAnalysisLines, conduitRunLines, installNoteLines } from './installNotes';
import { effectiveText, noteLines, punctuate } from './noteText';
import { wireFeedbackLine } from './wireMaterial';

/**
 * A feedback note's bullet lines: polished when available+enabled, else raw;
 * the default phrase when empty.
 *
 * Design Feedback additionally LEADS with the wire-material verdict (Aboud
 * 2026-11-11), derived from the two dropdowns rather than typed into the box.
 * Prepending here rather than in buildLines() is deliberate: this one function
 * is also what fills the Salesforce "Design Feedback" field (sfSubmission.ts),
 * so the Slack post and the SF record can never disagree about the material —
 * which is the exact disagreement Solrite was rejecting.
 *
 * The verdict is not a PolishKey, so no AI path can reword it, and it
 * suppresses the "All good." default: a stated material IS the feedback.
 */
export function effectiveNoteLines(
  record: PostRecord,
  key: 'siteSurvey' | 'design' | 'homeowner',
  settings: Settings,
): string[] {
  const typed = noteLines(effectiveText(record.notes[key], key, record));
  if (key === 'design') {
    // The wire verdict, then the design-QA reminders — all derived, all ahead
    // of the typed bullets, and any of them suppresses the "All good." default.
    // Design Process Check reminder lines removed (Aboud 2026-12-29);
    // historical designQa data stays on records but no longer prints.
    const prefix = [wireFeedbackLine(record)].filter(Boolean);
    if (prefix.length) return [...prefix, ...typed];
  }
  const lines = typed;
  if (lines.length) return lines;
  const defaults = settings.defaults ?? {
    siteSurvey: 'All good.',
    design: 'All good.',
    homeowner: 'No feedback.',
  };
  return [punctuate(defaults[key])];
}

/** Metro code the site belongs to: the region itself, or the resolved nearest metro for OTHER. */
function metroCode(record: PostRecord): 'HOU' | 'DFW' | undefined {
  return record.sf.region === 'OTHER' ? record.sf.nearMetro : record.sf.region;
}

/**
 * Region line value (Aboud, 2026-09-28): the Salesforce region text with the
 * metro tag beside it on EVERY project — `Houston / Beaumont – Near HOU`,
 * `Corpus Christi – Near HOU`. Falls back to the bare code when the project was
 * entered by hand with no Salesforce paste (so it never reads `HOU – Near HOU`),
 * and drops the suffix while an OTHER region has no metro resolved yet.
 */
export function regionLine(record: PostRecord): string {
  const code = metroCode(record);
  const sfText = (record.sf.installRegionRaw ?? '').trim() || code || 'Other';
  if (!code || sfText === code) return sfText;
  return `${sfText} – Near ${code}`;
}

// ---- AutoCAD title block (Aboud, 2026-09-28) -------------------------------
// The title block table is pre-printed with the five labels, so only the values
// are copied. Region here is the Salesforce text ALONE — the "– Near HOU" tag
// is for the crew reading Slack, not for the drawing.

export function titleBlockRegion(record: PostRecord): string {
  return (record.sf.installRegionRaw ?? '').trim() || metroCode(record) || record.sf.region;
}

/**
 * SOW Coordinator cell (Aboud, 2026-10-21): the board's assignment, not whoever
 * typed the draft. Only the LINKED row counts (record.projectId — matching by
 * customer name could grab the wrong project). Falls back to the author when
 * the record is unlinked, the row was deleted, or the row is unassigned — an
 * empty cell in a drawing is worse than the author's name.
 */
export function titleBlockCoordinator(record: PostRecord, boardProjects?: BoardProject[]): string {
  const linked = record.projectId
    ? boardProjects?.find((p) => p.id === record.projectId && !p.deletedAt)
    : undefined;
  return linked?.coordinator.trim() || record.author.trim();
}

/** The five title-block cells, in the order they appear in the AutoCAD table. */
export function titleBlockFields(
  record: PostRecord,
  boardProjects?: BoardProject[],
): { label: string; value: string }[] {
  return [
    { label: 'Project Name', value: record.sf.customerName.trim() },
    { label: 'Property Address', value: (record.sf.siteAddress ?? '').trim() },
    { label: 'Region', value: titleBlockRegion(record) },
    { label: 'AHJ', value: (record.sf.jurisdiction ?? '').trim() },
    { label: 'SOW Coordinator', value: titleBlockCoordinator(record, boardProjects) },
  ];
}

/** All five values, one per line — the clipboard payload for a single column paste. */
export function titleBlockTsv(record: PostRecord, boardProjects?: BoardProject[]): string {
  return titleBlockFields(record, boardProjects)
    .map((f) => f.value)
    .join('\n');
}

/**
 * Required fields (Aboud, 2026-09-26; install date dropped 2026-09-30 per
 * spec/10 §1 — projects are now designed before a date is scheduled). The copy
 * buttons and "Mark as posted" stay disabled until these are filled. Notes are
 * NOT required — empty note bullets are simply dropped from the post.
 *
 * The battery installation analysis (2026-11-03) is deliberately NOT here.
 * It was built as a required group, but requiring it would have flipped every
 * open draft to "not ready to post" the moment it shipped — ~255 of them —
 * so Aboud dropped the gate ("just skip the require thing"). The questions are
 * asked in the form and printed when answered; nothing is withheld if they are
 * not. Pinned by OutputColumn.readiness.test.tsx.
 */
export function missingRequired(record: PostRecord): string[] {
  const missing: string[] = [];
  if (!record.sf.customerName.trim()) missing.push('Customer name');
  if (record.sf.region === 'OTHER' && !record.sf.installRegionRaw?.trim()) missing.push('Region text');
  if (!record.sf.jurisdiction?.trim()) missing.push('Jurisdiction');
  if (!record.sf.siteAddress?.trim()) missing.push('Site address');
  return missing;
}

/** Final ordered tag list: fixed → region lead → designer → CLR agent → PM → manual extras, deduped, nulls skipped. */
export function finalTags(record: PostRecord): string[] {
  const all = [
    ...record.tags,
    ...(record.designerTag ? [record.designerTag] : []),
    ...(record.clrAgentTag ? [record.clrAgentTag] : []),
    ...(record.pmTag ? [record.pmTag] : []),
  ];
  const seen = new Set<string>();
  return all.filter((t) => {
    const k = t.trim();
    if (!k || seen.has(k.toLowerCase())) return false;
    seen.add(k.toLowerCase());
    return true;
  });
}

/** One post bullet. `values` holds one entry per sub-bullet; a single value renders inline. */
export interface PostItem {
  label: string;
  values: PostValue[];
}

interface PostLines {
  intro: string[];
  items: PostItem[];
  tags: string[];
}

/**
 * A value as plain text. Slack mrkdwn has no underline, so the label that the
 * rich clipboard underlines is simply written out here.
 */
function valueText(v: PostValue): string {
  if (typeof v === 'string') return v;
  return v.label ? (v.text ? `${v.label}: ${v.text}` : `${v.label}:`) : v.text;
}

/** The same value for the rich clipboard, where the label IS underlined. */
function valueHtml(v: PostValue): string {
  if (typeof v === 'string') return esc(v);
  if (!v.label) return esc(v.text);
  return `<u>${esc(v.label)}:</u>${v.text ? ` ${esc(v.text)}` : ''}`;
}

function valueSub(v: PostValue): string[] {
  return typeof v === 'string' ? [] : v.sub;
}

/** A fixed one-line value: dropped from the post when blank. */
function one(value: string): string[] {
  const t = punctuate(value);
  return t ? [t] : [];
}

function buildLines(record: PostRecord, settings: Settings): PostLines {
  const iso = record.sf.installScheduledDate;
  const items = [
    { label: 'Installation Date & Day', values: iso ? [`${weekdayName(iso)}, ${isoToUs(iso)}.`] : [] },
    { label: 'Region', values: one(regionLine(record)) },
    { label: 'Jurisdiction', values: one(record.sf.jurisdiction ?? '') },
    { label: 'Site Address', values: one(record.sf.siteAddress ?? '') },
    {
      label: 'Project Classification',
      values: [
        `Level ${record.level} – ${LEVEL_NAMES[record.level]}.`,
        `Planning window: ${LEVEL_INFO[record.level].window}.`,
      ],
    },
    { label: 'Installation Notes', values: installNoteLines(record.installNotes, record, record.sf.utility) },
    // Its own bullet rather than more sub-bullets under Installation Notes
    // (Aboud 2026-11-03), structurally identical to Conduit Raceway below.
    { label: 'Battery Installation Analysis', values: batteryAnalysisLines(record.installNotes, record) },
    { label: 'Conduit Raceway', values: conduitRunLines(record.installNotes, record) },
    { label: 'Clearance', values: ['All required clearance requirements have been met.'] },
    { label: 'Site Survey Feedback', values: effectiveNoteLines(record, 'siteSurvey', settings) },
    { label: 'Design Feedback', values: effectiveNoteLines(record, 'design', settings) },
    { label: 'Homeowner Feedback', values: effectiveNoteLines(record, 'homeowner', settings) },
  ];
  return {
    intro: [
      'Hello Team,',
      `Kindly find attached the elevation drawing and BOS for ${record.sf.customerName || '—'}.`,
      'Please take the following notes into consideration:',
    ],
    // Empty bullets are removed from the post entirely (Aboud, 2026-09-26).
    items: items.filter((it) => it.values.length > 0),
    tags: finalTags(record),
  };
}

/**
 * AHJ requirements section (Phase 5) — only when the designer approved THIS
 * AHJ ("Include AHJ requirements in the post") AND the Jurisdiction still
 * matches it AND it has live posts. Returns null otherwise.
 */
export function ahjSection(record: PostRecord, ahjs: Ahj[] | undefined): { name: string; posts: string[] } | null {
  if (!record.ahjApprovedId || !ahjs?.length) return null;
  const m = matchAhj(record.sf.jurisdiction, boardsOfKind(ahjs, 'ahj'));
  if (!m || m.ahj.id !== record.ahjApprovedId) return null;
  const posts = livePosts(m.ahj).map((p) => p.text.trim());
  return posts.length ? { name: m.ahj.name, posts } : null;
}

/**
 * The board of each postable kind that currently applies to this record, or
 * null. Matching is per kind — AHJ on Jurisdiction, Utility on sf.utility,
 * Funding globally (first live funding board).
 * `general` is absent on purpose: SOW notes never reach a post.
 */
export function matchedBoard(record: PostRecord, ahjs: Ahj[] | undefined, kind: PostableKind): Ahj | null {
  if (!ahjs?.length) return null;
  const pool = boardsOfKind(ahjs, kind).filter((a) => !a.deleted);
  if (kind === 'funding') return pool[0] ?? null; // global — no key to match on
  const key = kind === 'ahj' ? record.sf.jurisdiction : record.sf.utility;
  return matchAhj(key, pool)?.ahj ?? null;
}

export type PostableKind = 'ahj' | 'utility' | 'funding';

/** Which record field holds the approval for each postable kind. */
export const APPROVAL_FIELD: Record<PostableKind, 'ahjApprovedId' | 'utilityApprovedId' | 'fundingApprovedId'> = {
  ahj: 'ahjApprovedId',
  utility: 'utilityApprovedId',
  funding: 'fundingApprovedId',
};

const SECTION_TITLE: Record<PostableKind, (name: string) => string> = {
  ahj: (n) => `AHJ Requirements (${n})`,
  utility: (n) => `Utility Requirements (${n})`,
  funding: (n) => `Funding Requirements (${n})`,
};

/** One requirement section's rules, grouped by category. */
export interface RequirementSection {
  title: string;
  /**
   * Category groups, labelled ones first, uncategorised last with `label: ''`.
   *
   * A board whose rules carry NO category produces exactly one group with an
   * empty label, and every renderer below prints that case the way it always
   * has — identical bytes. That is the compatibility contract: grouping may
   * not change the output of a board that predates categories.
   */
  groups: { label: string; posts: string[] }[];
}

/**
 * Every approved requirement section, always in the order AHJ → Utility →
 * Funding. A section appears only when its board is still the approved one AND
 * it has live posts, so switching Jurisdiction or Utility silently drops it —
 * the same self-un-approving contract AHJ has always had.
 *
 * Superseded rules are dropped here (Aboud 2026-11-17) — they stay on the
 * board, they just stop reaching a handoff.
 */
export function requirementSections(record: PostRecord, ahjs: Ahj[] | undefined): RequirementSection[] {
  const out: RequirementSection[] = [];
  for (const kind of ['ahj', 'utility', 'funding'] as PostableKind[]) {
    const approvedId = record[APPROVAL_FIELD[kind]];
    if (!approvedId) continue;
    const board = matchedBoard(record, ahjs, kind);
    if (!board || board.id !== approvedId) continue;
    const live = livePosts(board).filter(isPostable).filter((p) => p.text.trim());
    if (!live.length) continue;
    const groups = groupByCategory(live)
      .map((g) => ({ label: g.label, posts: g.posts.map((p) => p.text.trim()).filter(Boolean) }))
      .filter((g) => g.posts.length);
    if (groups.length) out.push({ title: SECTION_TITLE[kind](board.name), groups });
  }
  return out;
}

/**
 * A section's rules as flat lines, with a category heading only where one
 * exists. The shared shape behind all three renderers, so Slack, SF and the
 * rich clipboard can never group differently.
 */
export function sectionLines(sec: RequirementSection): { label: string; posts: string[] }[] {
  return sec.groups;
}

/**
 * The bullet list as Slack mrkdwn lines — shared by the SOW post and the SVT
 * pre-design post (svtPost.ts), so the two can never drift in format.
 * One value stays inline; several become indented sub-bullets under the
 * label, and a value with its own points gets a third level beneath it.
 */
export function renderItemsText(items: PostItem[]): string[] {
  const lines: string[] = [];
  for (const it of items) {
    if (it.values.length === 1 && !valueSub(it.values[0]).length) {
      lines.push(`• *${it.label}:* ${valueText(it.values[0])}`);
    } else {
      lines.push(`• *${it.label}:*`);
      for (const v of it.values) {
        lines.push(`    ◦ ${valueText(v)}`);
        lines.push(...valueSub(v).map((sv) => `        ▪ ${sv}`));
      }
    }
  }
  return lines;
}

/** Slack mrkdwn version (also the plain-text clipboard fallback). Bulleted list. */
export function buildPostText(record: PostRecord, settings: Settings, ahjs?: Ahj[]): string {
  // Typed by hand in the preview: it replaces the generated post outright.
  if (record.manualText?.trim()) return record.manualText;

  const { intro, items, tags } = buildLines(record, settings);
  const lines = [...intro, ...renderItemsText(items)];
  for (const sec of requirementSections(record, ahjs)) {
    lines.push(`*${sec.title}:*`);
    for (const g of sec.groups) {
      // An unlabelled group prints no heading, so a board with no categories
      // reads exactly as it did before grouping existed.
      if (g.label) lines.push(`_${g.label}_`);
      // Multi-line posts keep their line breaks, indented under the bullet.
      lines.push(...g.posts.map((t) => `• ${t.split('\n').filter((l) => l.trim()).join('\n   ')}`));
    }
  }
  if (tags.length) lines.push(tags.map((t) => `@${t}`).join(' '));
  return lines.join('\n');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Exported for svtPost.ts — one escaping rule for every clipboard HTML. */
export const escapeHtml = esc;

/** The bullet list as rich-clipboard HTML — the renderItemsText counterpart. */
export function renderItemsHtml(items: PostItem[]): string {
  const li = (v: PostValue) =>
    valueSub(v).length
      ? `<li>${valueHtml(v)}<ul>${valueSub(v)
          .map((sv) => `<li>${esc(sv)}</li>`)
          .join('')}</ul></li>`
      : `<li>${valueHtml(v)}</li>`;
  return [
    '<ul>',
    ...items.map((it) =>
      it.values.length === 1 && !valueSub(it.values[0]).length
        ? `<li><strong>${esc(it.label)}:</strong> ${valueHtml(it.values[0])}</li>`
        : `<li><strong>${esc(it.label)}:</strong><ul>${it.values.map(li).join('')}</ul></li>`,
    ),
    '</ul>',
  ].join('');
}

/** Rich-text clipboard version: <p> lines, <strong> labels, <ul> bullets, tags plain. */
/**
 * Turn the plain-text post back into the rich clipboard form.
 *
 * Only used for a manually edited post: the generated one is built from
 * structure, but a hand-typed one is just text, and pasting it into Slack
 * without the bold labels and nesting would be a downgrade. Reads the same
 * glyphs buildPostText writes — • for a bullet, ◦ for a sub-bullet, ▪ for a
 * point under that — and `*Label:*` for the bold label.
 */
export function textToHtml(text: string): string {
  const out: string[] = [];
  // One entry per open <ul>. `nested` records whether that list was opened
  // INSIDE the <li> above it, because that list has to close with `</ul></li>`
  // while a top-level one closes with just `</ul>`.
  const open: { nested: boolean }[] = [];

  const closeOne = () => {
    const lvl = open.pop();
    out.push(lvl?.nested ? '</ul></li>' : '</ul>');
  };
  const closeTo = (n: number) => {
    while (open.length > n) closeOne();
  };
  const openTo = (n: number) => {
    while (open.length < n) {
      // Re-open the previous item so the new list sits inside it.
      const last = out[out.length - 1];
      const nested = open.length >= 1 && !!last && last.endsWith('</li>');
      if (nested) out[out.length - 1] = last.slice(0, -'</li>'.length);
      out.push('<ul>');
      open.push({ nested });
    }
  };

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const level = line.startsWith('▪') ? 3 : line.startsWith('◦') ? 2 : line.startsWith('•') ? 1 : 0;
    if (level === 0) {
      closeTo(0);
      out.push(`<p>${esc(line)}</p>`);
      continue;
    }
    if (level < open.length) closeTo(level);
    openTo(level);
    const body = line.slice(1).trim();
    const bold = body.match(/^\*(.+?):\*\s*(.*)$/);
    out.push(
      bold
        ? `<li><strong>${esc(bold[1])}:</strong>${bold[2] ? ` ${esc(bold[2])}` : ''}</li>`
        : `<li>${esc(body)}</li>`,
    );
  }
  closeTo(0);
  return out.join('');
}

export function buildPostHtml(record: PostRecord, settings: Settings, ahjs?: Ahj[]): string {
  if (record.manualText?.trim()) return textToHtml(record.manualText);

  const { intro, items, tags } = buildLines(record, settings);
  const parts = [...intro.map((l) => `<p>${esc(l)}</p>`), renderItemsHtml(items)];
  for (const sec of requirementSections(record, ahjs)) {
    parts.push(`<p><strong>${esc(sec.title)}:</strong></p>`);
    for (const g of sec.groups) {
      // Same contract as the text renderer: no label, no heading, identical
      // markup to what an uncategorised board has always produced.
      if (g.label) parts.push(`<p><em>${esc(g.label)}</em></p>`);
      parts.push('<ul>', ...g.posts.map((t) => `<li>${esc(t).replace(/\n/g, '<br>')}</li>`), '</ul>');
    }
  }
  if (tags.length) parts.push(`<p>${esc(tags.map((t) => `@${t}`).join(' '))}</p>`);
  return parts.join('');
}
