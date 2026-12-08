// Sign-in screen. Shown by AuthGate (main.tsx) when there is no session, and
// as an overlay over the app when the server says the session has ended.
//
// The password is checked ON THE SERVER (POST login). The browser never sees a
// hash and never holds the roster just to compare names. A browser that is
// already signed in keeps working offline — that is handled in AuthGate, not here.

import { useEffect, useRef, useState } from 'react';
import { login, type ApiError } from '../lib/api';
import type { Session } from '../types';

export default function Login({ onLogin, overlay = false }: { onLogin: (session: Session) => void; overlay?: boolean }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const userRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    userRef.current?.focus();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const s = await login(username.trim(), password);
      setPassword('');
      // `team` comes from the SERVER's session answer and rides along only
      // when the account has one — absent means SOW (lib/teamPerms.teamOf).
      // It is what gates the SVT / Designer / Lead views, so it must be on the
      // session from the first paint, not only after the roster poll.
      onLogin({
        username: s.username,
        displayName: s.displayName,
        role: s.role,
        ...(s.team && s.team !== 'sow' ? { team: s.team } : {}),
      });
    } catch (err) {
      setError(explain(err as ApiError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={overlay ? 'login-screen login-screen-overlay' : 'login-screen'} role={overlay ? 'dialog' : undefined} aria-label={overlay ? 'Sign in again' : undefined}>
      <form className="card login-card" onSubmit={submit}>
        <img src="/dyn-logo.png" alt="Dynamic EcoHome" />
        <h2>SOW Operational Tool</h2>
        <p className="login-sub">{overlay ? 'Your session ended. Sign in again — nothing you were writing is lost.' : 'Sign in to continue'}</p>
        <label>
          Username
          <input
            ref={userRef}
            type="text"
            value={username}
            autoComplete="username"
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <div className="login-error">{error}</div>}
        <button className="btn primary" type="submit" disabled={busy || !username.trim() || !password}>
          {busy ? 'Checking…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

/** Plain-language reason for a failed sign-in. The 401 text is deliberately generic. */
function explain(err: ApiError): string {
  if (err.status === 401) return 'Wrong username or password.';
  if (err.status === 429) {
    const minutes = Math.max(1, Math.ceil((err.retryAfterSeconds ?? 900) / 60));
    return `Too many attempts. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
  }
  if (err.status === 503) return 'Sign-in is not set up on the server yet. Tell Aboud.';
  if (err.status === 0) return 'Can’t reach the server. Sign-in needs an internet connection.';
  return err.message && err.message !== 'network' ? err.message : 'Sign-in failed — try again.';
}
