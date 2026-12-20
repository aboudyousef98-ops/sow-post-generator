import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import Login from './components/Login';
import { UNAUTHORIZED_EVENT, logout, me } from './lib/api';
import { clearSession, loadSession, saveSession } from './lib/auth';
import { resetDetailMemory } from './lib/detailMemory';
import { installStaleChunkAutoReload } from './lib/staleChunk';
import { disablePush } from './lib/webPush';
import type { Session } from './types';
import './theme.css';

// After a deploy, a tab from the previous build asks for lazy chunks that no
// longer exist (the 2026-10-22 "Could not read the export" incident) — reload
// once to pick up the new build instead of surfacing a misleading error.
installStaleChunkAutoReload();

// The login gate lives OUTSIDE App on purpose: App (and its whole test suite)
// stays a pure "already signed in" application; the gate only decides which
// of the two screens the browser gets.
//
// Session truth is the server's cookie. On boot we ask it (`me`):
//   - 200  → use that session (role / name come from the server, not the cache)
//   - 401  → there is no session any more → sign-in screen
//   - network error → keep the cached session, so a signed-in browser still
//     works offline (PLAN_server_login.md §8, decision 2)
// If a later API call gets a 401, the app stays mounted and the sign-in is
// shown as an overlay, so unsaved drafts are never thrown away.
function AuthGate() {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [authLost, setAuthLost] = useState(false);

  useEffect(() => {
    let cancelled = false;
    me()
      .then((server) => {
        if (cancelled) return;
        if (server) {
          saveSession(server);
          setSession(server);
        } else {
          clearSession();
          resetDetailMemory();
          setSession(null);
        }
        setAuthLost(false);
      })
      .catch(() => {
        /* offline: keep whatever session this browser already has */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onLost = () => setAuthLost(true);
    window.addEventListener(UNAUTHORIZED_EVENT, onLost);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onLost);
  }, []);

  // Stable identity: App's roster effect lists this in its deps, and an inline
  // arrow would give it a new one every render and re-fetch the team list on
  // each one.
  const onSessionChange = useCallback((s: Session) => {
    saveSession(s);
    setSession(s);
  }, []);

  // A signed-out device must stop receiving this person's notifications (11b).
  // disablePush is browser-first — it unsubscribes locally before telling the
  // server — so the server DELETE is only housekeeping. It still goes out
  // BEFORE `logout()` invalidates the session, or it would come back 401 and
  // leave an orphaned row in `push-subs:*`.
  const onLogout = useCallback(() => {
    resetDetailMemory(); // the next person must not land on this one's open detail or typed text
    const done = session
      ? disablePush(session.username).catch(() => {})
      : Promise.resolve();
    void done.finally(() => void logout());
    clearSession();
    setAuthLost(false);
    setSession(null);
  }, [session]);

  if (!session) {
    return (
      <Login
        onLogin={(s) => {
          saveSession(s);
          setSession(s);
          setAuthLost(false);
        }}
      />
    );
  }

  return (
    <>
      <App
        session={session}
        // The users blob is authoritative for who someone is; the session is a
        // copy that the server re-reads on every boot. App calls this when the
        // roster pull shows the two have drifted (rename or role change).
        onSessionChange={onSessionChange}
        onLogout={onLogout}
      />
      {authLost && (
        <Login
          overlay
          onLogin={(s) => {
            // Signing in as a DIFFERENT person over a live app would leave the
            // previous person's in-memory state on screen. Reload instead.
            saveSession(s);
            if (s.username !== session.username) {
              window.location.reload();
              return;
            }
            setSession(s);
            setAuthLost(false);
          }}
        />
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  </React.StrictMode>,
);
