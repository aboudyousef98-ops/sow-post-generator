// Pieces shared by the phone Requirements screens (AHJ / Utility / Funding
// boards and the SOW Notes panel) — Phase 2.1. The post card, the edit sheet
// and the skeletons live here so the four kinds cannot drift apart.

import { useState } from 'react';
import RichText from '../components/RichText';
import { Bone, SkeletonStatus } from '../components/Skeleton';
import type { AhjPost } from '../types';
import BottomSheet from './BottomSheet';

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

export function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** One post: author, date, "edited" marker (as the web shows it), formatted
 *  text, and the Edit / Pin / Delete actions. Anyone may do all three — the web
 *  has no per-author rule for requirement posts. */
export function PostCard({
  p,
  flash,
  onEdit,
  onPin,
  onDelete,
}: {
  p: AhjPost;
  flash: boolean;
  onEdit: () => void;
  onPin: () => void;
  onDelete: () => void;
}) {
  return (
    <article className={`m-card m-pad m-post ${flash ? 'flash' : ''}`}>
      <div className="m-post-head">
        <span className="m-avatar">{initials(p.by)}</span>
        <div className="m-post-by">
          <span>{p.by}</span>
          <span className="m-post-when">
            {when(p.at)}
            {p.editedAt && <span className="m-post-edited"> · edited</span>}
          </span>
        </div>
        {p.pinned && <span className="m-pinned-pill">Pinned</span>}
      </div>
      <div className="m-post-text m-req-text">
        <RichText text={p.text} />
      </div>
      <div className="m-post-actions">
        <button onClick={onEdit}>Edit</button>
        <button onClick={onPin}>{p.pinned ? 'Unpin' : 'Pin to top'}</button>
        <button className="danger" onClick={onDelete}>
          Delete
        </button>
      </div>
    </article>
  );
}

/** The editor for one post. Save refuses an empty text (like the web); the
 *  caller decides what an unchanged text means. */
export function EditPostSheet({
  noun,
  initial,
  onSave,
  onCancel,
  onEmpty,
}: {
  /** 'requirement' | 'note' */
  noun: string;
  initial: string;
  onSave: (text: string) => void;
  onCancel: () => void;
  onEmpty: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <BottomSheet title={`Edit ${noun}`} onClose={onCancel}>
      <div className="m-req-edit">
        <textarea
          rows={6}
          aria-label={`Edit ${noun}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="m-req-edit-actions">
          <button className="btn secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="m-btn-orange small"
            onClick={() => {
              const text = draft.trim();
              if (!text) onEmpty();
              else onSave(text);
            }}
          >
            Save
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}

/** The board list while the boards are still arriving (CLAUDE.md skeleton rule). */
export function RequirementsListSkeleton({ message }: { message: string }) {
  return (
    <div className="m-card">
      <SkeletonStatus message={message}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="m-ahj-row m-skel-row">
            <span className="m-ahj-main">
              <Bone style={{ inlineSize: i % 2 ? '45%' : '60%', blockSize: '1rem' }} />
              <Bone style={{ inlineSize: '35%', blockSize: '0.7rem' }} />
            </span>
            <Bone style={{ inlineSize: '1.8rem', blockSize: '1.2rem', borderRadius: '100px' }} />
          </div>
        ))}
      </SkeletonStatus>
    </div>
  );
}

/** A board / the notes panel while loading: header card, composer, two posts. */
export function RequirementsBoardSkeleton({ message }: { message: string }) {
  return (
    <SkeletonStatus message={message}>
      <div className="m-card m-pad m-req-skel">
        <Bone style={{ inlineSize: '30%', blockSize: '0.7rem' }} />
        <Bone style={{ inlineSize: '55%', blockSize: '1.4rem' }} />
        <Bone style={{ inlineSize: '40%', blockSize: '0.7rem' }} />
      </div>
      <div className="m-card m-pad m-req-skel">
        <Bone style={{ inlineSize: '100%', blockSize: '4.4rem', borderRadius: '10px' }} />
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="m-card m-pad m-req-skel">
          <Bone style={{ inlineSize: '40%', blockSize: '0.9rem' }} />
          <Bone style={{ inlineSize: '100%', blockSize: '0.8rem' }} />
          <Bone style={{ inlineSize: '75%', blockSize: '0.8rem' }} />
        </div>
      ))}
    </SkeletonStatus>
  );
}
