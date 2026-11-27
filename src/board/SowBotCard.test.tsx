// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newUpdate } from '../lib/updates';
import SowBotCard from './SowBotCard';

afterEach(() => cleanup());

// Structurally identical to SOW Bot's REAL posts (see sowBotNotes.ts's
// header comment) — colon outside the bold, bare https:// link lines with
// no <url|label> wrapping.
const FULL_NOTE = [
  '*SOW Bot notes* (updated Nov 26, 2026, 6:30 PM Amman)',
  '• *Status*: Working on it',
  '• *Install date*: 12/05/2026',
  '• *Blockers*: Waiting on AHJ to confirm the permit',
  '• *Survey / SVT*: Completed',
  '• *Pre-Design Analysis*: Done',
  '• *Solrite verification*: Passed',
  '• *AHJ / utility*: Harris County / CenterPoint',
  '• *Latest Slack activity*: Omar Rajab confirmed the trench depth.',
  'https://workspace.slack.com/archives/C1/p1',
].join('\n');

// The real stamped `by` — bot.mts always sets it from the token's
// displayName, never the raw username (the bug that kept this card from
// ever rendering against SOW Bot's first real posts).
const bot = (text: string, at = '2026-11-26T15:30:00.000Z') => newUpdate('p1', text, 'SOW Bot - Aboud', 'note', {}, at);

describe('SowBotCard — header', () => {
  it('shows the bot label, avatar, and the Amman-local timestamp', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    expect(screen.getByText('SOW Bot')).toBeTruthy();
    expect(screen.getByText('SB')).toBeTruthy();
    expect(screen.getByText(/Updated Nov 26, 2026, 6:30 PM Amman/)).toBeTruthy();
  });

  it('shows the duplicate warning badge only when told to', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={true} />);
    expect(screen.getByText('duplicate bot notes')).toBeTruthy();
  });

  it('omits the duplicate badge for a single note', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    expect(screen.queryByText('duplicate bot notes')).toBeNull();
  });
});

describe('SowBotCard — status strip', () => {
  it('renders one chip per field, colored by state', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    expect(document.querySelector('.sowbot-chip-pending')?.textContent).toContain('Status');
    expect(document.querySelector('.sowbot-chip-blocked')?.textContent).toContain('Blockers');
    // 12 known fields, minus the 3 conditional ones (SF check, Install date
    // on Hold, Slack vs board) that FULL_NOTE never writes a bullet for —
    // those get no chip at all when absent (2026-11-27 fix).
    expect(document.querySelectorAll('.sowbot-chip').length).toBe(9);
  });

  it('a missing field renders as the grey unknown chip', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Done'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const svtChip = Array.from(document.querySelectorAll('.sowbot-chip')).find((el) =>
      el.textContent?.includes('Survey / SVT'),
    );
    expect(svtChip?.className).toContain('sowbot-chip-unknown');
  });

  it('SOW Bot\'s "Not found" phrasing renders as the grey unknown chip, not green', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Done', '• *Install date*: Not found'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const installChip = Array.from(document.querySelectorAll('.sowbot-chip')).find((el) =>
      el.textContent?.includes('Install date'),
    );
    expect(installChip?.className).toContain('sowbot-chip-unknown');
  });
});

describe('SowBotCard — Blockers callout (rule 3)', () => {
  it('a real blocker renders the red callout with its text', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    const callout = document.querySelector('.sowbot-callout.danger');
    expect(callout?.textContent).toContain('Waiting on AHJ to confirm the permit');
  });

  it('"None" renders the green All clear callout instead', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Done', '• *Blockers*: None'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-callout.ok')?.textContent).toContain('All clear');
    expect(document.querySelector('.sowbot-callout.danger')).toBeNull();
  });

  it('SOW Bot\'s real "None … but here is context" phrasing also renders All clear', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Status*: Done',
      '• *Blockers*: None open in Slack. Fixes asked by Jad were marked "Updated".',
    ].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-callout.ok')).toBeTruthy();
    expect(document.querySelector('.sowbot-callout.danger')).toBeNull();
  });

  it('no callout at all when the note never wrote a Blockers bullet (2026-11-27 fix — no bullet ≠ confirmed clear)', () => {
    const text = ['*SOW Bot notes*', '• *Status*: On Hold'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-callout.ok')).toBeNull();
    expect(document.querySelector('.sowbot-callout.danger')).toBeNull();
  });

  it('the Blockers CHIP reads grey/unknown too when absent, not a false green "ok" (2026-11-27, round 2)', () => {
    const text = ['*SOW Bot notes*', '• *Status*: On Hold'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const chip = Array.from(document.querySelectorAll('.sowbot-chip')).find((el) => el.textContent?.includes('Blockers'));
    expect(chip?.className).toContain('sowbot-chip-unknown');
  });
});

