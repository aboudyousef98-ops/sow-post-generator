// Test helper (Phase 2.5): a fake viewport + device for the phone/web layout
// rule. Stubs `window.matchMedia` with a tiny evaluator for the queries the
// rule uses (max-width / max-height / pointer, joined by `and` and `,`) and
// `window.screen.width/height`, and lets a test resize, rotate or change the
// pointer — firing the `change` listeners whose answer flipped plus
// `resize` / `orientationchange`, as a browser does.

import { vi } from 'vitest';

export interface FakeDevice {
  width: number;
  height: number;
  coarse: boolean;
  /** Device screen; null = `screen` unusable (0×0, as in jsdom). */
  screen: { width: number; height: number } | null;
  /** `screen.orientation.type` (e.g. 'landscape-primary'); null = no screen.orientation (default). */
  orientation?: string | null;
}

function evalTerm(t: string, d: FakeDevice): boolean {
  const s = t.trim().replace(/^\(|\)$/g, '').trim();
  let m = /^max-width:\s*(\d+)px$/.exec(s);
  if (m) return d.width <= Number(m[1]);
  m = /^max-height:\s*(\d+)px$/.exec(s);
  if (m) return d.height <= Number(m[1]);
  m = /^pointer:\s*(coarse|fine|none)$/.exec(s);
  if (m) return m[1] === 'coarse' ? d.coarse : m[1] === 'fine' ? !d.coarse : false;
  return false; // unknown query (prefers-reduced-motion, …)
}

export function evalQuery(q: string, d: FakeDevice): boolean {
  return q.split(',').some((part) => part.split(/\band\b/).every((t) => evalTerm(t, d)));
}

export function installFakeViewport(initial: Partial<FakeDevice> = {}) {
  const device: FakeDevice = { width: 1280, height: 800, coarse: false, screen: null, orientation: null, ...initial };
  if (!('screen' in initial)) device.screen = { width: device.width, height: device.height };
  const lists: { media: string; last: boolean; cbs: Set<(e: MediaQueryListEvent) => void> }[] = [];

  vi.stubGlobal('matchMedia', (media: string) => {
    const entry = { media, last: evalQuery(media, device), cbs: new Set<(e: MediaQueryListEvent) => void>() };
    lists.push(entry);
    return {
      media,
      get matches() {
        return evalQuery(media, device);
      },
      onchange: null,
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => entry.cbs.add(cb),
      removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => entry.cbs.delete(cb),
      addListener: (cb: (e: MediaQueryListEvent) => void) => entry.cbs.add(cb),
      removeListener: (cb: (e: MediaQueryListEvent) => void) => entry.cbs.delete(cb),
      dispatchEvent: () => true,
    };
  });
  Object.defineProperty(window.screen, 'width', { configurable: true, get: () => device.screen?.width ?? 0 });
  Object.defineProperty(window.screen, 'height', { configurable: true, get: () => device.screen?.height ?? 0 });
  // The viewport (window.innerWidth/innerHeight) and, when given, screen.orientation.
  // jsdom's own innerWidth/innerHeight are own properties: kept, put back by uninstall().
  const savedInner = {
    innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
    innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight'),
  };
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => device.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => device.height });
  Object.defineProperty(window.screen, 'orientation', {
    configurable: true,
    get: () =>
      !device.orientation
        ? undefined
        : { type: device.orientation, angle: 0, addEventListener() {}, removeEventListener() {} },
  });

  return {
    device,
    /** Change the device and fire what a browser would. */
    set(next: Partial<FakeDevice>, events: { resize?: boolean; orientation?: boolean } = { resize: true }) {
      Object.assign(device, next);
      for (const l of lists) {
        const now = evalQuery(l.media, device);
        if (now !== l.last) {
          l.last = now;
          for (const cb of [...l.cbs]) cb({ matches: now, media: l.media } as MediaQueryListEvent);
        }
      }
      if (events.resize) window.dispatchEvent(new Event('resize'));
      if (events.orientation) window.dispatchEvent(new Event('orientationchange'));
    },
    /** Turn the device sideways (viewport and screen swap). */
    rotate() {
      this.set(
        {
          width: device.height,
          height: device.width,
          screen: device.screen ? { width: device.screen.height, height: device.screen.width } : null,
          orientation:
            !device.orientation
              ? null
              : device.orientation.startsWith('landscape')
                ? 'portrait-primary'
                : 'landscape-primary',
        },
        { resize: true, orientation: true },
      );
    },
    uninstall() {
      delete (window.screen as unknown as Record<string, unknown>).width;
      delete (window.screen as unknown as Record<string, unknown>).height;
      delete (window.screen as unknown as Record<string, unknown>).orientation;
      for (const [k, d] of Object.entries(savedInner)) if (d) Object.defineProperty(window, k, d);
    },
  };
}
