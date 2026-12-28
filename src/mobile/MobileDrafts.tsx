// Mobile Drafts (iPhone design handoff 2026-10-06): card list → review screen
// with a readiness checklist, the real Slack preview (buildPostText), and a
// pinned "Copy for Slack / Mark posted" bar. Editing fields stays a desktop
// Compose job — the phone is for reviewing and shipping.
//
// 2026-12-18 (phone parity 1.7 / 1.8): Copy for Slack now runs the same
// pre-post note check as the web and copies rich text + plain text
// (lib/slackCopy.ts), and a "Drafts | History" switch opens MobileHistory.

import MobileAccountButton from './MobileAccount';
import {
  DEFAULT_DAY_START_MIN,
  DEFAULT_WORKDAY_HOURS,
  fmtClockAmPm,
  fmtDur,
  layoutDays,
  planTotals,
} from '../lib/implementationPlan';
import { useEffect, useRef, useState } from 'react';
import type { Ahj, PostRecord, Settings } from '../types';
import { matchAhj } from '../lib/ahj';
import { isoToUs, relativeTime } from '../lib/dates';
import { LEVEL_NAMES } from '../lib/classify';
import { buildPostText, missingRequired } from '../lib/template';
import BottomSheet from './BottomSheet';
import MobileHistory, { LEVEL_PILL } from './MobileHistory';
import { buildPostHtml } from '../lib/template';
import { copyRichGated, noteCheckStamp, runNoteCheck } from '../lib/slackCopy';
import type { NoteHit } from '../lib/noteMatch';

interface Props {
  drafts: PostRecord[]; // live drafts, newest first (App's allDrafts)
  settings: Settings;
  ahjs: Ahj[];
  /** Id of the draft to open directly (from the Board's Post cell), consumed once. */
  openId: string | null;
  onOpenConsumed: () => void;
  markPostedById: (id: string) => void;
  duplicateDraft: (id: string) => void;
  deleteRecord: (id: string) => void;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
  /** Every record (History reads the posted ones). Optional: no History rows without it. */
  records?: PostRecord[];
  /** A "Open History" toast action asks for the History segment, consumed once. */
  openHistory?: boolean;
  onHistoryConsumed?: () => void;
  /** Skeleton for History while records are still loading (no such signal exists yet). */
  historyLoading?: boolean;
  /**
   * Saves the confirmed note-check stamp on the record (the web does this via
   * its `update`). Optional: without it the copy still works, only the audit
   * trail on the record is skipped.
   */
  stampNoteCheck?: (id: string, stamp: NonNullable<PostRecord['noteCheck']>) => void;
}

