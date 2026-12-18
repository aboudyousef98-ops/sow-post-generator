// The BODY of the phone's Updates bottom sheet (the parent keeps the
// <BottomSheet title="Updates"> wrapper). Phone-parity audit item 1.4,
// 2026-12-18: the sheet could post and delete but not edit your own update or
// reply, so a thread started on the web could not be answered from a phone.
//
// Every rule here is copied from board/UpdatesPanel (the web thread), not
// invented: who may edit (author only — `u.by === me`, admin included, SOW
// Bot's notes are editable only by an account named like the bot), who may
// delete (author or admin), edits through lib/updates.editUpdate with
// mentions recomputed against the OLD text (mentionsIn(…, previous)), replies
// through newReply (one level deep, oldest-first under a newest-first root),
// and text drawn by <RichText linkLabels mentions> exactly as the web does.
// Every write leaves through the ONE onPutUpdate callback, so the parent's
// putUpdateHere keeps logging update-post / update-edit / update-delete.

import { useRef, useState } from 'react';
import type { BoardProject, BoardState, ProjectUpdate, UpdateKind } from '../board/types';
import { AuthorAvatar } from '../board/SowBotAvatar';
import FormatToolbar from '../components/FormatToolbar';
import MentionTextarea from '../components/MentionTextarea';
import RichText from '../components/RichText';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import { relativeTime } from '../lib/dates';
import { botRequestStates, mentionsIn, withMentions, type MentionOption } from '../lib/mentions';
import { deleteUpdate, editUpdate, newReply, newUpdate, threadRoots } from '../lib/updates';

// Same labels as the web panel's KIND_BADGE.
const KIND_BADGE: Partial<Record<UpdateKind, string>> = {
  rating: 'Rating reason',
  'pending-info': 'Missing info',
  status: 'Status reason',
};

