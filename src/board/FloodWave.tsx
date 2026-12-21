// 🌊 beside a board project name when its recorded flood zone is AE
// (lib/floodZoneAE). Display only: rendered next to the name, never part of
// it — the stored name, search, sort, copy and exports are untouched.

import type { ProjectAhj } from "./types";
import { projectIsFloodZoneAE } from "../lib/floodZoneAE";

export const FLOOD_WAVE_LABEL = "Flood zone AE";

export default function FloodWave({
  project,
}: {
  project: { ahj?: ProjectAhj | null };
}) {
  if (!projectIsFloodZoneAE(project)) return null;
  return (
    <span
      className="flood-wave"
      role="img"
      aria-label={FLOOD_WAVE_LABEL}
      title={FLOOD_WAVE_LABEL}
    >
      🌊
    </span>
  );
}
