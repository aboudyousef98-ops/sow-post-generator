// @vitest-environment jsdom
// Phase 2.5 — the layout latch: a phone/web switch waits while typed, unsent
// text is on screen, and lands as soon as there is none.

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LATCH_RECHECK_MS,
  hasUnsavedTyping,
  installTypingTracker,
  isLatchExempt,
  resetTypingTrackerForTests,
  useLayoutLatch,
} from './layoutLatch';

let stop: () => void = () => {};
beforeEach(() => {
  resetTypingTrackerForTests();
  stop = installTypingTracker();
});
afterEach(() => {
  stop();
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, parent: Element = document.body) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}
function type(e: HTMLInputElement | HTMLTextAreaElement, text: string) {
  fireEvent.input(e, { target: { value: text } });
}

describe('hasUnsavedTyping', () => {
  it('a typed, non-empty textarea that is still on the page holds; cleared or removed releases', () => {
    const ta = el('textarea');
    expect(hasUnsavedTyping()).toBe(false);
    type(ta, 'half a sentence');
    expect(hasUnsavedTyping()).toBe(true);
    ta.value = '   ';
    expect(hasUnsavedTyping()).toBe(false);
    ta.value = 'again';
    expect(hasUnsavedTyping()).toBe(true);
    ta.remove();
    expect(hasUnsavedTyping()).toBe(false);
  });

  it('a value the user never typed (a prefilled box) does not hold', () => {
    const ta = el('textarea');
    ta.value = 'prefilled by the app';
    expect(hasUnsavedTyping()).toBe(false);
  });

  it('text-like inputs and contenteditable hold; checkboxes, dates and selects do not', () => {
    for (const t of ['', 'text', 'email', 'number', 'tel', 'url', 'password']) {
      document.body.innerHTML = '';
      const i = el('input', t ? { type: t } : {}) as HTMLInputElement;
      type(i, t === 'number' ? '3' : 'x@y.z');
      expect(hasUnsavedTyping()).toBe(true);
    }
    document.body.innerHTML = '';
    const cb = el('input', { type: 'checkbox' }) as HTMLInputElement;
    fireEvent.input(cb);
    const d = el('input', { type: 'date' }) as HTMLInputElement;
    type(d, '2026-12-18');
    expect(hasUnsavedTyping()).toBe(false);
    const ce = el('div', { contenteditable: 'true' });
    // jsdom has no isContentEditable; emulate the browser's answer.
    Object.defineProperty(ce, 'isContentEditable', { value: true });
    ce.textContent = 'rich text';
    fireEvent.input(ce);
    expect(hasUnsavedTyping()).toBe(true);
  });

  it('a change event (no input event) records too', () => {
    const i = el('input') as HTMLInputElement;
    fireEvent.change(i, { target: { value: 'typed' } });
    expect(hasUnsavedTyping()).toBe(true);
  });

  it('search and filter boxes are exempt', () => {
    const cases: Record<string, string>[] = [
      { type: 'search' },
      { role: 'searchbox' },
      { 'aria-label': 'Search projects' },
      { placeholder: 'Search customer, address, AHJ…' },
      { 'aria-label': 'Filter by name' },
    ];
    for (const attrs of cases) {
      document.body.innerHTML = '';
      const i = el('input', attrs) as HTMLInputElement;
      type(i, 'martha');
      expect(isLatchExempt(i)).toBe(true);
      expect(hasUnsavedTyping()).toBe(false);
    }
    // "Research notes" is not a search box.
    document.body.innerHTML = '';
    const r = el('input', { 'aria-label': 'Research notes' }) as HTMLInputElement;
    type(r, 'x');
    expect(hasUnsavedTyping()).toBe(true);
  });

  it('inside [data-autosaved] is exempt; the nearest data-autosaved="false" opts back in; [data-latch-exempt] is exempt', () => {
    const saved = el('div', { 'data-autosaved': '' });
    const field = el('textarea', {}, saved);
    type(field, 'Compose notes');
    expect(hasUnsavedTyping()).toBe(false);
    const local = el('div', { 'data-autosaved': 'false' }, saved);
    const polish = el('textarea', {}, local);
    type(polish, 'message to polish');
    expect(hasUnsavedTyping()).toBe(true);
    polish.remove();
    const ex = el('div', { 'data-latch-exempt': '' });
    type(el('input', {}, ex) as HTMLInputElement, 'x');
    expect(hasUnsavedTyping()).toBe(false);
  });

  it('nothing is recorded once the last tracker is gone', () => {
    stop();
    const ta = el('textarea');
    type(ta, 'x');
    expect(hasUnsavedTyping()).toBe(false);
    stop = installTypingTracker();
  });
});