const initials = (n: string) =>
  (n || '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

interface Props {
  project: BoardProject;
  board: Pick<BoardState, 'updates' | 'activity'>;
  /** Upsert one update. The parent writes it (MobileBoard.putUpdateHere). */
  onPutUpdate: (u: ProjectUpdate) => void;
  /** Display name of the signed-in user (`by` on everything written). */
  me: string;
  isAdmin: boolean;
  /** What the parent passes to mentionRoster(). */
  mentionRoster: MentionOption[];
  /** No composer, no Edit / Reply / Delete (archived row, no permission). */
  readOnly?: boolean;
  /** Render the skeleton instead of the thread. */
  loading?: boolean;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
}

export function UpdatesThreadSkeleton() {
  // Same geometry as one thread item: head line, two text lines.
  return (
    <SkeletonStatus message="Loading updates…">
      <div className="m-upd-composer">
        <Bone style={{ blockSize: 64, inlineSize: '100%', borderRadius: 8 }} />
      </div>
      <div className="m-upd-thread">
        {[0, 1, 2].map((i) => (
          <div key={i} className="m-upd-item">
            <Bone style={{ inlineSize: '40%', blockSize: 12 }} />
            <Bone style={{ inlineSize: '90%', blockSize: 12, marginBlockStart: 8 }} />
            <Bone style={{ inlineSize: '65%', blockSize: 12, marginBlockStart: 6 }} />
          </div>
        ))}
      </div>
    </SkeletonStatus>
  );
}

export default function MobileUpdatesThread({
  project,
  board,
  onPutUpdate,
  me,
  isAdmin,
  mentionRoster,
  readOnly = false,
  loading = false,
  toast,
}: Props) {
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);

  if (loading) return <UpdatesThreadSkeleton />;

  const thread = threadRoots(board.updates, project.id);

  // Web rule (UpdatesPanel): edit your own, delete your own or any if admin.
  const mayEdit = (u: ProjectUpdate) => !readOnly && u.by === me;
  const mayDelete = (u: ProjectUpdate) => !readOnly && (u.by === me || isAdmin);

  const post = () => {
    const text = draft.trim();
    if (!text) return;
    onPutUpdate(withMentions(newUpdate(project.id, text, me), mentionsIn(text, mentionRoster)));
    setDraft('');
    toast('Update posted.');
  };

  const postReply = (root: ProjectUpdate) => {
    const text = replyDraft.trim();
    if (!text) return;
    onPutUpdate(withMentions(newReply(root, text, me), mentionsIn(text, mentionRoster)));
    setReplyTo(null);
    setReplyDraft('');
    toast('Reply posted.');
  };

  const saveEdit = (u: ProjectUpdate) => {
    const text = editDraft.trim();
    if (!text) return;
    if (text !== u.text) {
      onPutUpdate(withMentions(editUpdate(u, text, me), mentionsIn(text, mentionRoster, u)));
      toast('Update edited.');
    }
    setEditingId(null);
    setEditDraft('');
  };

  const item = (u: ProjectUpdate) => (
    <>
      <div className="m-upd-head">
        <AuthorAvatar by={u.by} initials={initials(u.by)} className="m-upd-avatar" />
        <strong>{u.by}</strong>
        <span className="m-upd-when" title={new Date(u.at).toLocaleString()}>
          {relativeTime(u.at)}
          {u.editedAt && ` · edited ${relativeTime(u.editedAt)}`}
        </span>
        {KIND_BADGE[u.kind] && (
          <span className={`upd-badge upd-badge-${u.kind}`}>
            {KIND_BADGE[u.kind]}
            {u.kind === 'rating' && u.rating ? ` · ${u.rating}★` : ''}
          </span>
        )}
      </div>

      {editingId === u.id ? (
        <div className="m-upd-edit">
          <FormatToolbar taRef={editRef} value={editDraft} onChange={setEditDraft} label="Edit update" />
          <MentionTextarea
            ref={editRef}
            value={editDraft}
            roster={mentionRoster}
            aria-label="Edit update"
            rows={3}
            onValue={setEditDraft}
          />
          <div className="m-upd-actions">
            <button type="button" className="m-upd-btn primary" disabled={!editDraft.trim()} onClick={() => saveEdit(u)}>
              Save
            </button>
            <button type="button" className="m-upd-btn" onClick={() => setEditingId(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <RichText text={u.text} linkLabels mentions={u.mentions?.map((m) => m.label)} />
          {botRequestStates(u, board.activity).map(({ bot, state }) => (
            <p key={bot.handle} className={`mention-chip${state === 'answered' ? ' answered' : ''}`}>
              {state === 'answered' ? `Answered · see ${bot.name} note` : `Waiting for ${bot.name}`}
            </p>
          ))}
          {(mayEdit(u) || mayDelete(u)) && (
            <div className="m-upd-actions">
              {mayEdit(u) && (
                <button
                  type="button"
                  className="m-upd-btn"
                  onClick={() => {
                    setEditingId(u.id);
                    setEditDraft(u.text);
                  }}
                >
                  Edit
                </button>
              )}
              {mayDelete(u) && (
                <button
                  type="button"
                  className="m-upd-btn danger"
                  onClick={() => {
                    onPutUpdate(deleteUpdate(u, me));
                    toast('Update deleted.');
                  }}
                >
                  Delete
                </button>
              )}
            </div>
          )}
        </>
      )}
    </>
  );

  return (
    <>
      {!readOnly && (
        <div className="m-upd-composer">
          <FormatToolbar taRef={composerRef} value={draft} onChange={setDraft} label="New update" />
          <MentionTextarea
            ref={composerRef}
            value={draft}
            roster={mentionRoster}
            aria-label="New update"
            rows={3}
            placeholder="Post an update for the team…  (@ to mention)"
            onValue={setDraft}
          />
          <button type="button" className="m-sheet-primary" disabled={!draft.trim()} onClick={post}>
            Post update
          </button>
        </div>
      )}
      <div className="m-upd-thread">
        {thread.length === 0 && <p className="m-sheet-hint">No updates yet.</p>}
        {thread.map(({ root, replies }) => (
          <div key={root.id} className="m-upd-item">
            {root.deleted ? <p className="m-sheet-hint left">(update deleted)</p> : item(root)}
            {(replies.length > 0 || replyTo === root.id) && (
              <div className="m-upd-replies">
                {replies.map((r) => (
                  <div key={r.id} className="m-upd-reply">
                    {item(r)}
                  </div>
                ))}
                {replyTo === root.id && (
                  <div className="m-upd-reply">
                    <MentionTextarea
                      value={replyDraft}
                      roster={mentionRoster}
                      aria-label="Reply"
                      rows={2}
                      placeholder={`Reply to ${root.deleted ? 'this update' : root.by}…`}
                      autoFocus
                      onValue={setReplyDraft}
                    />
                    <div className="m-upd-actions">
                      <button type="button" className="m-upd-btn primary" disabled={!replyDraft.trim()} onClick={() => postReply(root)}>
                        Post reply
                      </button>
                      <button type="button" className="m-upd-btn" onClick={() => setReplyTo(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {!readOnly && replyTo !== root.id && (
              <button
                type="button"
                className="m-upd-btn"
                onClick={() => {
                  setReplyTo(root.id);
                  setReplyDraft('');
                }}
              >
                <span aria-hidden="true">↩</span> Reply
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
