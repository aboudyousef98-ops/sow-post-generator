// Stop the page behind an overlay from scrolling (Aboud 2026-12-01: "lock body
// scroll while the drawer is open so the board behind it doesn't move").
//
// Two halves, and the second is the one that is easy to forget: hiding the
// page's scrollbar reclaims its width, so the board underneath REFLOWS the
// instant the drawer opens — the exact "the board moved" complaint this is
// meant to fix, just caused by the fix instead of the scroll. Padding the
// document by the width the scrollbar occupied holds everything still.
//
// Reference-counted. The drawer is the only caller today, but the app has
// seven overlays that could adopt this one line each, and two of them open at
// once (a gate modal over the drawer) — a naive lock would have the first one
// to close restore scrolling while the second is still up.

import { useEffect } from 'react';

let locks = 0;
let restore: (() => void) | null = null;

function lock(): void {
  locks++;
  if (locks > 1) return;
  const el = document.documentElement;
  const { overflow, paddingInlineEnd } = el.style;
  // innerWidth includes the scrollbar, clientWidth does not.
  const barWidth = window.innerWidth - el.clientWidth;
  el.style.overflow = 'hidden';
  if (barWidth > 0) {
    const current = parseFloat(window.getComputedStyle(el).paddingInlineEnd) || 0;
    el.style.paddingInlineEnd = `${current + barWidth}px`;
  }
  restore = () => {
    el.style.overflow = overflow;
    el.style.paddingInlineEnd = paddingInlineEnd;
  };
}

function unlock(): void {
  locks = Math.max(0, locks - 1);
  if (locks > 0) return;
  restore?.();
  restore = null;
}

/** Hold the page still for as long as the calling component is mounted. */
export function useBodyScrollLock(active = true): void {
  useEffect(() => {
    if (!active) return;
    lock();
    return unlock;
  }, [active]);
}
