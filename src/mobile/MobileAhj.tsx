// Mobile Requirements boards (iPhone design handoff 2026-10-06; generalised by
// kind in Phase 2.1): searchable list (name/alias + full-text post hits with a
// highlight) → requirements board with a composer, pinned-first posts, edit,
// pin/unpin and delete with Undo. Used for AHJ, Utility and Funding — the
// caller passes ONE kind's slice and a setter that stitches it back.
// Renames, aliases, history and trash stay desktop jobs.

import MobileAccountButton from './MobileAccount';
import { useMemo, useState, type ReactNode } from 'react';
import type { Ahj, AhjPost, RequirementKind } from '../types';
import { REQUIREMENT_KIND_LABELS, ahjLastActivity, editPostText, livePosts, searchAhjs } from '../lib/ahj';
import { relativeTime } from '../lib/dates';
import {
  EditPostSheet,
  PostCard,
  RequirementsBoardSkeleton,
  RequirementsListSkeleton,
  initials,
  when,
} from './MobileReqParts';

interface Props {
  kind: Exclude<RequirementKind, 'general'>;
  /** This kind's boards, as of this render (for display). */
  ahjs: Ahj[];
  /** This kind's boards RIGHT NOW. Writes build on this, never on `ahjs`: a
   *  toast's Undo runs seconds later, and rebuilding from the render it was
   *  raised in would undo every change made since. */
  getSlice: () => Ahj[];
  /** Stitches a new slice of this kind back into the whole store. */
  setSlice: (next: Ahj[]) => void;
  me: string;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
  /** The kind switch, drawn at the top of the list screen. */
  switcher?: ReactNode;
  loading?: boolean;
}

