// A project's panel, as a Monday-style SIDE PANEL (Aboud 2026-11-15: "open on
// the side panel … with replies under each post"). Grew out of UpdatesModal:
// same thread, same composer, same Slack-requests block — now sliding in from
// the right with the board still live behind it, and each post carrying its
// replies.
//
// Non-modal on purpose: clicking another row's chip just switches the panel
// to that project. Escape or ✕ closes. Activity (machine-written field
// history) stays in its own modal; this is the human half.

import { useEffect, useRef, useState } from 'react';
import FormatToolbar, { continueList, formatHotkey } from '../components/FormatToolbar';
import MentionTextarea from '../components/MentionTextarea';
import RichText from '../components/RichText';
import { botRequestStates, mentionRoster, mentionsIn, withMentions } from '../lib/mentions';
import { relativeTime } from '../lib/dates';
import { newRequest, parseSlackPaste, resolveRequest } from '../lib/requests';
import { selectSowBotNote } from '../lib/sowBotNotes';
import { deleteUpdate, editUpdate, newReply, newUpdate, threadRoots } from '../lib/updates';
import type { ProjectPatch } from '../lib/board';
import type { InstallFeedback } from '../types';
import InstallFeedbackCard from './InstallFeedbackCard';
import { AuthorAvatar } from './SowBotAvatar';
import SowBotCard from './SowBotCard';
import type { BoardActivity, BoardProject, ProjectRequest, ProjectUpdate, UpdateKind } from './types';
import { useBodyScrollLock } from './useBodyScrollLock';

const KIND_BADGE: Partial<Record<UpdateKind, string>> = {
  rating: 'Rating reason',
  'pending-info': 'Missing info',
  // Any other status the team flagged "needs a note" (Aboud 2026-11-05).
  status: 'Status reason',
};

