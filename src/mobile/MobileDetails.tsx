// Phone › Admin › Details (admin only): the same Detail Library as the web tab
// (components/DetailLibraryTab) on the same hook and the same pieces, with two
// capture buttons — "Take photo" opens the camera, "Choose from gallery" the
// photo picker. Phones cannot open a DXF, so the preview is the main view; the
// DXF download is still there for sharing it on. The search box is
// type="search" so the layout latch never holds a layout switch for it.
// Under the config banner sits the same admin-only Anthropic API key section
// as the web (components/DetailAiKey); its password box holds the latch.

import { useMemo, useRef, useState } from 'react';
import AiKeySection from '../components/DetailAiKey';
import { AccessNote, ConfigBanner, DescriptionField, DetailView, EntryRow, ListSkeleton, useRestoreFocus } from '../components/DetailParts';
import { DETAIL_CATEGORIES, type DetailCategory } from '../lib/detail/spec';
import { canGenerateWith, filterEntries, useDetailList, useOpenDetailId } from '../lib/useDetailLibrary';

export default function MobileDetails() {
  const [openId, setOpenId] = useOpenDetailId();
  const lib = useDetailList({ pausePolling: !!openId });
  useRestoreFocus(openId);
  const [known, setKnown] = useState('');
  const [desc, setDesc] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<DetailCategory | ''>('');
  const [localError, setLocalError] = useState<string | null>(null);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  // Only when the settings are known and AI is not off (unknown / failed to load = off).
  const canGenerate = canGenerateWith(lib.config);
  const canUpload = canGenerate && !lib.uploading;
  const shown = useMemo(() => filterEntries(lib.entries ?? [], query, category), [lib.entries, query, category]);

  const take = async (file: File | undefined) => {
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
  };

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
      <ConfigBanner config={lib.config} error={lib.configError} onRetry={() => void lib.reloadConfig()} />
      <AiKeySection className="m-card m-pad" idPrefix="mdlib" onChanged={() => void lib.reloadConfig()} />

      <section className="m-card m-pad dlib-capture" aria-label="Add a photo">
        <div className="dlib-capture-btns">
          <button type="button" className="dlib-btn dlib-btn-primary" disabled={!canUpload} onClick={() => camera.current?.click()}>
            {lib.uploading ? 'Uploading…' : 'Take photo'}
          </button>
          <button type="button" className="dlib-btn" disabled={!canUpload} onClick={() => gallery.current?.click()}>
            Choose from gallery
          </button>
        </div>
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-label="Take photo input"
          onChange={(e) => {
            void take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={gallery}
          type="file"
          accept="image/*"
          hidden
          aria-label="Choose from gallery input"
          onChange={(e) => {
            void take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <label className="dlib-field" htmlFor="mdlib-known">
          <span>Known dimension (optional)</span>
          <input id="mdlib-known" type="text" placeholder="gutter box = 48 in" value={known} onChange={(e) => setKnown(e.target.value)} />
        </label>
        <DescriptionField id="mdlib-desc" value={desc} onChange={setDesc} />
        <p className="dlib-hint">Take the photo straight on, with the whole detail in the frame.</p>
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
        <ListSkeleton rows={3} />
      ) : shown.length === 0 ? (
        <p className="dlib-empty">{lib.entries.length === 0 ? 'No details yet. Take a photo to start the library.' : 'No details match.'}</p>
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