describe('SowBotCard — conditional fields hidden entirely when absent (2026-11-27 fix)', () => {
  it('SF check, Install date on Hold and Slack vs board get no chip, no row, and no "Not yet available" mention on a regular note', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Working on it', '• *Install date*: Not found'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const chipText = Array.from(document.querySelectorAll('.sowbot-chip')).map((el) => el.textContent);
    expect(chipText.some((t) => t?.includes('SF check'))).toBe(false);
    expect(chipText.some((t) => t?.includes('Install date on Hold'))).toBe(false);
    expect(chipText.some((t) => t?.includes('Slack vs board'))).toBe(false);
    const summary = document.querySelector('.sowbot-empty-summary')?.textContent ?? '';
    expect(summary).not.toContain('SF check');
    expect(summary).not.toContain('Install date on Hold');
    expect(summary).not.toContain('Slack vs board');
  });

  it('a Hold note that DOES write SF check / Install date on Hold still shows their chips', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Status*: On Hold',
      '• *SF check*: Ambiguous — 2 SF records, needs review (checked Fri, Nov 27, 2026)',
      '• *Install date on Hold*: Nov 30, 2026 — review',
    ].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const chipText = Array.from(document.querySelectorAll('.sowbot-chip')).map((el) => el.textContent);
    expect(chipText.some((t) => t?.includes('SF check'))).toBe(true);
    expect(chipText.some((t) => t?.includes('Install date on Hold'))).toBe(true);
  });
});

describe('SowBotCard — Latest Slack activity (2026-11-27: always visible, not collapsed)', () => {
  it('shows its value and links directly, with no "Show more" toggle at all', () => {
    // SOW Bot (screenshot review): "it's the first thing a coordinator
    // checks" — reversing the original "collapse behind Show more" rule.
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
    const dt = Array.from(document.querySelectorAll('.sowbot-field dt')).find((el) => el.textContent === 'Latest Slack activity');
    expect(dt).toBeTruthy();
    const link = screen.getAllByRole('link').find((l) => (l as HTMLAnchorElement).href.includes('workspace.slack.com/archives/C1'));
    expect((link as HTMLAnchorElement)?.href).toBe('https://workspace.slack.com/archives/C1/p1');
  });
});

describe('SowBotCard — Slack vs board (idea #2/#3 bundle, 2026-11-27)', () => {
  it('no callout at all when there is no conflict — unlike Blockers, there is no green "clear" box', () => {
    // FULL_NOTE never mentions "Slack vs board" at all, so the field reads
    // absent → 'ok' — the chip still shows (every known field always gets
    // one), only the callout is conditional.
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    const callouts = Array.from(document.querySelectorAll('.sowbot-callout')).map((el) => el.textContent);
    expect(callouts.some((t) => t?.includes('Slack vs board'))).toBe(false);
  });

  it('a real conflict renders the red callout with its text', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Status*: Working on it',
      '• *Slack vs board*: Slack says install scheduled, board still shows Hold.',
    ].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const callout = Array.from(document.querySelectorAll('.sowbot-callout.danger')).find((el) =>
      el.textContent?.includes('Slack vs board'),
    );
    expect(callout?.textContent).toContain('install scheduled');
  });
});

