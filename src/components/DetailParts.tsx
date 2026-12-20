// Pieces of the Detail Library shared by the web tab (DetailLibraryTab) and
// the phone screen (mobile/MobileDetails): config banner, list row, skeletons
// and the whole detail view. Styling is `.dlib-*` in theme.css; the phone
// shell only adjusts sizes under `.m-app`. Logic lives in lib/useDetailLibrary.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { detailPhotoUrl, detailThumbUrl, type DetailConfig } from '../lib/detailApi';
import { todayIso } from '../lib/dates';
import { DETAIL_CATEGORIES, type DetailCategory, type DetailEntry, type DetailSpec } from '../lib/detail/spec';
import {
  FORBIDDEN_MESSAGE,
  SIGNED_OUT_MESSAGE,
  STATUS_LABEL,
  downloadDxf,
  downloadPhoto,
  errorText,
  formatDate,
  statusKey,
  useDetailEditor,
} from '../lib/useDetailLibrary';
import DetailPreview from './DetailPreview';
import { Bone, ListSkeleton, SkeletonStatus } from './Skeleton';

export { ListSkeleton };
import './DetailLibrary.css';

// ---- small pieces ---------------------------------------------------------------

export function ForbiddenNote() {
  return (
    <div className="dlib-note" role="alert">
      {FORBIDDEN_MESSAGE}
    </div>
  );
}

/** 403 = admins only (sticky until a retry works); 401 = the session expired (clears once a request works again). */
export function AccessNote({ kind, onRetry }: { kind: 'forbidden' | 'signin'; onRetry?: () => void }) {
  return (
    <div className="dlib-note" role="alert" data-testid={kind === 'forbidden' ? 'detail-forbidden' : 'detail-signin'}>
      {kind === 'forbidden' ? FORBIDDEN_MESSAGE : SIGNED_OUT_MESSAGE}
      {onRetry && (
        <>
          {' '}
          <button type="button" className="dlib-btn" onClick={onRetry}>
            Try again
          </button>
        </>
      )}
    </div>
  );
}

export function ConfigBanner({ config, error, onRetry }: { config: DetailConfig | null; error?: string | null; onRetry?: () => void }) {
  if (!config) {
    if (!error) return null;
    return (
      <p className="dlib-note dlib-note-warn" role="alert" data-testid="detail-config-error">
        {error}{' '}
        {onRetry && (
          <button type="button" className="dlib-btn" onClick={onRetry}>
            Try again
          </button>
        )}
      </p>
    );
  }
  const left = Math.max(0, config.dailyCap - config.usedToday);
  return (
    <div className="dlib-config">
      {config.ai === 'mock' && (
        <p className="dlib-note dlib-note-warn" data-testid="detail-mock-banner">
          Mock mode: every photo returns the same sample drawing.
        </p>
      )}
      {config.ai === 'off' && (
        <p className="dlib-note dlib-note-warn" data-testid="detail-off-banner">
          AI not configured. Uploads are disabled. An admin can add the Anthropic API key below.
        </p>
      )}
      <p className="dlib-usage">
        {config.usedToday} of {config.dailyCap} generations used today, {left} left.
      </p>
    </div>
  );
}

export function StatusBadge({ entry }: { entry: DetailEntry }) {
  const k = statusKey(entry);
  return (
    <span className="dlib-badges">
      <span className={`dlib-badge dlib-badge-${k}`}>{STATUS_LABEL[k]}</span>
      {entry.mock && <span className="dlib-badge dlib-badge-mock">Mock</span>}
    </span>
  );
}

function Thumb({ id }: { id: string }) {
  const [src, setSrc] = useState(detailThumbUrl(id));
  return (
    <img
      className="dlib-thumb-img"
      src={src}
      alt=""
      loading="lazy"
      onError={() => {
        const full = detailPhotoUrl(id);
        if (src !== full) setSrc(full);
      }}
    />
  );
}

