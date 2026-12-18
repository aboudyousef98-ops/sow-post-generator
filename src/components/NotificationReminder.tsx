// A small, non-modal "Turn on notifications?" card (Aboud 2026-12-18). Nothing
// else on the site asks, so people never see a pop-up. Renders nothing until it
// knows it is needed, so there is no loading state to show.

import { useCallback, useEffect, useRef, useState } from 'react';
import { askPermission, permission, type Permission } from '../lib/desktopNotify';
import {
  blockedHelp,
  detectReminderPlatform,
  iosDeviceName,
  loadSnooze,
  noAnswerHelp,
  reminderDue,
  reminderKind,
  saveSnooze,
} from '../lib/notifyReminder';
import { enablePush, fetchPushConfig, needsHomeScreen, pushDevice, pushSupported } from '../lib/webPush';

type Outcome = 'done' | 'partial' | 'error' | 'noanswer' | null;

export default function NotificationReminder({ user }: { user: string }) {
  const [perm, setPerm] = useState<Permission>(() => permission());
  const [pushOn, setPushOn] = useState(() => !!pushDevice(user));
  const [snoozedAt, setSnoozedAt] = useState<number | null>(() => loadSnooze(user));
  // null until the push config settled (or was skipped).
  const [publicKey, setPublicKey] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [closed, setClosed] = useState(false);
  // Private mode: localStorage may refuse the snooze, so remember it here too.
  const memorySnooze = useRef<number | null>(null);

  const readSnooze = useCallback(() => {
    const times = [loadSnooze(user), memorySnooze.current].filter((t): t is number => t !== null);
    return times.length ? Math.max(...times) : null;
  }, [user]);

  const due = reminderDue(snoozedAt, Date.now());
  // A blocked browser needs no key, and neither does a device that is fully on.
  const needsKey = perm === 'default' || (perm === 'granted' && !pushOn);
  // iPhone/iPad in a Safari tab: no Notification API yet, so 'unsupported' is really "not installed".
  const homeScreen = perm === 'unsupported' && needsHomeScreen();
  const wanted = due && (needsKey || homeScreen);

  useEffect(() => {
    setPerm(permission());
    setPushOn(!!pushDevice(user));
    memorySnooze.current = null;
    setSnoozedAt(loadSnooze(user));
    setPublicKey(undefined);
    setClosed(false);
    setOutcome(null);
    setBusy(false);
  }, [user]);

  // Fetched up front so the click can ask for permission immediately. Not at all
  // when the card cannot show, so a quiet page makes no extra request.
  useEffect(() => {
    if (!wanted) return;
    // The install card still needs to know the server has push, even though this tab cannot subscribe.
    if (!pushSupported() && !homeScreen) {
      setPublicKey(null);
      return;
    }
    let live = true;
    fetchPushConfig(user)
      .then((c) => live && setPublicKey(c.configured && c.publicKey ? c.publicKey : null))
      .catch(() => live && setPublicKey(null));
    return () => {
      live = false;
    };
  }, [user, wanted, homeScreen]);

  // Fixed elsewhere, or answered in another tab: re-read when the window is back.
  useEffect(() => {
    const onFocus = () => {
      setPerm(permission());
      setPushOn(!!pushDevice(user));
      setSnoozedAt(readSnooze());
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [user, readSnooze]);

  // The "on" message closes itself.
  useEffect(() => {
    if (outcome !== 'done') return;
    const t = setTimeout(() => setClosed(true), 4000);
    return () => clearTimeout(t);
  }, [outcome]);

  if (closed || (perm === 'unsupported' && !homeScreen) || ((needsKey || homeScreen) && publicKey === undefined)) return null;

  const snooze = () => {
    const now = Date.now();
    memorySnooze.current = now;
    saveSnooze(user, now);
    setSnoozedAt(now);
    setClosed(true);
  };

  if (outcome === 'done') {
    return (
      <aside className="notif-remind" role="region" aria-label="Notification reminder">
        <p role="status">Notifications are on.</p>
      </aside>
    );
  }
  if (outcome === 'partial') {
    return (
      <aside className="notif-remind" role="region" aria-label="Notification reminder">
        <p role="alert">
          Pop-ups are on while the tool is open. Push for a closed tab could not be set up — try again from the bell ⚙
          settings.
        </p>
        <div className="notif-remind-actions">
          <button type="button" className="btn small secondary" onClick={() => setClosed(true)}>
            Got it
          </button>
        </div>
      </aside>
    );
  }

  if (!due) return null;
  const kind = reminderKind({ permission: perm, pushAvailable: !!publicKey, pushOn, needsHomeScreen: homeScreen });
  if (!kind) return null;

  const yes = () => {
    // The browser prompt needs the click's user gesture: call it before anything async.
    const pending = publicKey ? enablePush(user, publicKey) : askPermission();
    setBusy(true);
    setOutcome(null);
    void (async () => {
      try {
        const result = await pending;
        if (result === 'on' || result === 'granted') {
          setPerm(permission());
          setPushOn(!!pushDevice(user));
          setOutcome('done');
        } else {
          const after = permission();
          setPerm(after);
          // Prompt closed, or the browser chose not to show one: say so, or Yes looks broken.
          if (after === 'default') setOutcome('noanswer');
        }
      } catch {
        const now = permission();
        setPerm(now);
        if (now === 'granted') {
          const at = Date.now();
          memorySnooze.current = at;
          saveSnooze(user, at);
          setOutcome('partial');
        } else {
          setOutcome('error');
        }
      }
      setBusy(false);
    })();
  };

  const platform = detectReminderPlatform();

  return (
    <aside className="notif-remind" role="region" aria-label="Notification reminder">
      {kind === 'install' ? (
        <>
          <strong>Get notifications on this {iosDeviceName(navigator.userAgent)}?</strong>
          <p>
            Add this site to your Home Screen (Share → Add to Home Screen), open it from there, then turn notifications
            on.
          </p>
          <div className="notif-remind-actions">
            <button type="button" className="btn small" onClick={snooze}>
              Got it
            </button>
          </div>
        </>
      ) : kind === 'blocked' ? (
        <>
          <strong>Notifications are blocked</strong>
          <p>{blockedHelp(platform)}</p>
          <div className="notif-remind-actions">
            <button type="button" className="btn small secondary" onClick={snooze}>
              Got it
            </button>
          </div>
        </>
      ) : (
        <>
          <strong>{kind === 'ask' ? 'Turn on notifications?' : 'Get notifications when the tool is closed?'}</strong>
          <p>
            {kind === 'ask'
              ? 'Get a pop-up when you are assigned, mentioned, or one of your cards changes.'
              : 'Pop-ups already work while this tab is open. Turn on push to get them with the tool closed too.'}
          </p>
          {outcome === 'error' && <p role="alert">That did not work — try again.</p>}
          {outcome === 'noanswer' && <p role="alert">{noAnswerHelp(platform)}</p>}
          <div className="notif-remind-actions">
            <button type="button" className="btn small" disabled={busy} onClick={yes}>
              Yes, turn on
            </button>
            <button type="button" className="btn small secondary" onClick={snooze}>
              No thanks
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
