// @vitest-environment jsdom
// The SOW Bot note as a vertical EVENT TIMELINE (Aboud 2026-12-04, timeline
// approval on the _PROPOSAL mockup: "this looks really nice wallah, lets have
// it done").
//
// The fixture below is the mockup's own data — Doris Spencer's real story — so
// these tests are a direct reading of `_PROPOSAL_sowbot_timeline.html`: order,
// the date inside the circle, the per-type ring, the blocker's red, the
// one-line legend, the Slack chip, and the footer line that survives.
//
// The other half of the contract is in SowBotCard.test.tsx and is just as
// load-bearing: a note with NO events must render exactly the card it renders
// today. The last describe here pins that from this side too.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SowBotEvent } from '../lib/sowBotEvents';
import { newUpdate } from '../lib/updates';
import type { ProjectUpdate } from './types';
import SowBotCard from './SowBotCard';

afterEach(() => cleanup());

const SLACK = 'https://dynamicecohome.slack.com/archives/C01';

/** The mockup's five events, in APPEND order (oldest first) — the order SOW
 *  Bot's own appendEvents calls would build up over two weeks. */
const EVENTS: SowBotEvent[] = [
  {
    id: 'e-svt',
    date: '2026-11-18',
    type: 'survey',
    summary: 'SVT completed by Mohammad Alhawari',
    detail:
      'Survey video by Everick Kincaid. Concrete rated failed 1/5 on SS; Everick said Nov 30 it should be fine for batteries.',
    channel: '#sow-svt-collab',
    url: `${SLACK}/p1`,
  },
  {
    id: 'e-pause',
    date: '2026-11-18',
    type: 'blocker',
    summary: 'Design paused — x1 tree removal needed',
    detail: 'Tree removal + x1 added module required to hit promised production.',
    channel: '#sow-svt-collab',
    url: `${SLACK}/p2`,
  },
  {
    id: 'e-predesign',
    date: '2026-11-26',
    type: 'ahj-utility',
    summary: 'Pre-design notes by Maria Jackson',
    detail:
      'Roof 6/10, tight attic blocked by furnace, CenterPoint 200A ACD with 200A fuses, concrete pads due to failed concrete rating.',
    channel: '#sow-svt-collab',
    url: `${SLACK}/p3`,
  },
  {
    id: 'e-revisions',
    date: '2026-11-30',
    type: 'design',
    summary: 'Revisions done; design uploaded to SF',
    detail: 'Maria Jackson: done and uploaded Dec 1, 2:12 AM — includes scheduling alert for the added module.',
    channel: '#design-sow-team',
    url: `${SLACK}/p4`,
  },
  {
    id: 'e-ta',
    date: '2026-12-01',
    type: 'design',
    summary: 'TA sent to the client for fulfillment',
    detail: 'Promised 9,649 kWh vs true 9,434 kWh (−2%); x1 tree removal + x1 additional module required.',
    channel: '#design-sow-team',
    url: `${SLACK}/p5`,
  },
];

const HEADLINE = 'Working on it — x1 tree removal needed for promised production (paused since Nov 18).';

/** The short STUB body SOW Bot is asked to send once it sends events — plus
 *  the three bullets that still feed the card's footer line. */
const STUB = [
  '*SOW Bot notes*',
  '• *AHJ / utility*: CenterPoint',
  '• *Latest Slack activity*: Dec 1, 5:52 PM — TA sent to client for fulfillment',
].join('\n');

const bot = (text: string, extra: Partial<ProjectUpdate> = {}): ProjectUpdate => ({
  ...newUpdate('p1', text, 'SOW Bot - Aboud', 'note', {}, '2026-12-01T20:48:00.000Z'),
  ...extra,
});

const card = (update: ProjectUpdate, statusName = 'Working on it') =>
  render(<SowBotCard update={update} duplicate={false} statusName={statusName} />);

const timeline = () => document.querySelector('.sowbot-tl');
const items = () => [...document.querySelectorAll('.sowbot-evt')];
const summaries = () => items().map((li) => li.querySelector('.sowbot-evt-summary')?.textContent?.trim());