export function EntryRow({ entry, onOpen }: { entry: DetailEntry; onOpen: (id: string) => void }) {
  return (
    <li>
      <button type="button" className="dlib-row" data-dlib-row={entry.id} onClick={() => onOpen(entry.id)}>
        <span className="dlib-thumb">
          <Thumb id={entry.id} />
        </span>
        <span className="dlib-row-body">
          <span className="dlib-row-top">
            <span className="dlib-row-title">{entry.title || 'Untitled detail'}</span>
            <StatusBadge entry={entry} />
          </span>
          {entry.summary && <span className="dlib-row-summary">{entry.summary}</span>}
          <span className="dlib-row-meta">
            {[entry.category, entry.author, formatDate(entry.createdAt)].filter(Boolean).join(' · ')}
          </span>
        </span>
      </button>
    </li>
  );
}

// ---- skeletons (same geometry as what is coming) ---------------------------------------

/** The photo + preview pair, then the field rows. Used while loading and while generating. */
export const DESCRIPTION_MAX = 500;

/** "What is this detail?" box shared by the upload forms (web + phone) and the entry editor. */
export function DescriptionField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="dlib-field dlib-field-desc" htmlFor={id}>
      <span>What is this detail?</span>
      <textarea
        id={id}
        rows={3}
        maxLength={DESCRIPTION_MAX}
        placeholder="e.g. Close-up of the main panel lugs and neutral bar"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export function PairSkeleton({ message }: { message: string }) {
  return (
    <SkeletonStatus message={message}>
      <div className="dlib-pair">
        <div className="dlib-photo">
          <Bone style={{ blockSize: '100%', borderRadius: 0 }} />
        </div>
        <div className="dlib-preview">
          <Bone style={{ blockSize: '100%', borderRadius: 0 }} />
        </div>
      </div>
      <div className="dlib-skel-fields">
        <Bone style={{ inlineSize: '30%', blockSize: 12 }} />
        <Bone style={{ blockSize: 36 }} />
        <Bone style={{ inlineSize: '30%', blockSize: 12 }} />
        <Bone style={{ blockSize: 72 }} />
      </div>
    </SkeletonStatus>
  );
}

// ---- focus helpers ---------------------------------------------------------------------

/**
 * When an open detail closes, put focus back on its row in the list (or on the
 * screen itself when the row is gone: deleted, or the list still loading).
 * Used by the web tab and the phone screen alike.
 */
export function useRestoreFocus(openId: string | null): void {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (openId) {
      last.current = openId;
      return;
    }
    const id = last.current;
    last.current = null;
    if (!id) return;
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-dlib-row]')).find((r) => r.dataset.dlibRow === id);
    (row ?? document.querySelector<HTMLElement>('.dlib'))?.focus();
  }, [openId]);
}

/** An inline "are you sure": Cancel gets focus when it opens, the trigger gets it back when it is cancelled. */
export function useConfirm() {
  const [armed, setArmed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (armed) cancel.current?.focus();
    else if (was.current) trigger.current?.focus();
    was.current = armed;
  }, [armed]);
  return { armed, setArmed, trigger, cancel };
}

// ---- the drawing frame + the enlarged view ----------------------------------------------

const ZOOMS = [1, 2, 3, 4, 6];

/** Full-screen drawing: scroll to pan, +/- to zoom (pinch also works: the page is not locked against it). */
function DrawingViewer({ spec, title, date, onClose }: { spec: DetailSpec; title: string; date: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(0);
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeBtn.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab') {
      const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]'));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  return createPortal(
    <div className="dlib dlib-zoom" role="dialog" aria-modal="true" aria-label={`${title} drawing, enlarged`} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
      <div className="dlib-zoom-bar">
        <button ref={closeBtn} type="button" className="dlib-btn dlib-btn-primary" onClick={onClose}>
          Close
        </button>
        <span className="dlib-zoom-ctl">
          <button type="button" className="dlib-btn" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom((z) => Math.max(0, z - 1))}>
            −
          </button>
          <span aria-live="polite">{ZOOMS[zoom] * 100}%</span>
          <button type="button" className="dlib-btn" aria-label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))}>
            +
          </button>
        </span>
      </div>
      <div className="dlib-zoom-body" tabIndex={0} aria-label="Drawing, scrollable" style={{ ['--dlib-z' as string]: ZOOMS[zoom] }}>
        <DetailPreview spec={spec} title={title} date={date} />
      </div>
    </div>,
    document.body,
  );
}

