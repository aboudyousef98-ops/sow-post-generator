// The shared SOW Bot event conventions (Aboud 2026-12-04, timeline approval on
// the _PROPOSAL mockup). Pure functions only — the card's rendering is tested
// in src/board/SowBotCard.timeline.test.tsx.

import { describe, expect, it } from 'vitest';
import {
  SOW_BOT_EVENT_TYPES,
  eventDateParts,
  eventTypeClass,
  eventTypeLabel,
  sortSowBotEvents,
  type SowBotEvent,
} from './sowBotEvents';

const ev = (id: string, date: string, type: SowBotEvent['type'] = 'other'): SowBotEvent => ({
  id,
  date,
  type,
  summary: `event ${id}`,
});

describe('sortSowBotEvents — newest on top, later-appended wins a tie', () => {
  it('sorts by date descending', () => {
    const out = sortSowBotEvents([ev('a', '2026-11-18'), ev('b', '2026-12-01'), ev('c', '2026-11-26')]);
    expect(out.map((e) => e.id)).toEqual(['b', 'c', 'a']);
  });

  it('breaks a same-date tie by REVERSE array order — the later append sits on top', () => {
    // The bot appends chronologically, so index order is append order: the
    // second of two Nov 18 events is the newer fact and reads first.
    const out = sortSowBotEvents([ev('survey', '2026-11-18'), ev('blocker', '2026-11-18'), ev('ta', '2026-12-01')]);
    expect(out.map((e) => e.id)).toEqual(['ta', 'blocker', 'survey']);
  });

  it('never mutates the array it was given', () => {
    const input = [ev('a', '2026-11-18'), ev('b', '2026-12-01')];
    sortSowBotEvents(input);
    expect(input.map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('eventDateParts — what goes inside the circle', () => {
  it('splits a YYYY-MM-DD into "Dec 1" over "2026"', () => {
    expect(eventDateParts('2026-12-01')).toEqual({ day: 'Dec 1', year: '2026' });
    expect(eventDateParts('2026-11-18')).toEqual({ day: 'Nov 18', year: '2026' });
  });

  it('reads the string itself, never a Date — no timezone can shift the day', () => {
    // `new Date('2026-01-01')` is midnight UTC, which is Dec 31 west of
    // Greenwich. The circle must say Jan 1 for every reader on earth.
    expect(eventDateParts('2026-01-01')).toEqual({ day: 'Jan 1', year: '2026' });
    expect(eventDateParts('2026-12-31')).toEqual({ day: 'Dec 31', year: '2026' });
  });

  it('degrades to the raw string on anything it cannot read', () => {
    expect(eventDateParts('not-a-date')).toEqual({ day: 'not-a-date', year: '' });
    expect(eventDateParts('2026-13-01')).toEqual({ day: '2026-13-01', year: '' });
  });
});

describe('the six types', () => {
  it('are the mockup’s six, in the mockup’s legend order', () => {
    expect(SOW_BOT_EVENT_TYPES.map((t) => t.key)).toEqual([
      'survey',
      'design',
      'ahj-utility',
      'install',
      'blocker',
      'other',
    ]);
    expect(SOW_BOT_EVENT_TYPES.map((t) => t.label)).toEqual([
      'Survey',
      'Design',
      'AHJ / Utility',
      'Install',
      'Blocker',
      'Other',
    ]);
  });

  it('a type the server never validated (a future bot version) reads as Other', () => {
    expect(eventTypeLabel('ahj-utility')).toBe('AHJ / Utility');
    expect(eventTypeLabel('inspection')).toBe('Other');
    expect(eventTypeClass('inspection')).toBe('t-other');
    expect(eventTypeClass('blocker')).toBe('t-blocker');
  });
});
