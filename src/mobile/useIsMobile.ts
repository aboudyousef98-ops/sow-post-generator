// Phone vs web layout rule (Phase 2.5, 2026-12-18 — see CLAUDE.md "Phone vs
// web layout rule"). The bottom-tab phone app (src/mobile/) replaces the web
// layout when ANY of:
//   1. the viewport is ≤ 480 px wide (as before — any device, a narrowed
//      laptop window included);
//   2. the device is touch-first (`pointer: coarse`) and the SHORTER SIDE OF
//      ITS SCREEN is ≤ 480 px — a phone held sideways (844×390);
//   3. the device is touch-first and the viewport is ≤ 900 px wide — a tablet
//      held upright (820×1180).
// Otherwise the web layout. A mouse device (`pointer: fine`, or no pointer
// at all) keeps the web layout at every width above 480 px, exactly as before.
//
// Rule 2 reads the device SCREEN (`screen.width/height`), not the viewport
// height: an on-screen keyboard shrinks the viewport on some Android tablets
// and must not flip the layout mid-typing. `Math.min` of the two makes it
// independent of orientation (iOS keeps screen.* in portrait, Android swaps
// them). Headless Chrome device emulation reports the emulated size there
// (checked 2026-12-18). When `screen` is unusable (0/NaN — jsdom) the rule
// falls back to the viewport-height query `(max-height: 480px)`.
//
// jsdom has no matchMedia, so tests and odd embedders default to the web
// layout. The width tests go through matchMedia (not innerWidth) so the
// threshold is exactly the CSS one, zoom and fractional widths included.

import { useEffect, useState } from 'react';

/** Rule 1: at or below this viewport width every device gets the phone layout. */
export const PHONE_MAX_WIDTH = 480;
/** Rule 2: a touch device whose screen's shorter side is at or below this is a phone. */
export const PHONE_MAX_SHORT_SIDE = 480;
/** Rule 3: a touch device at or below this viewport width is an upright tablet. */
export const TOUCH_PHONE_LAYOUT_MAX_WIDTH = 900;

export const MQ_NARROW = `(max-width: ${PHONE_MAX_WIDTH}px)`;
export const MQ_COARSE = '(pointer: coarse)';
export const MQ_TOUCH_WIDTH = `(max-width: ${TOUCH_PHONE_LAYOUT_MAX_WIDTH}px)`;
export const MQ_SHORT_VIEWPORT = `(max-height: ${PHONE_MAX_SHORT_SIDE}px)`;

/**
 * The same rule as ONE CSS media query, for places that run before (or
 * outside) React — the index.html boot skeleton, the sign-in screen. CSS
 * cannot read the screen's shorter side, so it uses the viewport height for
 * rule 2 (the only difference: a sideways phone whose keyboard is open, which
 * CSS sees the same anyway).
 */
export const PHONE_LAYOUT_MEDIA = `${MQ_NARROW}, ${MQ_COARSE} and ${MQ_SHORT_VIEWPORT}, ${MQ_COARSE} and ${MQ_TOUCH_WIDTH}`;

/** What the rule looks at. Each flag is the matching media query's answer. */
export interface LayoutSignals {
  /** `(max-width: 480px)` */
  narrow: boolean;
  /** `(pointer: coarse)` — the PRIMARY pointer is a finger. */
  coarse: boolean;
  /** `(max-width: 900px)` */
  touchWidth: boolean;
  /** Shorter side of the device screen in CSS px; null when unknown. */
  screenShort: number | null;
  /** `(max-height: 480px)` — rule 2's fallback when `screenShort` is null. */
  shortViewport: boolean;
}

/** The rule. Pure — every table case lives in useIsMobile.test.ts. */
export function wantsPhoneLayout(s: LayoutSignals): boolean {
  if (s.narrow) return true;
  if (!s.coarse) return false;
  if (s.touchWidth) return true;
  return s.screenShort !== null ? s.screenShort <= PHONE_MAX_SHORT_SIDE : s.shortViewport;
}

/** Signals for a concrete size — tests and docs ("844×390 touch → phone"). */
export function signalsForSize(
  width: number,
  height: number,
  coarse: boolean,
  screen: { width: number; height: number } | null = { width, height },
): LayoutSignals {
  return {
    narrow: width <= PHONE_MAX_WIDTH,
    coarse,
    touchWidth: width <= TOUCH_PHONE_LAYOUT_MAX_WIDTH,
    screenShort: screen ? usableShortSide(screen.width, screen.height) : null,
    shortViewport: height <= PHONE_MAX_SHORT_SIDE,
  };
}

function usableShortSide(w: unknown, h: unknown): number | null {
  if (typeof w !== 'number' || typeof h !== 'number') return null;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return Math.min(w, h);
}

const hasMatchMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';

/** The live signals. Only call when matchMedia exists. */
export function readLayoutSignals(): LayoutSignals {
  const mm = (q: string) => !!window.matchMedia(q)?.matches;
  const scr = typeof window.screen === 'object' && window.screen ? window.screen : null;
  return {
    narrow: mm(MQ_NARROW),
    coarse: mm(MQ_COARSE),
    touchWidth: mm(MQ_TOUCH_WIDTH),
    screenShort: scr ? usableShortSide(scr.width, scr.height) : null,
    shortViewport: mm(MQ_SHORT_VIEWPORT),
  };
}

/** Wanted layout right now (no matchMedia → web). */
export function currentWantsPhone(): boolean {
  return hasMatchMedia() ? wantsPhoneLayout(readLayoutSignals()) : false;
}

