// Layout latch (Phase 2.5, 2026-12-18 — CLAUDE.md "Phone vs web layout rule").
//
// Switching between the phone app and the web layout swaps the whole React
// tree under App, which unmounts every component of the other one — and with
// it any text typed into a component's own state but not sent yet (an update
// or reply composer, a gate reason, a requirement composer or edit box, the
// hours form, a modal). A tablet rotated between upright (phone) and
// sideways (web), or a laptop window dragged across 480 px, would throw that
// text away.
//
// So the layout App RENDERS follows the layout the device WANTS, except that
// a change is held back while there is unsaved typed text on screen, and
// applied as soon as there is none. The initial layout is never held.
//
// "Unsaved typed text" is generic, so a future composer is covered without
// opting in: a document-level capturing `input`/`change` listener records
// every element the user has typed into; the latch holds while any recorded
// element
//   - is still in the document,
//   - is a textarea, a text-like <input> (text, email, url, tel, number,
//     password, or no type) or a contenteditable,
//   - is not exempt, and
//   - is not empty.
// Exempt (losing it is not losing work):
//   - search / filter boxes: `type="search"`, `role="searchbox"`, or an
//     aria-label / placeholder starting with "Search" or "Filter";
//   - anything inside `[data-autosaved]` — fields whose every keystroke is
//     already in App state and saved by it (Compose, the Settings default
//     phrases). The NEAREST `data-autosaved` wins, so a local-state box
//     inside an autosaved area opts back in with `data-autosaved="false"`;
//   - anything inside `[data-latch-exempt]`.
// Failure mode is benign: if the latch wrongly holds, the user simply stays
// in the layout they were typing in until the box is sent, cleared or closed.
//
// An open phone sheet / web modal with NO typed text does not hold the latch
// (its open/closed state resets on a switch, as before): holding on every
// dialog would keep a tablet in the wrong layout behind any forgotten sheet,
// and there is nothing to lose in one that holds no text.

import { useEffect, useLayoutEffect, useState } from 'react';

const TEXT_INPUT_TYPES = new Set(['', 'text', 'email', 'url', 'tel', 'number', 'password']);
const SEARCHY = /^\s*(search|filter)\b/i;

const typed = new Set<Element>();
let installs = 0;
let uninstall: (() => void) | null = null;

function isTextual(el: Element): el is HTMLTextAreaElement | HTMLInputElement | HTMLElement {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase());
  return el instanceof HTMLElement && el.isContentEditable;
}

/** True when losing this element's text is not losing work. */
export function isLatchExempt(el: Element): boolean {
  if (el instanceof HTMLInputElement && el.type === 'search') return true;
  if (el.getAttribute('role') === 'searchbox') return true;
  if (SEARCHY.test(el.getAttribute('aria-label') ?? '') || SEARCHY.test(el.getAttribute('placeholder') ?? '')) {
    return true;
  }
  if (el.closest('[data-latch-exempt]')) return true;
  const saved = el.closest('[data-autosaved]');
  return !!saved && saved.getAttribute('data-autosaved') !== 'false';
}

function textOf(el: Element): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value;
  return el.textContent ?? '';
}

function record(e: Event) {
  const t = e.target;
  if (t instanceof Element && isTextual(t)) typed.add(t);
}

/**
 * Start recording typing on `doc`. Reference-counted: every caller gets an
 * uninstall function, and the listener goes away with the last one.
 */
export function installTypingTracker(doc: Document = document): () => void {
  installs += 1;
  if (installs === 1) {
    doc.addEventListener('input', record, true);
    doc.addEventListener('change', record, true);
    uninstall = () => {
      doc.removeEventListener('input', record, true);
      doc.removeEventListener('change', record, true);
      typed.clear();
    };
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    installs -= 1;
    if (installs === 0) {
      uninstall?.();
      uninstall = null;
    }
  };
}

/** Is there typed, unsent, non-exempt text on screen right now? */
export function hasUnsavedTyping(): boolean {
  let found = false;
  for (const el of [...typed]) {
    // Gone from the page (sent and closed, tab changed, tree swapped): it can
    // never come back as the same node, so forget it.
    if (!el.isConnected) {
      typed.delete(el);
      continue;
    }
    if (found) continue;
    if (!isTextual(el) || isLatchExempt(el)) continue;
    if (textOf(el).trim() !== '') found = true;
  }
  return found;
}

/** Tests only. */
export function resetTypingTrackerForTests() {
  typed.clear();
}

/** How often a held switch is re-checked when nothing else prompts it. */
export const LATCH_RECHECK_MS = 1000;

/**
 * The layout to RENDER, given the layout the device WANTS. Follows `wanted`
 * except while `hasUnsaved()` says there is typed text that a switch would
 * destroy; then the current layout stays until the text is sent, cleared or
 * closed (re-checked on input, focus leaving a field, clicks, key presses
 * and every LATCH_RECHECK_MS). The first render always uses `wanted`.
 */
export function useLayoutLatch<T>(wanted: T, hasUnsaved: () => boolean = hasUnsavedTyping): T {
  const [shown, setShown] = useState<T>(wanted);

  useEffect(() => installTypingTracker(), []);

  // Layout effect: when nothing holds the switch it lands before paint, so
  // the old layout never flashes at the new size.
  useLayoutEffect(() => {
    if (Object.is(wanted, shown)) return;
    if (!hasUnsaved()) {
      setShown(wanted);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (!hasUnsaved()) setShown(wanted);
    };
    // After the event has run: a Send click / Enter clears the box in React's
    // own handler, which runs after this capturing listener.
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(check, 0);
    };
    const events = ['input', 'focusout', 'click', 'keyup'] as const;
    for (const ev of events) document.addEventListener(ev, later, true);
    const interval = setInterval(check, LATCH_RECHECK_MS);
    return () => {
      for (const ev of events) document.removeEventListener(ev, later, true);
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, [wanted, shown, hasUnsaved]);

  return shown;
}
