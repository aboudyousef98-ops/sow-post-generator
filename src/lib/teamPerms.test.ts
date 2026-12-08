// The SVT/Pre-Design permission matrix (Aboud 2026-12-07). Pure, so the whole
// contract is pinned here rather than in a board component: the two rules that
// matter most — an ABSENT team behaves as 'sow', and an SVT member's access
// ends by itself when the row leaves Pre-Design — are the ones most likely to
// be broken by a later refactor that cannot be noticed by eye.

import { describe, expect, it } from 'vitest';
import type { Session, Team } from '../types';
import {
  canClaim,
  canDeleteProject,
  canEditField,
  canEditNote,
  canEditProject,
  canSeeExtraWork,
  canSetPartner,
  editableFieldsForSvt,
  isSvt,
  teamLabel,
  teamOf,
  TEAM_OPTIONS,
  type BoardSection,
} from './teamPerms';
import { TEAMS } from '../types';

const ME = 'Sara Al Najjar';
const OTHER = 'Omar Rajab';

const session = (over: Partial<Session> = {}): Session => ({
  username: 'snajjar',
  displayName: ME,
  role: 'member',
  ...over,
});

/** Every team but SVT — the ones that behave exactly as they did yesterday. */
const NON_SVT: Team[] = ['sow', 'designer', 'lead'];
const SECTIONS: BoardSection[] = ['active', 'predesign', 'review', 'scope', 'done'];

const row = (svtPartner?: string) => ({ svtPartner });

describe('teamOf', () => {
  it('an ABSENT team is sow — the no-migration default', () => {
    expect(teamOf(undefined)).toBe('sow');
    expect(teamOf(null)).toBe('sow');
    expect(teamOf({})).toBe('sow');
    expect(teamOf(session())).toBe('sow');
  });

  it('reads every real team back', () => {
    for (const t of TEAMS) expect(teamOf({ team: t })).toBe(t);
  });

  it('a value this build has never heard of falls back to sow, not to a crash', () => {
    // A newer client (or a hand-edited blob) could carry anything. Falling
    // back to 'sow' means such an account keeps the board it already had.
    expect(teamOf({ team: 'warehouse' })).toBe('sow');
    expect(teamOf({ team: '' })).toBe('sow');
  });

  it('isSvt is true for svt alone', () => {
    expect(isSvt({ team: 'svt' })).toBe(true);
    for (const t of NON_SVT) expect(isSvt({ team: t })).toBe(false);
    expect(isSvt(undefined)).toBe(false);
  });
});

describe('TEAM_OPTIONS / teamLabel', () => {
  it('offers exactly the four teams, in SOW-first order', () => {
    expect(TEAM_OPTIONS.map((t) => t.key)).toEqual([...TEAMS]);
    expect(TEAM_OPTIONS.map((t) => t.label)).toEqual(['SOW', 'SVT', 'Designer', 'Lead']);
  });

  it('an account with no team reads as SOW, never as blank', () => {
    expect(teamLabel(undefined)).toBe('SOW');
    expect(teamLabel('svt')).toBe('SVT');
  });
});

describe('canEditProject', () => {
  it('sow / designer / lead edit anything, in every section', () => {
    for (const team of NON_SVT) {
      for (const s of SECTIONS) {
        expect(canEditProject(session({ team }), row(OTHER), s)).toBe(true);
        expect(canEditProject(session({ team }), row(''), s)).toBe(true);
      }
    }
  });

  it('an UNDEFINED team edits anything — an account from before teams existed', () => {
    for (const s of SECTIONS) expect(canEditProject(session(), row(OTHER), s)).toBe(true);
  });

  it('svt edits only the pre-design row paired with them', () => {
    const me = session({ team: 'svt' });
    expect(canEditProject(me, row(ME), 'predesign')).toBe(true);
    expect(canEditProject(me, row(OTHER), 'predesign')).toBe(false);
  });

  it("svt LOSES the edit when the project leaves pre-design — nobody has to revoke it", () => {
    const me = session({ team: 'svt' });
    for (const s of SECTIONS.filter((x) => x !== 'predesign')) {
      expect(canEditProject(me, row(ME), s)).toBe(false);
    }
  });

  it("'' svtPartner is UNCLAIMED, and an unclaimed row is nobody's to edit", () => {
    const me = session({ team: 'svt' });
    expect(canEditProject(me, row(''), 'predesign')).toBe(false);
    expect(canEditProject(me, row(undefined), 'predesign')).toBe(false);
  });

  it('an empty display name never matches an unclaimed row', () => {
    // Otherwise a half-built session would hold the edit on every free row.
    const nameless = session({ team: 'svt', displayName: '  ' });
    expect(canEditProject(nameless, row(''), 'predesign')).toBe(false);
    expect(canEditProject(nameless, row('  '), 'predesign')).toBe(false);
  });

  it('the pairing is matched on the trimmed display name, as the person columns are', () => {
    const me = session({ team: 'svt' });
    expect(canEditProject(me, row(` ${ME} `), 'predesign')).toBe(true);
  });
});

