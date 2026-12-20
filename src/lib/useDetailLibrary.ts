// Shared logic for the Detail Library (photo -> CAD), used by the web tab
// (components/DetailLibraryTab.tsx) AND the phone screen (mobile/MobileDetails.tsx)
// so the two cannot drift: the list + config, one entry with polling while it
// generates, the edit draft with save / regenerate / approve / delete, and the
// download helpers. Admin only: the server refuses everyone else, and a
// 401/403 here becomes `forbidden` (a plain message, never a crash).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDetail,
  detailPhotoUrl,
  getDetail,
  getDetailConfig,
  listDetails,
  regenerateDetail,
  removeDetail,
  updateDetail,
  type DetailApiError,
  type DetailConfig,
  type DetailPatch,
} from './detailApi';
import { todayIso } from './dates';
import { defaultPhotoFileName } from './detail/layout';
import type { DetailCategory, DetailEntry, DetailSpec } from './detail/spec';
import { prepareDetailPhoto } from './image';

export const POLL_MS = 3000;

// ---- pure helpers ---------------------------------------------------------------

export const FORBIDDEN_MESSAGE = 'The Detail Library is for admins only. Ask an admin for access.';

export function apiStatus(e: unknown): number | undefined {
  return typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number'
    ? (e as { status: number }).status
    : undefined;
}

export const isForbidden = (e: unknown): boolean => apiStatus(e) === 401 || apiStatus(e) === 403;

export function errorText(e: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (apiStatus(e) === 429) return 'The daily generation limit has been reached. Try again tomorrow.';
  if (apiStatus(e) === 503) return 'AI not configured.';
  if (typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string') {
    const m = (e as { message: string }).message;
    if (m) return m;
  }
  return fallback;
}

export type StatusKey = 'generating' | 'draft' | 'approved' | 'failed';
export const statusKey = (e: DetailEntry): StatusKey =>
  e.status === 'generating' ? 'generating' : e.status === 'failed' ? 'failed' : e.approved ? 'approved' : 'draft';
export const STATUS_LABEL: Record<StatusKey, string> = {
  generating: 'Generating',
  draft: 'Draft',
  approved: 'Approved',
  failed: 'Failed',
};

/** Text search over title / summary / category / reference project / author, plus a category filter. */
export function filterEntries(entries: DetailEntry[], query: string, category: DetailCategory | ''): DetailEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) => {
    if (category && e.category !== category) return false;
    if (!q) return true;
    return [e.title, e.summary, e.category, e.referenceProject, e.author].some((f) => (f || '').toLowerCase().includes(q));
  });
}

/** Safe base file name for the DXF and the photo (same for both). */
export const detailBaseName = (title: string): string => defaultPhotoFileName(title).replace(/\.jpg$/, '');

export const formatDate = (iso: string): string => (iso ? iso.slice(0, 10) : '');

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The DXF writer carries an 18 KB seed, so it is only loaded when someone downloads. */
export async function downloadDxf(spec: DetailSpec, title: string, date: string = todayIso()): Promise<void> {
  const base = detailBaseName(title);
  const { buildDetailDxf } = await import('./detail/dxf');
  const text = buildDetailDxf(spec, { photoFileName: `${base}.jpg`, date });
  saveBlob(new Blob([text], { type: 'application/dxf' }), `${base}.dxf`);
}

/** Same-origin, the session cookie authorises it. */
export async function downloadPhoto(id: string, title: string): Promise<void> {
  const res = await fetch(detailPhotoUrl(id));
  if (!res.ok) throw { status: res.status, message: `Could not download the photo (HTTP ${res.status}).` };
  saveBlob(await res.blob(), `${detailBaseName(title)}.jpg`);
}

// ---- polling (stops on unmount; backs off while the tab is hidden) -----------------

export function usePolling(active: boolean, fn: () => void, ms: number = POLL_MS): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (stopped) return;
      if (typeof document !== 'undefined' && document.hidden) {
        t = setTimeout(tick, ms * 4); // hidden: look rarely
        return;
      }
      ref.current();
      t = setTimeout(tick, ms);
    };
    t = setTimeout(tick, ms);
    const onVisible = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        clearTimeout(t);
        tick();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, ms]);
}