describe('useLayoutLatch', () => {
  let setWanted: (v: 'web' | 'phone') => void = () => {};
  function Harness({ initial }: { initial: 'web' | 'phone' }) {
    const [wanted, set] = useState(initial);
    setWanted = set;
    const shown = useLayoutLatch(wanted);
    return (
      <div data-testid="shown" data-layout={shown}>
        {shown === 'web' ? <textarea aria-label="web box" /> : <input aria-label="phone box" />}
        <button type="button">elsewhere</button>
      </div>
    );
  }
  const shown = () => document.querySelector('[data-testid="shown"]')!.getAttribute('data-layout');
  const box = (label: string) => document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;

  it('the initial layout is never held, even with text on the page', () => {
    const ta = el('textarea');
    type(ta, 'typed before mount');
    render(<Harness initial="phone" />);
    expect(shown()).toBe('phone');
  });

  it('switches at once when nothing is typed', () => {
    render(<Harness initial="web" />);
    act(() => setWanted('phone'));
    expect(shown()).toBe('phone');
    act(() => setWanted('web'));
    expect(shown()).toBe('web');
  });

  it('holds while text is typed; releases on the next click once the box is cleared', async () => {
    vi.useFakeTimers();
    render(<Harness initial="web" />);
    type(box('web box'), 'half a reply');
    act(() => setWanted('phone'));
    expect(shown()).toBe('web');
    expect(box('web box').value).toBe('half a reply');
    // Still typing: still held.
    type(box('web box'), 'half a reply, more');
    act(() => vi.advanceTimersByTime(LATCH_RECHECK_MS * 3));
    expect(shown()).toBe('web');
    // "Send": the app clears the box in its click handler.
    box('web box').value = '';
    fireEvent.click(document.querySelector('button')!);
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toBe('phone');
  });

  it('releases by the interval alone when the box goes away without any event', () => {
    vi.useFakeTimers();
    render(<Harness initial="web" />);
    // A box outside React (a closed modal's node), removed with no event.
    const modalBox = el('textarea');
    type(modalBox, 'x');
    act(() => setWanted('phone'));
    expect(shown()).toBe('web');
    modalBox.remove();
    act(() => vi.advanceTimersByTime(LATCH_RECHECK_MS));
    expect(shown()).toBe('phone');
  });

  it('releases on focus leaving a cleared field', () => {
    vi.useFakeTimers();
    render(<Harness initial="web" />);
    type(box('web box'), 'x');
    act(() => setWanted('phone'));
    box('web box').value = '';
    fireEvent.focusOut(box('web box'));
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toBe('phone');
  });

  it('wanted going back to the shown layout while held cancels the switch', () => {
    vi.useFakeTimers();
    render(<Harness initial="web" />);
    type(box('web box'), 'x');
    act(() => setWanted('phone'));
    act(() => setWanted('web'));
    box('web box').value = '';
    act(() => vi.advanceTimersByTime(LATCH_RECHECK_MS * 2));
    expect(shown()).toBe('web');
  });

  it('typing in a search box does not hold', () => {
    render(<Harness initial="web" />);
    type(el('input', { type: 'search' }) as HTMLInputElement, 'martha');
    act(() => setWanted('phone'));
    expect(shown()).toBe('phone');
  });

  it('works in the other direction (phone → web)', () => {
    vi.useFakeTimers();
    render(<Harness initial="phone" />);
    type(box('phone box'), 'a name');
    act(() => setWanted('web'));
    expect(shown()).toBe('phone');
    box('phone box').value = '';
    fireEvent.input(box('phone box'));
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toBe('web');
  });
});
