// How Admin › Settings learns the state of the team-settings save (Phase 1.1,
// 2026-12-18). A React context rather than props because the phone's
// MobileAdmin is rendered by MobileApp, whose props are shared with other
// screens; App provides it around BOTH layouts, so the web SettingsTab and
// the phone MobileAdmin read the same value and say the same words.

import { createContext } from 'react';
import type { Settings } from '../types';
import type { TeamSettings } from './teamSettings';

/**
 * The settings edit path handed to SettingsTab / MobileAdmin. Pass an updater
 * for anything that runs later than the render it was created in (a toast's
 * Undo) so it changes only its own part of the settings on screen THEN.
 */
export type SetSettings = (update: Settings | ((latest: Settings) => Settings)) => void;

/**
 *  idle        nothing edited on this page yet
 *  saving      an edit is waiting to go up or on its way
 *  saved       the last edit reached the team copy
 *  failed      the last save did not reach the server; retried every 10 s
 *  unavailable this server has no team-settings endpoint (an older deploy):
 *              edits stay on this device, the pill is not turned red for it
 */
export type TeamSettingsStatus = 'idle' | 'saving' | 'saved' | 'failed' | 'unavailable';

export interface TeamSettingsSync {
  status: TeamSettingsStatus;
  /** When the last save landed (status `saved`). */
  savedAt: Date | null;
  /** This device's settings from before team sync, when they differed from the team's. */
  backup: TeamSettings | null;
  /** Push the backup as the team's settings (a full replacement), then drop it. */
  adoptBackup: () => void;
  discardBackup: () => void;
}

export const TeamSettingsSyncContext = createContext<TeamSettingsSync | null>(null);

/** The subtitle under "Settings" — web and phone. */
export const TEAM_SETTINGS_SHARED_TEXT =
  'Rosters, region leads and default phrases are shared with the whole team and sync to every device.';

export const BACKUP_NOTICE_TEXT = 'This device had different settings before team sync was turned on.';

/** The short save state beside the heading. Only says "synced" once the save really landed. */
export function savedLine(sync: TeamSettingsSync | null): string {
  switch (sync?.status) {
    case 'saving':
      return 'Saving…';
    case 'saved':
      return sync.savedAt
        ? `Saved · ${sync.savedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · synced to the team`
        : 'Saved · synced to the team';
    case 'failed':
      return 'Not saved yet — retrying';
    case 'unavailable':
      return 'Saved on this device only — team sync is not available right now';
    default:
      return 'All changes saved';
  }
}