// ---- which entry is open (survives a web <-> phone layout switch) ------------------

let rememberedId: string | null = null;
export function useOpenDetailId(): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(rememberedId);
  const set = useCallback((v: string | null) => {
    rememberedId = v;
    setId(v);
  }, []);
  return [id, set];
}
/** Tests: forget the open entry and any kept edits. */
export function resetDetailMemory(): void {
  rememberedId = null;
  drafts.clear();
}

// ---- the list + config -------------------------------------------------------------

export interface DetailList {
  entries: DetailEntry[] | null;
  config: DetailConfig | null;
  forbidden: boolean;
  error: string | null;
  uploading: boolean;
  uploadError: string | null;
  reload: () => Promise<void>;
  /** Downscale + upload. Resolves with the new entry, or null when it failed (see uploadError). */
  upload: (file: File | Blob, knownDimension: string) => Promise<DetailEntry | null>;
  /** Replace one row (after a save / poll in the detail view). */
  patchEntry: (e: DetailEntry) => void;
  dropEntry: (id: string) => void;
}

export function useDetailList(): DetailList {
  const [entries, setEntries] = useState<DetailEntry[] | null>(null);
  const [config, setConfig] = useState<DetailConfig | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadConfig = useCallback(async () => {
    try {
      const c = await getDetailConfig();
      if (alive.current) setConfig(c);
    } catch (e) {
      if (alive.current && isForbidden(e)) setForbidden(true);
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const list = await listDetails();
      if (!alive.current) return;
      setEntries(list);
      setError(null);
    } catch (e) {
      if (!alive.current) return;
      if (isForbidden(e)) setForbidden(true);
      else setError(errorText(e, 'Could not load the library.'));
      setEntries((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    void reload();
    void loadConfig();
  }, [reload, loadConfig]);

  // Rows that are still generating get their status refreshed.
  const anyGenerating = !!entries?.some((e) => e.status === 'generating');
  usePolling(anyGenerating, () => void reload());

  const upload = useCallback(
    async (file: File | Blob, knownDimension: string): Promise<DetailEntry | null> => {
      setUploading(true);
      setUploadError(null);
      try {
        const { photoDataUrl, thumbDataUrl } = await prepareDetailPhoto(file);
        const kd = knownDimension.trim();
        const entry = await createDetail({ photoDataUrl, thumbDataUrl, ...(kd ? { knownDimension: kd } : {}) });
        if (!alive.current) return entry;
        setEntries((prev) => [entry, ...(prev ?? []).filter((e) => e.id !== entry.id)]);
        void loadConfig();
        return entry;
      } catch (e) {
        if (alive.current) {
          if (isForbidden(e)) setForbidden(true);
          else setUploadError(errorText(e, 'The photo could not be uploaded.'));
        }
        return null;
      } finally {
        if (alive.current) setUploading(false);
      }
    },
    [loadConfig],
  );

  const patchEntry = useCallback((e: DetailEntry) => {
    setEntries((prev) => (prev ? prev.map((x) => (x.id === e.id ? e : x)) : prev));
  }, []);
  const dropEntry = useCallback((id: string) => {
    setEntries((prev) => (prev ? prev.filter((x) => x.id !== id) : prev));
  }, []);

  return { entries, config, forbidden, error, uploading, uploadError, reload, upload, patchEntry, dropEntry };
}

// ---- one entry + its edit draft ------------------------------------------------------

export interface Draft {
  title: string;
  summary: string;
  category: DetailCategory;
  referenceProject: string;
  /** One text per spec leader, same order. */
  labels: string[];
  knownDimension: string;
}

/** Typed-but-unsaved edits, kept outside React so a web <-> phone layout switch (which remounts) does not drop them. */
const drafts = new Map<string, { baseRev: number; draft: Draft }>();

function draftFrom(entry: DetailEntry, spec: DetailSpec | null): Draft {
  return {
    title: entry.title,
    summary: entry.summary,
    category: entry.category,
    referenceProject: entry.referenceProject,
    labels: (spec?.leaders ?? []).map((l) => l.text),
    knownDimension: entry.knownDimension ?? '',
  };
}

/** Lay the fields the admin actually changed (vs `old`) over a fresh server copy. */
function rebase(old: Draft, mine: Draft, fresh: Draft): Draft {
  const pick = <K extends 'title' | 'summary' | 'category' | 'referenceProject'>(k: K): Draft[K] => (mine[k] !== old[k] ? mine[k] : fresh[k]);
  return {
    title: pick('title'),
    summary: pick('summary'),
    category: pick('category'),
    referenceProject: pick('referenceProject'),
    labels: fresh.labels.map((l, i) => (mine.labels.length === fresh.labels.length && mine.labels[i] !== old.labels[i] ? mine.labels[i] : l)),
    knownDimension: mine.knownDimension,
  };
}

export type EntryLoad = 'loading' | 'ready' | 'error' | 'forbidden';

export interface DetailEditor {
  load: EntryLoad;
  loadError: string | null;
  entry: DetailEntry | null;
  spec: DetailSpec | null;
  draft: Draft | null;
  setField: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  setLabel: (index: number, text: string) => void;
  dirty: boolean;
  busy: boolean;
  /** A failed action, or the rev-conflict explanation. */
  message: string | null;
  save: (approved?: boolean) => Promise<boolean>;
  toggleApproved: () => Promise<boolean>;
  regenerate: () => Promise<boolean>;
  remove: () => Promise<boolean>;
  reload: () => Promise<void>;
}

export function useDetailEditor(id: string, onEntry: (e: DetailEntry) => void, onRemoved: (id: string) => void): DetailEditor {
  const [load, setLoad] = useState<EntryLoad>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entry, setEntry] = useState<DetailEntry | null>(null);
  const [spec, setSpec] = useState<DetailSpec | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const alive = useRef(true);
  const inflight = useRef(false);
  const cur = useRef({ entry, spec, draft });
  cur.current = { entry, spec, draft };
  const cb = useRef({ onEntry, onRemoved });
  cb.current = { onEntry, onRemoved };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setDraft = useCallback((next: Draft, baseRev: number) => {
    drafts.set(idRef.current, { baseRev, draft: next });
    setDraftState(next);
  }, []);
  const idRef = useRef(id);
  idRef.current = id;

  /** Take a server copy. Keeps typed edits unless `resetDraft`; rebases them onto the new rev. */
  const apply = useCallback(
    (e: DetailEntry, s: DetailSpec | null, resetDraft: boolean) => {
      setEntry(e);
      setSpec(s);
      cb.current.onEntry(e);
      if (e.status === 'generating') {
        drafts.delete(e.id);
        setDraftState(draftFrom(e, s));
        return;
      }
      const kept = drafts.get(e.id);
      if (!resetDraft && kept && kept.baseRev === e.rev) {
        setDraftState(kept.draft);
      } else if (!resetDraft && kept && kept.draft.labels.length === (s?.leaders.length ?? 0)) {
        // Someone else saved: keep what was typed, move it onto the new revision.
        setDraft(kept.draft, e.rev);
      } else if (!resetDraft && kept) {
        setDraft({ ...kept.draft, labels: (s?.leaders ?? []).map((l) => l.text) }, e.rev);
      } else {
        drafts.delete(e.id);
        setDraftState(draftFrom(e, s));
      }
    },
    [setDraft],
  );

  const fetchOnce = useCallback(
    async (resetDraft: boolean) => {
      if (inflight.current) return;
      inflight.current = true;
      try {
        const r = await getDetail(id);
        if (!alive.current || idRef.current !== id) return;
        apply(r.entry, r.spec, resetDraft);
        setLoad('ready');
        setLoadError(null);
      } catch (e) {
        if (!alive.current) return;
        if (isForbidden(e)) setLoad('forbidden');
        else if (cur.current.entry) setMessage(errorText(e));
        else {
          setLoad('error');
          setLoadError(apiStatus(e) === 404 ? 'This detail no longer exists.' : errorText(e, 'Could not load this detail.'));
        }
      } finally {
        inflight.current = false;
      }
    },
    [id, apply],
  );

  useEffect(() => {
    setLoad('loading');
    setEntry(null);
    setSpec(null);
    setDraftState(null);
    setMessage(null);
    void fetchOnce(false);
  }, [fetchOnce]);

  usePolling(entry?.status === 'generating', () => void fetchOnce(true));

  const setField = useCallback<DetailEditor['setField']>(
    (key, value) => {
      const { draft: d, entry: e } = cur.current;
      if (!d || !e) return;
      setDraft({ ...d, [key]: value }, e.rev);
    },
    [setDraft],
  );
  const setLabel = useCallback(
    (index: number, text: string) => {
      const { draft: d, entry: e } = cur.current;
      if (!d || !e) return;
      setDraft({ ...d, labels: d.labels.map((l, i) => (i === index ? text : l)) }, e.rev);
    },
    [setDraft],
  );

  const dirty = useMemo(() => {
    if (!entry || !draft) return false;
    const base = draftFrom(entry, spec);
    return (
      draft.title !== base.title ||
      draft.summary !== base.summary ||
      draft.category !== base.category ||
      draft.referenceProject !== base.referenceProject ||
      draft.labels.some((l, i) => l !== base.labels[i])
    );
  }, [entry, spec, draft]);

  const run = useCallback(async (fn: () => Promise<boolean>): Promise<boolean> => {
    setBusy(true);
    setMessage(null);
    try {
      return await fn();
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  const save = useCallback(
    (approved?: boolean) =>
      run(async () => {
        const { entry: e, spec: s, draft: d } = cur.current;
        if (!e || !d) return false;
        const patch: DetailPatch = {
          rev: e.rev,
          title: d.title.trim() || e.title,
          summary: d.summary,
          category: d.category,
          referenceProject: d.referenceProject,
        };
        if (approved !== undefined) patch.approved = approved;
        if (s && d.labels.some((l, i) => l !== s.leaders[i]?.text)) {
          patch.spec = { ...s, leaders: s.leaders.map((l, i) => ({ ...l, text: d.labels[i] ?? l.text })) };
        }
        try {
          const r = await updateDetail(e.id, patch);
          if (!alive.current) return true;
          drafts.delete(e.id);
          apply(r.entry, r.spec, true);
          return true;
        } catch (err) {
          if (!alive.current) return false;
          if (isForbidden(err)) setLoad('forbidden');
          else if ((err as DetailApiError).code === 'rev-conflict') {
            setMessage(
              'Someone else changed this detail while you were editing. It has been reloaded; the fields you changed still hold your text. Check them and save again.',
            );
            try {
              const r = await getDetail(e.id);
              if (alive.current) {
                const next = rebase(draftFrom(e, s), d, draftFrom(r.entry, r.spec));
                apply(r.entry, r.spec, true);
                setDraft(next, r.entry.rev);
              }
            } catch {
              /* the message above already tells them to retry */
            }
          } else setMessage(errorText(err, 'Could not save.'));
          return false;
        }
      }),
    [run, apply, setDraft],
  );

  const toggleApproved = useCallback(() => save(!cur.current.entry?.approved), [save]);

  const regenerate = useCallback(
    () =>
      run(async () => {
        const { entry: e, draft: d } = cur.current;
        if (!e || !d) return false;
        try {
          const next = await regenerateDetail(e.id, d.knownDimension.trim());
          if (!alive.current) return true;
          drafts.delete(e.id);
          apply(next, null, true);
          return true;
        } catch (err) {
          if (alive.current) {
            if (isForbidden(err)) setLoad('forbidden');
            else setMessage(errorText(err, 'Could not regenerate.'));
          }
          return false;
        }
      }),
    [run, apply],
  );

  const remove = useCallback(
    () =>
      run(async () => {
        const e = cur.current.entry;
        if (!e) return false;
        try {
          await removeDetail(e.id);
          drafts.delete(e.id);
          cb.current.onRemoved(e.id);
          return true;
        } catch (err) {
          if (alive.current) {
            if (isForbidden(err)) setLoad('forbidden');
            else setMessage(errorText(err, 'Could not delete.'));
          }
          return false;
        }
      }),
    [run],
  );

  const reload = useCallback(() => fetchOnce(true), [fetchOnce]);

  return { load, loadError, entry, spec, draft, setField, setLabel, dirty, busy, message, save, toggleApproved, regenerate, remove, reload };
}