describe('the timeline draws from `update.events`', () => {
  it('renders one event per circle, newest on top, with the date inside the circle', () => {
    card(bot(STUB, { headline: HEADLINE, events: EVENTS }));
    expect(timeline()).toBeTruthy();
    expect(items()).toHaveLength(5);
    expect(summaries()).toEqual([
      'TA sent to the client for fulfillment',
      'Revisions done; design uploaded to SF',
      'Pre-design notes by Maria Jackson',
      'Design paused — x1 tree removal needed',
      'SVT completed by Mohammad Alhawari',
    ]);
    const dots = items().map((li) => li.querySelector('.sowbot-evt-dot')?.textContent);
    expect(dots[0]).toContain('Dec 1');
    expect(dots[0]).toContain('2026');
    expect(dots[4]).toContain('Nov 18');
  });

  it('colours each circle by type, with the blocker getting its own class', () => {
    card(bot(STUB, { headline: HEADLINE, events: EVENTS }));
    expect(items().map((li) => li.className)).toEqual([
      'sowbot-evt t-design',
      'sowbot-evt t-design',
      'sowbot-evt t-ahj-utility',
      'sowbot-evt t-blocker',
      'sowbot-evt t-survey',
    ]);
  });

  it('a type this build has never heard of still renders, as Other', () => {
    card(bot(STUB, { events: [{ ...EVENTS[0], type: 'inspection' as SowBotEvent['type'] }] }));
    expect(items()[0].className).toContain('t-other');
    expect(summaries()).toEqual(['SVT completed by Mohammad Alhawari']);
  });

  it('shows the detail line, the channel name, and the Slack chip', () => {
    card(bot(STUB, { headline: HEADLINE, events: EVENTS }));
    const top = items()[0] as HTMLElement;
    expect(within(top).getByText(/Promised 9,649 kWh/)).toBeTruthy();
    expect(within(top).getByText('#design-sow-team')).toBeTruthy();
    const chip = within(top).getByRole('link', { name: /Slack ↗/ });
    expect(chip.getAttribute('href')).toBe(`${SLACK}/p5`);
    expect(chip.getAttribute('target')).toBe('_blank');
    expect(chip.getAttribute('rel')).toBe('noopener noreferrer');
    expect(chip.className).toContain('link-btn-ro');
  });

  it('an event with no detail / channel / url renders its summary alone', () => {
    card(bot(STUB, { events: [{ id: 'x', date: '2026-12-02', type: 'install', summary: 'Install booked' }] }));
    expect(summaries()).toEqual(['Install booked']);
    expect(document.querySelector('.sowbot-evt-detail')).toBeNull();
    expect(document.querySelector('.sowbot-evt-meta')).toBeNull();
  });

  it('names the type for a screen reader — the ring colour is never the only signal', () => {
    card(bot(STUB, { events: EVENTS }));
    const blocker = items()[3] as HTMLElement;
    expect(blocker.querySelector('.visually-hidden')?.textContent).toContain('Blocker');
  });

  it('renders summary and detail as TEXT — no markup from the bot ever becomes nodes', () => {
    card(
      bot(STUB, {
        events: [
          {
            id: 'x',
            date: '2026-12-02',
            type: 'other',
            summary: '<img src=x onerror=alert(1)>',
            detail: '<script>alert(2)</script>',
          },
        ],
      }),
    );
    // Scoped to the timeline — the card head has a real <img> avatar of its own.
    expect(timeline()!.querySelector('img')).toBeNull();
    expect(timeline()!.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('onerror=alert(1)');
    expect(document.body.textContent).toContain('alert(2)');
  });
});

describe('the legend', () => {
  it('names all six types on one line', () => {
    card(bot(STUB, { events: EVENTS }));
    const legend = document.querySelector('.sowbot-tl-legend')!;
    expect([...legend.querySelectorAll('.sowbot-tl-legend-item')].map((n) => n.textContent)).toEqual([
      'Survey',
      'Design',
      'AHJ / Utility',
      'Install',
      'Blocker',
      'Other',
    ]);
  });
});

describe('the headline — fallback chain', () => {
  it('uses `update.headline` when the bot sent one, in red, with ⚠ because a blocker is open', () => {
    card(bot(STUB, { headline: HEADLINE, events: EVENTS }));
    const h = document.querySelector('.sowbot-tl-headline')!;
    expect(h.textContent).toContain(HEADLINE);
    expect(h.textContent).toContain('⚠');
  });

  it('drops the ⚠ when no event is a blocker — the icon never over-claims', () => {
    card(bot(STUB, { headline: 'Design done, waiting on the AHJ.', events: [EVENTS[0], EVENTS[4]] }));
    const h = document.querySelector('.sowbot-tl-headline')!;
    expect(h.textContent).toContain('Design done, waiting on the AHJ.');
    expect(h.textContent).not.toContain('⚠');
  });

  it('falls back to the note’s parsed Status bullet when no headline was sent', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Done: planset out to the AHJ Nov 27'].join('\n');
    card(bot(text, { events: EVENTS }));
    expect(document.querySelector('.sowbot-tl-headline')!.textContent).toContain('planset out to the AHJ Nov 27');
  });

  it('falls back to the first real text line — never the "*SOW Bot notes*" header itself', () => {
    const text = ['*SOW Bot notes*', 'Timeline below; nothing blocking.'].join('\n');
    card(bot(text, { events: EVENTS }));
    const h = document.querySelector('.sowbot-tl-headline')!;
    expect(h.textContent).toContain('Timeline below; nothing blocking.');
    expect(h.textContent).not.toContain('SOW Bot notes');
  });

  it('renders no headline at all rather than an empty red line', () => {
    card(bot('*SOW Bot notes*', { events: EVENTS }));
    expect(document.querySelector('.sowbot-tl-headline')).toBeNull();
    expect(timeline()).toBeTruthy();
  });
});

