// Insights chart primitives — the prototype's lightweight renderers, ported to
// React. Hand-built SVG and CSS bars on purpose: NO chart library. The whole
// tab is six shapes (donut, h-bars, columns, paired columns, sparkline, table)
// and a dependency for that would cost more than it saves on every page load,
// for a screen only admins open.
//
// Every class name is `ins-*` and every style lives under `.insightsRoot` in
// InsightsTab.css, so nothing here can reach the rest of the app.
//
// Tooltips are native: SVG <title> and the `title` attribute, plus an
// aria-label per mark. The prototype carried its own floating #tip div with
// pointermove handlers — swapped out deliberately, because the native ones
// work on touch, need no state, and are read by screen readers.

import type { ReactNode } from 'react';

export const fmt = (n: number): string => Number(n).toLocaleString('en-US');

/** Deck ramp, in the order segments are drawn (largest first). */
const RAMP = ['#F98F30', '#FFA002', '#CBD5E1', '#0A6D8D', '#22C55E', '#076481'];

export interface Slice {
  label: string;
  value: number;
}

export function Donut({
  rows,
  centerValue,
  centerLabel,
  emph,
  empty = 'No data in this range',
}: {
  rows: Slice[];
  centerValue?: number;
  centerLabel: string;
  emph?: string | null;
  empty?: string;
}) {
  const sorted = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (!sorted.length) return <div className="ins-empty">{empty}</div>;

  const total = sorted.reduce((a, r) => a + r.value, 0) || 1;
  const size = 188;
  const stroke = 26;
  const r = (size - stroke) / 2;
  const c = size / 2;
  const circ = 2 * Math.PI * r;
  const gap = (2.5 / 360) * circ;

  let acc = 0;
  const parts = sorted.map((row, i) => {
    const frac = row.value / total;
    const part = {
      row,
      color: RAMP[i % RAMP.length],
      arc: Math.max(0, frac * circ - gap),
      offset: -acc,
      dim: Boolean(emph && row.label !== emph),
      pct: Math.round(frac * 100),
    };
    acc += frac * circ;
    return part;
  });

  return (
    <div className="ins-donut-flex">
      <div className="ins-donut-chart">
        <svg
          viewBox={`0 0 ${size} ${size}`}
          width={size}
          height={size}
          role="img"
          aria-label={`${centerLabel} donut chart`}
        >
          <circle cx={c} cy={c} r={r} fill="none" stroke="#0A6D8D" strokeWidth={stroke} opacity={0.3} />
          {parts.map((p) => (
            <circle
              key={p.row.label}
              cx={c}
              cy={c}
              r={r}
              fill="none"
              stroke={p.color}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeDasharray={`${p.arc.toFixed(2)} ${(circ - p.arc).toFixed(2)}`}
              strokeDashoffset={p.offset.toFixed(2)}
              transform={`rotate(-90 ${c} ${c})`}
              opacity={p.dim ? 0.35 : 1}
            >
              <title>{`${p.row.label}: ${fmt(p.row.value)} (${p.pct}% of ${fmt(total)})`}</title>
            </circle>
          ))}
          <text x={c} y={c - 3} textAnchor="middle" className="ins-donut-num">
            {fmt(centerValue ?? total)}
          </text>
          <text x={c} y={c + 17} textAnchor="middle" className="ins-donut-lbl">
            {centerLabel}
          </text>
        </svg>
      </div>
      <div className="ins-donut-legend">
        {parts.map((p) => (
          <div key={p.row.label} className={`ins-dl-row${p.dim ? ' dim' : ''}`}>
            <span className="ins-dl-dot" style={{ background: p.color }} />
            <span className="ins-dl-name">{p.row.label}</span>
            <span className="ins-dl-count">{fmt(p.row.value)}</span>
            <span className="ins-dl-pct">{p.pct}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface BarRow {
  label: string;
  value: number;
  /** What the number reads as, when it is not just the value ("20d"). */
  valueText?: string;
  /** Extra tooltip detail, e.g. "median 2.2d · n=22". */
  detail?: string;
}

export function HBars({
  rows,
  emph,
  unit = 'projects',
}: {
  rows: BarRow[];
  emph?: string | null;
  unit?: string;
}) {
  if (!rows.length) return <div className="ins-empty">No data in this range</div>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="ins-hbars">
      {rows.map((r) => (
        <div className="ins-hbar" key={r.label}>
          <div className="ins-hlbl">{r.label}</div>
          <div className="ins-track">
            <div
              className={`ins-bar${emph && r.label !== emph ? ' de' : ''}`}
              style={{ width: `${((r.value / max) * 100).toFixed(1)}%` }}
              role="img"
              aria-label={`${r.label}: ${r.valueText ?? fmt(r.value)} ${unit}`}
              title={`${r.label}: ${r.valueText ?? fmt(r.value)} ${unit}${r.detail ? ` · ${r.detail}` : ''}`}
            />
          </div>
          <div className="ins-hval">{r.valueText ?? fmt(r.value)}</div>
        </div>
      ))}
    </div>
  );
}

export interface TeamBarRow {
  label: string;
  value: number;
  moves: number;
  actions: number;
}

/** The throughput leaderboard: →Done bar, with moves/actions underneath. */
export function TeamBars({ rows }: { rows: TeamBarRow[] }) {
  if (!rows.length || rows.every((r) => r.value === 0))
    return <div className="ins-empty">No →Done moves for this filter in range</div>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="ins-hbars ins-tpbars">
      {rows.map((r, i) => (
        <div className="ins-hbar" key={r.label}>
          <div className="ins-hlbl">{r.label}</div>
          <div className="ins-track">
            <div
              className="ins-bar"
              style={{ width: `${((r.value / max) * 100).toFixed(1)}%` }}
              role="img"
              aria-label={`${r.label}: ${fmt(r.value)} done, ${fmt(r.moves)} moves, ${fmt(r.actions)} actions`}
              title={`${r.label}: ${fmt(r.value)} → Done · ${fmt(r.moves)} status moves · ${fmt(r.actions)} actions`}
            />
          </div>
          <div>
            <div className="ins-hval">
              {i === 0 && r.value > 0 ? <b>{fmt(r.value)}</b> : fmt(r.value)}
            </div>
            <div className="ins-hsub">
              {fmt(r.moves)} moves · {fmt(r.actions)} actions
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export interface ColPoint {
  label: string;
  short: string;
  value: number;
}

export function Cols({ pts, unit = 'count', everyN }: { pts: ColPoint[]; unit?: string; everyN?: number }) {
  if (!pts.length) return <div className="ins-empty">No data in this range</div>;
  const max = Math.max(...pts.map((p) => p.value), 1);
  const maxIdx = pts.findIndex((p) => p.value === max);
  const n = everyN ?? Math.max(1, Math.ceil(pts.length / 8));
  return (
    <>
      <div className="ins-colwrap">
        <div className="ins-cols">
          {pts.map((p, i) => (
            <div
              className="ins-c"
              key={`${p.label}-${i}`}
              style={{ height: `${Math.max(2, (p.value / max) * 100)}%` }}
              role="img"
              aria-label={`${p.label}: ${fmt(p.value)} ${unit}`}
              title={`${p.label}: ${fmt(p.value)} ${unit}`}
            >
              {i === maxIdx && p.value > 0 && <span className="ins-maxlbl">{fmt(p.value)}</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="ins-colx">
        {pts.map((p, i) => (
          <span key={`${p.label}-x-${i}`}>{i % n === 0 || i === pts.length - 1 ? p.short : ''}</span>
        ))}
      </div>
    </>
  );
}

export interface PairPoint {
  label: string;
  short: string;
  received: number;
  finished: number;
}

/** Received vs finished, two bars per bucket. */
export function PairCols({ pts }: { pts: PairPoint[] }) {
  if (!pts.length) return <div className="ins-empty">No data in this range</div>;
  const max = Math.max(...pts.flatMap((p) => [p.received, p.finished]), 1);
  const bar = (val: number, cls: string, what: string, bucket: string) => (
    <div
      className={`ins-pcbar ${cls}`}
      style={{ height: `${Math.max(2, (val / max) * 100)}%` }}
      role="img"
      aria-label={`${bucket} ${what}: ${fmt(val)}`}
      title={`${bucket} — ${fmt(val)} ${what}`}
    >
      {val > 0 && <span className="ins-pcval">{fmt(val)}</span>}
    </div>
  );
  return (
    <>
      <div className="ins-legend">
        <span className="ins-k">
          <span className="ins-sw-sq ins-sw-recv" />
          Received
        </span>
        <span className="ins-k">
          <span className="ins-sw-sq ins-sw-fin" />
          Finished
        </span>
      </div>
      <div className="ins-colwrap">
        <div className="ins-paircols">
          {pts.map((p, i) => (
            <div className="ins-pcgroup" key={`${p.label}-${i}`}>
              {bar(p.received, 'ins-pcbar-recv', 'received', p.label)}
              {bar(p.finished, 'ins-pcbar-fin', 'finished', p.label)}
            </div>
          ))}
        </div>
      </div>
      <div className="ins-colx">
        {pts.map((p, i) => (
          <span key={`${p.label}-x-${i}`}>{p.short}</span>
        ))}
      </div>
    </>
  );
}

/** Actions per day for one person — 90×22, last point dotted. */
export function Sparkline({ vals, label }: { vals: number[]; label: string }) {
  if (!vals.length) return null;
  const W = 90;
  const H = 22;
  const max = Math.max(...vals, 1);
  const px = (i: number) => ((i / Math.max(vals.length - 1, 1)) * (W - 6) + 3).toFixed(1);
  const py = (v: number) => (H - 3 - (v / max) * (H - 6)).toFixed(1);
  const path = vals.map((v, i) => `${i ? 'L' : 'M'}${px(i)},${py(v)}`).join(' ');
  const last = vals.length - 1;
  return (
    <svg width={W} height={H} role="img" aria-label={`${label}: actions per day`}>
      <path d={path} fill="none" stroke="#CBD5E1" strokeWidth={1.5} />
      <circle cx={px(last)} cy={py(vals[last])} r={2.5} fill="#F98F30" />
    </svg>
  );
}

export interface TableCol<T> {
  h: string;
  num?: boolean;
  cell: (row: T) => ReactNode;
}

export function DataTable<T>({
  cols,
  rows,
  rowKey,
  rowClass,
  empty = 'Nothing to show',
}: {
  cols: TableCol<T>[];
  rows: T[];
  rowKey: (row: T, i: number) => string;
  rowClass?: (row: T) => string | undefined;
  empty?: string;
}) {
  if (!rows.length) return <div className="ins-empty">{empty}</div>;
  return (
    <table className="ins-table">
      <thead>
        <tr>
          {cols.map((c) => (
            <th key={c.h} className={c.num ? 'ins-num' : undefined}>
              {c.h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={rowKey(r, i)} className={rowClass?.(r)}>
            {cols.map((c) => (
              <td key={c.h} className={c.num ? 'ins-num' : undefined}>
                {c.cell(r)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One KPI tile. `accent` paints the whole tile (used for the stuck count). */
export function Tile({
  label,
  value,
  sub,
  accent,
  valueClass,
}: {
  label: string;
  value: ReactNode;
  sub: ReactNode;
  accent?: 'over';
  valueClass?: string;
}) {
  return (
    <div className={`ins-tile${accent ? ` ins-acc-${accent}` : ''}`}>
      <div className="ins-lbl">{label}</div>
      <div className={`ins-val${valueClass ? ` ${valueClass}` : ''}`}>{value}</div>
      <div className="ins-sub">{sub}</div>
    </div>
  );
}

/** The grey "days in status" cell, with its 14d / 30d pill. */
export function DaysCell({ days, approx }: { days: number; approx: boolean }) {
  return (
    <>
      {approx ? '≥ ' : ''}
      {days}
      {days >= 30 ? (
        <span className="ins-pill crit">30d+</span>
      ) : days >= 14 ? (
        <span className="ins-pill warn">14d+</span>
      ) : null}
    </>
  );
}
