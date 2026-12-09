// Draws a note the way Slack would. Mirrors renderMarksHtml exactly — the
// point is that selecting this on the page and pasting into Slack produces the
// same result as the Copy button, because both are real <ul>/<strong> nodes.

import { Fragment } from 'react';
import { isBotLabel } from '../lib/bots';
import { mentionPattern } from '../lib/mentions';
import { SHORTEN_URL_OVER, parseRich, urlLinkLabel, type Line, type Span } from '../lib/richText';

/**
 * A span that is nothing but a long autolinked URL — `text === link` is
 * exactly what tokenizeLinks produces for a RAW url, while a Slack
 * `<url|label>` already carries a human label and must be left alone.
 */
const isBareLongUrl = (s: Span) => !!s.link && s.text === s.link && s.text.length > SHORTEN_URL_OVER;

/** "@label" for a STORED mention is highlighted; <bdi> keeps mixed RTL/LTR names intact. */
function withHighlights(text: string, mentions: string[]) {
  if (!mentions.length) return text;
  const pattern = mentionPattern(mentions);
  const names = text.match(pattern);
  if (!names) return text;
  return text.split(pattern).flatMap((plain, i) => [
    plain,
    names[i] ? (
      // A bot is drawn differently from a person (see .mention-bot).
      <bdi key={i} className={isBotLabel(names[i].slice(1)) ? 'mention mention-bot' : 'mention'}>
        {names[i]}
      </bdi>
    ) : null,
  ]);
}

const spanNodes = (spans: Span[], linkLabels: boolean, mentions: string[] = []) =>
  spans.map((s, i) => {
    const shorten = linkLabels && isBareLongUrl(s);
    let node = <>{shorten ? urlLinkLabel(s.link as string) : s.link ? s.text : withHighlights(s.text, mentions)}</>;
    // Innermost mark first, matching the tag nesting in renderMarksHtml.
    for (const m of s.marks) {
      node = m === 'bold' ? <strong>{node}</strong> : m === 'italic' ? <em>{node}</em> : <s>{node}</s>;
    }
    // A link wraps outermost — href is http(s)-only (see tokenizeLinks).
    if (s.link) {
      node = (
        <a
          href={s.link}
          target="_blank"
          rel="noopener noreferrer"
          // The full URL stays reachable on hover even when the text is
          // replaced, so nothing is actually hidden from the reader.
          title={shorten ? s.link : undefined}
          className={shorten ? 'rich-link-short' : undefined}
        >
          {node}
        </a>
      );
    }
    return <Fragment key={i}>{node}</Fragment>;
  });

/** Consecutive same-kind lines become one list, so Slack sees a real list. */
function group(lines: Line[]) {
  const out: { type: 'ul' | 'ol' | 'p' | 'br'; lines: Line[]; start?: number }[] = [];
  let i = 0;
  while (i < lines.length) {
    const k = lines[i].kind;
    if (k === 'bullet' || k === 'check' || k === 'check-done') {
      const g: Line[] = [];
      while (i < lines.length && ['bullet', 'check', 'check-done'].includes(lines[i].kind)) g.push(lines[i++]);
      out.push({ type: 'ul', lines: g });
    } else if (k === 'number') {
      const start = parseInt(lines[i].marker ?? '1', 10) || 1;
      const g: Line[] = [];
      while (i < lines.length && lines[i].kind === 'number') g.push(lines[i++]);
      out.push({ type: 'ol', lines: g, start });
    } else {
      out.push({ type: lines[i].spans.length ? 'p' : 'br', lines: [lines[i]] });
      i++;
    }
  }
  return out;
}

export default function RichText({
  text,
  className,
  linkLabels = false,
  mentions,
}: {
  text: string;
  className?: string;
  /** Labels of the stored mentions to highlight. */
  mentions?: string[];
  /**
   * Replace a LONG bare URL's visible text with its destination
   * ("Slack thread", "Salesforce") — opt-in, and off by default on purpose:
   * the default stays byte-faithful to Slack, so selecting a note on the page
   * and pasting it reproduces the Copy button exactly. Only the Updates
   * drawer turns this on, where a 100-character permalink printed inline is
   * the actual problem being solved.
   */
  linkLabels?: boolean;
}) {
  const groups = group(parseRich(text));
  return (
    <div className={className ? `rich ${className}` : 'rich'}>
      {groups.map((g, gi) => {
        if (g.type === 'br') return <br key={gi} />;
        if (g.type === 'p') return <div key={gi}>{spanNodes(g.lines[0].spans, linkLabels, mentions)}</div>;
        if (g.type === 'ol')
          return (
            <ol key={gi} start={g.start}>
              {g.lines.map((l, li) => (
                <li key={li}>{spanNodes(l.spans, linkLabels, mentions)}</li>
              ))}
            </ol>
          );
        return (
          <ul key={gi}>
            {g.lines.map((l, li) => (
              <li key={li} className={l.kind === 'bullet' ? undefined : 'rich-check'}>
                {l.kind === 'bullet' ? null : <span className="rich-box">{l.kind === 'check-done' ? '☑' : '☐'}</span>}
                {l.kind === 'check-done' ? <s>{spanNodes(l.spans, linkLabels, mentions)}</s> : spanNodes(l.spans, linkLabels, mentions)}
              </li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}