describe('SowBotCard — SF check / Install date on Hold (idea #3)', () => {
  it('SF check renders in the chip strip and field list like any other field', () => {
    const text = ['*SOW Bot notes*', '• *SF check*: Drifted — SF: Install Initiated (checked Fri, Nov 27, 2026)'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-chip-blocked')?.textContent).toContain('SF check');
    expect(screen.getByText(/Drifted — SF: Install Initiated/)).toBeTruthy();
  });

  it('Install date on Hold only shows up when SOW Bot actually flagged it', () => {
    const text = ['*SOW Bot notes*', '• *Install date on Hold*: Nov 30, 2026 — review'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-chip-blocked')?.textContent).toContain('Install date on Hold');
  });
});

describe('SowBotCard — copy note (2026-11-27)', () => {
  it('copies the full raw note text and flips the button label', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy note' }));
    expect(writeText).toHaveBeenCalledWith(FULL_NOTE);
    await screen.findByRole('button', { name: 'Copied ✓' });
    vi.unstubAllGlobals();
  });
});

describe('SowBotCard — link buttons by destination (2026-11-27)', () => {
  it('labels a Slack link "Slack ↗" and a Salesforce link "Salesforce ↗"', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Status*: Working on it',
      'https://workspace.slack.com/archives/C1/p1',
      '• *SF check*: Drifted — SF: Install Initiated (checked Fri, Nov 27, 2026)',
      'https://dynamicsslr.lightning.force.com/lightning/r/a1/view',
    ].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const links = screen.getAllByRole('link') as HTMLAnchorElement[];
    expect(links.find((l) => l.href.includes('workspace.slack.com'))?.textContent).toContain('Slack ↗');
    expect(links.find((l) => l.href.includes('lightning.force.com'))?.textContent).toContain('Salesforce ↗');
  });

  it('falls back to a generic "Open ↗" label for an unrecognized host', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Working on it', 'https://example.com/whatever'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(screen.getByRole('link').textContent).toContain('Open ↗');
  });
});

describe('SowBotCard — collapse empty fields (2026-11-27 dry run)', () => {
  it('collapses "Not found"/"Not posted yet" fields into one muted summary line', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Status*: Working on it',
      '• *Install date*: Not found',
      '• *Pre-Design Analysis*: Not posted yet',
    ].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const summary = document.querySelector('.sowbot-empty-summary');
    expect(summary?.textContent).toContain('Install date');
    expect(summary?.textContent).toContain('Pre-Design Analysis');
    // The collapsed fields do not also get a full dl row. "Install date on
    // Hold" gets no row at all — it's a conditional field and FULL_NOTE
    // never writes its bullet (2026-11-27 fix).
    const dts = Array.from(document.querySelectorAll('.sowbot-field dt')).map((el) => el.textContent);
    expect(dts).toEqual(['Status']);
  });

  it('a generic field reading "None found" (not Blockers) keeps its full row, not collapsed', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Working on it', '• *AHJ / utility*: None found'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const dts = Array.from(document.querySelectorAll('.sowbot-field dt')).map((el) => el.textContent);
    expect(dts).toContain('AHJ / utility');
    // Other genuinely-absent fields may still summarize — AHJ specifically must not be among them.
    expect(document.querySelector('.sowbot-empty-summary')?.textContent).not.toContain('AHJ');
  });

  it('no summary line at all when every field has a real value', () => {
    const ALL_FILLED = [
      '*SOW Bot notes*',
      '• *Status*: Working on it',
      '• *Install date*: 12/05/2026',
      '• *Blockers*: None',
      '• *Slack vs board*: Slack says install scheduled, board still shows Hold.',
      '• *Production / shade*: x1 tree removal (-3% production)',
      '• *Survey / SVT*: Completed',
      '• *Pre-Design Analysis*: Done',
      '• *Solrite verification*: Passed',
      '• *AHJ / utility*: Harris County / CenterPoint',
      '• *SF check*: Matches Hold (checked Fri, Nov 27, 2026)',
      '• *Install date on Hold*: Nov 30, 2026 — review',
      '• *Latest Slack activity*: Omar Rajab confirmed the trench depth.',
    ].join('\n');
    render(<SowBotCard update={bot(ALL_FILLED)} duplicate={false} />);
    expect(document.querySelector('.sowbot-empty-summary')).toBeNull();
  });

  it('suppresses "Install date" from the summary when Install date on Hold already shows it (2026-11-27, round 2)', () => {
    const text = [
      '*SOW Bot notes*',
      '• *Status*: On Hold',
      '• *Install date on Hold*: Nov 30, 2026 — review',
    ].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-empty-summary')?.textContent).not.toContain('Install date');
  });

  it('still lists "Install date" as missing on a note with no Install date on Hold bullet at all', () => {
    const text = ['*SOW Bot notes*', '• *Status*: Working on it'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    expect(document.querySelector('.sowbot-empty-summary')?.textContent).toContain('Install date');
  });
});

