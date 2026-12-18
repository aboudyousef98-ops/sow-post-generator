// Mobile History (2026-12-18, phone parity 1.8): the posted records, newest
// first, with a read-only review and "Copy again". Until now the phone told
// people a posted draft "lives in History" and had no History to look at.
//
// Mirrors the web's HistoryTab, minus what only makes sense on a wide screen
// (export/import JSON, the multi-column table and its sort/filter bar). The web
// offers NO delete/duplicate/reopen on a posted record, so neither does this —
// "Copy again" is the whole action set. Like the web it runs NO note check on
// copy-again: the post already went out, and it copies the FROZEN finalText /
// finalHtml (lib/slackCopy.copyPosted).

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import { isoToUs } from '../lib/dates';
import { applyQuery, defaultQuery } from '../lib/listQuery';
import { copyPosted, postedCopyParts } from '../lib/slackCopy';
import MobileAccountButton from './MobileAccount';
import type { PostRecord, Settings } from '../types';

export const LEVEL_PILL: Record<number, { bg: string; fg: string }> = {
  1: { bg: '#6baa3d', fg: '#1a1a1a' },
  2: { bg: '#f2b32b', fg: '#1a1a1a' },
  3: { bg: '#e8792b', fg: '#fff' },
  4: { bg: '#c1121f', fg: '#fff' },
};

/** A phone should not render thousands of cards: first page + "Show older". */
export const HISTORY_PAGE = 30;

interface Props {
  /** Every record in the store — filtered here exactly like App's `history`. */
  records: PostRecord[];
  settings: Settings;
  /** The Drafts | History switch, rendered inside this screen's header. */
  switcher: ReactNode;
  /**
   * Show the skeleton instead of the list. The phone has no "records still
   * loading" signal today (App loads the store synchronously from localStorage
   * and then merges the server copy in place), so this defaults to false; a
   * real signal would be the first-sync-pending flag from App's initial pull.
   */
  loading?: boolean;
  toast: (text: string) => void;
}

function postedDate(r: PostRecord): string {
  return r.postedAt ? new Date(r.postedAt).toLocaleDateString() : '—';
}

function ListSkeleton() {
  return (
    <SkeletonStatus message="Loading history…">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="m-card m-pad" style={{ marginBlockEnd: 12 }}>
          <Bone style={{ inlineSize: '55%', blockSize: 16 }} />
          <Bone style={{ inlineSize: '80%', blockSize: 12, marginBlockStart: 10 }} />
          <Bone style={{ inlineSize: '35%', blockSize: 12, marginBlockStart: 10 }} />
        </div>
      ))}
    </SkeletonStatus>
  );
}

function ReviewSkeleton() {
  return (
    <SkeletonStatus message="Loading the post…">
      <div className="m-card m-pad">
        {[90, 75, 85, 60, 80, 45].map((w, i) => (
          <Bone key={i} style={{ inlineSize: `${w}%`, blockSize: 12, marginBlockStart: i ? 10 : 0 }} />
        ))}
      </div>
    </SkeletonStatus>
  );
}

export default function MobileHistory({ records, settings, switcher, loading = false, toast }: Props) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(HISTORY_PAGE);

  // Same filter + order as App's `history` (posted, not deleted, newest posted
  // first), then the web's own search over customer / region / address / …
  const history = useMemo(
    () =>
      records
        .filter((r) => r.status === 'posted' && !r.deletedAt)
        .sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? '')),
    [records],
  );
  const shown = useMemo(
    () => applyQuery(history, { ...defaultQuery('posted'), text: search }),
    [history, search],
  );

  // A new search starts from the first page again.
  useEffect(() => setLimit(HISTORY_PAGE), [search]);

  const open = openId ? history.find((r) => r.id === openId) : undefined;

  const copy = async (rec: PostRecord, rich: boolean) => {
    try {
      await copyPosted(rec, settings, rich);
      toast(rich ? 'Copied. Paste into Slack, then re-type the @mentions if they appear as plain text.' : 'Plain text copied.');
    } catch {
      toast('Could not copy to the clipboard.');
    }
  };

  if (open || (openId && loading)) {
    return (
      <div className="m-screen">
        <header className="m-head m-head-nav">
          <button className="m-back" onClick={() => setOpenId(null)}>
            <span>‹</span>History
          </button>
          <span className="m-head-title">{open?.sf.customerName || 'Untitled post'}</span>
        </header>
        <div className="m-list-scroll m-review-scroll">
          {loading || !open ? (
            <ReviewSkeleton />
          ) : (
            <>
              <div className="m-card">
                <div className="m-card-strip">
                  <span>Posted {open.postedAt ? new Date(open.postedAt).toLocaleString() : ''}</span>
                </div>
                <pre className="m-preview">{postedCopyParts(open, settings).text}</pre>
              </div>
            </>
          )}
        </div>
        {open && !loading && (
          <div className="m-pinned-bar">
            <button className="m-btn-orange" onClick={() => void copy(open, true)}>
              Copy again
            </button>
            <button className="m-btn-ghost" onClick={() => void copy(open, false)}>
              Copy plain text
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="m-screen">
      <header className="m-head">
        <div className="m-head-row">
          <h1>Drafts</h1>
          <span className="m-head-sub">{history.length} posted</span>
          <span className="m-spacer" />
          <MobileAccountButton />
        </div>
        {switcher}
        {!loading && history.length > 0 && (
          <input
            type="search"
            className="m-search"
            placeholder="Search customer, region, address…"
            aria-label="Search history"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
      </header>
      <div className="m-list-scroll">
        {loading ? (
          <ListSkeleton />
        ) : history.length === 0 ? (
          <p className="m-empty">Nothing posted yet. Posts you mark as posted show up here.</p>
        ) : shown.length === 0 ? (
          <p className="m-empty">No posted post matches “{search.trim()}”.</p>
        ) : (
          <>
            {shown.slice(0, limit).map((r) => (
              <button key={r.id} className="m-card m-draft-card" onClick={() => setOpenId(r.id)}>
                <div className="m-draft-top">
                  <span className={`m-draft-name ${r.sf.customerName ? '' : 'muted'}`}>
                    {r.sf.customerName || 'Untitled'}
                  </span>
                  <span
                    className="m-level-pill"
                    style={{ background: LEVEL_PILL[r.level].bg, color: LEVEL_PILL[r.level].fg }}
                  >
                    L{r.level}
                  </span>
                </div>
                <div className="m-draft-meta">
                  {[r.sf.region, r.author].filter(Boolean).join(' · ')} · Install{' '}
                  {r.sf.installScheduledDate ? isoToUs(r.sf.installScheduledDate) : '—'}
                </div>
                <div className="m-draft-bottom">
                  <span className="m-draft-edited">Posted {postedDate(r)}</span>
                  <span className="m-spacer" />
                  <span className="m-chev">›</span>
                </div>
              </button>
            ))}
            {shown.length > limit && (
              <button className="m-btn-ghost" onClick={() => setLimit((n) => n + HISTORY_PAGE)}>
                Show older ({shown.length - limit} more)
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
