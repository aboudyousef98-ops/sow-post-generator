// Pieces of the Detail Library shared by the web tab (DetailLibraryTab) and
// the phone screen (mobile/MobileDetails): config banner, list row, skeletons
// and the whole detail view. Styling is `.dlib-*` in theme.css; the phone
// shell only adjusts sizes under `.m-app`. Logic lives in lib/useDetailLibrary.

import { useEffect, useMemo, useState } from 'react';
import { detailPhotoUrl, detailThumbUrl, type DetailConfig } from '../lib/detailApi';
import { DETAIL_CATEGORIES, type DetailCategory, type DetailEntry, type DetailSpec } from '../lib/detail/spec';
import {
  FORBIDDEN_MESSAGE,
  STATUS_LABEL,
  downloadDxf,
  downloadPhoto,
  errorText,
  formatDate,
  statusKey,
  useDetailEditor,
} from '../lib/useDetailLibrary';
import DetailPreview from './DetailPreview';
import { Bone, SkeletonStatus } from './Skeleton';
import './DetailLibrary.css';

// ---- small pieces ---------------------------------------------------------------

export function ForbiddenNote() {
  return (
    <div className="dlib-note" role="alert">
      {FORBIDDEN_MESSAGE}
    </div>
  );
}

export function ConfigBanner({ config }: { config: DetailConfig | null }) {
  if (!config) return null;
  const left = Math.max(0, config.dailyCap - config.usedToday);
  return (
    <div className="dlib-config">
      {config.ai === 'mock' && (
        <p className="dlib-note dlib-note-warn" data-testid="detail-mock-banner">
          Mock mode: no AI key is set, so every photo returns the same sample drawing.
        </p>
      )}
      {config.ai === 'off' && (
        <p className="dlib-note dlib-note-warn" data-testid="detail-off-banner">
          AI not configured. Uploads are disabled.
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
      <button type="button" className="dlib-row" onClick={() => onOpen(entry.id)}>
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

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <SkeletonStatus message="Loading the detail library…">
      <ul className="dlib-list">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i}>
            <div className="dlib-row dlib-row-skel">
              <span className="dlib-thumb">
                <Bone style={{ blockSize: '100%', borderRadius: 0 }} />
              </span>
              <span className="dlib-row-body">
                <Bone style={{ inlineSize: '55%', blockSize: 16 }} />
                <Bone style={{ inlineSize: '90%' }} />
                <Bone style={{ inlineSize: '35%', blockSize: 11 }} />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </SkeletonStatus>
  );
}

/** The photo + preview pair, then the field rows. Used while loading and while generating. */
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

// ---- the detail view ----------------------------------------------------------------------

interface DetailViewProps {
  id: string;
  onBack: () => void;
  /** A fresh copy of the entry (save, poll, regenerate): keep the list row in step. */
  onEntry: (e: DetailEntry) => void;
  onRemoved: (id: string) => void;
  /** False when the server says AI is off: Regenerate / Try again are disabled. */
  canGenerate: boolean;
}

export function DetailView({ id, onBack, onEntry, onRemoved, canGenerate }: DetailViewProps) {
  const ed = useDetailEditor(id, onEntry, onRemoved);
  const [armed, setArmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dlError, setDlError] = useState<string | null>(null);
  const { entry, spec, draft } = ed;

  useEffect(() => {
    setArmed(false);
    setNotice(null);
    setDlError(null);
  }, [id]);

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

  if (ed.load === 'forbidden') {
    return (
      <div className="dlib-detail">
        {back}
        <ForbiddenNote />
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
        <p className="dlib-note dlib-note-warn" role="alert">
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
      <h2 className="dlib-detail-title">{title}</h2>
      <StatusBadge entry={entry} />
    </div>
  );

  const deleteBlock = armed ? (
    <div className="dlib-confirm" role="alertdialog" aria-label="Confirm delete">
      <span>Delete “{title}” from the library?</span>
      <button type="button" className="dlib-btn dlib-btn-danger" disabled={ed.busy} onClick={() => void ed.remove()}>
        Delete
      </button>
      <button type="button" className="dlib-btn" onClick={() => setArmed(false)}>
        Cancel
      </button>
    </div>
  ) : (
    <button type="button" className="dlib-btn dlib-btn-danger" onClick={() => setArmed(true)}>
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
        <div className="dlib-actions">
          <button type="button" className="dlib-btn dlib-btn-primary" disabled={ed.busy || !canGenerate} onClick={() => void doRegenerate()}>
            Try again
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

  const fid = (n: string) => `dlib-${id}-${n}`;
  return (
    <div className="dlib-detail" data-testid="detail-ready">
      {header}
      <div className="dlib-pair">
        <figure className="dlib-photo">
          <img src={detailPhotoUrl(entry.id)} alt="Original photo" />
        </figure>
        <div className="dlib-preview">{shown && <DetailPreview spec={shown} title={title} />}</div>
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
        <label className="dlib-field" htmlFor={fid('known')}>
          <span>Known dimension</span>
          <input
            id={fid('known')}
            type="text"
            placeholder="gutter box = 48 in"
            value={draft.knownDimension}
            onChange={(e) => ed.setField('knownDimension', e.target.value)}
          />
        </label>
        <button type="button" className="dlib-btn" disabled={ed.busy || !canGenerate} onClick={() => void doRegenerate()}>
          Regenerate
        </button>
        <p className="dlib-hint">Regenerating redraws the whole detail from the photo, drops unsaved edits, and counts toward today’s limit.</p>
      </div>

      <div className="dlib-actions">
        <button type="button" className="dlib-btn dlib-btn-primary" disabled={ed.busy || !ed.dirty} onClick={() => void doSave()}>
          Save
        </button>
        <button type="button" className="dlib-btn" disabled={ed.busy} onClick={() => void doSave(!entry.approved)}>
          {entry.approved ? 'Remove approval' : 'Approve'}
        </button>
        <button type="button" className="dlib-btn" disabled={!shown} onClick={() => shown && void doDownload(() => downloadDxf(shown, title))}>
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
