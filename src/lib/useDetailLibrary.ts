// Shared logic for the Detail Library (photo -> CAD), used by the web tab
// (components/DetailLibraryTab.tsx) AND the phone screen (mobile/MobileDetails.tsx)
// so the two cannot drift: the list + config, one entry with polling while it
// generates, the edit draft with save / regenerate / approve / delete, and the
// download helpers. Admin only: the server refuses everyone else, and a
// 403 becomes `forbidden` and 401 `signedOut` (plain messages, never a crash).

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
import { draftKey, drafts, remembered, resetDetailMemory, userKey } from './detailMemory';
import { todayIso } from './dates';
import { currentWantsPhone } from '../mobile/useIsMobile';
import type { DetailCategory, DetailEntry, DetailSpec } from './detail/spec';
import { prepareDetailPhoto } from './image';

export const POLL_MS = 3000;
/** After a 401, how often to look for the sign-in having landed. */
export const SIGNIN_RECHECK_MS = 5000;

// ---- pure helpers ---------------------------------------------------------------

export const FORBIDDEN_MESSAGE = 'The Detail Library is for admins only. Ask an admin for access.';

export function apiStatus(e: unknown): number | undefined {
  return typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number'
    ? (e as { status: number }).status
    : undefined;
}

export const SIGNED_OUT_MESSAGE = 'Your session has expired. Sign in again to continue.';
export const GONE_MESSAGE = 'This detail no longer exists.';
export const CONFIG_ERROR_MESSAGE = 'Could not check the AI settings, so uploads are paused. Try again.';
export const PHOTO_UNREADABLE_MESSAGE = 'This photo could not be read. Use a JPEG or PNG.';

/** 401 (expired session) or 403 (not an admin). */
export const isForbidden = (e: unknown): boolean => apiStatus(e) === 401 || apiStatus(e) === 403;
export const isGone = (e: unknown): boolean => apiStatus(e) === 404;
/** What the screen is allowed to do: 'forbidden' (403, not an admin) and 'signin' (401, session expired) each get their own note. */
export type Access = 'ok' | 'forbidden' | 'signin';
export const accessOf = (e: unknown): Access => (apiStatus(e) === 401 ? 'signin' : apiStatus(e) === 403 ? 'forbidden' : 'ok');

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

/** Safe base file name for the DXF and the photo (same for both). Unicode letters and digits are kept (nothing is transliterated). */
export const detailBaseName = (title: string): string =>
  title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'detail';

export const formatDate = (iso: string): string => (iso ? iso.slice(0, 10) : '');

/** Blob URLs live this long after a download starts: slow phones read them late. */
export const REVOKE_AFTER_MS = 30_000;

function anchorDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

/** Phones: the share sheet (save to Files, send to AutoCAD, mail) when the browser can share this file; otherwise, and everywhere else, a normal download. */
async function saveBlob(blob: Blob, name: string): Promise<void> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && currentWantsPhone()) {
    try {
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return; // they closed the sheet
      /* anything else: fall through to the plain download */
    }
  }
  anchorDownload(blob, name);
}

/** The DXF writer carries an 18 KB seed, so it is only loaded when someone downloads. */
export async function downloadDxf(spec: DetailSpec, title: string, date: string = todayIso()): Promise<void> {
  const base = detailBaseName(title);
  const { buildDetailDxf } = await import('./detail/dxf');
  const text = buildDetailDxf(spec, { photoFileName: `${base}.jpg`, date });
  await saveBlob(new Blob([text], { type: 'application/dxf' }), `${base}.dxf`);
}

/** Same-origin, the session cookie authorises it. */
export async function downloadPhoto(id: string, title: string): Promise<void> {
  const res = await fetch(detailPhotoUrl(id));
  if (!res.ok) throw { status: res.status, message: `Could not download the photo (HTTP ${res.status}).` };
  await saveBlob(await res.blob(), `${detailBaseName(title)}.jpg`);
}

// ---- polling (one request at a time; stopped while the page is hidden) ----------------

