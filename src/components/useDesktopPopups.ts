// Fires the pop-ups planned by lib/desktopNotify for the leader tab.

import { useCallback, useEffect, useState } from 'react';
import { listenTabs, loadPopState, permission, planPops, savePopState, showPop } from '../lib/desktopNotify';
import { fetchPrefs, type InboxItem, type NotifyPrefs } from '../lib/notifications';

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

  useEffect(() => {
    if (!ready || !prefs || !leader.current || permission() !== 'granted') return;
    const plan = planPops(items, loadPopState(user), prefs);
    savePopState(user, plan.state);
    for (const pop of plan.pops) showPop(pop, () => onClick(pop.item));
    // onClick is a fresh closure every render; the items and clock drive this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, ready, prefs, tick, user]);
}
