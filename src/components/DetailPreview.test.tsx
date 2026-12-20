// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FIXTURE_BOS_WALL, FIXTURE_EXTERNAL_RUN } from '../lib/detail/fixtures';
import type { DetailSpec } from '../lib/detail/spec';
import { LAYOUT_STYLE, layoutDetail } from '../lib/detail/layout';
import { textWidth } from '../lib/detail/mtext';
import DetailPreview from './DetailPreview';

afterEach(cleanup);

describe('DetailPreview', () => {
  it('is an image with an accessible name from the title', () => {
    render(<DetailPreview spec={FIXTURE_BOS_WALL} />);
    expect(screen.getByRole('img', { name: `${FIXTURE_BOS_WALL.title} drawing preview` })).toBeTruthy();
    cleanup();
    render(<DetailPreview spec={FIXTURE_BOS_WALL} title="My edit" />);
    expect(screen.getByRole('img', { name: 'My edit drawing preview' })).toBeTruthy();
  });

  it('draws the layout model: viewBox from bounds (y flipped), white surface, entities per kind', () => {
    const { container } = render(<DetailPreview spec={FIXTURE_BOS_WALL} />);
    const drawing = layoutDetail(FIXTURE_BOS_WALL);
    const svg = container.querySelector('svg')!;
    const [x, y, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number);
    expect(x).toBeCloseTo(drawing.bounds.x0 - 2);
    expect(y).toBeCloseTo(-drawing.bounds.y1 - 2);
    expect(w).toBeCloseTo(drawing.bounds.x1 - drawing.bounds.x0 + 4);
    expect(h).toBeCloseTo(drawing.bounds.y1 - drawing.bounds.y0 + 4);
    expect(svg.querySelector('rect')!.getAttribute('fill')).toBe('#ffffff');
    const leaders = drawing.entities.filter((e) => e.kind === 'leader').length;
    const dims = drawing.entities.filter((e) => e.kind === 'dim').length;
    expect(leaders).toBeGreaterThan(0);
    expect(svg.querySelectorAll('g[data-kind="leader"]')).toHaveLength(leaders);
    expect(svg.querySelectorAll('g[data-kind="dim"]')).toHaveLength(dims);
    // arrowheads are filled triangles
    expect(svg.querySelectorAll('g[data-kind="leader"] polygon').length).toBe(leaders);
  });

  it('shows leader text, dimension text and the title block', () => {
    const { container } = render(<DetailPreview spec={FIXTURE_BOS_WALL} />);
    const text = container.textContent ?? '';
    expect(text).toContain('200A Meter');
    expect(text).toContain('Duracell Battery');
    expect(text).toContain(FIXTURE_BOS_WALL.title);
    expect(container.querySelector('g[data-kind="dim"] text')!.textContent).toMatch(/"$/);
  });

  it('dashes hidden-layer geometry and draws the review tags and legend in the review colour', () => {
    const { container } = render(<DetailPreview spec={FIXTURE_BOS_WALL} />);
    expect(container.querySelector('[stroke-dasharray]')).toBeTruthy();
    const verify = Array.from(container.querySelectorAll('text')).filter((t) => (t.textContent ?? '').includes('REVIEW (not plotted)'));
    expect(verify.length).toBeGreaterThan(0);
    expect(container.querySelectorAll('circle[stroke="#d00000"]').length).toBeGreaterThan(0);
    expect(verify[0].getAttribute('fill')).toBe('#d00000');
  });

  it('rotated dimension text turns with the model', () => {
    const { container } = render(<DetailPreview spec={FIXTURE_EXTERNAL_RUN} />);
    const rotated = Array.from(container.querySelectorAll('text')).some((t) => /rotate\(-90\)/.test(t.getAttribute('transform') ?? ''));
    expect(rotated).toBe(true);
  });

  it('is left-to-right whatever the page direction, and carries the date it is given in the title block', () => {
    const { container } = render(
      <div dir="rtl">
        <DetailPreview spec={FIXTURE_BOS_WALL} date="2026-12-20" />
      </div>,
    );
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('direction')).toBe('ltr');
    expect(svg.textContent).toContain('2026-12-20');
    expect(container.querySelector('svg')!.textContent).toBe(
      render(<DetailPreview spec={FIXTURE_BOS_WALL} date="2026-12-20" />).container.querySelector('svg')!.textContent,
    );
  });

  it('a spec the layout rejects shows a plain message instead of throwing', () => {
    const bad = null as unknown as DetailSpec;
    render(<DetailPreview spec={bad} title="Broken" />);
    const el = screen.getByRole('img', { name: 'Broken drawing preview' });
    expect(el.textContent).toContain('Preview unavailable');
  });

  it('pins every text line to the width the layout measured, so a fallback font cannot run past the viewBox', () => {
    const { container } = render(<DetailPreview spec={FIXTURE_BOS_WALL} />);
    const spans = Array.from(container.querySelectorAll('tspan')).filter((t) => t.textContent);
    expect(spans.length).toBeGreaterThan(5);
    for (const t of spans) {
      expect(Number(t.getAttribute('textLength'))).toBeGreaterThan(0);
      expect(t.getAttribute('lengthAdjust')).toBe('spacingAndGlyphs');
    }
    const drawing = layoutDetail(FIXTURE_BOS_WALL);
    const title = drawing.entities.find((e) => e.kind === 'text' && e.role === 'title');
    const titleSpan = spans.find((t) => t.textContent === (title && title.kind === 'text' ? title.lines[0] : ''))!;
    expect(Number(titleSpan.getAttribute('textLength'))).toBeCloseTo(textWidth(titleSpan.textContent!, LAYOUT_STYLE.titleHeight, 'Arial'), 6);
  });

  it('draws each layer at its own line weight (equipment 0.35, conduit 0.50, hidden thin)', () => {
    const { container } = render(<DetailPreview spec={FIXTURE_BOS_WALL} />);
    const sw = (color: string) => new Set(Array.from(container.querySelectorAll(`polygon[stroke="${color}"], polyline[stroke="${color}"]`)).map((e) => e.getAttribute('stroke-width')));
    expect(sw('#1a1a1a')).toEqual(new Set(['1.4']));
    expect(sw('#e06c00')).toEqual(new Set(['2']));
    expect([...sw('#9a9a9a')].every((v) => Number(v) < 1.4)).toBe(true);
  });
});