/**
 * Calls `fn` every `ms` while `active`. The next call is scheduled only after
 * the previous one has finished, so a slow request can never overlap or be
 * overtaken. While the document is hidden nothing is scheduled at all; one
 * refresh runs when it becomes visible again. Stops on unmount.
 */
export function usePolling(active: boolean, fn: () => unknown, ms: number = POLL_MS): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let running = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const hidden = () => typeof document !== 'undefined' && document.hidden;
    const schedule = () => {
      clearTimeout(t);
      if (stopped || hidden()) return;
      t = setTimeout(() => void run(), ms);
    };
    const run = async () => {
      if (stopped || running || hidden()) return;
      running = true;
      try {
        await ref.current();
      } catch {
        /* the callback reports its own errors */
      } finally {
        running = false;
      }
      schedule();
    };
    schedule();
    const onVisible = () => {
      if (hidden()) {
        clearTimeout(t);
        return;
      }
      clearTimeout(t);
      void run();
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

export function useOpenDetailId(): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(() => remembered.get(userKey()) ?? null);
  const set = useCallback((v: string | null) => {
    remembered.set(userKey(), v);
    setId(v);
  }, []);
  return [id, set];
}
export { resetDetailMemory };

// ---- the list + config -------------------------------------------------------------

export interface DetailList {
  entries: DetailEntry[] | null;
  config: DetailConfig | null;
  /** The settings could not be read (not a permission problem): uploads stay off until `reloadConfig` works. */
  configError: string | null;
  /** 403: not an admin. */
  forbidden: boolean;
  /** 401: the session expired. Clears by itself once a request works again. */
  signedOut: boolean;
  error: string | null;
  uploading: boolean;
  uploadError: string | null;
  /** The list and the settings (usage line). */
  reload: () => Promise<void>;
  reloadConfig: () => Promise<void>;
  /** Downscale + upload. Resolves with the new entry, or null when it failed (see uploadError). */
  upload: (file: File | Blob, knownDimension: string, description?: string) => Promise<DetailEntry | null>;
  /** Replace one row (after a save / poll in the detail view). */
  patchEntry: (e: DetailEntry) => void;
  dropEntry: (id: string) => void;
}