export default function MobileAhj({ kind, ahjs, getSlice, setSlice, me, toast, switcher, loading = false }: Props) {
  const L = REQUIREMENT_KIND_LABELS[kind];
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'name' | 'updated'>('name');
  const [selId, setSelId] = useState<string | null>(null);
  const [composer, setComposer] = useState('');
  const [flashId, setFlashId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AhjPost | null>(null);

  const live = useMemo(() => ahjs.filter((a) => !a.deleted), [ahjs]);
  const q = query.trim();
  const hits = useMemo(() => searchAhjs(q, ahjs).filter((h) => h.kind === 'post'), [q, ahjs]);

  const list = useMemo(() => {
    const needle = q.toLowerCase();
    return live
      .filter(
        (a) =>
          !needle ||
          a.name.toLowerCase().includes(needle) ||
          a.aliases.some((al) => al.toLowerCase().includes(needle)),
      )
      .sort(
        sort === 'name'
          ? (a, b) => a.name.localeCompare(b.name)
          : (a, b) => (ahjLastActivity(b)?.at ?? b.updatedAt).localeCompare(ahjLastActivity(a)?.at ?? a.updatedAt),
      );
  }, [live, q, sort]);

  const sel = selId ? live.find((a) => a.id === selId) : undefined;

  // Writes read the LATEST slice at call time (see Props.getSlice).
  const mutatePost = (boardId: string, postId: string, fn: (p: AhjPost) => Partial<AhjPost>) => {
    const now = new Date().toISOString();
    setSlice(
      getSlice().map((a) =>
        a.id !== boardId
          ? a
          : { ...a, posts: a.posts.map((p) => (p.id === postId ? { ...p, ...fn(p), updatedAt: now } : p)) },
      ),
    );
  };

  if (!sel) {
    return (
      <div className="m-screen">
        <header className="m-head">
          <div className="m-head-row">
            <h1>{L.heading}</h1>
            <span className="m-spacer" />
            <MobileAccountButton />
          </div>
          {switcher}
          <input
            type="search"
            className="m-search"
            placeholder={`Search ${L.itemPlural} and posts…`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="m-segment bordered">
            <button className={sort === 'name' ? 'on' : ''} onClick={() => setSort('name')}>
              Name
            </button>
            <button className={sort === 'updated' ? 'on' : ''} onClick={() => setSort('updated')}>
              Last updated
            </button>
          </div>
        </header>
        <div className="m-list-scroll">
          {loading ? (
            <RequirementsListSkeleton message={`Loading ${L.itemPlural}…`} />
          ) : (
            <>
              {q.length >= 2 && (
                <>
                  <div className="m-section-label">Posts matching “{q}”</div>
                  <div className="m-hit-list">
                    {hits.map((h, i) =>
                      h.kind === 'post' ? (
                        <button
                          key={i}
                          className="m-hit"
                          onClick={() => {
                            setSelId(h.ahj.id);
                            setFlashId(h.post.id);
                            setQuery('');
                          }}
                        >
                          <span className="m-hit-top">
                            <strong>{h.ahj.name}</strong>
                            <span>Post by {h.post.by}</span>
                          </span>
                          <span className="m-hit-text">
                            {h.pre}
                            <mark>{h.match}</mark>
                            {h.after}
                          </span>
                        </button>
                      ) : null,
                    )}
                    {hits.length === 0 && <div className="m-hit-none">Nothing mentions “{q}”.</div>}
                  </div>
                </>
              )}
              <div className="m-card">
                {list.map((a) => {
                  const posts = livePosts(a);
                  const last = ahjLastActivity(a);
                  return (
                    <button
                      key={a.id}
                      className="m-ahj-row"
                      onClick={() => {
                        setSelId(a.id);
                        setComposer('');
                        setFlashId(null);
                      }}
                    >
                      <span className="m-ahj-main">
                        <span className="m-ahj-name">{a.name}</span>
                        <span className="m-ahj-sub">
                          {a.aliases.length ? a.aliases.join(', ') : 'No aliases'}
                          {last ? ` · Updated ${relativeTime(last.at)}` : ''}
                        </span>
                      </span>
                      <span className="m-ahj-count">{posts.length}</span>
                      <span className="m-chev">›</span>
                    </button>
                  );
                })}
                {list.length === 0 && (
                  <p className="m-empty">
                    {live.length === 0
                      ? `No ${L.itemNoun} boards yet — add them on desktop.`
                      : `No ${L.itemNoun} board matches “${q}”.`}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const posts = livePosts(sel);
  const last = ahjLastActivity(sel);

  const addPost = () => {
    const text = composer.trim();
    if (!text) return;
    const now = new Date().toISOString();
    const post: AhjPost = {
      id: crypto.randomUUID(),
      text,
      by: me,
      at: now,
      history: [],
      pinned: false,
      updatedAt: now,
    };
    setSlice(getSlice().map((a) => (a.id !== sel.id ? a : { ...a, posts: [...a.posts, post] })));
    setComposer('');
    setFlashId(post.id);
    toast('Requirement posted.');
  };

  const saveEdit = (text: string) => {
    if (!editing) return;
    const id = editing.id;
    setEditing(null);
    const now = new Date().toISOString();
    // Same rule as the web saveEdit (lib/ahj.editPostText). Unchanged text
    // writes nothing — the web re-stamps updatedAt for no content change.
    const cur = getSlice().find((a) => a.id === sel.id)?.posts.find((p) => p.id === id);
    if (!cur || editPostText(cur, text, me, now) === cur) return;
    setSlice(
      getSlice().map((a) =>
        a.id !== sel.id ? a : { ...a, posts: a.posts.map((p) => (p.id === id ? editPostText(p, text, me, now) : p)) },
      ),
    );
    setFlashId(id);
    toast('Post updated.');
  };

  return (
    <div className="m-screen">
      <header className="m-head m-head-nav">
        <button className="m-back" onClick={() => setSelId(null)}>
          <span>‹</span>
          {L.itemPlural}
        </button>
        <span className="m-head-title">{sel.name}</span>
        <span className="m-head-pad" />
      </header>

      <div className="m-list-scroll">
        {loading ? (
          <RequirementsBoardSkeleton message={`Loading ${sel.name}…`} />
        ) : (
          <>
            <div className="m-card m-pad">
              <div className="m-card-label">Requirements board</div>
              <div className="m-ahj-title">{sel.name}</div>
              {sel.aliases.length > 0 && (
                <div className="m-alias-row">
                  {sel.aliases.map((al) => (
                    <span key={al}>{al}</span>
                  ))}
                </div>
              )}
              <div className="m-ahj-meta">
                {posts.length} requirement{posts.length === 1 ? '' : 's'}
                {last ? ` · Last edited by ${last.by} · ${when(last.at)}` : ''}
              </div>
            </div>

            <div className="m-card m-pad m-composer">
              <span className="m-avatar">{initials(me)}</span>
              <div className="m-composer-main">
                <textarea
                  rows={3}
                  placeholder={`Post a new requirement for ${sel.name}…`}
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
                    onClick={addPost}
                  >
                    Post
                  </button>
                </div>
              </div>
            </div>

            <div className="m-section-row">
              <span className="m-section-label">Requirements ({posts.length})</span>
              <span className="m-section-note">Pinned first, then newest</span>
            </div>

            {posts.map((p) => (
              <PostCard
                key={p.id}
                p={p}
                flash={flashId === p.id}
                onEdit={() => setEditing(p)}
                onPin={() => {
                  mutatePost(sel.id, p.id, (x) => ({ pinned: !x.pinned }));
                  toast(p.pinned ? 'Unpinned.' : 'Pinned to top.');
                }}
                onDelete={() => {
                  const now = new Date().toISOString();
                  mutatePost(sel.id, p.id, () => ({ deleted: { at: now, by: me } }));
                  toast('Post moved to Trash.', {
                    label: 'Undo',
                    fn: () => mutatePost(sel.id, p.id, () => ({ deleted: undefined })),
                  });
                }}
              />
            ))}
            {posts.length === 0 && (
              <div className="m-empty-box">No requirements posted for {sel.name} yet. Write the first one above.</div>
            )}
          </>
        )}
      </div>

      {editing && (
        <EditPostSheet
          noun="requirement"
          initial={editing.text}
          onSave={saveEdit}
          onCancel={() => setEditing(null)}
          onEmpty={() => toast("A post can't be empty. Use Delete instead.")}
        />
      )}
    </div>
  );
}