describe('canEditField', () => {
  const me = session({ team: 'svt' });

  it('the whitelist is the pre-design analysis and nothing else', () => {
    expect([...editableFieldsForSvt]).toEqual(['preDesignStatusId', 'flagReasons', 'svtPartner']);
  });

  it('svt writes the whitelisted fields on their own pre-design row', () => {
    for (const f of editableFieldsForSvt) expect(canEditField(me, row(ME), 'predesign', f)).toBe(true);
  });

  it('svt is refused every other field, even on their own row', () => {
    for (const f of ['statusId', 'coordinator', 'reviewer', 'name', 'rating', 'designedDate', 'f_abc']) {
      expect(canEditField(me, row(ME), 'predesign', f)).toBe(false);
    }
  });

  it('a whitelisted field is still refused on a row svt may not edit', () => {
    expect(canEditField(me, row(OTHER), 'predesign', 'flagReasons')).toBe(false);
    expect(canEditField(me, row(ME), 'active', 'flagReasons')).toBe(false);
  });

  it('every other team writes every field — this module narrows nobody but svt', () => {
    for (const team of [...NON_SVT, undefined]) {
      for (const f of ['statusId', 'flagReasons', 'name']) {
        expect(canEditField(session({ team }), row(OTHER), 'done', f)).toBe(true);
      }
    }
  });
});

describe('canClaim / canSetPartner', () => {
  const me = session({ team: 'svt' });

  it('sow / designer / lead may pair anyone with anyone, anywhere', () => {
    for (const team of NON_SVT) {
      for (const s of SECTIONS) {
        expect(canClaim(session({ team }), row(OTHER), s)).toBe(true);
        expect(canSetPartner(session({ team }), row(OTHER), s, 'Anyone Else')).toBe(true);
        expect(canSetPartner(session({ team }), row(OTHER), s, '')).toBe(true);
      }
    }
  });

  it('svt may pick up a free pre-design row', () => {
    expect(canClaim(me, row(''), 'predesign')).toBe(true);
    expect(canClaim(me, row(undefined), 'predesign')).toBe(true);
    expect(canSetPartner(me, row(''), 'predesign', ME)).toBe(true);
  });

  it('svt may NOT claim it for somebody else', () => {
    expect(canSetPartner(me, row(''), 'predesign', OTHER)).toBe(false);
  });

  it('svt may clear their OWN claim and nobody else’s', () => {
    expect(canClaim(me, row(ME), 'predesign')).toBe(true);
    expect(canSetPartner(me, row(ME), 'predesign', '')).toBe(true);
    expect(canClaim(me, row(OTHER), 'predesign')).toBe(false);
    expect(canSetPartner(me, row(OTHER), 'predesign', '')).toBe(false);
  });

  it('svt may not take a row that is already somebody else’s', () => {
    expect(canSetPartner(me, row(OTHER), 'predesign', ME)).toBe(false);
  });

  it('svt may not claim outside pre-design at all', () => {
    for (const s of SECTIONS.filter((x) => x !== 'predesign')) {
      expect(canClaim(me, row(''), s)).toBe(false);
      expect(canSetPartner(me, row(''), s, ME)).toBe(false);
    }
  });

  it('a nameless svt session claims nothing', () => {
    const nameless = session({ team: 'svt', displayName: '' });
    expect(canClaim(nameless, row(''), 'predesign')).toBe(false);
    expect(canSetPartner(nameless, row(''), 'predesign', '')).toBe(false);
  });
});

describe('canDeleteProject', () => {
  it('unchanged for everyone else: admins only', () => {
    for (const team of [...NON_SVT, undefined]) {
      expect(canDeleteProject(session({ team, role: 'admin' }))).toBe(true);
      expect(canDeleteProject(session({ team, role: 'member' }))).toBe(false);
    }
  });

  it('svt never deletes a project — not even an svt admin', () => {
    expect(canDeleteProject(session({ team: 'svt', role: 'member' }))).toBe(false);
    expect(canDeleteProject(session({ team: 'svt', role: 'admin' }))).toBe(false);
  });

  it('no session deletes nothing', () => {
    expect(canDeleteProject(null)).toBe(false);
  });
});

describe('canSeeExtraWork', () => {
  it('an ABSENT team sees it — the no-migration default', () => {
    expect(canSeeExtraWork(session())).toBe(true);
    expect(canSeeExtraWork(undefined)).toBe(true);
    expect(canSeeExtraWork(null)).toBe(true);
  });

  it('sow sees it', () => {
    expect(canSeeExtraWork(session({ team: 'sow' }))).toBe(true);
  });

  it('svt / designer / lead do not see it', () => {
    for (const team of ['svt', 'designer', 'lead'] as Team[]) {
      expect(canSeeExtraWork(session({ team }))).toBe(false);
    }
  });

  it('an svt admin still does not see it — team wins over role, same as canDeleteProject', () => {
    expect(canSeeExtraWork(session({ team: 'svt', role: 'admin' }))).toBe(false);
  });

  it('a designer/lead admin still does not see it either', () => {
    expect(canSeeExtraWork(session({ team: 'designer', role: 'admin' }))).toBe(false);
    expect(canSeeExtraWork(session({ team: 'lead', role: 'admin' }))).toBe(false);
  });
});

describe('canEditNote', () => {
  it('own posts only — the rule UpdatesPanel already applies to everyone', () => {
    for (const team of [...TEAMS, undefined]) {
      expect(canEditNote(session({ team }), ME)).toBe(true);
      expect(canEditNote(session({ team }), OTHER)).toBe(false);
    }
  });

  it('an admin is not exempt: editing someone else’s words is nobody’s right', () => {
    expect(canEditNote(session({ role: 'admin' }), OTHER)).toBe(false);
  });

  it('a nameless session owns nothing', () => {
    expect(canEditNote(session({ displayName: '' }), '')).toBe(false);
    expect(canEditNote(null, '')).toBe(false);
  });
});
