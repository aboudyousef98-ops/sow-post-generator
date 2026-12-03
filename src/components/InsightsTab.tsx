// Admin › Insights — the boardroom analytics screen.
//
// A port of the standalone prototype (`SOW-Insights-Boardroom.html`, Aboud
// 2026-12-03) into the app, with ONE structural change: the prototype read a
// frozen aggregate of the v60 backup, this derives everything live from the
// `BoardState` the app already holds. No fetch, no poll, no snapshot — the
// numbers move when the board moves, because they are the same objects.
//
// WHAT WAS LEFT OUT OF THE PORT, and why:
//
//   * "Stage trend" (counts per dated backup). It needs a daily snapshot that
//     nothing writes server-side yet; reconstructing it from `_versions/`
//     backups is a thing only a laptop can do. The card's slot keeps a note
//     bar saying so, rather than quietly disappearing.
//   * The floating tooltip, "Report view" and "Print / PDF". Native
//     title/aria-label tooltips do the same job on touch and in a screen
//     reader (see InsightsCharts), and a print mode that toggles a class on
//     <body> is not something an in-app tab should do.
//   * The "PROTOTYPE" pill — it isn't one any more.
//
// All styling is scoped under `.insightsRoot` (InsightsTab.css): this screen
// keeps the dark petrol deck look, and none of it may leak into the light app.

