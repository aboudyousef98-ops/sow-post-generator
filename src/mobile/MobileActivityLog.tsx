// The BODY of the phone's "Activity" bottom sheet — a read-only list of one
// project's change history, newest first (phone-parity audit item 1.5,
// 2026-12-18). Until now the phone showed only the latest entry in a toast.
// No per-entry undo: that is web-only by the plan.
//
// Wording comes from board/ActivityModal's exported ACTION_TEXT, so the two
// logs cannot drift apart.
// Like the web modal this renders only what `board.activity` holds in memory
// — the web does not fetch older history for this list either.

import { useState } from 'react';
import { ACTION_TEXT } from '../board/ActivityModal';
import { AuthorAvatar } from '../board/SowBotAvatar';
import type { BoardProject, BoardState } from '../board/types';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import { fieldLabel } from '../lib/board';
import { relativeTime } from '../lib/dates';

const PAGE = 50;

const initials = (n: string) =>
  (n || '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

export function ActivityLogSkeleton() {
  return (
    <SkeletonStatus message="Loading activity…">
      <div className="m-act-list">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="m-act-row">
            <Bone style={{ inlineSize: 22, blockSize: 22, borderRadius: '50%', flex: '0 0 22px' }} />
            <div className="m-act-body">
              <Bone style={{ inlineSize: '85%', blockSize: 12 }} />
              <Bone style={{ inlineSize: '35%', blockSize: 10, marginBlockStart: 6 }} />
            </div>
          </div>
        ))}
      </div>
    </SkeletonStatus>
  );
}

export default function MobileActivityLog({
  project,
  board,
  loading = false,
}: {
  project: BoardProject;
  board: Pick<BoardState, 'activity'>;
  loading?: boolean;
}) {
  const [shown, setShown] = useState(PAGE);
  if (loading) return <ActivityLogSkeleton />;

  // Sorted here too: the log is prepended in practice, but a merge from the
  // server need not keep that order.
  const entries = (board.activity ?? [])
    .filter((a) => a.projectId === project.id)
    .sort((a, b) => b.at.localeCompare(a.at));
  const visible = entries.slice(0, shown);

  return (
    <div className="m-act-list">
      {entries.length === 0 && <p className="m-sheet-hint">No recorded activity yet.</p>}
      {visible.map((e) => {
        const changes = e.action === 'update' ? Object.entries(e.changes ?? {}) : [];
        return (
          <div key={e.id} className="m-act-row">
            <AuthorAvatar by={e.actor ?? ''} initials={initials(e.actor)} className="m-upd-avatar" />
            <div className="m-act-body">
              <div>
                <strong>{e.actor || 'Unknown'}</strong>{' '}
                {changes.length === 0 ? (
                  <span>{ACTION_TEXT[e.action] ?? e.action}</span>
                ) : (
                  changes.map(([key, c], i) => (
                    <span key={key}>
                      {i > 0 && ' · '}
                      {fieldLabel(key)}: <span className="m-act-old">{c.old}</span> → <b>{c.new}</b>
                    </span>
                  ))
                )}
              </div>
              <div className="m-act-when">
                {relativeTime(e.at)} · {new Date(e.at).toLocaleString()}
              </div>
            </div>
          </div>
        );
      })}
      {entries.length > shown && (
        <button type="button" className="m-upd-btn m-act-more" onClick={() => setShown((n) => n + PAGE)}>
          Show older ({entries.length - shown})
        </button>
      )}
    </div>
  );
}