describe('what the timeline REPLACES, and what it keeps', () => {
  it('replaces the 16-field grid, the stage track and the verdict callout entirely', () => {
    // The same note that draws a seven-stage track without events…
    const prefixed = [
      '*SOW Bot notes*',
      '• *Survey / SVT*: Done: SVT uploaded Nov 18',
      '• *Planset*: Pending: with Rashed',
      '• *Blockers*: Blocked: x1 tree removal needed',
    ].join('\n');
    card(bot(prefixed));
    expect(document.querySelector('.sowbot-track')).toBeTruthy();
    cleanup();
    // …draws the timeline instead the moment it carries events.
    card(bot(prefixed, { events: EVENTS }));
    expect(document.querySelector('.sowbot-track')).toBeNull();
    expect(document.querySelector('.sowbot-fields')).toBeNull();
    expect(document.querySelector('.sowbot-callout')).toBeNull();
    expect(document.querySelector('.sowbot-lead')).toBeNull();
    expect(timeline()).toBeTruthy();
  });

  it('keeps the head — avatar, Amman stamp, Copy note — and the footer context line', () => {
    card(bot(STUB, { headline: HEADLINE, events: EVENTS }));
    expect(document.querySelector('.sb-avatar')).toBeTruthy();
    expect(screen.getByText(/Updated .* Amman/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Copy note/ })).toBeTruthy();
    const foot = document.querySelector('.sowbot-ctx')!;
    expect(foot.textContent).toContain('CenterPoint');
    expect(foot.textContent).toContain('TA sent to client for fulfillment');
  });

  it('draws the timeline even when the stub body does not parse at all', () => {
    // Once the bot shortens its text to a stub there may be no recognizable
    // bullet left. The events are the note now — they must still render, and
    // the raw-text fallback must not take over.
    card(bot('Timeline note — see the events.', { headline: HEADLINE, events: EVENTS }));
    expect(timeline()).toBeTruthy();
    expect(items()).toHaveLength(5);
    expect(document.querySelector('.sowbot-fallback')).toBeNull();
  });

  it('an empty events array is not a timeline — the old card renders, unchanged', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Working on it', '• *Blockers*: None found'].join('\n');
    card(bot(text, { events: [] }));
    expect(timeline()).toBeNull();
    expect(screen.getByText(/Working on it, nothing blocking it/)).toBeTruthy();
  });
});

describe('narrow column', () => {
  it('renders the whole timeline inside a 390px column without losing an event', () => {
    // jsdom has no layout, so this is a smoke test: the markup is one list
    // with no fixed-width wrapper, and every event still renders when the
    // panel is a phone-width column.
    const { container } = render(
      <div style={{ inlineSize: 390 }}>
        <SowBotCard update={bot(STUB, { headline: HEADLINE, events: EVENTS })} duplicate={false} statusName="Hold" />
      </div>,
    );
    expect(container.querySelectorAll('.sowbot-evt')).toHaveLength(5);
    expect(container.querySelector('.sowbot-tl')).toBeTruthy();
    expect(container.querySelectorAll('.sowbot-tl-legend-item')).toHaveLength(6);
  });
});
