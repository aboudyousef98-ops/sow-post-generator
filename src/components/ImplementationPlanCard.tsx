// Implementation Plan — WOLIS timeline in Compose (Aboud 2026-12-29, from
// the Dec 28 SOW meeting). Tick WOLIS items from the TEAM catalog
// (settings.wolis, managed in Settings), order them, set assumed hours, and
// the day-clock timeline draws itself. Export prints the SOW package PDF:
// the record's own generated note sections (installNoteLines /
// batteryAnalysisLines / conduitRunLines — the SAME builders the Slack post
// uses, so the PDF can never drift from the post) + plan table + timeline.
//
// Plan rows SNAPSHOT the catalog item (label/cat/hours) at add-time — a
// later catalog edit never rewrites an existing plan (spec 2026-12-28).
// Hand-built HTML/CSS timeline (house rule: no chart libraries); series
// colors are the dataviz-validated set, declared in theme.css (.implplan).

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  DEFAULT_DAY_START_MIN,
  DEFAULT_WORKDAY_HOURS,
  WOLIS_CATEGORIES,
  fmtClockAmPm,
  fmtDur,
  layoutDays,
  planTotals,
  type DaySegment,
} from '../lib/implementationPlan';
import { batteryAnalysisLines, conduitRunLines, installNoteLines } from '../lib/installNotes';
import type { ImplPlanItem, PostRecord, Settings, WolisCategory } from '../types';

interface Props {
  record: PostRecord;
  settings: Settings;
  update: (updater: (r: PostRecord) => PostRecord) => void;
}

const newId = () => globalThis.crypto?.randomUUID?.() ?? `p${Date.now()}${Math.floor(Math.random() * 1e6)}`;