export default function MobileDrafts({
  drafts,
  settings,
  ahjs,
  openId,
  onOpenConsumed,
  markPostedById,
  duplicateDraft,
  deleteRecord,
  toast,
  records = [],
  openHistory = false,
  onHistoryConsumed,
  historyLoading = false,
  stampNoteCheck,
}: Props) {
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [segment, setSegment] = useState<'drafts' | 'history'>('drafts');
  // Pre-post note check (_PLAN_note_check.md), phone edition: the warning is a
  // bottom sheet; the copy button inside it is its own tap, so it is always
  // inside a user gesture.
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState<{
    recordId: string;
    text: string;
    html: string;
    hits: NoteHit[];
    source: 'ai' | 'keyword';
  } | null>(null);
  const currentIdRef = useRef<string | null>(currentId);
  currentIdRef.current = currentId;

  useEffect(() => {
    setPending(null);
  }, [currentId]);

  // A board "Open draft" tap lands here with the draft preselected.
  useEffect(() => {
    if (openId) {
      setCurrentId(openId);
      onOpenConsumed();
    }
  }, [openId, onOpenConsumed]);

  // "Open History" on the 'lives in History' toast (see MobileApp).
  useEffect(() => {
    if (openHistory) {
      setCurrentId(null);
      setSegment('history');
      onHistoryConsumed?.();
    }
  }, [openHistory, onHistoryConsumed]);

  const current = currentId ? drafts.find((d) => d.id === currentId) : undefined;

  const switcher = (
    <div className="m-segment bordered" role="tablist" aria-label="Drafts or History">
      <button role="tab" aria-selected={segment === 'drafts'} className={segment === 'drafts' ? 'on' : ''} onClick={() => setSegment('drafts')}>
        Drafts
      </button>
      <button role="tab" aria-selected={segment === 'history'} className={segment === 'history' ? 'on' : ''} onClick={() => setSegment('history')}>
        History
      </button>
    </div>
  );

  if (!current && segment === 'history') {
    return <MobileHistory records={records} settings={settings} switcher={switcher} loading={historyLoading} toast={toast} />;
  }

  if (!current) {
    return (
      <div className="m-screen">
        <header className="m-head">
          <div className="m-head-row">
            <h1>Drafts</h1>
            <span className="m-head-sub">{drafts.length} in progress · saved automatically</span>
            <span className="m-spacer" />
            <MobileAccountButton />
          </div>
          {switcher}
        </header>
        <div className="m-list-scroll">
          {drafts.length === 0 && <p className="m-empty">No drafts — start one on desktop Compose.</p>}
          {drafts.map((d) => {
            const missing = missingRequired(d);
            const ready = missing.length === 0;
            return (
              <button key={d.id} className="m-card m-draft-card" onClick={() => setCurrentId(d.id)}>
                <div className="m-draft-top">
                  <span className={`m-draft-name ${d.sf.customerName ? '' : 'muted'}`}>
                    {d.sf.customerName || 'Untitled draft'}
                  </span>
                  <span
                    className="m-level-pill"
                    style={{ background: LEVEL_PILL[d.level].bg, color: LEVEL_PILL[d.level].fg }}
                  >
                    L{d.level}
                  </span>
                </div>
                <div className="m-draft-meta">
                  {[d.sf.region, d.author].filter(Boolean).join(' · ')} · Install{' '}
                  {d.sf.installScheduledDate ? isoToUs(d.sf.installScheduledDate) : '—'}
                </div>
                <div className="m-draft-bottom">
                  <span className={`m-ready ${ready ? 'ok' : 'warn'}`}>
                    <span className="m-ready-dot" />
                    {ready
                      ? 'Ready'
                      : missing.length === 1
                        ? `Missing ${missing[0].toLowerCase()}`
                        : `Missing ${missing.length} fields`}
                  </span>
                  <span className="m-spacer" />
                  <span className="m-draft-edited">{relativeTime(d.updatedAt)}</span>
                  <span className="m-chev">›</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const missing = missingRequired(current);
  const ready = missing.length === 0;
  const ahjMatch = matchAhj(current.sf.jurisdiction, ahjs);
  const postText = buildPostText(current, settings, ahjs);

  const checks: { label: string; done: boolean }[] = [
    { label: 'Customer name', done: !missing.includes('Customer name') },
    { label: 'Jurisdiction', done: !missing.includes('Jurisdiction') },
    { label: 'Site address', done: !missing.includes('Site address') },
    { label: `Level ${current.level} chosen · ${LEVEL_NAMES[current.level]}`, done: true },
    {
      label: ahjMatch ? `${ahjMatch.ahj.name} requirements on file` : 'No AHJ board on file',
      done: true,
    },
  ];

  const html = buildPostHtml(current, settings, ahjs);

  const copiedToast = () =>
    toast('Copied. Paste into Slack, then re-type the @mentions if they appear as plain text.');

  // Same rules as the web's copyForSlack (lib/slackCopy.runNoteCheck): if the
  // check has nothing to say the copy happens straight away from this one tap.
  //
  // iOS Safari only lets a clipboard write start inside the tap's gesture, and
  // the check is a network call. So the ClipboardItem is created HERE,
  // synchronously, before any await, with promise-valued parts that resolve
  // only if the check comes back clear (copyRichGated). If it finds notes the
  // parts reject, nothing is copied, and the warning sheet opens; its own
  // button is a fresh tap that writes with an already-open gate.
  const copySlack = async () => {
    if (!ready) {
      toast(`Fill in: ${missing.join(', ')} first.`);
      return;
    }
    if (checking) return;
    const targetId = current.id;
    const targetText = postText;
    const targetHtml = html;
    setChecking(true);
    const check = runNoteCheck(current, targetText, ahjs);
    const result = await copyRichGated(targetHtml, targetText, check.then((o) => o.kind === 'clear'));
    setChecking(false);
    if (currentIdRef.current !== targetId) return;
    if (result === 'copied') copiedToast();
    else if (result === 'failed') toast('Could not copy to the clipboard.');
    else {
      const o = await check;
      if (currentIdRef.current !== targetId) return;
      if (o.kind === 'hits') {
        setPending({ recordId: targetId, text: targetText, html: targetHtml, hits: o.hits, source: o.source });
      }
    }
  };

  const confirmAndCopy = async () => {
    if (!pending || pending.recordId !== current.id) return;
    const { hits, source, html: targetHtml, text: targetText } = pending;
    // The write starts first (inside this tap); the stamp is bookkeeping.
    const done = copyRichGated(targetHtml, targetText, Promise.resolve(true));
    stampNoteCheck?.(current.id, noteCheckStamp(current, targetText, hits, source));
    setPending(null);
    if ((await done) === 'copied') copiedToast();
    else toast('Could not copy to the clipboard.');
  };

  return (
    <div className="m-screen">
      <header className="m-head m-head-nav">
        <button className="m-back" onClick={() => setCurrentId(null)}>
          <span>‹</span>Drafts
        </button>
        <span className="m-head-title">{current.sf.customerName || 'Untitled draft'}</span>
        <button className="m-more" onClick={() => setMoreOpen(true)}>
          ···
        </button>
      </header>

      <div className="m-list-scroll m-review-scroll">
        <div className="m-card m-pad">
          <div className="m-review-ready">
            <span className={`m-review-mark ${ready ? 'ok' : 'warn'}`}>{ready ? '✓' : missing.length}</span>
            <div>
              <div className="m-review-title">
                {ready ? 'Ready to post' : `${missing.length} thing${missing.length === 1 ? '' : 's'} before posting`}
              </div>
              <div className="m-review-sub">
                {ready ? 'Every required field is filled' : `Missing: ${missing.join(', ')}`}
              </div>
            </div>
          </div>
          <ul className="m-checklist">
            {checks.map((c) => (
              <li key={c.label} className={c.done ? 'done' : ''}>
                <span className="m-check-ring">{c.done ? '✓' : ''}</span>
                <span>{c.label}</span>
                {!c.done && <span className="m-check-action">Fill in on desktop</span>}
              </li>
            ))}
          </ul>
        </div>

        {(current.implementationPlan?.items?.length ?? 0) > 0 && (() => {
          /* Implementation Plan — READ-ONLY on the phone (Aboud 2026-12-29):
             the phone reviews, Compose edits. Same lib as the desktop card. */
          const plan = current.implementationPlan!;
          const items = plan.items!;
          const dayStart = plan.dayStartMin ?? DEFAULT_DAY_START_MIN;
          const wdH = plan.workdayHours ?? DEFAULT_WORKDAY_HOURS;
          const totals = planTotals(items, wdH * 60)!;
          const days = layoutDays(items, wdH * 60);
          return (
            <div className="m-card m-pad m-implplan">
              <div className="m-card-strip">
                <span>Implementation plan</span>
                <span className="m-implplan-totals num">
                  {fmtDur(totals.totalMin / 60)} · {totals.crewDays} crew-days · {totals.days} day{totals.days === 1 ? '' : 's'}
                </span>
              </div>
              <ol className="m-implplan-list num">
                {items.map((it) => (
                  <li key={it.id}>
                    <span className={`m-implplan-dot cat-${it.cat}`} aria-hidden="true" />
                    <span className="m-implplan-name">{it.label}</span>
                    <span className="m-implplan-dur">{fmtDur(it.hours)}</span>
                  </li>
                ))}
              </ol>
              <div className="m-implplan-days num">
                {days.map((segs, d) => {
                  const used = segs[segs.length - 1].startMin + segs[segs.length - 1].lenMin;
                  return (
                    <div key={d} className="m-implplan-day">
                      <div className="m-implplan-dayhead">
                        <b>Day {d + 1}</b> {fmtClockAmPm(dayStart)} to {fmtClockAmPm(dayStart + used)} · {fmtDur(used / 60)}
                      </div>
                      <div className="m-implplan-strip">
                        {segs.map((seg, i) => (
                          <span
                            key={i}
                            className={`m-implplan-seg cat-${seg.item.cat}`}
                            style={{ left: `${(seg.startMin / (wdH * 60)) * 100}%`, width: `${(seg.lenMin / (wdH * 60)) * 100}%` }}
                            title={`${seg.item.label} · ${fmtDur(seg.lenMin / 60)}`}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="m-implplan-note">Planned on desktop Compose · estimates vs timesheets after install</div>
            </div>
          );
        })()}

        <div className="m-card">
          <div className="m-card-strip">
            <span>Slack preview</span>
          </div>
          <pre className="m-preview">{postText}</pre>
        </div>
      </div>

      <div className="m-pinned-bar">
        <button className="m-btn-orange" style={{ opacity: ready ? 1 : 0.55 }} disabled={checking} onClick={() => void copySlack()}>
          {checking ? 'Checking notes…' : 'Copy for Slack'}
        </button>
        <button
          className="m-btn-ghost"
          style={{ opacity: ready ? 1 : 0.55 }}
          onClick={() => {
            if (!ready) {
              toast(`Fill in: ${missing.join(', ')} first.`);
              return;
            }
            markPostedById(current.id);
            setCurrentId(null);
          }}
        >
          Mark posted
        </button>
      </div>

      {pending && (
        <BottomSheet
          title={`Before posting — ${pending.hits.length} note${pending.hits.length === 1 ? '' : 's'} may apply`}
          onClose={() => setPending(null)}
        >
          {pending.source === 'keyword' && (
            <p className="m-empty">⚠ AI unavailable — showing keyword matches only. The list may be less precise.</p>
          )}
          <ul className="m-checklist">
            {pending.hits.map((h) => (
              <li key={h.noteId}>
                <span>
                  <strong>{h.text}</strong>
                  <br />
                  <span className="m-head-sub">{h.board}</span>
                  <br />
                  <span className="m-head-sub">{h.why}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="m-sheet-list">
            <button className="m-sheet-item strong" onClick={() => void confirmAndCopy()}>
              Confirm and copy to Slack
            </button>
            <button className="m-sheet-item" onClick={() => setPending(null)}>
              Go back and fix
            </button>
          </div>
        </BottomSheet>
      )}

      {moreOpen && (
        <BottomSheet title="More" sub={current.sf.customerName || 'Untitled draft'} onClose={() => setMoreOpen(false)}>
          <div className="m-sheet-list">
            <button
              className="m-sheet-item"
              onClick={() => {
                setMoreOpen(false);
                if (!ready) {
                  toast(`Fill in: ${missing.join(', ')} first.`);
                  return;
                }
                void navigator.clipboard.writeText(postText).then(
                  () => toast('Plain text copied.'),
                  () => toast('Could not copy.'),
                );
              }}
            >
              Copy plain text
            </button>
            <button
              className="m-sheet-item"
              onClick={() => {
                setMoreOpen(false);
                duplicateDraft(current.id);
              }}
            >
              Duplicate draft
            </button>
            <button
              className="m-sheet-item danger"
              onClick={() => {
                setMoreOpen(false);
                setCurrentId(null);
                deleteRecord(current.id);
              }}
            >
              Delete draft
            </button>
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
