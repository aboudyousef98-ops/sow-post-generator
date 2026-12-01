// "Is this block taller than the height it has been given?" — the test behind
// every honest Show more toggle.
//
// Written because the alternative is worse: showing the toggle unconditionally
// puts a "Show more" under a two-line note that has nothing more to show, and
// showing it never is the silent clipping this was raised to fix (Aboud
// 2026-12-01: "Don't clip silently").
//
// Re-measured on resize AND on content change, because a SOW Bot note is
// re-measured in place when the bot edits it — the drawer does not remount.

import { useEffect, useRef, useState, type RefObject } from 'react';

export function useClipped<T extends HTMLElement>(deps: unknown[] = []): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 1px of tolerance: sub-pixel line heights make scrollHeight exceed
    // clientHeight by a fraction on blocks that are not actually clipped.
    const measure = () => setClipped(el.scrollHeight - el.clientHeight > 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return; // jsdom
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return [ref, clipped];
}
