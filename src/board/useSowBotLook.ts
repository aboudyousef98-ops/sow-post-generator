// SOW Bot looking at the cursor (Aboud 2026-12-01, follow-up: "the one on
// grok bot moves his head with the mouse… like it is looking at the mouse").
//
// HEAD tilt, not eye tracking, and that is a size decision rather than a
// shortcut: the avatar renders at 24px, where the bot's eyes are about 2px
// across. Moving a pupil within an eye that small is a sub-pixel change
// nobody can see. Leaning and tilting the whole head is legible at 24px, and
// it also leaves the artwork exactly as supplied — one flat PNG, no splitting
// the eyes out into separate layers that would then have to be kept in sync
// with any future redraw.
//
// Lightweight by construction, still no library:
//   - ONE pointermove listener for the whole page, not one per avatar;
//   - readings are coalesced into a single requestAnimationFrame, so N
//     avatars cost one layout pass per frame however fast the mouse moves;
//   - the listener is only attached while at least one avatar is mounted.
//
// The float/glow animations stay pure CSS on the wrapper elements. This only
// ever writes `transform` on the inner <img>, so the two never fight over the
// same property.

import { useEffect, type RefObject } from 'react';

/** How far the head leans toward the pointer, in px, at full deflection. */
const MAX_SHIFT = 1.6;
/** How far it tilts, in degrees, at full deflection. */
const MAX_TILT = 7;
/** Distance (px) at which the lean maxes out; closer than this is still full. */
const FALLOFF = 320;

const tracked = new Set<HTMLElement>();
let pointer: { x: number; y: number } | null = null;
let frame = 0;
let listening = false;

function apply(): void {
  frame = 0;
  for (const el of tracked) {
    if (!el.isConnected) continue;
    if (!pointer) {
      el.style.transform = '';
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    const dx = pointer.x - (r.left + r.width / 2);
    const dy = pointer.y - (r.top + r.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    // Normalised direction, scaled by how far away the pointer is: a cursor
    // right next to the avatar gets the full lean, one across the screen gets
    // a fraction, so the whole board does not twitch in unison.
    const reach = Math.min(1, dist / FALLOFF);
    const ux = (dx / dist) * reach;
    const uy = (dy / dist) * reach;
    el.style.transform = `translate(${(ux * MAX_SHIFT).toFixed(2)}px, ${(uy * MAX_SHIFT).toFixed(2)}px) rotate(${(ux * MAX_TILT).toFixed(2)}deg)`;
  }
}

function schedule(): void {
  if (frame) return;
  frame = requestAnimationFrame(apply);
}

function onMove(e: PointerEvent): void {
  pointer = { x: e.clientX, y: e.clientY };
  schedule();
}

/** Pointer gone (left the window, or a touch ended) — face front again. */
function onLeave(): void {
  pointer = null;
  schedule();
}

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', onLeave);
}

function stopListening(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener('pointermove', onMove);
  document.removeEventListener('pointerleave', onLeave);
  window.removeEventListener('blur', onLeave);
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  pointer = null;
}

/** Does this reader want motion at all? */
function motionAllowed(): boolean {
  if (typeof window.matchMedia !== 'function') return true; // jsdom, old browsers
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Make one avatar follow the cursor for as long as it is mounted. A no-op
 * for anyone who has asked the system to reduce motion — and it re-evaluates
 * if they change that setting while the page is open, rather than needing a
 * reload.
 */
export function useSowBotLook(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let registered = false;
    const register = () => {
      if (registered) return;
      registered = true;
      tracked.add(el);
      listen();
    };
    const unregister = () => {
      if (!registered) return;
      registered = false;
      tracked.delete(el);
      el.style.transform = '';
      if (tracked.size === 0) stopListening();
    };

    const sync = () => (motionAllowed() ? register() : unregister());
    sync();

    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    mq?.addEventListener?.('change', sync);
    return () => {
      mq?.removeEventListener?.('change', sync);
      unregister();
    };
  }, [ref]);
}

/** Test seam — lets a test assert teardown without reaching into the module. */
export function __trackedCount(): number {
  return tracked.size;
}
