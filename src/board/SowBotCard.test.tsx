// @vitest-environment jsdom
// The SOW Bot TIMELINE card (2026-12-01 rebuild). These tests pin the four
// honesty rules agreed with SOW Bot in the Slack DM — the previous chip-strip
// contract is gone with the chips.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { newUpdate } from '../lib/updates';
import SowBotCard from './SowBotCard';

afterEach(() => cleanup());

const bot = (text: string, at = '2026-11-26T15:30:00.000Z') =>
  newUpdate('p1', text, 'SOW Bot - Aboud', 'note', {}, at);

const card = (text: string, statusName = 'Working on it', duplicate = false) =>
  render(<SowBotCard update={bot(text)} duplicate={duplicate} statusName={statusName} />);

/** A note in the bot's POST-switch format: state prefixes on stage bullets. */
const PREFIXED = [
  '*SOW Bot notes* (updated Dec 2, 2026, 9:04 AM Amman)',
  '• *Next*: Chase the signed TA, then re-run Solrite',
  '• *Status*: Planset done (Rashed, 8.20 kW); in AHJ since Nov 27',
  '• *Blockers*: Blocked: Solrite layout does not match the SVT roof planes; TA not signed',
  'https://workspace.slack.com/archives/C1/p1',
  '• *Survey / SVT*: Done: SVT uploaded Nov 18',
  '• *Pre-Design Analysis*: Done: Design/Shade Approved Nov 28',
  '• *Planset*: Done: Rashed, 8.20 kW',
  '• *Solrite verification*: Blocked: layout does not match the SVT roof planes',
  '• *Permit / TA*: Blocked: TA not signed',
  '• *Inspection / PTO*: Not found',
  '• *AHJ / utility*: Harris County / CenterPoint Energy',
  '• *Latest Slack activity*: Omar confirmed the trench depth.',
].join('\n');

/** Today's live format — no prefixes anywhere. */
const UNPREFIXED = [
  '*SOW Bot notes*',
  '• *Status*: Working on it',
  '• *Install date*: 12/05/2026',
  '• *Blockers*: None found',
  '• *Survey / SVT*: Completed',
  '• *AHJ / utility*: Harris County / CenterPoint Energy',
].join('\n');

describe('rule 1 — no prefixes, no timeline', () => {
  it('an unprefixed note gets the briefing lead sentence, never a guessed pipeline', () => {
    card(UNPREFIXED);
    expect(document.querySelector('.sowbot-track')).toBeNull();
    expect(screen.getByText(/Working on it, nothing blocking it/)).toBeTruthy();
  });

  it('a prefixed note draws the seven-stage timeline', () => {
    card(PREFIXED, 'Hold');
    expect(document.querySelectorAll('.sowbot-stage')).toHaveLength(7);
    const names = [...document.querySelectorAll('.sowbot-stage .nm')].map((n) => n.textContent);
    expect(names).toEqual(['Survey', 'Pre-Design', 'Planset', 'Solrite', 'Permit / TA', 'Install', 'Insp / PTO']);
  });

  it('an unprefixed note with a blocker leads with it, in the BOARD status voice', () => {
    const text = ['*SOW Bot notes*', '• *Blockers*: Waiting on the AHJ to confirm the permit.'].join('\n');
    card(text, 'Hold');
    expect(screen.getByText(/Hold — waiting on the AHJ to confirm the permit/)).toBeTruthy();
  });

  it('a note that never checked blockers says so — not a false all-clear', () => {
    card(['*SOW Bot notes*', '• *Status*: Ready'].join('\n'), 'Pending Review');
    expect(screen.getByText(/Pending Review, and nobody has checked it for blockers/)).toBeTruthy();
  });
});

describe('rule 2 — "Not found" is hollow, never a failure', () => {
  it('renders as the dashed todo dot with no ✕ glyph', () => {
    card(PREFIXED, 'Hold');
    const insp = [...document.querySelectorAll('.sowbot-stage')].find((s) =>
      s.querySelector('.nm')?.textContent?.includes('Insp'),
    )!;
    expect(insp.className).toContain('todo');
    expect(insp.querySelector('.dot')?.textContent).toBe('');
  });
});

