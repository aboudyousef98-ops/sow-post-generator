// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import AhjBanner from './AhjBanner';

afterEach(cleanup);

const note = (bullet: string) => `*SOW Bot notes*\n${bullet}\n• *Next*: Pending: planset`;
const AE = note('• *AHJ*: City of Houston — CITY · Flood zone: AE · Source: Census');

describe('AhjBanner', () => {
  it('renders the kind pill, name, flood pill (warn for AE) and source', () => {
    render(<AhjBanner noteText={AE} jurisdiction="city of houston" />);
    expect(screen.getByText('CITY')).toBeTruthy();
    expect(screen.getByText('City of Houston')).toBeTruthy();
    const flood = screen.getByText('Flood zone: AE');
    expect(flood.className).toContain('ahj-flood-flood');
    expect(screen.getByText('Source: Census')).toBeTruthy();
    // Case-insensitive match → no hint.
    expect(screen.queryByText(/^AHJ is/)).toBeNull();
  });

  it('uses neutral / grey classes for minimal and unknown zones', () => {
    const { rerender } = render(
      <AhjBanner noteText={note('• *AHJ*: Harris County — COUNTY · Flood zone: X · Source: AHJ Registry')} jurisdiction="Harris County" />,
    );
    expect(screen.getByText('Flood zone: X').className).toContain('ahj-flood-minimal');
    rerender(
      <AhjBanner noteText={note('• *AHJ*: Harris County — COUNTY · Flood zone: Not checked · Source: Census')} jurisdiction="Harris County" />,
    );
    expect(screen.getByText('Flood zone: Not checked').className).toContain('ahj-flood-unknown');
  });

  it('renders nothing when the note has no parseable AHJ bullet', () => {
    const { container, rerender } = render(<AhjBanner noteText={note('• *Status*: fine')} jurisdiction="" />);
    expect(container.innerHTML).toBe('');
    rerender(<AhjBanner noteText={null} jurisdiction="" />);
    expect(container.innerHTML).toBe('');
  });

  it('shows the hint when Jurisdiction is empty or differs', () => {
    const { rerender } = render(<AhjBanner noteText={AE} jurisdiction="" />);
    expect(screen.getByText('AHJ is City of Houston')).toBeTruthy();
    rerender(<AhjBanner noteText={AE} jurisdiction="Harris County" />);
    expect(screen.getByText('AHJ is City of Houston')).toBeTruthy();
  });
});
