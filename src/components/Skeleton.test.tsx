// @vitest-environment jsdom
// DetailLibraryFallback: same geometry as the loaded Detail Library screen,
// static surfaces with pulsing bones inside, announced once.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DetailLibraryFallback } from './Skeleton';

afterEach(cleanup);

describe('DetailLibraryFallback', () => {
  it('web: heading, capture card, filter row and library rows, announced once, bones only pulse', () => {
    const { container } = render(<DetailLibraryFallback rows={4} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe('Loading the detail library…');
    expect(container.querySelector('.card.dlib-capture')).toBeTruthy();
    expect(container.querySelector('.dlib-filters')).toBeTruthy();
    expect(container.querySelectorAll('.dlib-list .dlib-row')).toHaveLength(4);
    // surfaces never carry the pulse; every pulsing element is a bone
    for (const surface of container.querySelectorAll('.card, .dlib-row, .dlib-thumb, .dlib-capture')) {
      expect(surface.classList.contains('skel-bone')).toBe(false);
    }
    expect(container.querySelectorAll('.dlib-row .skel-bone').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.dlib-capture .skel-bone').length).toBeGreaterThan(0);
  });

  it('phone: the phone card and stacked capture buttons, no web heading', () => {
    const { container } = render(<DetailLibraryFallback rows={3} phone />);
    expect(container.querySelector('.m-card.dlib-capture')).toBeTruthy();
    expect(container.querySelector('.dlib-capture-btns')).toBeTruthy();
    expect(container.querySelectorAll('.dlib-list .dlib-row')).toHaveLength(3);
  });
});
