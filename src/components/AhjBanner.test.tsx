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

describe('AhjBanner — live note format and class scoping', () => {
  it('renders a live bullet with no Source segment, without a Source line', () => {
    render(<AhjBanner noteText={note('• *AHJ*: City of Sherman — CITY · Flood zone: X')} jurisdiction="" />);
    expect(screen.getByText('City of Sherman')).toBeTruthy();
    expect(screen.getByText('Flood zone: X').className).toContain('ahj-flood-minimal');
    expect(screen.queryByText(/^Source:/)).toBeNull();
    expect(screen.getByText('AHJ is City of Sherman')).toBeTruthy();
  });

  it('carries both ahj-banner (card look) and ahj-line (one-line layout)', () => {
    render(<AhjBanner noteText={AE} jurisdiction="" />);
    const el = screen.getByTestId('ahj-banner');
    expect(el.classList.contains('ahj-banner')).toBe(true);
    expect(el.classList.contains('ahj-line')).toBe(true);
  });
});

describe('AhjBanner — project.ahj preference (2026-12-09)', () => {
  const HARRIS = { name: 'Harris County', type: 'COUNTY' as const, floodZone: 'AE', source: 'AHJ Registry' };

  it('project.ahj beats the SOW Bot note', () => {
    render(<AhjBanner projectAhj={HARRIS} noteText={AE} jurisdiction="Harris County" />);
    expect(screen.getByText('Harris County')).toBeTruthy();
    expect(screen.getByText('COUNTY')).toBeTruthy();
    expect(screen.getByText('Flood zone: AE').className).toContain('ahj-flood-flood');
    expect(screen.getByText('Source: AHJ Registry')).toBeTruthy();
    expect(screen.queryByText('City of Houston')).toBeNull();
  });

  it('falls back to the note when project.ahj is absent or unusable', () => {
    const { rerender } = render(<AhjBanner projectAhj={undefined} noteText={AE} jurisdiction="" />);
    expect(screen.getByText('City of Houston')).toBeTruthy();
    rerender(<AhjBanner projectAhj={null} noteText={AE} jurisdiction="" />);
    expect(screen.getByText('City of Houston')).toBeTruthy();
    rerender(<AhjBanner projectAhj={{ name: ' ', type: 'CITY' }} noteText={AE} jurisdiction="" />);
    expect(screen.getByText('City of Houston')).toBeTruthy();
  });

  it('neither → hidden', () => {
    const { container } = render(<AhjBanner projectAhj={null} noteText={null} jurisdiction="" />);
    expect(container.innerHTML).toBe('');
  });

  it('a project.ahj with no floodZone/source hides those pills and still shows the hint', () => {
    render(<AhjBanner projectAhj={{ name: 'City of Houston', type: 'CITY' }} noteText={null} jurisdiction="" />);
    expect(screen.getByText('CITY')).toBeTruthy();
    expect(screen.queryByText(/^Flood zone:/)).toBeNull();
    expect(screen.queryByText(/^Source:/)).toBeNull();
    expect(screen.getByText('AHJ is City of Houston')).toBeTruthy();
  });
});
