// @vitest-environment jsdom
// Phase 2.5 — the phone vs web layout rule (CLAUDE.md "Phone vs web layout
// rule"): the pure decision at every size the owner listed, and the hook
// following resize / rotation / pointer changes.

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evalQuery, installFakeViewport } from '../lib/__fixtures__/fakeViewport';
import {
  PHONE_LAYOUT_MEDIA,
  PHONE_MAX_SHORT_SIDE,
  PHONE_MAX_WIDTH,
  TOUCH_PHONE_LAYOUT_MAX_WIDTH,
  readLandscape,
  signalsForSize,
  useIsMobile,
  usePhoneShort,
  wantsCompactPhone,
  wantsPhoneLayout,
} from './useIsMobile';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window.screen as unknown as Record<string, unknown>).width;
  delete (window.screen as unknown as Record<string, unknown>).height;
  delete (window.screen as unknown as Record<string, unknown>).orientation;
});

describe('wantsPhoneLayout — the rule', () => {
  it('has the agreed thresholds', () => {
    expect(PHONE_MAX_WIDTH).toBe(480);
    expect(PHONE_MAX_SHORT_SIDE).toBe(480);
    expect(TOUCH_PHONE_LAYOUT_MAX_WIDTH).toBe(900);
  });

  // [width, height, touch-first, expected, what it is]
  const table: [number, number, boolean, 'phone' | 'web', string][] = [
    [390, 844, true, 'phone', 'phone upright'],
    [844, 390, true, 'phone', 'phone sideways'],
    [932, 430, true, 'phone', 'big phone sideways (wider than 900: rule 2 alone)'],
    [820, 1180, true, 'phone', 'tablet upright'],
    [1180, 820, true, 'web', 'tablet sideways'],
    [1280, 800, false, 'web', 'desktop with a mouse'],
    [481, 800, false, 'web', 'desktop window 481 wide'],
    [480, 800, false, 'phone', 'desktop window 480 wide'],
    [844, 390, false, 'web', 'desktop window 844x390 (mouse)'],
    [900, 1200, true, 'phone', 'touch 900 wide'],
    [901, 1200, true, 'web', 'touch 901 wide (short side > 480)'],
  ];
  it.each(table)('%ix%i touch=%s → %s (%s)', (w, h, touch, expected) => {
    expect(wantsPhoneLayout(signalsForSize(w, h, touch)) ? 'phone' : 'web').toBe(expected);
  });

  it('the screen, not the viewport, decides "sideways phone": a keyboard shrinking the viewport does not flip a tablet', () => {
    // A 1180x820 tablet with the keyboard open: viewport 1180x400.
    expect(wantsPhoneLayout(signalsForSize(1180, 400, true, { width: 1180, height: 820 }))).toBe(false);
    // A 932x430 phone, screen reported in portrait (iOS): min() ignores orientation.
    expect(wantsPhoneLayout(signalsForSize(932, 430, true, { width: 430, height: 932 }))).toBe(true);
  });

  it('screen missing → falls back to the viewport height', () => {
    expect(wantsPhoneLayout(signalsForSize(932, 430, true, null))).toBe(true);
    expect(wantsPhoneLayout(signalsForSize(1180, 820, true, null))).toBe(false);
    expect(wantsPhoneLayout(signalsForSize(1180, 400, true, null))).toBe(true);
    // A mouse never takes rule 2, screen or not.
    expect(wantsPhoneLayout(signalsForSize(932, 430, false, null))).toBe(false);
  });

  it('the CSS form (boot skeleton, sign-in screen) agrees with the rule at every listed size', () => {
    for (const [w, h, coarse, expected] of table) {
      expect(evalQuery(PHONE_LAYOUT_MEDIA, { width: w, height: h, coarse, screen: null }) ? 'phone' : 'web').toBe(
        expected,
      );
    }
  });
});

function Probe() {
  return <span data-testid="probe">{useIsMobile() ? 'phone' : 'web'}</span>;
}
const shown = () => document.querySelector('[data-testid="probe"]')!.textContent;