describe('DetailPreview — new shapes', () => {
  it('draws arcs as SVG arcs and fills (solid and hatch pattern) under the outlines', () => {
    const spec = {
      ...FIXTURE_BOS_WALL,
      items: [
        ...FIXTURE_BOS_WALL.items,
        { id: 'arc1', kind: 'equipment', type: 'other', shape: { kind: 'arc', cx: 300, cy: 300, r: 40, start: 0, end: 180 }, label: '', confidence: 0.9, hidden: false },
        { id: 'cab1', kind: 'conduit', type: 'conduit', shape: { kind: 'cable', points: [[100, 100], [150, 300], [120, 500]], width: 20, smooth: true, fill: 'hatch' }, label: '', confidence: 0.9, hidden: false },
        { id: 'sq1', kind: 'equipment', type: 'other', shape: { kind: 'rect', x: 600, y: 100, w: 50, h: 50, fill: 'solid' }, label: '', confidence: 0.9, hidden: false },
      ],
    } as DetailSpec;
    const { container } = render(<DetailPreview spec={spec} />);
    const arc = container.querySelector('path[data-kind="arc"]')!;
    expect(arc.getAttribute('d')).toMatch(/^M .* A 4 4 0 0 0 /);
    const fills = Array.from(container.querySelectorAll('polygon[data-kind="fill"]'));
    expect(fills.map((f) => f.getAttribute('fill'))).toEqual(['url(#dpv-hatch)', '#c8c8c8']);
    expect(container.querySelector('pattern#dpv-hatch')).toBeTruthy();
  });
});