import { useMemo, useState } from 'react';
import type { BoardState } from '../board/types';
import {
  SCOPE_STAGE,
  SOW_BOT,
  STAGES,
  UNASSIGNED,
  activeHumansOn,
  attentionList,
  computeInsights,
  finishedInWin,
  lastNDays,
  rangeWin,
  receivedInWin,
  receivedOn,
  sumOn,
  teamAgg,
  weeklyFlow,
  type RangeKey,
  type StuckRow,
} from '../lib/insights';
import { parseIsoLocal, shiftIsoDays, weekdayName } from '../lib/dates';
import { SkeletonStatus, Bone } from './Skeleton';
import {
  Cols,
  DataTable,
  DaysCell,
  Donut,
  HBars,
  PairCols,
  Sparkline,
  TeamBars,
  Tile,
  fmt,
  type TableCol,
} from './InsightsCharts';
import './InsightsTab.css';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-12-03' → '3 Dec 2026'. Built from parts — never new Date(string). */
function fmtDM(day: string): string {
  const d = parseIsoLocal(day);
  if (!d) return day;
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

/** '2026-12-03' → 'Dec 3' (axis ticks and week labels). */
function dShort(day: string): string {
  const d = parseIsoLocal(day);
  if (!d) return day;
  return `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`;
}

/** '2026-12' → 'December 2026'. */
function monthName(ym: string): string {
  const d = parseIsoLocal(`${ym}-01`);
  if (!d) return ym;
  return `${
    ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()]
  } ${d.getFullYear()}`;
}

function weekdayInitial(day: string): string {
  return weekdayName(day).slice(0, 1);
}

function Delta({ cur, prev }: { cur: number; prev: number }) {
  const diff = cur - prev;
  if (diff > 0) return <span className="ins-delta up">+{fmt(diff)}</span>;
  if (diff < 0) return <span className="ins-delta down">−{fmt(Math.abs(diff))}</span>;
  return <span className="ins-delta down">0</span>;
}

/** The muted explain-yourself bar under a card, and the page-level one. */
function NoteBar({ children, page = false }: { children: React.ReactNode; page?: boolean }) {
  return <div className={page ? 'ins-hintbar' : 'ins-foot'}>{children}</div>;
}

interface Props {
  board: BoardState;
  /** Everyone with an account — so "Active members 3 of 7" counts the real
   *  team, not just whoever happens to be in the activity window. */
  roster: string[];
  /** The first board pull has not landed yet (skeleton, per the house rule). */
  loading?: boolean;
}

export default function InsightsTab({ board, roster, loading = false }: Props) {
  const [view, setView] = useState<'today' | 'analytics'>('today');
  const [range, setRange] = useState<RangeKey>('all');
  const [month, setMonth] = useState<string | null>(null);
  const [person, setPerson] = useState<string>('all');
  const [stage, setStage] = useState<string>('all');
  const [includeScope, setIncludeScope] = useState(false);
  /** Per-card "show me the table instead" toggles. */
  const [asTable, setAsTable] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setAsTable((m) => ({ ...m, [id]: !m[id] }));

  // One pass over the board per board change. `new Date()` is read here rather
  // than held in state on purpose: "today" must be the device's actual today,
  // and this recomputes on every poll tick that changes the board anyway.
  const ins = useMemo(() => computeInsights(board, { now: new Date(), roster }), [board, roster]);

  const win = useMemo(() => rangeWin(range, month, ins.today), [range, month, ins.today]);
  const { agg, dayKeys } = useMemo(() => teamAgg(ins, win), [ins, win]);

  if (loading) return <InsightsSkeleton />;

  const yesterday = shiftIsoDays(ins.today, -1);
  const activeStage = stage === 'all' ? null : stage;
  const stageRows = STAGES.map((s) => ({ label: s, value: ins.stageCounts[s] ?? 0 }));
  const activeTotal = stageRows.reduce((a, r) => a + r.value, 0);
  const unassignedOpen = ins.coordLoad[UNASSIGNED]?.open ?? 0;

  // ---- Today --------------------------------------------------------------
  const todayKpis = [
    {
      label: 'Finished today',
      cur: sumOn(ins, ins.today, 'toDone'),
      prev: sumOn(ins, yesterday, 'toDone'),
    },
    { label: 'Received today', cur: receivedOn(ins, ins.today), prev: receivedOn(ins, yesterday) },
    {
      label: 'Status moves',
      cur: sumOn(ins, ins.today, 'statusMoves'),
      prev: sumOn(ins, yesterday, 'statusMoves'),
    },
    {
      label: 'Bot notes',
      cur: ins.notesPerDay[ins.today] ?? 0,
      prev: ins.notesPerDay[yesterday] ?? 0,
    },
  ];
  const activeToday = activeHumansOn(ins, ins.today);
  const activeYesterday = activeHumansOn(ins, yesterday);

  const todayActors = ins.dayActor[ins.today] ?? {};
  const yesterdayActors = ins.dayActor[yesterday] ?? {};
  const teamToday = ins.humans
    .map((h) => ({
      name: h,
      total: todayActors[h]?.total ?? 0,
      moves: todayActors[h]?.statusMoves ?? 0,
      toDone: todayActors[h]?.toDone ?? 0,
      prevTotal: yesterdayActors[h]?.total ?? 0,
    }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const botToday = todayActors[SOW_BOT];

  const momentum = lastNDays(ins.today, 7).map((d) => ({
    label: dShort(d),
    short: weekdayInitial(d),
    received: receivedOn(ins, d),
    finished: sumOn(ins, d, 'toDone'),
  }));

  const stuckCols: TableCol<StuckRow>[] = [
    { h: 'Project', cell: (r) => r.name },
    { h: 'Coordinator', cell: (r) => r.coordinator },
    { h: 'Status', cell: (r) => r.status },
    { h: 'Days in status', num: true, cell: (r) => <DaysCell days={r.days} approx={r.approx} /> },
  ];

  // ---- Analytics ----------------------------------------------------------
  const received = receivedInWin(ins, win);
  const finished = finishedInWin(ins, win, person);
  const finishRate = received > 0 ? Math.round((finished / received) * 100) : null;
  const importInWin = Object.entries(ins.importPerDay)
    .filter(([d]) => d >= win.from && d < win.to)
    .reduce((s, [, n]) => s + n, 0);
  const doneAvg = ins.avgDaysInStatus.find((r) => r.status === 'Done');
  const scopeLabel = month ? monthName(month) : range === 'all' ? 'full window' : `last ${range}d`;

  const statusRows = Object.entries(ins.statusCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value }));

  const avgRows = ins.avgDaysInStatus
    .filter((r) => r.status !== '—')
    .map((r) => ({
      label: r.status,
      value: r.avg,
      valueText: `${r.avg}d`,
      detail: `median ${r.median}d · n=${fmt(r.n)}`,
      median: r.median,
      n: r.n,
    }));

  const weeks = weeklyFlow(ins, win, person).map((w) => ({
    label: `week of ${dShort(w.weekStart)}`,
    short: dShort(w.weekStart),
    received: w.received,
    finished: w.finished,
  }));
  const weekRecv = weeks.reduce((a, w) => a + w.received, 0);
  const weekFin = weeks.reduce((a, w) => a + w.finished, 0);
  const net = weekRecv - weekFin;

  let stuckRows = ins.stuck.filter((r) => includeScope || r.stage !== SCOPE_STAGE);
  if (activeStage) stuckRows = stuckRows.filter((r) => r.stage === activeStage);
  if (person !== 'all')
    stuckRows = stuckRows.filter((r) =>
      person === UNASSIGNED ? r.coordinator === '—' : r.coordinator === person,
    );
  const stuckShown = stuckRows.slice(0, 25);

  const teamNames = [
    ...ins.humans.filter((h) => agg[h] || ins.coordLoad[h]),
    UNASSIGNED,
    SOW_BOT,
  ];
  let teamRows = teamNames.map((n) => {
    const a = agg[n];
    const load = ins.coordLoad[n];
    return {
      name: n,
      open: load?.open ?? 0,
      done: load?.done ?? 0,
      moves: a?.statusMoves ?? 0,
      toDone: a?.toDone ?? 0,
      updates: (a?.updates ?? 0) + (a?.edits ?? 0),
      total: a?.total ?? 0,
      perDay: a?.perDay ?? {},
      quiet: n === SOW_BOT || n === UNASSIGNED,
    };
  });
  if (person !== 'all') teamRows = teamRows.filter((r) => r.name === person);

  let perfRows = ins.humans.map((h) => ({
    name: h,
    toDone: agg[h]?.toDone ?? 0,
    moves: agg[h]?.statusMoves ?? 0,
    actions: agg[h]?.total ?? 0,
  }));
  if (person !== 'all') perfRows = perfRows.filter((r) => r.name === person);
  const totalFinished = perfRows.reduce((s, r) => s + r.toDone, 0);
  const activeMembers = perfRows.filter((r) => r.actions > 0).length;
  const totalActions = perfRows.reduce((s, r) => s + r.actions, 0);
  const weeksSpan = dayKeys.length
    ? Math.max(1, ((Date.parse(dayKeys[dayKeys.length - 1]) - Date.parse(dayKeys[0])) / 86_400_000 + 1) / 7)
    : 1;

  const blockerRows = Object.entries(ins.blockers.counts)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value }));

  const notePts = Object.entries(ins.notesPerDay)
    .filter(([d]) => d >= win.from && d < win.to)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([d, v]) => ({ label: dShort(d), short: dShort(d), value: v }));

  const chartToggle = (id: string, chartWord = 'Table') => (
    <button className="ins-ghost" type="button" onClick={() => toggle(id)}>
      {asTable[id] ? (chartWord === 'Table' ? 'Chart' : 'Table') : chartWord}
    </button>
  );

  return (
    <div className="insightsRoot">
      <header className="ins-header">
        <div className="ins-brandmark" aria-hidden="true">
          <svg viewBox="0 0 42 32" width="40" height="30">
            <rect x="1" y="19" width="5.5" height="11" rx="1.3" fill="#FFA002" />
            <rect x="8" y="12" width="5.5" height="18" rx="1.3" fill="#FFA002" />
            <path
              d="M16.5 30 V15 L28.5 4 L40.5 15 V30 Z"
              fill="#FAFAFA"
              stroke="#FFA002"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            <path d="M24.5 30 V22.5 a4 4 0 0 1 8 0 V30 Z" fill="#FFA002" />
          </svg>
        </div>
        <div className="ins-titleblock">
          <h1>SOW Insights</h1>
          <div className="ins-subtitle">Pre-Install analytics · live board data as of now</div>
        </div>
        <div className="ins-headright">
          <span className="ins-pill-admin">ADMIN ONLY</span>
        </div>
      </header>

      <div className="ins-tabbar">
        <span className="ins-seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === 'today'} onClick={() => setView('today')}>
            Today
          </button>
          <button type="button" aria-pressed={view === 'analytics'} onClick={() => setView('analytics')}>
            Analytics
          </button>
        </span>
      </div>

      <NoteBar page>
        Computed in this browser from the board you are already looking at —{' '}
        <b>{fmt(ins.totals.projects)} projects</b>, <b>{fmt(ins.activityWindow.entries)} activity entries</b>,{' '}
        <b>{fmt(ins.totals.updates)} updates</b>. Nothing is fetched or sent for this screen.
      </NoteBar>

      {view === 'today' ? (
        <>
          <div className="ins-todayHead">
            <h2>
              Today — {weekdayName(ins.today)}, {fmtDM(ins.today)}
            </h2>
            <div className="ins-todaySub">
              Live board data as of now — numbers are “so far today”, not end-of-day.
            </div>
          </div>

          <div className="ins-kpis ins-todayKpis">
            {todayKpis.map((k) => (
              <Tile
                key={k.label}
                label={k.label}
                value={fmt(k.cur)}
                sub={
                  <>
                    yesterday {fmt(k.prev)} · <Delta cur={k.cur} prev={k.prev} />
                  </>
                }
              />
            ))}
            <Tile
              label="Active members"
              value={`${activeToday} of ${ins.humans.length}`}
              sub={
                <>
                  yesterday {activeYesterday} of {ins.humans.length} ·{' '}
                  <Delta cur={activeToday} prev={activeYesterday} />
                </>
              }
            />
          </div>

          <div className="ins-grid2">
            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Team today</h2>
              </div>
              <div className="ins-cap">
                Actions so far today per person, most active first. Delta vs yesterday&apos;s total actions.
              </div>
              <div>
                {teamToday.map((r) =>
                  r.total === 0 ? (
                    <div className="ins-ttRow zero" key={r.name}>
                      <span className="ins-ttName">{r.name}</span>
                      <span className="ins-ttBig">0</span>
                      <span className="ins-ttSub">no activity yet today</span>
                      <span className="ins-ttDelta" />
                    </div>
                  ) : (
                    <div className="ins-ttRow" key={r.name}>
                      <span className="ins-ttName">{r.name}</span>
                      <span className="ins-ttBig">{fmt(r.total)}</span>
                      <span className="ins-ttSub">
                        {fmt(r.moves)} moves · {fmt(r.toDone)} → Done
                      </span>
                      <span className="ins-ttDelta">
                        <Delta cur={r.total} prev={r.prevTotal} />
                      </span>
                    </div>
                  ),
                )}
                <div className="ins-ttRow botrow">
                  <span className="ins-ttName">SOW Bot</span>
                  <span className="ins-ttBig">{fmt(botToday?.total ?? 0)}</span>
                  <span className="ins-ttSub">
                    {fmt(botToday?.creates ?? 0)} creates · {fmt(botToday?.updates ?? 0)} updates ·{' '}
                    {fmt(botToday?.edits ?? 0)} edits
                  </span>
                  <span className="ins-ttDelta" />
                </div>
              </div>
            </section>

            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Last 7 days momentum</h2>
              </div>
              <div className="ins-cap">
                Received vs finished, last 7 days ending today. Bulk-imported rows excluded from Received.
              </div>
              <PairCols pts={momentum} />
            </section>
          </div>

          <div className="ins-grid2">
            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Needs attention now</h2>
              </div>
              <div className="ins-cap">
                Open projects by days in current status — top 8. Hold / Sonnen / Enphase excluded (parked, not
                stuck). “≥” = the status change predates the activity log (lower bound).
              </div>
              <DataTable
                cols={stuckCols}
                rows={attentionList(ins, 8)}
                rowKey={(r) => r.id}
                empty="Nothing needs attention 🎉"
              />
              <NoteBar>
                <b>{fmt(ins.stuckSummary.over14)}</b> open projects are stuck 14+ days (
                <b>{fmt(ins.stuckSummary.over30)}</b> of them 30+) · <b>{fmt(unassignedOpen)}</b> open projects
                have no coordinator
              </NoteBar>
            </section>

            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Board pulse</h2>
              </div>
              <div className="ins-cap">Where the active board stands right now, by stage.</div>
              <Donut rows={stageRows} centerValue={activeTotal} centerLabel="active" />
            </section>
          </div>
        </>
      ) : (
        <>
          <div className="ins-kpis">
            <Tile
              label="Active projects"
              value={fmt(activeTotal)}
              sub="on the board (archived excluded)"
            />
            <Tile label="In pipeline" value={fmt(ins.stuckSummary.open)} sub="open, not done / cancelled" />
            <Tile label="Done" value={fmt(ins.stageCounts['Done'] ?? 0)} sub="active board" />
            <Tile
              label="Stuck 14+ days"
              value={fmt(ins.stuckSummary.over14)}
              sub={`${fmt(ins.stuckSummary.over30)} of them 30+ days`}
              accent="over"
            />
            <Tile label="Unassigned open" value={fmt(unassignedOpen)} sub="no coordinator set" />
            <Tile
              label="Archived backlog"
              value={fmt(ins.totals.archived)}
              sub={`incl. ${fmt(ins.importTotal)} bulk-imported rows never worked`}
            />
          </div>

          <div className="ins-filters">
            <span className="ins-flabel">Range</span>
            <span className="ins-seg" role="group" aria-label="Date range">
              {(
                [
                  ['all', 'All'],
                  ['30', '30d'],
                  ['14', '14d'],
                  ['7', '7d'],
                ] as [RangeKey, string][]
              ).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={!month && range === v}
                  onClick={() => {
                    setRange(v);
                    setMonth(null);
                  }}
                >
                  {l}
                </button>
              ))}
            </span>
            <label className="ins-flabel" htmlFor="ins-month">
              Month
            </label>
            <select
              id="ins-month"
              value={month ?? 'all'}
              onChange={(e) => setMonth(e.target.value === 'all' ? null : e.target.value)}
            >
              <option value="all">All months</option>
              {ins.months.map((m) => (
                <option key={m} value={m}>
                  {monthName(m)}
                </option>
              ))}
            </select>
            <label className="ins-flabel" htmlFor="ins-person">
              Person
            </label>
            <select id="ins-person" value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="all">Everyone</option>
              {[...ins.humans, UNASSIGNED, SOW_BOT].map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
            <label className="ins-flabel" htmlFor="ins-stage">
              Stage
            </label>
            <select id="ins-stage" value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="all">All stages</option>
              {STAGES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <label className="ins-chk">
              <input
                type="checkbox"
                checked={includeScope}
                onChange={(e) => setIncludeScope(e.target.checked)}
              />
              include Hold / Sonnen / Enphase
            </label>
          </div>

          <div className="ins-flowHeading">Flow — intake &amp; throughput</div>
          <div className="ins-kpis ins-flowKpis">
            <Tile
              label="Received"
              value={fmt(received)}
              sub={`${importInWin ? `+${fmt(importInWin)} bulk-imported rows excluded · ` : ''}${scopeLabel} · createdAt, team-wide`}
            />
            <Tile
              label="Finished"
              value={fmt(finished)}
              valueClass="ins-flow-green"
              sub={`→ Done moves in range${person !== 'all' ? ` · ${person}` : ''} (activity log window only)`}
            />
            <Tile
              label="Finish rate"
              value={finishRate === null ? '—' : `${finishRate}%`}
              sub="finished ÷ received · in selected range"
            />
            <Tile
              label="Median days to Done"
              value={doneAvg ? `${doneAvg.median}d` : '—'}
              sub={`proxy: median days spent in the Done status (n=${doneAvg ? fmt(doneAvg.n) : '—'}) — a per-project create→Done span needs an activity archive`}
            />
          </div>

          <div className="ins-grid2">
            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Board today, by stage</h2>
                <span className="ins-spacer" />
                {chartToggle('stage')}
              </div>
              <div className="ins-cap">
                Active board only (archived excluded). The Stage filter dims the other segments; this is a
                snapshot, so the date range does not apply.
              </div>
              {asTable.stage ? (
                <DataTable
                  cols={[
                    { h: 'Stage', cell: (r: { label: string; value: number }) => r.label },
                    { h: 'Projects', num: true, cell: (r) => fmt(r.value) },
                  ]}
                  rows={stageRows}
                  rowKey={(r) => r.label}
                />
              ) : (
                <Donut rows={stageRows} centerValue={activeTotal} centerLabel="active" emph={activeStage} />
              )}
              <NoteBar>
                <b>Hold / Scope</b> = Hold + Sonnen + ENPHASE (out-of-scope statuses). “Other pending” groups
                the small pending/queue statuses.
              </NoteBar>
            </section>

            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Status detail</h2>
                <span className="ins-spacer" />
                {chartToggle('status')}
              </div>
              <div className="ins-cap">
                Exact board statuses behind the stage groups, plus the Pre-Design sub-statuses.
              </div>
              {asTable.status ? (
                <DataTable
                  cols={[
                    { h: 'Status', cell: (r: { label: string; value: number }) => r.label },
                    { h: 'Projects', num: true, cell: (r) => fmt(r.value) },
                  ]}
                  rows={statusRows}
                  rowKey={(r) => r.label}
                />
              ) : (
                <HBars rows={statusRows.slice(0, 10)} />
              )}
              <NoteBar>
                {asTable.status ? '' : 'Top 10 shown — the table has all. '}
                Pre-Design sub-status:{' '}
                <span className="ins-chips">
                  {Object.entries(ins.predesignSub)
                    .sort((a, b) => b[1] - a[1])
                    .map(([k, v]) => (
                      <span className="ins-chip" key={k}>
                        {k} <b>{fmt(v)}</b>
                      </span>
                    ))}
                  {Object.keys(ins.predesignSub).length === 0 && <span className="ins-chip">none set</span>}
                </span>
              </NoteBar>
            </section>
          </div>

          {/* The prototype's "Stage trend" card lived here. It cannot be
              computed in the browser: it needs one small stage-count snapshot
              written per day, which nothing does yet. */}
          <NoteBar page>Stage trend needs daily snapshot logging — Phase 2.</NoteBar>

          <div className="ins-grid2">
            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Average days in status</h2>
                <span className="ins-spacer" />
                {chartToggle('avg')}
              </div>
              <div className="ins-cap">
                Completed stays only, measured inside the activity window. n = stays measured.
              </div>
              {asTable.avg ? (
                <DataTable
                  cols={[
                    { h: 'Status', cell: (r: (typeof avgRows)[number]) => r.label },
                    { h: 'Avg days', num: true, cell: (r) => r.value.toFixed(1) },
                    { h: 'Median', num: true, cell: (r) => `${r.median}d` },
                    { h: 'n', num: true, cell: (r) => fmt(r.n) },
                  ]}
                  rows={avgRows}
                  rowKey={(r) => r.label}
                />
              ) : (
                <HBars rows={avgRows} unit="days average" />
              )}
              <NoteBar>
                A long average on <b>Hold</b> is parked work, not slowness — which is why it is split from the
                pipeline stages.
              </NoteBar>
            </section>

            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Received vs Finished, weekly</h2>
                <span className="ins-spacer" />
                {chartToggle('weeks')}
              </div>
              <div className="ins-cap">
                Received = <code>createdAt</code> per week, bulk-imported rows excluded. Finished = →Done
                moves from the activity log.
              </div>
              {asTable.weeks ? (
                <DataTable
                  cols={[
                    { h: 'Week', cell: (r: (typeof weeks)[number]) => r.label },
                    { h: 'Received', num: true, cell: (r) => fmt(r.received) },
                    { h: 'Finished', num: true, cell: (r) => fmt(r.finished) },
                    {
                      h: 'Net',
                      num: true,
                      cell: (r) => {
                        const n = r.received - r.finished;
                        return `${n > 0 ? '+' : ''}${fmt(n)}`;
                      },
                    },
                  ]}
                  rows={weeks}
                  rowKey={(r) => r.short}
                />
              ) : (
                <PairCols pts={weeks} />
              )}
              <NoteBar>
                Net backlog change in range:{' '}
                <b className={net <= 0 ? 'ins-good' : 'ins-warnText'}>
                  {net > 0 ? '+' : ''}
                  {fmt(net)}
                </b>{' '}
                (received minus finished).
                {person !== 'all' && (
                  <>
                    {' '}
                    Finished = <b>{person}</b>&apos;s →Done moves; Received stays team-wide (intake is not
                    owned by one person).
                  </>
                )}
              </NoteBar>
            </section>
          </div>

          <section className="ins-card">
            <div className="ins-cardhead">
              <h2>Stuck projects</h2>
              <span className="ins-spacer" />
              <span className="ins-flabel">
                {stuckRows.length > stuckShown.length
                  ? `showing ${stuckShown.length} of ${stuckRows.length}`
                  : `${stuckRows.length} project(s)`}
              </span>
            </div>
            <div className="ins-cap">
              Open projects by days in current status. “≥” = the status change predates the activity log, so
              days count from project creation (a lower bound).
            </div>
            <DataTable
              cols={stuckCols}
              rows={stuckShown}
              rowKey={(r) => r.id}
              empty="Nothing stuck for this filter 🎉"
            />
            <NoteBar>
              Warning pill at <b>14+ days</b>, critical at <b>30+</b>. Hold / Sonnen / Enphase are hidden
              unless toggled on in the filter row.
            </NoteBar>
          </section>

          <div className="ins-teamRow">
            <section className="ins-card ins-teamPerfCard">
              <div className="ins-cardhead">
                <h2>Team performance</h2>
              </div>
              <div className="ins-cap">
                Share of →Done moves per person in range (SOW Bot and unassigned excluded — same activity-log
                source as the Team table).
              </div>
              <Donut
                rows={perfRows.filter((r) => r.toDone > 0).map((r) => ({ label: r.name, value: r.toDone }))}
                centerValue={totalFinished}
                centerLabel="FINISHED"
              />
              <h3 className="ins-tpSubhead">Throughput leaderboard</h3>
              <TeamBars
                rows={[...perfRows]
                  .sort((a, b) => b.toDone - a.toDone)
                  .map((r) => ({ label: r.name, value: r.toDone, moves: r.moves, actions: r.actions }))}
              />
              <div className="ins-teamTotals">
                {[
                  { v: fmt(totalFinished), l: 'Total finished' },
                  { v: (totalFinished / weeksSpan).toFixed(1), l: 'Avg finished / week' },
                  { v: fmt(activeMembers), l: 'Active members' },
                  {
                    v: (activeMembers ? totalActions / activeMembers : 0).toFixed(1),
                    l: 'Actions / member',
                  },
                ].map((t) => (
                  <div className="ins-tt" key={t.l}>
                    <span className="ins-ttval">{t.v}</span>
                    <span className="ins-ttlbl">{t.l}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="ins-card ins-teamTableCard">
              <div className="ins-cardhead">
                <h2>Team</h2>
                <span className="ins-spacer" />
                {chartToggle('team', 'Chart')}
              </div>
              <div className="ins-cap">
                Assigned columns are today&apos;s board; action columns count the selected range from the
                activity log. Spark = actions per day.
              </div>
              {asTable.team ? (
                <Cols
                  pts={dayKeys.map((d) => ({
                    label: dShort(d),
                    short: dShort(d),
                    value: teamRows.reduce((s, r) => s + (r.perDay[d] ?? 0), 0),
                  }))}
                  unit="actions"
                />
              ) : (
                <DataTable
                  cols={[
                    { h: 'Person', cell: (r: (typeof teamRows)[number]) => r.name },
                    { h: 'Open (today)', num: true, cell: (r) => fmt(r.open) },
                    { h: 'Done (today)', num: true, cell: (r) => fmt(r.done) },
                    { h: 'Status moves', num: true, cell: (r) => fmt(r.moves) },
                    { h: '→ Done', num: true, cell: (r) => fmt(r.toDone) },
                    { h: 'Updates', num: true, cell: (r) => fmt(r.updates) },
                    { h: 'All actions', num: true, cell: (r) => fmt(r.total) },
                    {
                      h: 'Activity',
                      cell: (r) => (
                        <Sparkline vals={dayKeys.map((d) => r.perDay[d] ?? 0)} label={r.name} />
                      ),
                    },
                  ]}
                  rows={teamRows}
                  rowKey={(r) => r.name}
                  rowClass={(r) => (r.quiet ? 'ins-botrow' : undefined)}
                />
              )}
              <NoteBar>
                “Unassigned” is a board gap, not a person. <b>SOW Bot</b> is listed separately — do not rank
                it against humans. Actor spellings are normalised (Ya’rob = Yarob).
              </NoteBar>
            </section>
          </div>

          <div className="ins-grid2">
            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>Blockers (SOW Bot notes)</h2>
                <span className="ins-spacer" />
                {chartToggle('blk')}
              </div>
              <div className="ins-cap">
                Keyword classification of the latest bot note&apos;s <i>Blockers</i> bullet per project —
                heuristic, free text underneath. One project can hit several categories.
              </div>
              {asTable.blk ? (
                <DataTable
                  cols={[
                    { h: 'Category', cell: (r: { label: string; value: number }) => r.label },
                    { h: 'Projects', num: true, cell: (r) => fmt(r.value) },
                    {
                      h: 'Examples',
                      cell: (r) => (ins.blockers.examples[r.label] ?? []).join(', '),
                    },
                  ]}
                  rows={blockerRows}
                  rowKey={(r) => r.label}
                />
              ) : (
                <Donut rows={blockerRows} centerLabel="signals flagged" empty="No bot notes to classify" />
              )}
              <NoteBar>
                <span className="ins-chips">
                  <span className="ins-chip">
                    All clear <b>{fmt(ins.blockers.ok)}</b>
                  </span>
                  <span className="ins-chip">
                    Other / unclassified <b>{fmt(ins.blockers.other)}</b>
                  </span>
                  <span className="ins-chip">
                    Not assessed (no Blockers bullet — Hold SF-check notes){' '}
                    <b>{fmt(ins.blockers.unknown)}</b>
                  </span>
                </span>
              </NoteBar>
            </section>

            <section className="ins-card">
              <div className="ins-cardhead">
                <h2>SOW Bot activity</h2>
                <span className="ins-spacer" />
                {chartToggle('bot')}
              </div>
              <div className="ins-cap">Notes written per day (the range filter applies).</div>
              {asTable.bot ? (
                <DataTable
                  cols={[
                    { h: 'Day', cell: (r: { label: string; value: number }) => r.label },
                    { h: 'Notes', num: true, cell: (r) => fmt(r.value) },
                  ]}
                  rows={notePts}
                  rowKey={(r) => r.label}
                />
              ) : (
                <Cols pts={notePts} unit="notes" everyN={1} />
              )}
              <div className="ins-chips ins-botchips">
                <span className="ins-chip">
                  Notes <b>{fmt(ins.totals.botNotes)}</b>
                </span>
                <span className="ins-chip">
                  Projects covered <b>{fmt(ins.totals.botNoteProjects)}</b>
                </span>
                <span className="ins-chip">
                  Edited later <b>{fmt(ins.totals.editedNotes)}</b>
                </span>
              </div>
              <NoteBar>
                Bot RUN history is not persisted anywhere (only a 1-hour rate-limit trace), so “runs per day”
                would need a small <code>botruns</code> log.
              </NoteBar>
            </section>
          </div>

          <footer className="ins-prov">
            <b>Provenance:</b> the board in this browser — {fmt(ins.totals.projects)} projects,{' '}
            {fmt(ins.activityWindow.entries)} activity entries, {fmt(ins.totals.updates)} updates,{' '}
            {fmt(ins.totals.botNotes)} SOW Bot notes. The activity log is capped at{' '}
            {fmt(ins.activityWindow.cap)} entries
            {ins.activityWindow.from
              ? ` and currently reaches back to ${fmtDM(ins.activityWindow.from.slice(0, 10))}`
              : ''}
            , so anything measured from it (→Done moves, days in status) covers that window only. Counts taken
            from the rows themselves (stage, status, createdAt) are complete.
            <br />
            <b>Would need new logging:</b> daily stage snapshots (the stage trend), an activity archive
            (turnaround beyond the window), and a bot-run log.
          </footer>
        </>
      )}
    </div>
  );
}

/** Same geometry as the loaded screen: header, five tiles, two card rows. */
function InsightsSkeleton() {
  return (
    <div className="insightsRoot">
      <SkeletonStatus message="Loading insights…">
        <header className="ins-header">
          <div className="ins-titleblock">
            <Bone style={{ width: 220, height: 34, borderRadius: 8 }} />
            <Bone style={{ width: 280, height: 12, marginBlockStart: 8 }} />
          </div>
        </header>
        <div className="ins-kpis ins-todayKpis">
          {[0, 1, 2, 3, 4].map((i) => (
            <div className="ins-tile" key={i}>
              <Bone style={{ width: '60%', height: 11 }} />
              <Bone style={{ width: '45%', height: 34, marginBlockStart: 8, borderRadius: 8 }} />
              <Bone style={{ width: '80%', height: 11, marginBlockStart: 8 }} />
            </div>
          ))}
        </div>
        <div className="ins-grid2">
          {[0, 1].map((i) => (
            <section className="ins-card" key={i}>
              <Bone style={{ width: '35%', height: 18, borderRadius: 8 }} />
              <Bone style={{ width: '70%', height: 11, marginBlockStart: 8 }} />
              <Bone style={{ width: '100%', height: 140, marginBlockStart: 14, borderRadius: 10 }} />
            </section>
          ))}
        </div>
      </SkeletonStatus>
    </div>
  );
}