// ---- compact (sideways-phone) header — Phase 2 review M3 -------------------
// The phone shell's compact header / tab bar is for a phone held SIDEWAYS.
// It used to be `@media (max-height: 480px)`, which an upright Android phone
// with its keyboard open also matches (the keyboard shrinks the viewport), so
// the header flipped mid-typing. It is now decided here, from signals the
// keyboard cannot change, and App sets `<html data-phone-short>` from it; the
// CSS is scoped to that attribute. (The pre-React boot skeleton keeps its
// media query: nobody boots with a keyboard open.)

/** What the compact-header rule looks at. */
export interface ShortSignals {
  /** `(pointer: coarse)` */
  coarse: boolean;
  /** Shorter side of the device screen in CSS px; null when unknown. */
  screenShort: number | null;
  /** `(max-height: 480px)` — the fallback when nothing better is known. */
  shortViewport: boolean;
  /** Is the device held sideways right now — keyboard-immune; null = unknown. */
  landscape: boolean | null;
}

/**
 * Compact header? Touch device: its SCREEN's shorter side is ≤ 480 (a phone,
 * the same test as layout rule 2) AND it is held sideways. A tablet (short
 * side > 480) is never compact, keyboard or not. A mouse device has no
 * on-screen keyboard, so a short window simply is short. Unknown screen or
 * orientation → the viewport-height query, as before.
 */
export function wantsCompactPhone(s: ShortSignals): boolean {
  if (!s.coarse) return s.shortViewport;
  if (s.screenShort === null) return s.shortViewport;
  if (s.screenShort > PHONE_MAX_SHORT_SIDE) return false;
  return s.landscape ?? s.shortViewport;
}

/**
 * Sideways, in a way an on-screen keyboard cannot change (`(orientation:
 * landscape)` can: some Androids report landscape once the keyboard makes the
 * viewport wider than tall). In order: `screen.orientation.type`; the legacy
 * `window.orientation` (±90 = sideways, older iOS Safari); the viewport WIDTH
 * against the screen's shorter side (the keyboard changes height, not width —
 * upright, the width is at most the short side). Null when none is usable.
 */
export function readLandscape(screenShort: number | null): boolean | null {
  if (typeof window === 'undefined') return null;
  const type = (window.screen as Screen | undefined)?.orientation?.type;
  if (typeof type === 'string' && type) return type.startsWith('landscape');
  const legacy = (window as unknown as { orientation?: unknown }).orientation;
  if (typeof legacy === 'number' && Number.isFinite(legacy)) return Math.abs(legacy) === 90;
  const w = window.innerWidth;
  if (screenShort !== null && typeof w === 'number' && w > 0) return w > screenShort;
  return null;
}

/** The live compact-header signals. Only call when matchMedia exists. */
export function readShortSignals(): ShortSignals {
  const sig = readLayoutSignals();
  return {
    coarse: sig.coarse,
    screenShort: sig.screenShort,
    shortViewport: sig.shortViewport,
    landscape: readLandscape(sig.screenShort),
  };
}

/** Compact header wanted right now (no matchMedia → false). */
export function currentPhoneShort(): boolean {
  return hasMatchMedia() ? wantsCompactPhone(readShortSignals()) : false;
}

type Mql = MediaQueryList & {
  addListener?: (cb: () => void) => void;
  removeListener?: (cb: () => void) => void;
};

/**
 * The layout the device WANTS. App.tsx passes it through the layout latch
 * (lib/layoutLatch) before rendering, so a switch never throws away typing.
 * Re-reads on resize, orientation change, and a change of any of the four
 * queries (a tablet that gains or loses a mouse flips `pointer`).
 */
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState<boolean>(currentWantsPhone);

  useEffect(() => {
    if (!hasMatchMedia()) return;
    const update = () => setMobile(currentWantsPhone());
    const lists = [MQ_NARROW, MQ_COARSE, MQ_TOUCH_WIDTH, MQ_SHORT_VIEWPORT]
      .map((q) => window.matchMedia(q) as Mql | undefined)
      .filter((m): m is Mql => !!m);
    for (const m of lists) {
      if (typeof m.addEventListener === 'function') m.addEventListener('change', update);
      else m.addListener?.(update); // Safari < 14
    }
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    // The answer may have changed between the first render and this effect.
    update();
    return () => {
      for (const m of lists) {
        if (typeof m.removeEventListener === 'function') m.removeEventListener('change', update);
        else m.removeListener?.(update);
      }
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return mobile;
}

/**
 * Compact (sideways-phone) header wanted — see wantsCompactPhone. App sets
 * `<html data-phone-short>` from it while the phone shell is showing.
 * Re-read on resize, orientation change (window and screen.orientation) and
 * a change of the pointer / short-viewport queries.
 */
export function usePhoneShort(): boolean {
  const [short, setShort] = useState<boolean>(currentPhoneShort);

  useEffect(() => {
    if (!hasMatchMedia()) return;
    const update = () => setShort(currentPhoneShort());
    const lists = [MQ_COARSE, MQ_SHORT_VIEWPORT]
      .map((q) => window.matchMedia(q) as Mql | undefined)
      .filter((m): m is Mql => !!m);
    for (const m of lists) {
      if (typeof m.addEventListener === 'function') m.addEventListener('change', update);
      else m.addListener?.(update);
    }
    const so = (window.screen as Screen | undefined)?.orientation;
    so?.addEventListener?.('change', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    update();
    return () => {
      for (const m of lists) {
        if (typeof m.removeEventListener === 'function') m.removeEventListener('change', update);
        else m.removeListener?.(update);
      }
      so?.removeEventListener?.('change', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return short;
}