const initials = (n: string) =>
  (n || '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

export default function UpdatesPanel({
  project,
  statusName,
  updates,
  requests,
  installFeedback,
  me,
  isAdmin,
  onPut,
  onPutRequests,
  onPatchProject,
  onClose,
  activity,
}: {
  /** The board log — where SOW Bot's answers to @bot comments are recorded. */
  activity?: BoardActivity[];
  project: BoardProject;
  /** The board's status LABEL for this project — the timeline card's verdict
   *  line reads the board, never the note's own prose Status bullet (SOW
   *  Bot's correction, 2026-12-01). '' when unset. */
  statusName?: string;
  updates: ProjectUpdate[];
  /** Slack-captured requests — the ones for THIS project render here. */
  requests: ProjectRequest[];
  /** READ-ONLY mirror of the linked post's install feedback (Aboud / SOW Bot,
   *  2026-11-27) — same "board never writes back to Compose" rule as
   *  installDateOf. `null` when nothing's been entered yet. */
  installFeedback: InstallFeedback | null;
  me: string;
  isAdmin: boolean;
  /** Upsert one update — the board owns the write. */
  onPut: (u: ProjectUpdate) => void;
  /** Upsert requests in one board write. */
  onPutRequests: (items: ProjectRequest[]) => void;
  /** Patch a scalar field on the project (Source / Requested by). Optional so
   * read-only mounts can omit it. */
  onPatchProject?: (patch: ProjectPatch) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [reqDraft, setReqDraft] = useState('');
  // The raw bot post in the thread, collapsed to a stub by default — its full
  // text is already rendered, parsed, in the pinned card above (2026-12-01).
  const [rawNoteOpen, setRawNoteOpen] = useState(false);
  // Slack requests disclosure. Seeded per project by the effect below, then
  // the reader owns it.
  const [reqOpen, setReqOpen] = useState(false);
  // Source (Slack permalink) + Requested by (item 13). Local, seeded from the
  // project, committed on blur/Enter so every keystroke is not a board write.
  const [reqBy, setReqBy] = useState(project.requestedBy ?? '');
  const [src, setSrc] = useState(project.sourceUrl ?? '');
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);

  // Hold the board still underneath (Aboud 2026-12-01). The panel stays
  // non-modal — clicking another visible row still switches projects — but the
  // page no longer scroll-chains when a wheel gesture reaches the end of the
  // drawer's own scroller.
  useBodyScrollLock();

  // Switching projects clears every half-typed thing — a reply drafted for
  // Glenda must never post under Martha.
  useEffect(() => {
    setDraft('');
    setEditingId(null);
    setEditDraft('');
    setReplyTo(null);
    setReplyDraft('');
    setReqDraft('');
    setRawNoteOpen(false);
    // Open only when something is actually unresolved — see the <details>.
    setReqOpen(requests.some((r) => r.projectId === project.id && !r.deleted && !r.resolvedAt));
    // `requests` deliberately out of the deps: this seeds the disclosure when
    // the panel switches project, and must not slam it back open underneath
    // someone who just collapsed it because a request resolved elsewhere.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  // Seed the Source / Requested-by inputs from whatever the live row carries.
  useEffect(() => {
    setReqBy(project.requestedBy ?? '');
    setSrc(project.sourceUrl ?? '');
  }, [project.id, project.requestedBy, project.sourceUrl]);

  const commitReqBy = () => {
    const v = reqBy.trim();
    if (v !== (project.requestedBy ?? '')) onPatchProject?.({ requestedBy: v || undefined });
  };
  const commitSrc = () => {
    const v = src.trim();
    if (v !== (project.sourceUrl ?? '')) onPatchProject?.({ sourceUrl: v || undefined });
  };

  // Escape closes the panel — it is non-modal, so this is the keyboard way out.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The pinned bot card (Aboud 2026-11-26) — additive only. The sow_bot post
  // itself still renders in the thread below, unchanged, with its normal
  // Edit/Delete (rule 7); this is a parsed, at-a-glance copy of the newest one.
  const botNote = selectSowBotNote(updates, project.id);

  const thread = threadRoots(updates, project.id);
  const myRequests = requests.filter((r) => r.projectId === project.id && !r.deleted);
  const openReqs = myRequests.filter((r) => !r.resolvedAt);
  const resolvedReqs = myRequests.filter((r) => r.resolvedAt);
  const postCount = thread.reduce((n, t) => n + (t.root.deleted ? 0 : 1) + t.replies.length, 0);

  const post = () => {
    const text = draft.trim();
    if (!text) return;
    onPut(withMentions(newUpdate(project.id, text, me), mentionsIn(text, mentionRoster())));
    setDraft('');
  };

  const postReply = (root: ProjectUpdate) => {
    const text = replyDraft.trim();
    if (!text) return;
    onPut(withMentions(newReply(root, text, me), mentionsIn(text, mentionRoster())));
    setReplyTo(null);
    setReplyDraft('');
  };

  const saveEdit = (u: ProjectUpdate) => {
    const text = editDraft.trim();
    if (!text) return;
    if (text !== u.text) onPut(withMentions(editUpdate(u, text, me), mentionsIn(text, mentionRoster(), u)));
    setEditingId(null);
    setEditDraft('');
  };

  /** The project is already known, so a paste here needs no matching at all. */
  const addRequests = () => {
    const chunks = parseSlackPaste(reqDraft);
    const texts = chunks.length ? chunks : reqDraft.trim() ? [reqDraft.trim()] : [];
    if (!texts.length) return;
    onPutRequests(texts.map((t) => newRequest(t, project.id, me)));
    setReqDraft('');
  };

  // You can edit or remove your own post/reply; an admin can remove anyone's.
  const mayEdit = (u: ProjectUpdate) => u.by === me;
  const mayDelete = (u: ProjectUpdate) => u.by === me || isAdmin;
  /** The one post the pinned card above is already showing in full. */
  const isPinnedNote = (u: ProjectUpdate) => !!botNote && u.id === botNote.update.id;

  /** One post or reply: head, body (or the edit box), and its actions. */
  const body = (u: ProjectUpdate) => (
    <>
      <div className="upd-item-head">
        <AuthorAvatar by={u.by} initials={initials(u.by)} className="upd-avatar" />
        <strong className="upd-who">{u.by}</strong>
        {/* When it was edited, not just that it was. SOW Bot rewrites its own
            note in place, so "· edited" alone left the thread and the pinned
            card appearing to disagree about the note's date when both were
            showing the same record (2026-12-01). */}
        <span
          className="muted nowrap"
          title={
            u.editedAt
              ? `Edited ${new Date(u.editedAt).toLocaleString()}\nPosted ${new Date(u.at).toLocaleString()}`
              : new Date(u.at).toLocaleString()
          }
        >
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
        <>
          <FormatToolbar taRef={editRef} value={editDraft} onChange={setEditDraft} label="Edit update" />
          <MentionTextarea
            ref={editRef}
            value={editDraft}
            aria-label="Edit update"
            rows={3}
            onValue={setEditDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                saveEdit(u);
                return;
              }
              if (e.key === 'Escape') {
                e.stopPropagation(); // closes the edit, not the panel
                setEditingId(null);
                return;
              }
              if (formatHotkey(e, editRef, editDraft, setEditDraft)) return;
              continueList(e, editRef, editDraft, setEditDraft);
            }}
            style={{ marginTop: 0 }}
          />
          <div className="upd-actions edit">
            <button type="button" className="btn primary small" onClick={() => saveEdit(u)}>
              Save
            </button>
            <button type="button" className="btn secondary small" onClick={() => setEditingId(null)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          {/* The pinned bot note is rendered in full, parsed, in the card at
              the top of the panel. Printing its ~2,000 raw characters again
              here pushed every human update off the screen, so the thread
              copy collapses to a stub — but it is still a real post with its
              normal Edit/Delete (rule 7), and its raw text is one click away
              for anyone who wants to copy it verbatim. */}
          {isPinnedNote(u) && !rawNoteOpen ? (
            <p className="upd-botnote-stub">
              SOW Bot notes — shown in full above <span aria-hidden="true">↑</span>
            </p>
          ) : (
            <RichText text={u.text} linkLabels mentions={u.mentions?.map((m) => m.label)} />
          )}
          {botRequestStates(u, activity).map(({ bot, state }) =>
            state === 'waiting' ? (
              <p key={bot.handle} className="mention-chip">
                Waiting for {bot.name}
              </p>
            ) : (
              <button
                key={bot.handle}
                type="button"
                className="mention-chip answered"
                onClick={() => document.querySelector('[data-testid="updates-panel"] .upd-panel-scroll')?.scrollTo?.({ top: 0 })}
              >
                Answered · see {bot.name} note
              </button>
            ),
          )}
          <div className="upd-actions">
            {isPinnedNote(u) && (
              <button
                type="button"
                className="upd-action"
                aria-expanded={rawNoteOpen}
                onClick={() => setRawNoteOpen((v) => !v)}
              >
                {rawNoteOpen ? 'Hide raw note' : 'Show raw note'}
              </button>
            )}
            {mayEdit(u) && (
              <button
                type="button"
                className="upd-action"
                onClick={() => {
                  setEditingId(u.id);
                  setEditDraft(u.text);
                }}
              >
                Edit
              </button>
            )}
            {mayDelete(u) && (
              <button type="button" className="upd-action danger" onClick={() => onPut(deleteUpdate(u, me))}>
                Delete
              </button>
            )}
          </div>
        </>
      )}
    </>
  );

  return (
    <aside className="upd-panel" aria-label={`Project panel — ${project.name}`} data-testid="updates-panel">
      <div className="upd-panel-head">
        <h3>{project.name}</h3>
        <button type="button" className="upd-panel-x" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>

      {/* Where the project came from and who asked for it (item 13). Editable
          in place; Source renders a ↗ link when it is a URL. */}
      {onPatchProject && (
        <div className="upd-panel-meta">
          <label className="upd-meta-field">
            <span className="muted">Requested by</span>
            <input
              value={reqBy}
              placeholder="—"
              aria-label="Requested by"
              onChange={(e) => setReqBy(e.target.value)}
              onBlur={commitReqBy}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') e.stopPropagation();
              }}
            />
          </label>
          <label className="upd-meta-field">
            <span className="muted">Source</span>
            <input
              value={src}
              placeholder="Slack or Salesforce link…"
              aria-label="Source link"
              onChange={(e) => setSrc(e.target.value)}
              onBlur={commitSrc}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') e.stopPropagation();
              }}
            />
            {project.sourceUrl && /^https?:\/\//.test(project.sourceUrl) && (
              <a className="upd-meta-link" href={project.sourceUrl} target="_blank" rel="noopener noreferrer" title="Open source">
                ↗
              </a>
            )}
          </label>
        </div>
      )}

      <div className="upd-panel-scroll">
        <InstallFeedbackCard feedback={installFeedback} />
        {botNote && <SowBotCard update={botNote.update} duplicate={botNote.duplicate} statusName={statusName ?? ''} />}

        {/* Slack requests — the designers' asks for THIS project. Resolving is
            what releases the "Ready to submit"/"Done" gate.

            Collapsed by default so the thread gets the height (Aboud
            2026-12-01), EXCEPT when something is still unresolved: an open
            request is what blocks submission, and a gate you have to go
            hunting for behind a disclosure is worse than a tall panel. The
            count rides on the summary either way, so the collapsed state
            still tells you there is nothing waiting. */}
        <details className="upd-req-block" open={reqOpen} onToggle={(e) => setReqOpen(e.currentTarget.open)}>
          <summary className="upd-req-summary">
            <span className="upd-req-summary-label">Slack requests</span>
            {openReqs.length > 0 ? (
              <span className="board-req-chip upd-req-count">● {openReqs.length} open</span>
            ) : (
              <span className="muted upd-req-count">{myRequests.length === 0 ? 'none' : `${myRequests.length} resolved`}</span>
            )}
          </summary>
          {openReqs.map((r) => (
            <div key={r.id} className="req-confirm">
              <div className="req-text">{r.text}</div>
              <div className="req-meta">
                added by {r.addedBy} ·{' '}
                <button type="button" className="btn small secondary" onClick={() => onPutRequests([resolveRequest(r, me)])}>
                  Mark resolved
                </button>
              </div>
            </div>
          ))}
          {resolvedReqs.map((r) => (
            <div key={r.id} className="req-confirm req-done">
              <div className="req-text">{r.text}</div>
              <div className="req-meta">✓ resolved by {r.resolvedBy}</div>
            </div>
          ))}
          <div className="upd-req-add">
            <textarea
              rows={2}
              aria-label="Paste a Slack message for this project"
              placeholder="Paste a designer’s Slack message for this project…"
              value={reqDraft}
              onChange={(e) => setReqDraft(e.target.value)}
            />
            {/* Same rhythm as the update composer below: box, then its
                action on a right-aligned footer line (audit of his
                screenshot, 2026-11-15 — the side-floating button read as
                misaligned). */}
            <div className="upd-req-add-foot">
              <button type="button" className="btn small primary" disabled={!reqDraft.trim()} onClick={addRequests}>
                Add request
              </button>
            </div>
          </div>
        </details>

        <div className="upd-head">
          <h4>
            {postCount} update{postCount === 1 ? '' : 's'}
          </h4>
          <span className="muted">Newest first</span>
        </div>

        <div className="upd-thread">
          {thread.length === 0 && <p className="muted">No updates yet — post the first one above.</p>}

          {thread.map(({ root, replies }) => (
            <article key={root.id} className="upd-item">
              {root.deleted ? (
                // The root died but its replies live — keep their context.
                <p className="muted upd-deleted-stub">(update deleted)</p>
              ) : (
                body(root)
              )}

              {(replies.length > 0 || replyTo === root.id) && (
                <div className="upd-replies">
                  {replies.map((r) => (
                    <div key={r.id} className="upd-reply">
                      {body(r)}
                    </div>
                  ))}
                  {replyTo === root.id && (
                    <div className="upd-reply upd-reply-compose">
                      <MentionTextarea
                        ref={replyRef}
                        value={replyDraft}
                        aria-label="Reply"
                        rows={2}
                        placeholder={`Reply to ${root.deleted ? 'this update' : root.by}…`}
                        autoFocus
                        onValue={setReplyDraft}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            postReply(root);
                            return;
                          }
                          if (e.key === 'Escape') {
                            e.stopPropagation(); // closes the reply box, not the panel
                            setReplyTo(null);
                          }
                        }}
                      />
                      <div className="upd-actions edit">
                        <button type="button" className="btn primary small" disabled={!replyDraft.trim()} onClick={() => postReply(root)}>
                          Post reply
                        </button>
                        <button type="button" className="btn secondary small" onClick={() => setReplyTo(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {replyTo !== root.id && (
                <button
                  type="button"
                  className="upd-reply-btn"
                  onClick={() => {
                    setReplyTo(root.id);
                    setReplyDraft('');
                  }}
                >
                  <span aria-hidden="true">↩</span> Reply
                </button>
              )}
            </article>
          ))}
        </div>
      </div>

      {/* The composer is a FOOTER, not the first thing in the scroller
          (Aboud 2026-12-01). It used to sit above the thread inside the
          scroll area, so on a project with a long bot note you scrolled past
          ~2,000 characters of it to reach the box you came to type in, and
          posting meant scrolling back. Out here it is always on screen and
          the thread owns the remaining height. */}
      <div className="pane-foot upd-panel-foot">
        <div className="upd-composer">
          <FormatToolbar taRef={composerRef} value={draft} onChange={setDraft} label="New update" />
          <MentionTextarea
            above
            ref={composerRef}
            value={draft}
            aria-label="New update"
            rows={2}
            placeholder="Post an update for the team…  (@ to mention)"
            onValue={setDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                post();
                return;
              }
              if (formatHotkey(e, composerRef, draft, setDraft)) return;
              continueList(e, composerRef, draft, setDraft);
            }}
            style={{ marginTop: 0 }}
          />
          <div className="upd-composer-foot">
            <span className="muted">
              Posting as <strong>{me}</strong> · Ctrl+Enter to post
            </span>
            <button type="button" className="btn primary small" disabled={!draft.trim()} onClick={post}>
              Post update
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