describe('SowBotCard — Production / shade (2026-11-27 dry run)', () => {
  it('renders as an ordinary chip + field row, not a callout', () => {
    const text = ['*SOW Bot notes*', '• *Production / shade*: x1 tree removal (-3% production)'].join('\n');
    render(<SowBotCard update={bot(text)} duplicate={false} />);
    const chip = Array.from(document.querySelectorAll('.sowbot-chip')).find((el) => el.textContent?.includes('Production / shade'));
    expect(chip?.className).toContain('sowbot-chip-ok');
    expect(screen.getByText(/tree removal/)).toBeTruthy();
    // Blockers' own callout always renders (danger or "All clear") regardless
    // of this field — the thing being checked is that Production/shade does
    // NOT also get a callout of its own.
    const callouts = Array.from(document.querySelectorAll('.sowbot-callout')).map((el) => el.textContent);
    expect(callouts.some((t) => t?.includes('Production'))).toBe(false);
  });
});

describe('SowBotCard — fallback (rule 6)', () => {
  it('renders the raw text when the body does not parse', () => {
    render(<SowBotCard update={bot('Just a freeform note, not the expected shape.')} duplicate={false} />);
    expect(screen.getByText(/Just a freeform note/)).toBeTruthy();
    expect(document.querySelector('.sowbot-strip')).toBeNull();
    expect(document.querySelector('.sowbot-callout')).toBeNull();
  });
});

describe('SowBotCard — Install feedback (Aboud / SOW Bot, 2026-11-27)', () => {
  it('hidden entirely when nobody has picked an outcome yet', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} installFeedback={{}} />);
    expect(screen.queryByText('Install feedback')).toBeNull();
  });

  it('hidden when no installFeedback is passed at all', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} />);
    expect(screen.queryByText('Install feedback')).toBeNull();
  });

  it('green for "as-designed", with no chips (nothing changed)', () => {
    render(<SowBotCard update={bot(FULL_NOTE)} duplicate={false} installFeedback={{ outcome: 'as-designed' }} />);
    const callout = Array.from(document.querySelectorAll('.sowbot-callout')).find((el) => el.textContent?.includes('Install feedback'));
    expect(callout?.className).toContain('ok');
    expect(screen.getByText('Went as designed')).toBeTruthy();
    expect(document.querySelector('.sowbot-tag-chip')).toBeNull();
  });

  it('amber for "minor-changes", with the changed-item chips shown', () => {
    render(
      <SowBotCard
        update={bot(FULL_NOTE)}
        duplicate={false}
        installFeedback={{ outcome: 'minor-changes', whatChanged: ['Panel layout', 'Conduit run'] }}
      />,
    );
    const callout = Array.from(document.querySelectorAll('.sowbot-callout')).find((el) => el.textContent?.includes('Install feedback'));
    expect(callout?.className).toContain('warn');
    expect(screen.getByText('Panel layout')).toBeTruthy();
    expect(screen.getByText('Conduit run')).toBeTruthy();
  });

  it('red for "rework", with notes, a destination-labeled link, and the byline', () => {
    render(
      <SowBotCard
        update={bot(FULL_NOTE)}
        duplicate={false}
        installFeedback={{
          outcome: 'rework',
          notes: 'Crew moved 2 panels to the west face because of a vent',
          link: 'https://workspace.slack.com/archives/C9/p9',
          editedBy: 'Omar Rajab',
          editedAt: '2026-11-27T18:00:00.000Z',
        }}
      />,
    );
    const callout = Array.from(document.querySelectorAll('.sowbot-callout')).find((el) => el.textContent?.includes('Install feedback'));
    expect(callout?.className).toContain('danger');
    expect(screen.getByText(/Crew moved 2 panels/)).toBeTruthy();
    const link = screen.getAllByRole('link').find((l) => (l as HTMLAnchorElement).href.includes('C9/p9'));
    expect(link?.textContent).toContain('Slack');
    expect(screen.getByText(/by Omar Rajab, Nov 27/)).toBeTruthy();
  });

  it('still shows even when the bot note itself does not parse (rule 6 fallback)', () => {
    render(
      <SowBotCard
        update={bot('Just a freeform note, not the expected shape.')}
        duplicate={false}
        installFeedback={{ outcome: 'rework' }}
      />,
    );
    expect(screen.getByText('Install feedback')).toBeTruthy();
    expect(screen.getByText(/Just a freeform note/)).toBeTruthy();
  });
});