describe('useIsMobile — the hook', () => {
  it('no matchMedia (jsdom) → web', () => {
    expect(typeof window.matchMedia).toBe('undefined');
    render(<Probe />);
    expect(shown()).toBe('web');
  });

  it('follows a laptop window resized across 480', () => {
    const vp = installFakeViewport({ width: 1280, height: 800, coarse: false });
    render(<Probe />);
    expect(shown()).toBe('web');
    act(() => vp.set({ width: 480 }));
    expect(shown()).toBe('phone');
    act(() => vp.set({ width: 481 }));
    expect(shown()).toBe('web');
  });

  it('a tablet: upright phone, sideways web, upright again phone (orientationchange)', () => {
    const vp = installFakeViewport({ width: 820, height: 1180, coarse: true });
    render(<Probe />);
    expect(shown()).toBe('phone');
    act(() => vp.rotate());
    expect(shown()).toBe('web');
    act(() => vp.rotate());
    expect(shown()).toBe('phone');
  });

  it('a big phone stays phone in both orientations', () => {
    const vp = installFakeViewport({ width: 430, height: 932, coarse: true });
    render(<Probe />);
    expect(shown()).toBe('phone');
    act(() => vp.rotate());
    expect(vp.device.width).toBe(932);
    expect(shown()).toBe('phone');
  });

  it('a pointer change alone (a mouse plugged into a tablet) flips it — no resize event', () => {
    const vp = installFakeViewport({ width: 820, height: 1180, coarse: true });
    render(<Probe />);
    expect(shown()).toBe('phone');
    act(() => vp.set({ coarse: false }, {}));
    expect(shown()).toBe('web');
    act(() => vp.set({ coarse: true }, {}));
    expect(shown()).toBe('phone');
  });

  it('orientationchange alone is enough', () => {
    const vp = installFakeViewport({ width: 1180, height: 820, coarse: true, screen: null });
    render(<Probe />);
    expect(shown()).toBe('web');
    act(() => vp.set({ width: 820, height: 1180 }, { orientation: true }));
    expect(shown()).toBe('phone');
  });

  it('stops listening on unmount', () => {
    const vp = installFakeViewport({ width: 1280, height: 800 });
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<Probe />);
    unmount();
    const removed = removeSpy.mock.calls.map((c) => c[0]);
    expect(removed).toContain('resize');
    expect(removed).toContain('orientationchange');
    vp.set({ width: 400 }); // no React warning about updating an unmounted component
  });
});

describe('compact sideways-phone header — keyboard-immune (review M3)', () => {
  const sig = (over: Partial<Parameters<typeof wantsCompactPhone>[0]>) => ({
    coarse: true,
    screenShort: 390,
    shortViewport: false,
    landscape: null,
    ...over,
  });

  it('a phone held sideways is compact; upright it is not — even with the keyboard making the viewport short', () => {
    expect(wantsCompactPhone(sig({ landscape: true, shortViewport: true }))).toBe(true);
    expect(wantsCompactPhone(sig({ landscape: false, shortViewport: false }))).toBe(false);
    // Upright Android, keyboard open: viewport 390×400 → (max-height: 480px) matches. Not compact.
    expect(wantsCompactPhone(sig({ landscape: false, shortViewport: true }))).toBe(false);
  });

  it('a tablet (screen short side > 480) is never compact, keyboard or not', () => {
    expect(wantsCompactPhone(sig({ screenShort: 820, landscape: true, shortViewport: true }))).toBe(false);
  });

  it('unknown screen or orientation → the viewport height, as before; a mouse window → the viewport height', () => {
    expect(wantsCompactPhone(sig({ screenShort: null, shortViewport: true }))).toBe(true);
    expect(wantsCompactPhone(sig({ landscape: null, shortViewport: true }))).toBe(true);
    expect(wantsCompactPhone(sig({ coarse: false, screenShort: 1080, shortViewport: true }))).toBe(true);
    expect(wantsCompactPhone(sig({ coarse: false, screenShort: 1080, shortViewport: false }))).toBe(false);
  });

  it('readLandscape: screen.orientation first, then the viewport WIDTH against the screen short side (never the height)', () => {
    const vp = installFakeViewport({ width: 390, height: 400, coarse: true, screen: { width: 390, height: 844 } });
    // No screen.orientation: width 390 is not wider than the short side 390 → upright.
    expect(readLandscape(390)).toBe(false);
    vp.set({ width: 844, height: 390, screen: { width: 844, height: 390 } });
    expect(readLandscape(390)).toBe(true);
    // screen.orientation wins when present.
    vp.set({ orientation: 'portrait-primary' });
    expect(readLandscape(390)).toBe(false);
    vp.uninstall();
  });

  it('usePhoneShort: an upright phone whose keyboard opens stays non-compact; turning it sideways makes it compact', () => {
    const vp = installFakeViewport({ width: 390, height: 844, coarse: true, screen: { width: 390, height: 844 } });
    let short: boolean | undefined;
    function Probe() {
      short = usePhoneShort();
      return null;
    }
    render(<Probe />);
    expect(short).toBe(false);
    // Keyboard opens: the viewport height drops below 480 (screen unchanged).
    act(() => vp.set({ height: 400 }));
    expect(short).toBe(false);
    // Keyboard closes, phone turned sideways.
    act(() => vp.set({ height: 844 }));
    act(() => vp.rotate());
    expect(short).toBe(true);
    // Sideways with the keyboard open stays compact.
    act(() => vp.set({ height: 200 }));
    expect(short).toBe(true);
    vp.uninstall();
  });
});
