// Flood zone AE wave (Aboud 2026-12-21: "name any project with flood zone AE
// to have a wave emoji beside its name … on the board"). DISPLAY ONLY — the
// stored project name never changes; the board renders 🌊 next to it.
//
// Reads ONLY the structured AHJ field (project.ahj.floodZone), never notes.
// Real stored values: "AE", "AE (in SFHA)", "AE (SFHA, floodway)",
// "AE (inside SFHA)"; an optional leading "Zone " is accepted. AE must be the
// whole first token: "AEX", "A", "X", "shaded X", "Not mapped …", "pending …"
// and a blank/missing zone are not AE. Kept apart from classifyFloodZone
// (lib/ahjBanner), which the Compose banner owns.

import type { ProjectAhj } from "../board/types";

const AE_RE = /^\s*(?:zone\s+)?AE(?![A-Za-z0-9])/i;

export function isFloodZoneAE(floodZone: string | null | undefined): boolean {
  return typeof floodZone === "string" && AE_RE.test(floodZone);
}

export function projectIsFloodZoneAE(project: {
  ahj?: ProjectAhj | null;
}): boolean {
  return isFloodZoneAE(project.ahj?.floodZone);
}
