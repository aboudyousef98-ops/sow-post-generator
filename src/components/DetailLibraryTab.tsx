// Admin › Detail Library (web): upload a site photo, the server turns it into a
// CAD detail (DXF), the admin reviews the preview, edits and approves it.
// Admin only — App renders it behind the same guard as Insights, and the
// server refuses everyone else. Logic is in lib/useDetailLibrary (shared with
// the phone screen); pieces are in DetailParts. The search box carries
// type="search" so the layout latch never holds a layout switch for it; the
// edit fields are NOT marked autosaved, so typed text still holds the latch.
// Under the config banner sits the admin-only Anthropic API key section
// (DetailAiKey, shared with the phone); its password box holds the latch too.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DETAIL_CATEGORIES, type DetailCategory } from '../lib/detail/spec';
import { canGenerateWith, filterEntries, useDetailList, useOpenDetailId } from '../lib/useDetailLibrary';
import AiKeySection from './DetailAiKey';
import { AccessNote, ConfigBanner, DescriptionField, DetailView, EntryRow, ListSkeleton, useRestoreFocus } from './DetailParts';

export default function DetailLibraryTab() {
  const [openId, setOpenId] = useOpenDetailId();
  const lib = useDetailList({ pausePolling: !!openId });
  useRestoreFocus(openId);
  const [known, setKnown] = useState('');
  const [desc, setDesc] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<DetailCategory | ''>('');
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Only when the settings are known and AI is not off (unknown / failed to load = off).
  const canGenerate = canGenerateWith(lib.config);
  const canUpload = canGenerate && !lib.uploading;

  const take = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        setLocalError('That file is not an image.');
        return;
      }
      setLocalError(null);
      const entry = await lib.upload(file, known, desc);
      if (entry) {
        setKnown('');
        setDesc('');
        setOpenId(entry.id);
      }
    },
    [lib, known, desc, setOpenId],
  );

  // Paste an image (screenshot, copied photo) while the library list is showing.
  useEffect(() => {
    if (openId || !canUpload) return;
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.kind === 'file' && i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) {
        e.preventDefault();
        void take(file);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [openId, canUpload, take]);

  const shown = useMemo(() => filterEntries(lib.entries ?? [], query, category), [lib.entries, query, category]);

  if (lib.forbidden || lib.signedOut) {
    return (
      <div className="dlib" tabIndex={-1}>
        <AccessNote kind={lib.forbidden ? 'forbidden' : 'signin'} onRetry={() => void lib.reload()} />
      </div>
    );
  }

  if (openId) {
    return (
      <div className="dlib" tabIndex={-1}>
        <DetailView
          id={openId}
          canGenerate={canGenerate}
          onRegenerated={() => void lib.reloadConfig()}
          onBack={() => {
            setOpenId(null);
            void lib.reload();
          }}
          onEntry={lib.patchEntry}
          onRemoved={(id) => {
            lib.dropEntry(id);
            setOpenId(null);
          }}
        />
      </div>
    );
  }

  return (
    <div className="dlib" tabIndex={-1}>
      <h1 className="dlib-h1">Detail Library</h1>
      <ConfigBanner config={lib.config} error={lib.configError} onRetry={() => void lib.reloadConfig()} />
      <AiKeySection className="card" idPrefix="dlib" onChanged={() => void lib.reloadConfig()} />

      <section
        className={`card dlib-capture ${dragging ? 'dlib-dragging' : ''}`}
        aria-label="Add a photo"
        onDragOver={(e) => {
          if (!canUpload) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (canUpload) void take(e.dataTransfer.files?.[0]);
        }}
      >
        <div className="dlib-drop">
          <p>Drop a photo here, paste one with Ctrl+V, or</p>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            hidden
            aria-label="Choose a photo"
            onChange={(e) => {
              void take(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button type="button" className="dlib-btn dlib-btn-primary" disabled={!canUpload} onClick={() => fileInput.current?.click()}>
            {lib.uploading ? 'Uploading…' : 'Choose a photo'}
          </button>
        </div>
        <label className="dlib-field" htmlFor="dlib-known">
          <span>Known dimension (optional)</span>
          <input id="dlib-known" type="text" placeholder="gutter box = 48 in" value={known} onChange={(e) => setKnown(e.target.value)} />
        </label>
        <DescriptionField id="dlib-desc" value={desc} onChange={setDesc} />
        <p className="dlib-hint">Take the photo straight on, with the whole detail in the frame. A known dimension makes the scale reliable.</p>
        {(localError || lib.uploadError) && (
          <p className="dlib-note dlib-note-warn" role="alert">
            {localError || lib.uploadError}
          </p>
        )}
      </section>

      <div className="dlib-filters">
        <input
          type="search"
          className="dlib-search"
          aria-label="Search the library"
          placeholder="Search title, summary, project, author"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value as DetailCategory | '')}>
          <option value="">All categories</option>
          {DETAIL_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      {lib.error && (
        <p className="dlib-note dlib-note-warn" role="alert">
          {lib.error}{' '}
          <button type="button" className="dlib-btn" onClick={() => void lib.reload()}>
            Retry
          </button>
        </p>
      )}
      {lib.entries === null ? (
        <ListSkeleton />
      ) : shown.length === 0 ? (
        <p className="dlib-empty">{lib.entries.length === 0 ? 'No details yet. Add a photo to start the library.' : 'No details match.'}</p>
      ) : (
        <ul className="dlib-list" aria-label="Details">
          {shown.map((e) => (
            <EntryRow key={e.id} entry={e} onOpen={setOpenId} />
          ))}
        </ul>
      )}
    </div>
  );
}
