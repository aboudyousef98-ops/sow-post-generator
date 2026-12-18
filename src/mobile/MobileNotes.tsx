// Mobile SOW General Notes (Phase 2.1): the ONE shared notes panel, no board
// picker (mirrors components/SowNotesTab). The first note ever creates the
// board with SOW_NOTES_ID (lib/ahj.addGeneralNote — the same helper the web
// uses). Export PDF and the formatting toolbar stay desktop.

import { useState, type ReactNode } from 'react';
import type { Ahj, AhjPost } from '../types';
import { addGeneralNote, boardsOfKind, editPostText, livePosts } from '../lib/ahj';
import MobileAccountButton from './MobileAccount';
import { EditPostSheet, PostCard, RequirementsBoardSkeleton, initials } from './MobileReqParts';

interface Props {
  /** The general-kind boards, as of this render. */
  ahjs: Ahj[];
  /** The general-kind boards RIGHT NOW (see MobileAhj.Props.getSlice). */
  getSlice: () => Ahj[];
  setSlice: (next: Ahj[]) => void;
  me: string;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
  switcher?: ReactNode;
  loading?: boolean;
}

export default function MobileNotes({ ahjs, getSlice, setSlice, me, toast, switcher, loading = false }: Props) {
  const [composer, setComposer] = useState('');
  const [flashId, setFlashId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AhjPost | null>(null);

  // First live general board wins, like the web.
  const board = boardsOfKind(ahjs, 'general').find((b) => !b.deleted);
  const notes = board ? livePosts(board) : [];

  const latestBoardId = () => boardsOfKind(getSlice(), 'general').find((b) => !b.deleted)?.id;

  const mutPost = (postId: string, fn: (p: AhjPost) => Partial<AhjPost>) => {
    const now = new Date().toISOString();
    const id = latestBoardId();
    setSlice(
      getSlice().map((a) =>
        a.id !== id ? a : { ...a, posts: a.posts.map((p) => (p.id === postId ? { ...p, ...fn(p), updatedAt: now } : p)) },
      ),
    );
  };

  const addNote = () => {
    const text = composer.trim();
    if (!text) return;
    const now = new Date().toISOString();
    const post: AhjPost = { id: crypto.randomUUID(), text, by: me, at: now, history: [], pinned: false, updatedAt: now };
    setSlice(addGeneralNote(getSlice(), post, now));
    setComposer('');
    setFlashId(post.id);
    toast('Note added.');
  };

  const saveEdit = (text: string) => {
    if (!editing) return;
    const id = editing.id;
    setEditing(null);
    const now = new Date().toISOString();
    const bid = latestBoardId();
    const cur = getSlice().find((a) => a.id === bid)?.posts.find((p) => p.id === id);
    if (!cur || editPostText(cur, text, me, now) === cur) return; // unchanged: nothing to write
    setSlice(
      getSlice().map((a) =>
        a.id !== bid ? a : { ...a, posts: a.posts.map((p) => (p.id === id ? editPostText(p, text, me, now) : p)) },
      ),
    );
    setFlashId(id);
    toast('Note updated.');
  };

  return (
    <div className="m-screen">
      <header className="m-head">
        <div className="m-head-row">
          <h1>SOW General Notes</h1>
          <span className="m-spacer" />
          <MobileAccountButton />
        </div>
        {switcher}
      </header>
      <div className="m-list-scroll">
        {loading ? (
          <RequirementsBoardSkeleton message="Loading SOW notes…" />
        ) : (
          <>
            <div className="m-card m-pad m-composer">
              <span className="m-avatar">{initials(me)}</span>
              <div className="m-composer-main">
                <textarea
                  rows={3}
                  aria-label="New note"
                  placeholder="Add a general note for the team…"
                  value={composer}
                  onChange={(e) => setComposer(e.target.value)}
                />
                <div className="m-composer-row">
                  <span>
                    Posting as <strong>{me}</strong>
                  </span>
                  <button
                    className="m-btn-orange small"
                    style={{ opacity: composer.trim() ? 1 : 0.55 }}
                    onClick={addNote}
                  >
                    Add note
                  </button>
                </div>
              </div>
            </div>

            <div className="m-section-row">
              <span className="m-section-label">Notes ({notes.length})</span>
              <span className="m-section-note">Pinned first, then newest</span>
            </div>

            {notes.map((p) => (
              <PostCard
                key={p.id}
                p={p}
                flash={flashId === p.id}
                onEdit={() => setEditing(p)}
                onPin={() => {
                  mutPost(p.id, (x) => ({ pinned: !x.pinned }));
                  toast(p.pinned ? 'Unpinned.' : 'Pinned to top.');
                }}
                onDelete={() => {
                  const now = new Date().toISOString();
                  mutPost(p.id, () => ({ deleted: { at: now, by: me } }));
                  toast('Note deleted.', { label: 'Undo', fn: () => mutPost(p.id, () => ({ deleted: undefined })) });
                }}
              />
            ))}
            {notes.length === 0 && <div className="m-empty-box">No notes yet — add the first one above.</div>}
          </>
        )}
      </div>

      {editing && (
        <EditPostSheet
          noun="note"
          initial={editing.text}
          onSave={saveEdit}
          onCancel={() => setEditing(null)}
          onEmpty={() => toast("A note can't be empty. Use Delete instead.")}
        />
      )}
    </div>
  );
}
