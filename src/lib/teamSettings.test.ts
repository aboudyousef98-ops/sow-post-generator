// The pure half of team-settings sync (Phase 1.1, 2026-12-18): what counts as
// a change, what is sent, how it lands, when a device seeds the first copy and
// when it keeps its own earlier settings as a backup.

import { describe, expect, it } from 'vitest';
import type { Settings } from '../types';
import { defaultSettings } from './storage';
import {
  applyPatch,
  diffSettings,
  fullPatch,
  isCustomised,
  isPatchEmpty,
  mergePatch,
  normaliseTeam,
  shouldKeepBackup,
  shouldSeed,
  subtractPatch,
  toTeam,
  withLocal,
} from './teamSettings';

const d = () => normaliseTeam(defaultSettings());
const local = (over: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...over });

describe('normaliseTeam / toTeam / withLocal', () => {
  it('fills missing parts from the defaults, keeps built-in chips, drops lastAuthor', () => {
    const t = normaliseTeam({ utilities: ['X'], regionLead: { HOU: 'A' } as Settings['regionLead'], lastAuthor: 'Me', chips: { design: ['stale'] } } as Partial<Settings>);
    expect(t.utilities).toEqual(['X']);
    expect(t.designers).toEqual(defaultSettings().designers);
    expect(t.regionLead).toEqual({ HOU: 'A', DFW: 'Wesley Bomfim', OTHER: null });
    expect(t.chips).toEqual(defaultSettings().chips);
    expect('lastAuthor' in t).toBe(false);
  });

  it('strips the own-name auto-append unless the team roster has that name', () => {
    const s = local({ authors: [...defaultSettings().authors, 'Anas'], lastAuthor: 'Anas' });
    expect(toTeam(s, 'Anas').authors).toEqual(defaultSettings().authors);
    expect(toTeam(s, 'Anas', [...defaultSettings().authors, 'Anas']).authors).toContain('Anas');
    // A default author (Aboud) is a real roster entry, never stripped.
    expect(toTeam(local(), 'Aboud Yousef').authors).toContain('Aboud Yousef');
  });

  it('withLocal puts the own name and lastAuthor back on top of a team copy', () => {
    const s = withLocal(d(), { me: 'Anas', lastAuthor: 'Anas' });
    expect(s.authors[s.authors.length - 1]).toBe('Anas');
    expect(s.lastAuthor).toBe('Anas');
    expect(withLocal(d(), { me: 'Omar Rajab' }).authors).toEqual(defaultSettings().authors);
  });
});

describe('diffSettings → patch', () => {
  it('nothing changed → empty patch', () => {
    expect(isPatchEmpty(diffSettings(d(), d()))).toBe(true);
  });

  it('one region lead → only that region; one phrase → only that phrase; one roster → only that roster', () => {
    const next = { ...d(), regionLead: { ...d().regionLead, DFW: null }, defaults: { ...d().defaults, homeowner: 'Nope.' }, utilities: ['TNMP'] };
    expect(diffSettings(d(), next)).toEqual({ regionLead: { DFW: null }, defaults: { homeowner: 'Nope.' }, utilities: ['TNMP'] });
  });

  it('a lastAuthor-only change sends nothing', () => {
    const before = toTeam(local({ lastAuthor: 'A' }));
    const after = toTeam(local({ lastAuthor: 'B' }));
    expect(isPatchEmpty(diffSettings(before, after))).toBe(true);
  });

  it('the own-name auto-append alone sends nothing', () => {
    const before = toTeam(local(), 'Anas');
    const after = toTeam(local({ authors: [...defaultSettings().authors, 'Anas'] }), 'Anas');
    expect(isPatchEmpty(diffSettings(before, after))).toBe(true);
  });
});

describe('applyPatch / mergePatch / subtractPatch', () => {
  it('applies onto the NEWER copy: a stale device changing HOU keeps the other device’s DFW', () => {
    const server = { ...d(), regionLead: { HOU: 'Diego Banegas', DFW: 'Omar Rajab', OTHER: null } };
    const out = applyPatch(server, { regionLead: { HOU: 'Khaled Mattar' } });
    expect(out.regionLead).toEqual({ HOU: 'Khaled Mattar', DFW: 'Omar Rajab', OTHER: null });
  });

  it('merges pending patches, newer wins per part', () => {
    const m = mergePatch({ regionLead: { HOU: 'A' }, utilities: ['x'] }, { regionLead: { DFW: 'B' }, utilities: ['y'] });
    expect(m).toEqual({ regionLead: { HOU: 'A', DFW: 'B' }, utilities: ['y'] });
  });

  it('once a push lands, only parts edited AGAIN while it was on its way stay pending', () => {
    const sent = { regionLead: { HOU: 'A' }, defaults: { design: 'x' } };
    expect(subtractPatch(sent, sent)).toBeNull();
    const pending = { regionLead: { HOU: 'A2' }, defaults: { design: 'x' }, utilities: ['new'] };
    expect(subtractPatch(pending, sent)).toEqual({ regionLead: { HOU: 'A2' }, utilities: ['new'] });
  });

  it('fullPatch replaces every roster, lead and phrase', () => {
    const backup = { ...d(), utilities: ['Old'], regionLead: { HOU: null, DFW: 'Z', OTHER: null } };
    const out = applyPatch({ ...d(), utilities: ['New'], designers: ['Q'] }, fullPatch(backup));
    expect(out.utilities).toEqual(['Old']);
    expect(out.designers).toEqual(defaultSettings().designers);
    expect(out.regionLead).toEqual({ HOU: null, DFW: 'Z', OTHER: null });
  });
});

describe('first copy (seed) and backup decisions', () => {
  it('pure defaults are not customised — even with lastAuthor and the own name appended', () => {
    expect(isCustomised(local({ lastAuthor: 'Anas', authors: [...defaultSettings().authors, 'Anas'] }), 'Anas')).toBe(false);
    expect(isCustomised(local({ fixedTags: [] }))).toBe(true);
  });

  it('an admin seeds only with real changes; a member never seeds', () => {
    expect(shouldSeed(local(), true, 'Aboud Yousef')).toBe(false);
    expect(shouldSeed(local({ utilities: ['Oncor'] }), true, 'Aboud Yousef')).toBe(true);
    expect(shouldSeed(local({ utilities: ['Oncor'] }), false, 'Omar Rajab')).toBe(false);
  });

  it('keeps a backup only when this device was customised AND differs from the team copy', () => {
    const team = { ...d(), utilities: ['Team'] };
    expect(shouldKeepBackup(local(), team)).toBe(false); // on defaults: nothing to lose
    expect(shouldKeepBackup(local({ utilities: ['Team'] }), team)).toBe(false); // same as the team
    expect(shouldKeepBackup(local({ utilities: ['Mine'] }), team)).toBe(true);
    // The own name being on one side only is not a difference.
    expect(shouldKeepBackup(local({ utilities: ['Team'], authors: [...defaultSettings().authors, 'Anas'] }), team, 'Anas')).toBe(false);
  });
});