/** `pausePolling`: an entry is open, so its own view keeps its row fresh and the list stays quiet. */
export function useDetailList(opts: { pausePolling?: boolean } = {}): DetailList {
  const [entries, setEntries] = useState<DetailEntry[] | null>(null);
  const [config, setConfig] = useState<DetailConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access>('ok');
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const alive = useRef(true);
  const listSeq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadConfig = useCallback(async () => {
    try {
      const c = await getDetailConfig();
      if (!alive.current) return;
      setConfig(c);
      setConfigError(null);
    } catch (e) {
      if (!alive.current) return;
      if (isForbidden(e)) setAccess(accessOf(e));
      else setConfigError(CONFIG_ERROR_MESSAGE);
    }
  }, []);

  /** List only (what polling uses). A newer request wins: an older answer arriving late is dropped. */
  const loadList = useCallback(async () => {
    const mine = ++listSeq.current;
    try {
      const list = await listDetails();
      if (!alive.current || mine !== listSeq.current) return;
      setEntries(list);
      setError(null);
      setAccess('ok');
    } catch (e) {
      if (!alive.current || mine !== listSeq.current) return;
      if (isForbidden(e)) setAccess(accessOf(e));
      else setError(errorText(e, 'Could not load the library.'));
      setEntries((prev) => prev ?? []);
    }
  }, []);

  const reload = useCallback(async () => {
    await Promise.all([loadList(), loadConfig()]);
  }, [loadList, loadConfig]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Rows that are still generating get their status refreshed; nothing polls
  // after a 403, and after a 401 only a slow check for the sign-in to land.
  const anyGenerating = !!entries?.some((e) => e.status === 'generating');
  usePolling((access === 'ok' && anyGenerating && !opts.pausePolling) || access === 'signin', loadList, access === 'signin' ? SIGNIN_RECHECK_MS : POLL_MS);

  const upload = useCallback(
    async (file: File | Blob, knownDimension: string, description = ''): Promise<DetailEntry | null> => {
      setUploading(true);
      setUploadError(null);
      try {
        const { photoDataUrl, thumbDataUrl } = await prepareDetailPhoto(file);
        const kd = knownDimension.trim();
        const desc = description.trim();
        const entry = await createDetail({ photoDataUrl, thumbDataUrl, ...(kd ? { knownDimension: kd } : {}), ...(desc ? { description: desc } : {}) });
        if (!alive.current) return entry;
        setEntries((prev) => [entry, ...(prev ?? []).filter((e) => e.id !== entry.id)]);
        void loadConfig();
        return entry;
      } catch (e) {
        if (alive.current) {
          if (isForbidden(e)) setAccess(accessOf(e));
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

  return {
    entries,
    config,
    configError,
    forbidden: access === 'forbidden',
    signedOut: access === 'signin',
    error,
    uploading,
    uploadError,
    reload,
    reloadConfig: loadConfig,
    upload,
    patchEntry,
    dropEntry,
  };
}

/** Uploads and Regenerate need a config that loaded and says AI is not off. */
export const canGenerateWith = (config: DetailConfig | null): boolean => config !== null && config.ai !== 'off';

// ---- one entry + its edit draft ------------------------------------------------------

export interface Draft {
  title: string;
  summary: string;
  category: DetailCategory;
  referenceProject: string;
  /** One text per spec leader, same order. */
  labels: string[];
  knownDimension: string;
  description: string;
}

function draftFrom(entry: DetailEntry, spec: DetailSpec | null): Draft {
  return {
    title: entry.title,
    summary: entry.summary,
    category: entry.category,
    referenceProject: entry.referenceProject,
    labels: (spec?.leaders ?? []).map((l) => l.text),
    knownDimension: entry.knownDimension ?? '',
    description: entry.description ?? '',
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
    description: mine.description,
  };
}

/** Typed label edits that cannot be kept because the number of leaders changed. */
const labelsDropped = (old: Draft, mine: Draft, fresh: Draft): boolean =>
  mine.labels.length !== fresh.labels.length && mine.labels.some((l, i) => l !== old.labels[i]);

const LABELS_DROPPED_NOTE = 'The drawing now has a different number of leaders, so your label edits could not be kept. Your other changes are still there.';

export type EntryLoad = 'loading' | 'ready' | 'error' | 'forbidden' | 'signin';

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

export function useDetailEditor(
  id: string,
  onEntry: (e: DetailEntry) => void,
  onRemoved: (id: string) => void,
  onRegenerated?: () => void,
): DetailEditor {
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
  const cb = useRef({ onEntry, onRemoved, onRegenerated });
  cb.current = { onEntry, onRemoved, onRegenerated };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const idRef = useRef(id);
  idRef.current = id;
  const setDraft = useCallback((next: Draft, baseRev: number, base: Draft) => {
    drafts.set(draftKey(idRef.current), { baseRev, base, draft: next });
    setDraftState(next);
  }, []);

  /** Take a server copy. Keeps typed edits unless `resetDraft`; rebases them onto the new rev. */
  const apply = useCallback(
    (e: DetailEntry, s: DetailSpec | null, resetDraft: boolean) => {
      setEntry(e);
      setSpec(s);
      cb.current.onEntry(e);
      const key = draftKey(e.id);
      if (e.status === 'generating') {
        drafts.delete(key);
        setDraftState(draftFrom(e, s));
        return;
      }
      const kept = drafts.get(key);
      if (!resetDraft && kept && kept.baseRev === e.rev) {
        setDraftState(kept.draft);
      } else if (!resetDraft && kept) {
        // Someone else saved since these edits were made: keep only what was
        // really changed here and move it onto the new revision.
        const fresh = draftFrom(e, s);
        setDraft(rebase(kept.base, kept.draft, fresh), e.rev, fresh);
        if (labelsDropped(kept.base, kept.draft, fresh)) setMessage(LABELS_DROPPED_NOTE);
      } else {
        drafts.delete(key);
        setDraftState(draftFrom(e, s));
      }
    },
    [setDraft],
  );

  /** The entry is gone (deleted elsewhere): stop everything and say so. */
  const markGone = useCallback(() => {
    drafts.delete(draftKey(idRef.current));
    setEntry(null);
    setSpec(null);
    setDraftState(null);
    setLoad('error');
    setLoadError(GONE_MESSAGE);
  }, []);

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
        if (isForbidden(e)) setLoad(apiStatus(e) === 401 ? 'signin' : 'forbidden');
        else if (isGone(e)) markGone();
        else if (cur.current.entry) setMessage(errorText(e));
        else {
          setLoad('error');
          setLoadError(errorText(e, 'Could not load this detail.'));
        }
      } finally {
        inflight.current = false;
      }
    },
    [id, apply, markGone],
  );

  useEffect(() => {
    setLoad('loading');
    setEntry(null);
    setSpec(null);
    setDraftState(null);
    setMessage(null);
    void fetchOnce(false);
  }, [fetchOnce]);

  usePolling(entry?.status === 'generating' && load === 'ready', () => fetchOnce(true));

  const setField = useCallback<DetailEditor['setField']>(
    (key, value) => {
      const { draft: d, entry: e, spec: s } = cur.current;
      if (!d || !e) return;
      setDraft({ ...d, [key]: value }, e.rev, draftFrom(e, s));
    },
    [setDraft],
  );
  const setLabel = useCallback(
    (index: number, text: string) => {
      const { draft: d, entry: e, spec: s } = cur.current;
      if (!d || !e) return;
      setDraft({ ...d, labels: d.labels.map((l, i) => (i === index ? text : l)) }, e.rev, draftFrom(e, s));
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
          drafts.delete(draftKey(e.id));
          apply(r.entry, r.spec, true);
          return true;
        } catch (err) {
          if (!alive.current) return false;
          if (isForbidden(err)) setLoad(apiStatus(err) === 401 ? 'signin' : 'forbidden');
          else if (isGone(err)) markGone();
          else if ((err as DetailApiError).code === 'rev-conflict') {
            setMessage(
              'Someone else changed this detail while you were editing. It has been reloaded; the fields you changed still hold your text. Check them and save again.',
            );
            try {
              const r = await getDetail(e.id);
              if (alive.current) {
                const old = draftFrom(e, s);
                const fresh = draftFrom(r.entry, r.spec);
                const next = rebase(old, d, fresh);
                const dropped = labelsDropped(old, d, fresh);
                apply(r.entry, r.spec, true);
                setDraft(next, r.entry.rev, fresh);
                if (dropped) {
                  setMessage(`Someone else changed this detail while you were editing. It has been reloaded. ${LABELS_DROPPED_NOTE} Check it and save again.`);
                }
              }
            } catch {
              /* the message above already tells them to retry */
            }
          } else setMessage(errorText(err, 'Could not save.'));
          return false;
        }
      }),
    [run, apply, setDraft, markGone],
  );

  const toggleApproved = useCallback(() => save(!cur.current.entry?.approved), [save]);

  const regenerate = useCallback(
    () =>
      run(async () => {
        const { entry: e, draft: d } = cur.current;
        if (!e || !d) return false;
        try {
          const next = await regenerateDetail(e.id, d.knownDimension.trim(), d.description.trim());
          if (!alive.current) return true;
          drafts.delete(draftKey(e.id));
          apply(next, null, true); // the server's copy: approval is already cleared in it
          cb.current.onRegenerated?.();
          return true;
        } catch (err) {
          if (alive.current) {
            if (isForbidden(err)) setLoad(apiStatus(err) === 401 ? 'signin' : 'forbidden');
            else if (isGone(err)) markGone();
            else setMessage(errorText(err, 'Could not regenerate.'));
          }
          return false;
        }
      }),
    [run, apply, markGone],
  );

  const remove = useCallback(
    () =>
      run(async () => {
        const e = cur.current.entry;
        if (!e) return false;
        try {
          await removeDetail(e.id);
          drafts.delete(draftKey(e.id));
          cb.current.onRemoved(e.id);
          return true;
        } catch (err) {
          if (alive.current) {
            if (isForbidden(err)) setLoad(apiStatus(err) === 401 ? 'signin' : 'forbidden');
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
