// Fires the pop-ups planned by lib/desktopNotify: from the leader tab, or —
// when Web Push is on for this device — from whichever tab has focus.

import { useCallback, useEffect, useRef, useState } from 'react';
import { listenTabs, loadPopState, permission, planBesidePush, planPops, savePopState, showPop } from '../lib/desktopNotify';
import { fetchPrefs, type InboxItem, type NotifyPrefs } from '../lib/notifications';
import { pushDevice } from '../lib/webPush';

export function useDesktopPopups(
  user: string,
  items: InboxItem[],
  ready: boolean,
  leader: { current: boolean },
  onClick: (item: InboxItem | undefined) => void,
): void {
  const [prefs, setPrefs] = useState<NotifyPrefs | null>(null);
  // Quiet hours ending and the digest hour arriving change nothing in the
  // inbox, so a clock tick re-evaluates too.
  const [tick, setTick] = useState(0);

  const loadPrefs = useCallback(() => {
    fetchPrefs(user, 'prefs')
      .then((a) => setPrefs(a.prefs ?? null))
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    loadPrefs();
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    const stop = listenTabs((m) => m === 'prefs' && loadPrefs());
    window.addEventListener('sowpost:prefs', loadPrefs);
    return () => {
      clearInterval(timer);
      stop();
      window.removeEventListener('sowpost:prefs', loadPrefs);
    };
  }, [loadPrefs]);

  const focusedSince = useRef<number | null>(null);
  useEffect(() => {
    const gained = () => {
      focusedSince.current = Date.now();
    };
    const lost = () => {
      focusedSince.current = null;
    };
    if (document.hasFocus()) gained();
    window.addEventListener('focus', gained);
    window.addEventListener('blur', lost);
    return () => {
      window.removeEventListener('focus', gained);
      window.removeEventListener('blur', lost);
    };
  }, []);

  useEffect(() => {
    if (!ready || !prefs || permission() !== 'granted') return;
    const push = pushDevice(user);
    if (push ? push.apple || !document.hasFocus() : !leader.current) return;
    const plan = push
      ? planBesidePush(items, loadPopState(user), prefs, (focusedSince.current ??= Date.now()))
      : planPops(items, loadPopState(user), prefs);
    savePopState(user, plan.state);
    for (const pop of plan.pops) showPop(pop, () => onClick(pop.item));
    // onClick is a fresh closure every render; the items and clock drive this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, ready, prefs, tick, user]);
}
