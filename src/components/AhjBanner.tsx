// AHJ banner (2026-12-09) — display-only AHJ summary at the top of the
// Compose form. Source order: the matched project's structured `ahj` (bot API)
// when present, else the AHJ bullet of its SOW Bot note. Never writes anything
// and never auto-fills Jurisdiction; the hint only points out a mismatch for
// the designer to decide on.

import type { ProjectAhj } from '../board/types';
import { resolveAhj } from '../lib/ahjBanner';

interface Props {
  /** The matched project's structured AHJ, if any — preferred over the note. */
  projectAhj?: ProjectAhj | null;
  /** Text of the selected SOW Bot note (selectSowBotNote), if any. */
  noteText: string | null | undefined;
  /** Current Jurisdiction field value — only compared, never written. */
  jurisdiction: string | undefined;
}

export default function AhjBanner({ projectAhj, noteText, jurisdiction }: Props) {
  const ahj = resolveAhj(projectAhj, noteText);
  if (!ahj) return null;
  const j = (jurisdiction ?? '').trim();
  const showHint = !j || j.toLowerCase() !== ahj.name.toLowerCase();
  return (
    // `ahj-banner` gives the card (cream, yellow border — the approved demo
    // look, from the requirement-banner rule in theme.css); `ahj-line` adds the
    // one-line flex layout without leaking it onto the requirement banners.
    <div className="ahj-banner ahj-line" data-testid="ahj-banner">
      <span className="ahj-pill ahj-pill-kind">{ahj.kind}</span>
      <strong className="ahj-name">{ahj.name}</strong>
      {ahj.floodZone && <span className={`ahj-pill ahj-flood-${ahj.floodClass}`}>Flood zone: {ahj.floodZone}</span>}
      {ahj.source && <span className="ahj-source">Source: {ahj.source}</span>}
      {showHint && <span className="ahj-hint">AHJ is {ahj.name}</span>}
    </div>
  );
}
