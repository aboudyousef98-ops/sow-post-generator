// @vitest-environment jsdom
// Compose AHJ banner wiring (merge of feat/ahj-banner, 2026-12-20). The banner
// component and its parser have their own tests; this pins the WIRING through
// the real App: the board's projects and updates reach ComposeTab, the banner
// sits directly above the "Jurisdiction *" field in both Compose modes, and it
// stays display-only.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { emptyBoard, newProject, seedLabels } from '../lib/board';
import { newUpdate } from '../lib/updates';
import type { BoardState } from '../board/types';

const T = '2026-12-09T08:00:00.000Z';
const BOT_NOTE = '*SOW Bot notes*\n• *AHJ*: City of Sherman — CITY · Flood zone: X · Source: Census';

function seedBoard() {
  const labels = seedLabels();
  const board: BoardState = {
    ...emptyBoard(),
    projects: [
      // Structured ahj written by the bot API — preferred over the note.
      {
        ...newProject('Martha Thompson', 'Aboud Yousef', labels, T),
        id: 'p-martha',
        ahj: { name: 'Harris County', type: 'COUNTY', floodZone: 'AE', source: 'Census' },
      },
      // No structured ahj: the banner falls back to the row's SOW Bot note.
      { ...newProject('Omar Note', 'Aboud Yousef', labels, T), id: 'p-note' },
      // Neither: no banner.
      { ...newProject('Plain Row', 'Aboud Yousef', labels, T), id: 'p-plain' },
    ],
    updates: [
      newUpdate('p-martha', '*SOW Bot notes*\n• *AHJ*: City of Houston — CITY · Flood zone: X · Source: Census', 'SOW Bot', 'note', {}, T, 'u-martha'),
      newUpdate('p-note', BOT_NOTE, 'SOW Bot', 'note', {}, T, 'u-note'),
    ],
  };
  localStorage.setItem('sowpost.board', JSON.stringify(board));
}

const banner = (c: HTMLElement) => c.querySelector('[data-testid="ahj-banner"]');
const jurisdiction = () => screen.getByLabelText(/Jurisdiction \*/) as HTMLInputElement;
const setCustomer = (name: string) =>
  fireEvent.change(screen.getByLabelText(/Customer name/), { target: { value: name } });

describe('Compose AHJ banner wiring', () => {
  beforeEach(() => {
    localStorage.clear();
    seedBoard();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: true, hasKey: false }), { status: 200 })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the matched row\'s structured ahj directly above "Jurisdiction *"', () => {
    const { container } = render(<App />);
    expect(banner(container)).toBeNull();

    setCustomer('martha thompson');
    const b = banner(container)!;
    expect(b).toBeTruthy();
    // Structured ahj wins over the same row's SOW Bot note.
    expect(b.textContent).toContain('COUNTY');
    expect(b.textContent).toContain('Harris County');
    expect(b.textContent).toContain('Flood zone: AE');
    expect(b.textContent).not.toContain('Houston');
    expect(b.className).toBe('ahj-banner ahj-line');
    // The very next element is the Jurisdiction field.
    expect(b.nextElementSibling).toBe(jurisdiction().closest('label'));
  });

  it('falls back to the row\'s SOW Bot note — the board updates reach Compose', () => {
    const { container } = render(<App />);
    setCustomer('Omar Note');
    const b = banner(container)!;
    expect(b).toBeTruthy();
    expect(b.textContent).toContain('CITY');
    expect(b.textContent).toContain('City of Sherman');
    expect(b.textContent).toContain('Source: Census');
    expect(b.nextElementSibling).toBe(jurisdiction().closest('label'));
  });

  it('is hidden for a row with neither, and for a customer not on the board', () => {
    const { container } = render(<App />);
    setCustomer('Plain Row');
    expect(banner(container)).toBeNull();
    setCustomer('Nobody Known');
    expect(banner(container)).toBeNull();
  });

  it('renders in SVT — Pre-Design mode too, in the same place', () => {
    const { container } = render(<App />);
    setCustomer('Martha Thompson');
    fireEvent.click(screen.getByText('SVT — Pre-Design'));
    expect(screen.getByText('Pre-Design analysis')).toBeTruthy();
    const b = banner(container)!;
    expect(b).toBeTruthy();
    expect(b.nextElementSibling).toBe(jurisdiction().closest('label'));
  });

  it('is display-only: never fills Jurisdiction, never enters the post, hint follows the field', () => {
    const { container } = render(<App />);
    setCustomer('Martha Thompson');
    expect(jurisdiction().value).toBe('');
    expect(banner(container)!.querySelector('.ahj-hint')!.textContent).toBe('AHJ is Harris County');
    expect(container.querySelector('.preview')!.textContent).not.toContain('Flood zone');

    fireEvent.change(jurisdiction(), { target: { value: 'harris county' } });
    expect(banner(container)!.querySelector('.ahj-hint')).toBeNull();
  });
});