/** The drawing next to the photo. Tap it (or the Enlarge button) to see it full screen and zoom in. */
function PreviewFrame({ spec, title, date }: { spec: DetailSpec | null; title: string; date: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (!open && was.current) trigger.current?.focus();
    was.current = open;
  }, [open]);
  return (
    <div className="dlib-preview" onClick={() => spec && setOpen(true)}>
      {spec && <DetailPreview spec={spec} title={title} date={date} />}
      {spec && (
        <button
          ref={trigger}
          type="button"
          className="dlib-btn dlib-enlarge"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
        >
          Enlarge drawing
        </button>
      )}
      {open && spec && <DrawingViewer spec={spec} title={title} date={date} onClose={() => setOpen(false)} />}
    </div>
  );
}

// ---- the detail view ----------------------------------------------------------------------

interface DetailViewProps {
  id: string;
  onBack: () => void;
  /** A fresh copy of the entry (save, poll, regenerate): keep the list row in step. */
  onEntry: (e: DetailEntry) => void;
  onRemoved: (id: string) => void;
  /** After a regenerate started: it used one of today's generations, so refresh the usage line. */
  onRegenerated?: () => void;
  /** False when the server says AI is off (or the settings are not known yet): Regenerate / Try again are disabled. */
  canGenerate: boolean;
}

