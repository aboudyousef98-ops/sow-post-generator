// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import InstallFeedbackCard from './InstallFeedbackCard';

afterEach(() => cleanup());

describe('InstallFeedbackCard (Aboud / SOW Bot, 2026-11-27)', () => {
  it('hidden entirely when nobody has picked an outcome yet', () => {
    render(<InstallFeedbackCard feedback={{}} />);
    expect(screen.queryByText('Install feedback')).toBeNull();
  });

  it('hidden when feedback is null', () => {
    render(<InstallFeedbackCard feedback={null} />);
    expect(screen.queryByText('Install feedback')).toBeNull();
  });

  it('green for "as-designed", with no chips (nothing changed)', () => {
    render(<InstallFeedbackCard feedback={{ outcome: 'as-designed' }} />);
    const card = screen.getByRole('article', { name: 'Install feedback' });
    expect(card.className).toContain('ok');
    expect(screen.getByText('Went as designed')).toBeTruthy();
    expect(document.querySelector('.tag-chip-ro')).toBeNull();
  });

  it('amber for "minor-changes", with the changed-item chips shown', () => {
    render(<InstallFeedbackCard feedback={{ outcome: 'minor-changes', whatChanged: ['Panel layout', 'Conduit run'] }} />);
    const card = screen.getByRole('article', { name: 'Install feedback' });
    expect(card.className).toContain('warn');
    expect(screen.getByText('Panel layout')).toBeTruthy();
    expect(screen.getByText('Conduit run')).toBeTruthy();
  });

  it('red for "rework", with notes, a destination-labeled link, and the byline', () => {
    render(
      <InstallFeedbackCard
        feedback={{
          outcome: 'rework',
          notes: 'Crew moved 2 panels to the west face because of a vent',
          link: 'https://workspace.slack.com/archives/C9/p9',
          editedBy: 'Omar Rajab',
          editedAt: '2026-11-27T18:00:00.000Z',
        }}
      />,
    );
    const card = screen.getByRole('article', { name: 'Install feedback' });
    expect(card.className).toContain('danger');
    expect(screen.getByText(/Crew moved 2 panels/)).toBeTruthy();
    const link = screen.getByRole('link') as HTMLAnchorElement;
    expect(link.href).toBe('https://workspace.slack.com/archives/C9/p9');
    expect(link.textContent).toContain('Slack');
    expect(screen.getByText(/by Omar Rajab, Nov 27/)).toBeTruthy();
  });

  it('no byline when editedBy is absent', () => {
    render(<InstallFeedbackCard feedback={{ outcome: 'as-designed' }} />);
    expect(screen.queryByText(/^by /)).toBeNull();
  });
});
