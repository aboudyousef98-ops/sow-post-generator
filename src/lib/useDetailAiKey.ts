// State for the admin-only "Anthropic API key" section of the Detail Library
// (components/DetailAiKey.tsx, used by the web tab AND the phone screen).
// The key itself is never held here: `save(key)` forwards the string to the
// server and drops it. Nothing in this file stores it (no localStorage, no URL,
// no logging); the status the server returns only carries the last 4 chars.

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAiKeyStatus, removeAiKey, saveAiKey, testAiKey, type DetailAiKeyStatus } from './detailApi';

export const KEY_LOAD_ERROR = 'Could not check the API key. Try again.';

/** The server's own words (400 wrong shape, 503 cannot store it), else a plain fallback. */
function serverText(e: unknown, fallback: string): string {
  if (typeof e === 'object' && e !== null) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string' && m && !/^HTTP \d+$/.test(m)) return m;
  }
  return fallback;
}

export interface TestResult {
  ok: boolean;
  text: string;
}

export interface DetailAiKey {
  /** null while loading. */
  status: DetailAiKeyStatus | null;
  loadError: string | null;
  reload: () => Promise<void>;
  saving: boolean;
  removing: boolean;
  testing: boolean;
  actionError: string | null;
  testResult: TestResult | null;
  clearActionError: () => void;
  /** Resolves true when the server stored it. */
  save: (apiKey: string) => Promise<boolean>;
  remove: () => Promise<boolean>;
  test: () => Promise<void>;
}

/** `onChanged` runs after a save / remove worked, so the screen can re-read its config (banner, upload switch). */
export function useDetailAiKey(onChanged?: () => void): DetailAiKey {
  const [status, setStatus] = useState<DetailAiKeyStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const alive = useRef(true);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    setLoadError(null);
    try {
      const s = await getAiKeyStatus();
      if (!alive.current) return;
      if (s && typeof s === 'object') setStatus(s);
      else setLoadError(KEY_LOAD_ERROR);
    } catch {
      if (alive.current) setLoadError(KEY_LOAD_ERROR);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const finish = (s: DetailAiKeyStatus) => {
    if (s && typeof s === 'object') setStatus(s);
    setTestResult(null);
    changed.current?.();
  };

  const save = useCallback(async (apiKey: string): Promise<boolean> => {
    setSaving(true);
    setActionError(null);
    try {
      const s = await saveAiKey(apiKey);
      if (!alive.current) return true;
      finish(s);
      return true;
    } catch (e) {
      if (alive.current) setActionError(serverText(e, 'The key could not be saved. Try again.'));
      return false;
    } finally {
      if (alive.current) setSaving(false);
    }
  }, []);

  const remove = useCallback(async (): Promise<boolean> => {
    setRemoving(true);
    setActionError(null);
    try {
      const s = await removeAiKey();
      if (!alive.current) return true;
      finish(s);
      return true;
    } catch (e) {
      if (alive.current) setActionError(serverText(e, 'The key could not be removed. Try again.'));
      return false;
    } finally {
      if (alive.current) setRemoving(false);
    }
  }, []);

  const test = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    setActionError(null);
    try {
      const r = await testAiKey();
      if (!alive.current) return;
      setTestResult(r?.ok ? { ok: true, text: 'Connection works.' } : { ok: false, text: r?.error || 'The connection test failed.' });
    } catch (e) {
      if (alive.current) setTestResult({ ok: false, text: serverText(e, 'The connection test failed.') });
    } finally {
      if (alive.current) setTesting(false);
    }
  }, []);

  const clearActionError = useCallback(() => setActionError(null), []);

  return { status, loadError, reload, saving, removing, testing, actionError, testResult, clearActionError, save, remove, test };
}