export function DetailView({ id, onBack, onEntry, onRemoved, onRegenerated, canGenerate }: DetailViewProps) {
  const ed = useDetailEditor(id, onEntry, onRemoved, onRegenerated);
  const del = useConfirm();
  const regen = useConfirm();
  const [notice, setNotice] = useState<string | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { entry, spec, draft } = ed;
  const openedId = entry ? entry.id : null;

  useEffect(() => {
    del.setArmed(false);
    regen.setArmed(false);
    setNotice(null);
    setDlError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // A detail just opened: move focus to its heading (once per entry).
  useEffect(() => {
    if (openedId) heading.current?.focus();
  }, [openedId]);

  // The drawing carries today's date in its title block, exactly like the DXF.
  const date = todayIso();

  // What the preview and the DXF show: the saved spec with the typed edits applied.
  const shown = useMemo<DetailSpec | null>(() => {
    if (!spec || !draft) return spec;
    return {
      ...spec,
      title: draft.title.trim() || spec.title,
      summary: draft.summary,
      category: draft.category,
      referenceProject: draft.referenceProject,
      leaders: spec.leaders.map((l, i) => ({ ...l, text: draft.labels[i] ?? l.text })),
    };
  }, [spec, draft]);

  const back = (
    <button type="button" className="dlib-btn dlib-btn-ghost" onClick={onBack}>
      Back to library
    </button>
  );

  if (ed.load === 'forbidden' || ed.load === 'signin') {
    return (
      <div className="dlib-detail">
        {back}
        <AccessNote kind={ed.load === 'signin' ? 'signin' : 'forbidden'} onRetry={() => void ed.reload()} />
      </div>
    );
  }
  if (ed.load === 'loading') {
    return (
      <div className="dlib-detail">
        {back}
        <PairSkeleton message="Loading the detail…" />
      </div>
    );
  }
  if (ed.load === 'error' || !entry || !draft) {
    return (
      <div className="dlib-detail">
        {back}
        <p className="dlib-note dlib-note-warn" role="alert" data-testid="detail-error">
          {ed.loadError ?? 'Could not load this detail.'}
        </p>
      </div>
    );
  }

  const title = draft.title.trim() || entry.title || 'Untitled detail';
  const doSave = async (approved?: boolean) => {
    setNotice(null);
    if (await ed.save(approved)) setNotice(approved === undefined ? 'Saved.' : approved ? 'Saved and approved.' : 'Saved. Approval removed.');
  };
  const doRegenerate = async () => {
    setNotice(null);
    regen.setArmed(false);
    if (await ed.regenerate()) setNotice('Regenerating the drawing…');
  };
  const doDownload = async (fn: () => Promise<void>) => {
    setDlError(null);
    try {
      await fn();
    } catch (e) {
      setDlError(errorText(e, 'The download failed.'));
    }
  };

  const header = (
    <div className="dlib-detail-head">
      {back}
      <h2 className="dlib-detail-title" ref={heading} tabIndex={-1}>
        {title}
      </h2>
      <StatusBadge entry={entry} />
    </div>
  );

  const deleteBlock = del.armed ? (
    <div className="dlib-confirm" role="alertdialog" aria-label="Confirm delete">
      <span>Delete “{title}” from the library?</span>
      <button type="button" className="dlib-btn dlib-btn-danger" disabled={ed.busy} onClick={() => void ed.remove()}>
        Delete
      </button>
      <button type="button" ref={del.cancel} className="dlib-btn" onClick={() => del.setArmed(false)}>
        Cancel
      </button>
    </div>
  ) : (
    <button type="button" ref={del.trigger} className="dlib-btn dlib-btn-danger" onClick={() => del.setArmed(true)}>
      Delete
    </button>
  );

  if (entry.status === 'generating') {
    return (
      <div className="dlib-detail" data-testid="detail-generating">
        {header}
        <PairSkeleton message="Generating the drawing. This page updates by itself." />
      </div>
    );
  }

  const knownField = (
    <label className="dlib-field" htmlFor={`dlib-${id}-known`}>
      <span>Known dimension</span>
      <input
        id={`dlib-${id}-known`}
        type="text"
        placeholder="gutter box = 48 in"
        value={draft.knownDimension}
        onChange={(e) => ed.setField('knownDimension', e.target.value)}
      />
    </label>
  );

  const descField = <DescriptionField id={`dlib-${id}-desc`} value={draft.description} onChange={(v) => ed.setField('description', v)} />;

  if (entry.status === 'failed') {
    return (
      <div className="dlib-detail" data-testid="detail-failed">
        {header}
        <p className="dlib-note dlib-note-warn" role="alert">
          {entry.error || 'The drawing could not be generated.'}
        </p>
        {ed.message && (
          <p className="dlib-note dlib-note-warn" role="alert">
            {ed.message}
          </p>
        )}
        <div className="dlib-photo dlib-photo-solo">
          <img src={detailPhotoUrl(entry.id)} alt="Original photo" />
        </div>
        <div className="dlib-regen">
          {knownField}
          {descField}
          <button type="button" className="dlib-btn dlib-btn-primary" disabled={ed.busy || !canGenerate} onClick={() => void doRegenerate()}>
            Try again
          </button>
          <p className="dlib-hint">A known dimension (a length you know from the site) makes the scale reliable. Trying again counts toward today’s limit.</p>
        </div>
        <div className="dlib-actions">
          <button type="button" className="dlib-btn" onClick={() => void doDownload(() => downloadPhoto(entry.id, title))}>
            Download photo
          </button>
          {deleteBlock}
        </div>
        {dlError && (
          <p className="dlib-note dlib-note-warn" role="alert">
            {dlError}
          </p>
        )}
      </div>
    );
  }

  const regenReasons = [entry.approved && 'removes the approval', ed.dirty && 'drops your unsaved edits'].filter(Boolean) as string[];
  const needsRegenConfirm = regenReasons.length > 0;
  const regenerateBlock =
    regen.armed && needsRegenConfirm ? (
      <div className="dlib-confirm" role="alertdialog" aria-label="Confirm regenerate">
        <span>Regenerate “{title}”? This {regenReasons.join(' and ')}, and uses one of today’s generations.</span>
        <button type="button" className="dlib-btn dlib-btn-primary" disabled={ed.busy || !canGenerate} onClick={() => void doRegenerate()}>
          Regenerate
        </button>
        <button type="button" ref={regen.cancel} className="dlib-btn" onClick={() => regen.setArmed(false)}>
          Cancel
        </button>
      </div>
    ) : (
      <button
        type="button"
        ref={regen.trigger}
        className="dlib-btn"
        disabled={ed.busy || !canGenerate}
        onClick={() => (needsRegenConfirm ? regen.setArmed(true) : void doRegenerate())}
      >
        Regenerate
      </button>
    );

  const fid = (n: string) => `dlib-${id}-${n}`;
  return (
    <div className="dlib-detail" data-testid="detail-ready">
      {header}
      <div className="dlib-pair">
        <figure className="dlib-photo">
          <img src={detailPhotoUrl(entry.id)} alt="Original photo" />
        </figure>
        <PreviewFrame spec={shown} title={title} date={date} />
      </div>

      {ed.message && (
        <p className="dlib-note dlib-note-warn" role="alert">
          {ed.message}
        </p>
      )}
      {notice && (
        <p className="dlib-note" role="status">
          {notice}
        </p>
      )}

      <div className="dlib-fields">
        <label className="dlib-field" htmlFor={fid('title')}>
          <span>Title</span>
          <input id={fid('title')} type="text" value={draft.title} maxLength={120} onChange={(e) => ed.setField('title', e.target.value)} />
        </label>
        <label className="dlib-field" htmlFor={fid('summary')}>
          <span>Summary</span>
          <textarea id={fid('summary')} rows={3} value={draft.summary} onChange={(e) => ed.setField('summary', e.target.value)} />
        </label>
        <div className="dlib-fields-2">
          <label className="dlib-field" htmlFor={fid('category')}>
            <span>Category</span>
            <select id={fid('category')} value={draft.category} onChange={(e) => ed.setField('category', e.target.value as DetailCategory)}>
              {DETAIL_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="dlib-field" htmlFor={fid('ref')}>
            <span>Reference project</span>
            <input id={fid('ref')} type="text" value={draft.referenceProject} onChange={(e) => ed.setField('referenceProject', e.target.value)} />
          </label>
        </div>

        {draft.labels.length > 0 && (
          <fieldset className="dlib-labels">
            <legend>Leader labels</legend>
            {draft.labels.map((text, i) => (
              <input
                key={i}
                type="text"
                aria-label={`Leader label ${i + 1}`}
                value={text}
                onChange={(e) => ed.setLabel(i, e.target.value)}
              />
            ))}
          </fieldset>
        )}
      </div>

      {spec && spec.questions.length > 0 && (
        <section className="dlib-questions" aria-label="Questions from the model">
          <h3>Questions from the model</h3>
          <ul>
            {spec.questions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </section>
      )}
      {spec && (
        <p className="dlib-scale">
          Scale: {spec.scale.basis} ({spec.scale.source}).
        </p>
      )}

      <div className="dlib-regen">
        {knownField}
        {descField}
        {regenerateBlock}
        <p className="dlib-hint">Regenerating redraws the whole detail from the photo, removes the approval, drops unsaved edits, and counts toward today’s limit.</p>
      </div>

      <div className="dlib-actions">
        <button type="button" className="dlib-btn dlib-btn-primary" disabled={ed.busy || !ed.dirty} onClick={() => void doSave()}>
          Save
        </button>
        <button type="button" className="dlib-btn" disabled={ed.busy} onClick={() => void doSave(!entry.approved)}>
          {entry.approved ? 'Remove approval' : 'Approve'}
        </button>
        <button type="button" className="dlib-btn" disabled={!shown} onClick={() => shown && void doDownload(() => downloadDxf(shown, title, date))}>
          Download DXF
        </button>
        <button type="button" className="dlib-btn" onClick={() => void doDownload(() => downloadPhoto(entry.id, title))}>
          Download photo
        </button>
        {deleteBlock}
      </div>
      {dlError && (
        <p className="dlib-note dlib-note-warn" role="alert">
          {dlError}
        </p>
      )}
    </div>
  );
}