/** '08:30' for a time input, from minutes after midnight. */
const toTimeValue = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export default function ImplementationPlanCard({ record, settings, update }: Props) {
  // Collapsed by default (Compose is long); per-project scratch state.
  const [open, setOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    setOpen(false);
  }, [record.id]);

  const plan = record.implementationPlan ?? {};
  const items = plan.items ?? [];
  const dayStart = plan.dayStartMin ?? DEFAULT_DAY_START_MIN;
  const workdayHours = plan.workdayHours ?? DEFAULT_WORKDAY_HOURS;
  const workdayMin = workdayHours * 60;
  const catalog = settings.wolis ?? [];

  const setPlan = (patch: Partial<NonNullable<PostRecord['implementationPlan']>>) =>
    update((r) => ({ ...r, implementationPlan: { ...(r.implementationPlan ?? {}), ...patch } }));

  const setItems = (next: ImplPlanItem[]) => setPlan({ items: next });

  const toggleCatalogItem = (wolisId: string, checked: boolean) => {
    if (checked) {
      const w = catalog.find((c) => c.id === wolisId);
      if (!w) return;
      // SNAPSHOT: label/cat/hours copied in; catalog edits never touch this row.
      setItems([...items, { id: newId(), wolisId, label: w.name, cat: w.cat, hours: w.hours }]);
    } else {
      setItems(items.filter((i) => i.wolisId !== wolisId));
    }
  };

  const move = (at: number, dir: -1 | 1) => {
    const to = at + dir;
    if (at < 0 || to < 0 || to >= items.length) return;
    const next = [...items];
    [next[at], next[to]] = [next[to], next[at]];
    setItems(next);
  };

  const days = layoutDays(items, workdayMin);
  const totals = planTotals(items, workdayMin);
  const summary = totals ? `${items.length} task${items.length === 1 ? '' : 's'} · ${fmtDur(totals.totalMin / 60)} · ${totals.days} day${totals.days === 1 ? '' : 's'}` : 'no tasks yet';

  const printPlanPdf = () => {
    // House print technique (ExtraWorkTab/AhjTab): render the hidden report
    // synchronously, mark the body, print, clean up on afterprint.
    flushSync(() => setPrinting(true));
    document.body.classList.add('plan-printing');
    const done = () => {
      document.body.classList.remove('plan-printing');
      setPrinting(false);
    };
    window.addEventListener('afterprint', done, { once: true });
    window.print();
  };

  const timeline = (clsPrefix = 'implplan') =>
    days.map((segs, d) => {
      const used = segs.length ? segs[segs.length - 1].startMin + segs[segs.length - 1].lenMin : 0;
      return (
        <div key={d} className={`${clsPrefix}-day`}>
          <div className={`${clsPrefix}-day-head`}>
            <span className={`${clsPrefix}-day-name`}>Day {d + 1}</span>
            <span className={`${clsPrefix}-day-sub num`}>
              {fmtClockAmPm(dayStart)} to {fmtClockAmPm(dayStart + used)} · {fmtDur(used / 60)} on site
            </span>
          </div>
          <div className={`${clsPrefix}-tl`}>
            <div className={`${clsPrefix}-axis num`} aria-hidden="true">
              {Array.from({ length: workdayHours + 1 }, (_, h) => (
                <span key={h} className={`${clsPrefix}-tick${h % 2 === 1 ? ' t-odd' : ''}`} style={{ left: `${(h / workdayHours) * 100}%` }}>
                  {fmtClockAmPm(dayStart + h * 60).replace(/ [AP]M$/, '')}
                </span>
              ))}
            </div>
            {segs.map((seg: DaySegment, i) => {
              const endPct = ((seg.startMin + seg.lenMin) / workdayMin) * 100;
              const flip = endPct > 82;
              return (
                <div key={i} className={`${clsPrefix}-row`}>
                  <div className={`${clsPrefix}-tname`}>
                    {seg.item.label}
                    {seg.contd ? ' (cont.)' : ''}
                  </div>
                  <div className={`${clsPrefix}-track`}>
                    {Array.from({ length: workdayHours + 1 }, (_, h) => (
                      <span key={h} className={`${clsPrefix}-gl`} style={{ left: `${(h / workdayHours) * 100}%` }} aria-hidden="true" />
                    ))}
                    <span
                      className={`${clsPrefix}-bar cat-${seg.item.cat}${seg.tobecontd ? ' open-r' : ''}${seg.contd ? ' open-l' : ''}`}
                      style={{ left: `${(seg.startMin / workdayMin) * 100}%`, width: `${(seg.lenMin / workdayMin) * 100}%` }}
                      title={`${seg.item.label} · ${fmtClockAmPm(dayStart + seg.startMin)} to ${fmtClockAmPm(dayStart + seg.startMin + seg.lenMin)}`}
                    />
                    <span
                      className={`${clsPrefix}-blbl num`}
                      style={flip ? { right: `${100 - (seg.startMin / workdayMin) * 100}%`, marginRight: 6 } : { left: `${endPct}%` }}
                    >
                      {fmtDur(seg.lenMin / 60)}
                      {!flip && seg.tobecontd ? ', continues' : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    });

  const legend = (
    <div className="implplan-legend">
      {(Object.keys(WOLIS_CATEGORIES) as WolisCategory[]).map((c) => (
        <span key={c} className="implplan-li">
          <span className={`implplan-sw cat-${c}`} aria-hidden="true" /> {WOLIS_CATEGORIES[c]}
        </span>
      ))}
    </div>
  );

  // The PDF's note sections — the SAME builders the Slack post uses.
  const noteLines = installNoteLines(record.installNotes, record, record.sf.utility);
  const batteryLines = batteryAnalysisLines(record.installNotes, record);
  const runLines = conduitRunLines(record.installNotes, record);

  return (
    <div className="card implplan">
      <div className="implplan-head">
        <h3>Implementation Plan</h3>
        <span className="implplan-summary num">{summary}</span>
        <span className="implplan-crew">2-person crew standard</span>
        <button
          type="button"
          className="ahj-banner-toggle"
          aria-expanded={open}
          aria-controls="implplan-body"
          aria-label={open ? 'Collapse the implementation plan' : 'Expand the implementation plan'}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="chev" aria-hidden="true">
            ▸
          </span>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>

      {open && (
        <div id="implplan-body">
          <div className="implplan-sec">WOLIS checklist</div>
          <p className="muted implplan-hint">
            Tick to add to the plan. Default hours and difficulty come from Settings → WOLIS catalog
            (placeholders until Issam's grading); hours on added tasks are this project's own.
          </p>
          {catalog.length === 0 ? (
            <div className="implplan-empty">The WOLIS catalog is empty — an admin can add items in Settings → WOLIS catalog.</div>
          ) : (
            <div className="implplan-catalog">
              {(Object.keys(WOLIS_CATEGORIES) as WolisCategory[]).map((cat) => {
                const group = catalog.filter((w) => w.cat === cat);
                if (!group.length) return null;
                return (
                  <div key={cat} className="implplan-cat-group">
                    <div className="implplan-cat-title">
                      <span className={`implplan-sw cat-${cat}`} aria-hidden="true" />
                      {WOLIS_CATEGORIES[cat]}
                    </div>
                    {group.map((w) => (
                      <label key={w.id} className="implplan-witem">
                        <input
                          type="checkbox"
                          checked={items.some((i) => i.wolisId === w.id)}
                          onChange={(e) => toggleCatalogItem(w.id, e.target.checked)}
                        />
                        <span className="implplan-wname">{w.name}</span>
                        <span className="implplan-wdiff" title="Difficulty (Issam's grading, placeholder)">
                          {w.diff}
                        </span>
                        <span className="implplan-whrs num">{fmtDur(w.hours)}</span>
                      </label>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          <div className="implplan-sec">Plan</div>
          {items.length === 0 ? (
            <div className="implplan-empty">No tasks yet — tick WOLIS items above.</div>
          ) : (
            <div className="implplan-list">
              {items.map((it, i) => (
                <div key={it.id} className="implplan-prow">
                  <span className="implplan-rank num">{i + 1}.</span>
                  <span className={`implplan-sw cat-${it.cat}`} aria-hidden="true" />
                  <span className="implplan-pname">{it.label}</span>
                  <input
                    type="number"
                    aria-label={`Assumed hours for ${it.label}`}
                    min={0.25}
                    step={0.25}
                    value={it.hours}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (v > 0) setItems(items.map((x) => (x.id === it.id ? { ...x, hours: v } : x)));
                    }}
                  />
                  <span className="implplan-pdur num">{fmtDur(it.hours)}</span>
                  <span className="implplan-pbtns">
                    <button type="button" aria-label={`Move ${it.label} up`} title="Move up" onClick={() => move(i, -1)}>
                      ↑
                    </button>
                    <button type="button" aria-label={`Move ${it.label} down`} title="Move down" onClick={() => move(i, 1)}>
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${it.label}`}
                      title="Remove"
                      onClick={() => setItems(items.filter((x) => x.id !== it.id))}
                    >
                      ×
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="implplan-sec implplan-tl-head">
            Timeline
            <span className="implplan-settings">
              <label>
                Day starts
                <input
                  type="time"
                  value={toTimeValue(dayStart)}
                  onChange={(e) => {
                    const [h, m] = e.target.value.split(':').map(Number);
                    if (!Number.isNaN(h)) setPlan({ dayStartMin: h * 60 + (m || 0) });
                  }}
                />
              </label>
              <label>
                Workday
                <select value={workdayHours} onChange={(e) => setPlan({ workdayHours: Number(e.target.value) })}>
                  {[7, 8, 9, 10].map((h) => (
                    <option key={h} value={h}>
                      {h} h
                    </option>
                  ))}
                </select>
              </label>
            </span>
          </div>
          {items.length === 0 ? (
            <div className="implplan-empty">The timeline draws itself from the plan above.</div>
          ) : (
            <>
              <div className="implplan-tl-wrap">{timeline()}</div>
              {legend}
              {totals && (
                <div className="implplan-stats num" role="group" aria-label="Plan totals">
                  <div className="implplan-stat hero">
                    <div className="cap">Total est. on-site</div>
                    <div className="n">{fmtDur(totals.totalMin / 60)}</div>
                  </div>
                  <div className="implplan-stat">
                    <div className="cap">Crew-days</div>
                    <div className="n">{totals.crewDays}</div>
                    <div className="sub">2-person, {workdayHours} h day</div>
                  </div>
                  <div className="implplan-stat">
                    <div className="cap">WOLIS tasks</div>
                    <div className="n">{items.length}</div>
                  </div>
                  <div className="implplan-stat">
                    <div className="cap">Est. finish</div>
                    <div className="n">{fmtClockAmPm(dayStart + totals.finishMin)}</div>
                    <div className="sub">day {totals.days}</div>
                  </div>
                </div>
              )}
              <div className="implplan-actions">
                <button type="button" className="implplan-export" onClick={printPlanPdf}>
                  Export PDF — notes + timeline
                </button>
                <span className="muted">Estimates compare against Salesforce timesheet hours after install.</span>
              </div>
            </>
          )}
        </div>
      )}

      {/* ---- hidden print report (SOW package PDF) ---- */}
      {printing && (
        <div className="plan-print">
          <div className="plan-print-band">
            <div className="plan-print-brand">
              Dynamic <b>EcoHome</b>
              <span>SOW Package · Scope of Work + Implementation Plan</span>
            </div>
            <h1>
              {record.sf.customerName || 'Untitled project'}
              {record.sf.systemSizeKw ? ` — ${record.sf.systemSizeKw} kW` : ''}
            </h1>
            <div className="plan-print-meta num">
              {[
                record.sf.installRegionRaw,
                record.sf.installScheduledDate && `Install ${record.sf.installScheduledDate}`,
                record.sf.jurisdiction,
                record.sf.utility,
                record.sf.lender,
                record.sf.siteAddress,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>

          {noteLines.length > 0 && (
            <div className="plan-print-sec">
              <h2>Installation notes</h2>
              <ul>
                {noteLines.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </div>
          )}
          {batteryLines.length > 0 && (
            <div className="plan-print-sec">
              <h2>Battery installation analysis</h2>
              <ul>
                {batteryLines.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            </div>
          )}
          {runLines.length > 0 && (
            <div className="plan-print-sec">
              <h2>Conduit raceway</h2>
              {runLines.map((v, i) =>
                typeof v === 'string' ? (
                  <div key={i} className="plan-print-run">
                    {v}
                  </div>
                ) : (
                  <div key={i} className="plan-print-run">
                    {v.label && <span className="plan-print-run-label">{v.label}</span>}
                    <div>{v.text}</div>
                    {v.sub.map((sub, j) => (
                      <div key={j} className="plan-print-run-sub">
                        {sub}
                      </div>
                    ))}
                  </div>
                ),
              )}
            </div>
          )}

          <div className="plan-print-sec plan-print-tlpage">
            <h2>Implementation plan</h2>
            <table className="num">
              <thead>
                <tr>
                  <th>#</th>
                  <th>WOLIS item</th>
                  <th>Category</th>
                  <th className="r">Assumed hours</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={it.id}>
                    <td>{i + 1}</td>
                    <td>{it.label}</td>
                    <td>{WOLIS_CATEGORIES[it.cat]}</td>
                    <td className="r">{fmtDur(it.hours)}</td>
                  </tr>
                ))}
                {totals && (
                  <tr className="total">
                    <td />
                    <td>Total — 2-person crew</td>
                    <td />
                    <td className="r">{fmtDur(totals.totalMin / 60)}</td>
                  </tr>
                )}
              </tbody>
            </table>
            <div className="plan-print-tl">{timeline('implplan')}</div>
            {legend}
            {totals && (
              <div className="plan-print-takeaway">
                Assumed {fmtDur(totals.totalMin / 60)} on site over {totals.days} day{totals.days === 1 ? '' : 's'} for a 2-person crew
                (hours are placeholders pending WOLIS grading) — to be compared against actual Salesforce timesheet hours after install.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