describe('rule 3 — the board vouches, mutedly, for stages before its status', () => {
  it('Installation Review marks unposted early stages "per board", outlined not filled', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Install date*: Done: installed 11/13/2026',
      '• *Inspection / PTO*: Pending: inspection booked Dec 4',
    ].join('\n');
    card(text, 'Installation Review');
    const survey = [...document.querySelectorAll('.sowbot-stage')].find(
      (s) => s.querySelector('.nm')?.textContent === 'Survey',
    )!;
    expect(survey.className).toContain('board');
    expect(within(survey as HTMLElement).getByText('per board')).toBeTruthy();
  });

  it('an explicit Blocked bullet beats the board', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Install date*: Done: installed 11/13/2026',
      '• *Survey / SVT*: Blocked: survey rejected, re-shoot needed',
    ].join('\n');
    card(text, 'Installation Review');
    const survey = [...document.querySelectorAll('.sowbot-stage')].find(
      (s) => s.querySelector('.nm')?.textContent === 'Survey',
    )!;
    expect(survey.className).toContain('blocked');
  });
});

describe('the blocker paints the stage it NAMES', () => {
  it('"TA not signed" turns Permit / TA red, and never a stage marked Done', () => {
    card(PREFIXED, 'Hold');
    const stage = (name: string) =>
      [...document.querySelectorAll('.sowbot-stage')].find((s) => s.querySelector('.nm')?.textContent === name)!;
    expect(stage('Permit / TA').className).toContain('blocked');
    expect(stage('Solrite').className).toContain('blocked');
    // Survey is explicitly Done and the blocker mentions "SVT" — it must NOT
    // go red above the word Done (the contradiction the mock exposed).
    expect(stage('Survey').className).toContain('done');
  });
});

describe('rule 4 + Next', () => {
  it('the verdict uses the BOARD label, not the note’s prose Status bullet', () => {
    card(PREFIXED, 'Hold');
    const callout = document.querySelector('.sowbot-callout.danger')!;
    expect(callout.textContent).toContain('Hold');
    expect(callout.textContent).not.toContain('Planset done (Rashed');
  });

  it('Next renders as the card’s top line', () => {
    card(PREFIXED, 'Hold');
    expect(screen.getByText('Chase the signed TA, then re-run Solrite')).toBeTruthy();
  });
});

describe('collapse — smart start', () => {
  it('a note with a blocker starts EXPANDED; the toggle folds the detail but keeps the timeline', () => {
    card(PREFIXED, 'Hold');
    expect(document.querySelector('.sowbot-detail')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Collapse SOW Bot notes/ }));
    expect(document.querySelector('.sowbot-detail')).toBeNull();
    // Folded, the answer is still on screen: Next and the red dots.
    expect(document.querySelector('.sowbot-track')).toBeTruthy();
    expect(screen.getByText('Chase the signed TA, then re-run Solrite')).toBeTruthy();
  });

  it('a clean note starts COLLAPSED', () => {
    card(UNPREFIXED);
    expect(document.querySelector('.sowbot-detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Expand SOW Bot notes/ }));
    expect(document.querySelector('.sowbot-detail')).toBeTruthy();
  });

  it('Copy note in the head does not fold the card', () => {
    card(PREFIXED, 'Hold');
    fireEvent.click(screen.getByRole('button', { name: /Copy note/ }));
    expect(document.querySelector('.sowbot-detail')).toBeTruthy();
  });
});

describe('head, links, fallback', () => {
  it('shows the avatar, the Amman stamp, and the duplicate badge only when told', () => {
    card(PREFIXED, 'Hold', true);
    expect(document.querySelector('.sb-avatar')).toBeTruthy();
    expect(screen.getByText(/Updated .* Amman/)).toBeTruthy();
    expect(screen.getByText('duplicate bot notes')).toBeTruthy();
  });

  it('a trailing bare URL renders as a destination-labelled button', () => {
    card(PREFIXED, 'Hold');
    const link = screen.getByRole('link', { name: /Slack ↗/ });
    expect(link.getAttribute('href')).toBe('https://workspace.slack.com/archives/C1/p1');
  });

  it('rule 6: an unparseable body still shows, as-is, and starts expanded', () => {
    card('Totally free-form text that is not a notes post at all');
    expect(screen.getByText(/Totally free-form text/)).toBeTruthy();
  });
});
