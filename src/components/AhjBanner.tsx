// AHJ banner (2026-12-09) — display-only summary of the AHJ line in the
// matched project's SOW Bot note, at the top of the Compose form. Never
// writes anything and never auto-fills Jurisdiction; the hint only points out
// a mismatch for the designer to decide on.

import { parseAhjBullet } from '../lib/ahjBanner';

interface Props {
  /** Text of the selected SOW Bot note (selectSowBotNote), if any. */
  noteText: string | null | undefined;
  /** Current Jurisdiction field value — only compared, never written. */
  jurisdiction: string | undefined;
}

export default function AhjBanner({ noteText, jurisdiction }: Props) {
  const ahj = noteText ? parseAhjBullet(noteText) : null;
  if (!ahj) return null;
  const j = (jurisdiction ?? '').trim();
  const showHint = !j || j.toLowerCase() !== ahj.name.toLowerCase();
  return (
    <div className="ahj-banner" data-testid="ahj-banner">
      <span className="ahj-pill ahj-pill-kind">{ahj.kind}</span>
      <strong className="ahj-name">{ahj.name}</strong>
      <span className={`ahj-pill ahj-flood-${ahj.floodClass}`}>Flood zone: {ahj.floodZone}</span>
      <span className="ahj-source">Source: {ahj.source}</span>
      {showHint && <span className="ahj-hint">AHJ is {ahj.name}</span>}
    </div>
  );
}
