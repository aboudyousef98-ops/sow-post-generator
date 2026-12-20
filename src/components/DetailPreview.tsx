// SVG preview of a Detail Library drawing. Pure: a DetailSpec in, an <svg> out.
// It is drawn from the SAME layout model the DXF writer uses (layoutDetail), so
// what the admin sees here is what lands in AutoCAD. Drawing units are inches,
// y up; the SVG is y down, so every point is negated on the way out. The
// surface is always white (layer colours are the `previewRgb` ones, picked for
// a white background) in both light and dark app themes.

import { useMemo } from 'react';
import { layoutDetail, type DetailDrawing, type DrawDim, type DrawEntity, type DrawLeader, type DrawText, type Vec } from '../lib/detail/layout';
import { LINE_PITCH } from '../lib/detail/mtext';
import type { DetailSpec } from '../lib/detail/spec';

const EM_PER_HEIGHT = 1.4; // same em/height ratio the layout's width estimates assume
const HIDDEN_LAYER = 'SOW-DETAIL-GEOM-HIDDEN';

const pt = (p: Vec): string => `${p[0]},${-p[1]}`;
const points = (ps: Vec[]): string => ps.map(pt).join(' ');

interface Props {
  spec: DetailSpec;
  /** Used for the accessible name. Defaults to the spec's title. */
  title?: string;
  /** Shown in the title block, like the DXF. */
  date?: string;
  className?: string;
}

function Poly({ ps, closed, color, dash }: { ps: Vec[]; closed: boolean; color: string; dash?: boolean }) {
  const Tag = closed ? 'polygon' : 'polyline';
  return <Tag points={points(ps)} fill="none" stroke={color} strokeDasharray={dash ? '6 3' : undefined} />;
}

/** Text in its own frame: origin at the anchor point, x along the text, rotated by `angle` (CCW). */
function TextBlock({ at, attach, height, lines, angle, color, font, bold }: { at: Vec; attach: string; height: number; lines: string[]; angle: number; color: string; font: string; bold?: boolean }) {
  const hAnchor = attach[1] === 'L' ? 'start' : attach[1] === 'R' ? 'end' : 'middle';
  const blockH = height + Math.max(0, lines.length - 1) * LINE_PITCH * height + 0.3 * height;
  const up = attach[0] === 'B' ? blockH : attach[0] === 'M' ? blockH / 2 : 0;
  return (
    <text
      transform={`translate(${at[0]} ${-at[1]}) rotate(${-angle})`}
      fontSize={height * EM_PER_HEIGHT}
      fontFamily={font}
      fontWeight={bold ? 700 : 400}
      textAnchor={hAnchor}
      fill={color}
      stroke="none"
    >
      {lines.map((l, i) => (
        <tspan key={i} x={0} y={-up + height + i * LINE_PITCH * height}>
          {l}
        </tspan>
      ))}
    </text>
  );
}

const fontOf = (f: string): string => (f === 'Calibri' ? 'Calibri, Arial, Helvetica, sans-serif' : 'Arial, Helvetica, sans-serif');

function Leader({ e, color }: { e: DrawLeader; color: string }) {
  const right = e.side === 'right';
  return (
    <g data-kind="leader">
      <polyline points={points([e.arrow, e.elbow, e.landingEnd])} fill="none" stroke={color} />
      <polygon points={points(e.arrowHead)} fill={color} stroke="none" />
      <TextBlock at={e.textAt} attach={right ? 'TL' : 'TR'} height={e.textHeight} lines={e.lines} angle={0} color={color} font={fontOf('Arial')} />
    </g>
  );
}

function Dim({ e, color }: { e: DrawDim; color: string }) {
  return (
    <g data-kind="dim">
      {e.extLines.map((l, i) => (
        <line key={`x${i}`} x1={l[0][0]} y1={-l[0][1]} x2={l[1][0]} y2={-l[1][1]} stroke={color} />
      ))}
      {e.dimLines.map((l, i) => (
        <line key={`d${i}`} x1={l[0][0]} y1={-l[0][1]} x2={l[1][0]} y2={-l[1][1]} stroke={color} />
      ))}
      {e.arrowHeads.map((a, i) => (
        <polygon key={`a${i}`} points={points(a)} fill={color} stroke="none" />
      ))}
      <g className="dpv-halo">
        <TextBlock at={e.textAt} attach="MC" height={e.textHeight} lines={[e.label]} angle={e.textAngle} color={color} font={fontOf('Arial')} />
      </g>
    </g>
  );
}

function Entity({ e, drawing }: { e: DrawEntity; drawing: DetailDrawing }) {
  const color = drawing.layers.find((l) => l.name === e.layer)?.previewRgb ?? '#1a1a1a';
  switch (e.kind) {
    case 'line':
      return <line x1={e.a[0]} y1={-e.a[1]} x2={e.b[0]} y2={-e.b[1]} stroke={color} strokeDasharray={e.layer === HIDDEN_LAYER ? '6 3' : undefined} />;
    case 'polyline':
      return <Poly ps={e.points} closed={e.closed} color={color} dash={e.layer === HIDDEN_LAYER} />;
    case 'circle':
      return <circle cx={e.center[0]} cy={-e.center[1]} r={e.r} fill="none" stroke={color} strokeDasharray={e.layer === HIDDEN_LAYER ? '6 3' : undefined} />;
    case 'text': {
      const t: DrawText = e;
      return <TextBlock at={t.at} attach={t.attach} height={t.height} lines={t.lines} angle={t.angle} color={color} font={fontOf(t.font)} bold={t.role === 'title'} />;
    }
    case 'leader':
      return <Leader e={e} color={color} />;
    case 'dim':
      return <Dim e={e} color={color} />;
  }
}

export default function DetailPreview({ spec, title, date, className }: Props) {
  const result = useMemo(() => {
    try {
      return { drawing: layoutDetail(spec, { date }) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'The drawing could not be laid out.' };
    }
  }, [spec, date]);
  const name = `${title ?? spec.title} drawing preview`;

  if (!result.drawing) {
    return (
      <div className={`dpv dpv-error ${className ?? ''}`} role="img" aria-label={name}>
        Preview unavailable: {result.error}
      </div>
    );
  }
  const { drawing } = result;
  const b = drawing.bounds;
  const pad = 2;
  const w = b.x1 - b.x0 + pad * 2;
  const h = b.y1 - b.y0 + pad * 2;
  return (
    <svg
      className={`dpv ${className ?? ''}`}
      // The drawing is laid out in model space: left is left whatever the page direction.
      // An RTL page would otherwise flip every text-anchor (start/end) in here.
      direction="ltr"
      role="img"
      aria-label={name}
      viewBox={`${b.x0 - pad} ${-b.y1 - pad} ${w} ${h}`}
      preserveAspectRatio="xMidYMid meet"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x={b.x0 - pad} y={-b.y1 - pad} width={w} height={h} fill="#ffffff" />
      <g strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" className="dpv-lines">
        {drawing.entities.map((e, i) => (
          <Entity key={i} e={e} drawing={drawing} />
        ))}
      </g>
    </svg>
  );
}
