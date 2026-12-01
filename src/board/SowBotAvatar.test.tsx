// @vitest-environment jsdom
// SOW Bot's avatar (Aboud 2026-12-01) — who gets a face, who keeps initials,
// the tooltip, the thinking state, and the motion opt-out.
//
// The CSS assertions read theme.css as text, the same way BoardTab.test.tsx
// already does: jsdom computes no animations and honours no media query, so
// the stylesheet itself is the only place "it turns off under
// prefers-reduced-motion" can actually be checked.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SowBotAvatar, { AuthorAvatar, SOW_BOT_AVATAR_SRC, SOW_BOT_TOOLTIP } from './SowBotAvatar';

// Normalised to \n: the file is checked out CRLF on this machine.
const css = readFileSync(resolve(__dirname, '../theme.css'), 'utf8').replace(/\r\n/g, '\n');

/** theme.css has several prefers-reduced-motion blocks; this is the one that
 *  follows the .sb-avatar rule, i.e. the avatar's own. */
function reducedMotionBlockForAvatar(): string {
  const after = css.indexOf('.sb-avatar {');
  expect(after).toBeGreaterThan(-1);
  const start = css.indexOf('@media (prefers-reduced-motion: reduce)', after);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('\n}', css.indexOf('.sb-avatar.thinking {', start)) + 2);
}

afterEach(cleanup);

describe('SowBotAvatar', () => {
  it('renders the 24px PNG with the tooltip Aboud asked for', () => {
    const { container } = render(<SowBotAvatar />);
    const wrap = container.querySelector('.sb-avatar') as HTMLElement;
    expect(wrap.getAttribute('title')).toBe('SOW Bot · SOW helper');
    expect(SOW_BOT_TOOLTIP).toBe('SOW Bot · SOW helper');

    const img = wrap.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(SOW_BOT_AVATAR_SRC);
    expect(img.getAttribute('width')).toBe('24');
    expect(img.getAttribute('height')).toBe('24');
  });

  it('is decorative to a screen reader — the author name beside it is the real label', () => {
    render(<SowBotAvatar />);
    // alt="" keeps it out of the a11y tree instead of announcing the name twice.
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('adds the thinking class only while a request is in flight', () => {
    const { container, rerender } = render(<SowBotAvatar />);
    expect(container.querySelector('.sb-avatar')!.classList.contains('thinking')).toBe(false);
    rerender(<SowBotAvatar thinking />);
    expect(container.querySelector('.sb-avatar')!.classList.contains('thinking')).toBe(true);
  });

  it('keeps a host class alongside its own', () => {
    const { container } = render(<SowBotAvatar className="m-sb-avatar" />);
    const el = container.querySelector('.sb-avatar') as HTMLElement;
    expect(el.classList.contains('m-sb-avatar')).toBe(true);
  });
});

describe('AuthorAvatar — face for the bot, initials for everyone else', () => {
  it('gives SOW Bot the avatar instead of an initials bubble', () => {
    const { container } = render(<AuthorAvatar by="SOW Bot - Aboud" initials="SB" className="upd-avatar" />);
    expect(container.querySelector('.sb-avatar')).toBeTruthy();
    expect(container.querySelector('.upd-avatar')).toBeNull();
    expect(container.textContent).not.toContain('SB');
  });

  it('matches the bot by prefix, so a rename still gets the face', () => {
    // Mirrors isSowBotAuthor: "SOW Bot - Khaled" must not silently lose it.
    const { container } = render(<AuthorAvatar by="SOW Bot - Khaled" initials="SB" className="upd-avatar" />);
    expect(container.querySelector('.sb-avatar')).toBeTruthy();
  });

  it('leaves a human with their initials bubble', () => {
    const { container } = render(<AuthorAvatar by="Omar Rajab" initials="OR" className="upd-avatar" />);
    expect(container.querySelector('.sb-avatar')).toBeNull();
    const bubble = container.querySelector('.upd-avatar') as HTMLElement;
    expect(bubble.textContent).toBe('OR');
  });

  it('does not mistake a human whose name merely contains "bot"', () => {
    const { container } = render(<AuthorAvatar by="Robert Sowinski" initials="RS" className="upd-avatar" />);
    expect(container.querySelector('.sb-avatar')).toBeNull();
  });
});

// CSS contract. These are the requirements that have no runtime surface in
// jsdom, so they are asserted against the stylesheet directly.
describe('animation CSS', () => {
  it('floats over 3s and pulses a glow, both infinite', () => {
    // One transform owner per element: glow on the disc, float on the face,
    // the cursor lean on the <img> (written by useSowBotLook).
    expect(css).toMatch(/\n\.sb-avatar\s*\{[^}]*animation:\s*sb-glow 3s ease-in-out infinite/);
    expect(css).toMatch(/\.sb-avatar-face\s*\{[^}]*animation:\s*sb-float 3s ease-in-out infinite/);
    expect(css).toMatch(/@keyframes sb-float\b/);
    expect(css).toMatch(/@keyframes sb-glow\b/);
  });

  it('floats 2px in total, split either side of rest', () => {
    const frames = /@keyframes sb-float\s*\{([\s\S]*?)\n\}/.exec(css)![1];
    expect(frames).toContain('translateY(1px)');
    expect(frames).toContain('translateY(-1px)');
  });

  it('rolls a full 360 every 8s, and holds still for the rest of the cycle', () => {
    expect(css).toMatch(/\.sb-avatar-spin\s*\{[^}]*animation:\s*sb-roll 8s [^;]*infinite/);
    const frames = /@keyframes sb-roll\s*\{([\s\S]*?)\n\}/.exec(css)![1];
    // The 0deg -> 0deg hold is what makes this a flourish and not a spinner,
    // and what keeps the look-at-cursor tilt readable for 7.1s out of 8.
    expect(frames).toMatch(/0%,\s*\n\s*88\.75%\s*\{\s*\n\s*transform:\s*rotate\(0deg\)/);
    expect(frames).toMatch(/100%\s*\{\s*\n\s*transform:\s*rotate\(360deg\)/);
  });

  it('the roll gets its own element, so it cannot clobber the float or the lean', () => {
    // Four transform owners, one effect each.
    expect(css).toMatch(/\.sb-avatar-face\s*\{[^}]*animation:\s*sb-float/);
    expect(css).toMatch(/\.sb-avatar-spin\s*\{[^}]*animation:\s*sb-roll/);
    const src = readFileSync(resolve(__dirname, 'SowBotAvatar.tsx'), 'utf8');
    expect(src).toMatch(/sb-avatar-face[\s\S]*sb-avatar-spin[\s\S]*<img/);
  });

  it('thinking is a faster pulse, not a different idea', () => {
    expect(css).toMatch(/\.sb-avatar\.thinking\s*\{[^}]*animation-duration:\s*0\.9s/);
    expect(css).toMatch(/\.sb-avatar\.thinking \.sb-avatar-face\s*\{[^}]*animation-duration:\s*0\.9s/);
    expect(css).toMatch(/@keyframes sb-glow-thinking\b/);
    // While a run is in flight the roll becomes continuous — the flourish
    // turns into the progress signal.
    expect(css).toMatch(/\.sb-avatar\.thinking \.sb-avatar-spin\s*\{[^}]*animation:\s*sb-spin 0\.9s linear infinite/);
  });

  it('turns the motion off under prefers-reduced-motion — including thinking', () => {
    const body = reducedMotionBlockForAvatar();
    // Every animated element, in one selector list — including the roll, and
    // the thinking override that would otherwise out-specify it.
    expect(body).toMatch(
      /\.sb-avatar,\s*\n\s*\.sb-avatar\.thinking,\s*\n\s*\.sb-avatar\.thinking \.sb-avatar-spin,\s*\n\s*\.sb-avatar-face,\s*\n\s*\.sb-avatar-spin\s*\{[^}]*animation:\s*none/,
    );
    // The cursor lean is JS-written, so it gets neutralised here too.
    expect(body).toMatch(/\.sb-avatar img\s*\{[^}]*transition:\s*none/);
    // ...but the thinking STATE must survive, or reducing motion would remove
    // information rather than movement.
    expect(body).toMatch(/\.sb-avatar\.thinking\s*\{[^}]*box-shadow/);
  });

  it('occupies the same 24px round slot as the initials bubble it replaces', () => {
    const block = /\n\.sb-avatar\s*\{([\s\S]*?)\n\}/.exec(css)![1];
    expect(block).toMatch(/inline-size:\s*24px/);
    expect(block).toMatch(/block-size:\s*24px/);
    expect(block).toMatch(/border-radius:\s*50%/);
  });

  it('ships no library — the avatar is one static PNG reference', () => {
    const src = readFileSync(resolve(__dirname, 'SowBotAvatar.tsx'), 'utf8');
    const look = readFileSync(resolve(__dirname, 'useSowBotLook.ts'), 'utf8');
    for (const f of [src, look]) expect(f).not.toMatch(/from '(framer-motion|lottie|react-spring|gsap|popmotion)/);
    expect(SOW_BOT_AVATAR_SRC).toBe('/sow-bot-avatar.png');
  });
});

// Looking at the cursor (Aboud's follow-up, 2026-12-01). jsdom has no layout,
// so the element's box is stubbed; what is under test is the maths, the
// single shared listener, the reduced-motion opt-out and the teardown.
describe('looks at the cursor', () => {
  const boxAt = (el: HTMLElement, left: number, top: number) => {
    el.getBoundingClientRect = () =>
      ({ left, top, width: 24, height: 24, right: left + 24, bottom: top + 24, x: left, y: top, toJSON() {} }) as DOMRect;
  };

  /** rAF is async; the hook coalesces into one frame. */
  const settle = async () => {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => setTimeout(r, 0));
  };

  it('leans and tilts toward the pointer, and the two sides lean opposite ways', async () => {
    const { container } = render(<SowBotAvatar />);
    const img = container.querySelector('img') as HTMLImageElement;
    boxAt(img, 500, 400);

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 900, clientY: 412 }));
    await settle();
    const right = img.style.transform;
    expect(right).toMatch(/^translate\(/);
    expect(right).toContain('rotate(');
    // Pointer to the RIGHT -> positive x shift and positive tilt.
    expect(parseFloat(/translate\((-?[\d.]+)px/.exec(right)![1])).toBeGreaterThan(0);
    expect(parseFloat(/rotate\((-?[\d.]+)deg/.exec(right)![1])).toBeGreaterThan(0);

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 20, clientY: 412 }));
    await settle();
    expect(parseFloat(/translate\((-?[\d.]+)px/.exec(img.style.transform)![1])).toBeLessThan(0);
  });

  it('never leans further than ~1.6px / 7deg, however far the pointer is', async () => {
    const { container } = render(<SowBotAvatar />);
    const img = container.querySelector('img') as HTMLImageElement;
    boxAt(img, 0, 0);
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 99999, clientY: 99999 }));
    await settle();
    const [x, y] = [...img.style.transform.matchAll(/(-?[\d.]+)px/g)].map((m) => parseFloat(m[1]));
    const deg = parseFloat(/rotate\((-?[\d.]+)deg/.exec(img.style.transform)![1]);
    expect(Math.hypot(x, y)).toBeLessThanOrEqual(1.61);
    expect(Math.abs(deg)).toBeLessThanOrEqual(7.01);
  });

  it('faces front again when the pointer leaves the window', async () => {
    const { container } = render(<SowBotAvatar />);
    const img = container.querySelector('img') as HTMLImageElement;
    boxAt(img, 100, 100);
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 100 }));
    await settle();
    expect(img.style.transform).not.toBe('');
    window.dispatchEvent(new Event('blur'));
    await settle();
    expect(img.style.transform).toBe('');
  });

  it('uses ONE shared listener for many avatars, and removes it when the last unmounts', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { __trackedCount } = await import('./useSowBotLook');

    const a = render(<SowBotAvatar />);
    const b = render(<SowBotAvatar />);
    expect(__trackedCount()).toBe(2);
    expect(add.mock.calls.filter((c) => c[0] === 'pointermove')).toHaveLength(1);

    a.unmount();
    expect(remove.mock.calls.filter((c) => c[0] === 'pointermove')).toHaveLength(0);
    b.unmount();
    expect(__trackedCount()).toBe(0);
    expect(remove.mock.calls.filter((c) => c[0] === 'pointermove')).toHaveLength(1);

    add.mockRestore();
    remove.mockRestore();
  });

  it('does not track at all when the reader has asked to reduce motion', async () => {
    const mql = {
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('matchMedia', () => mql);
    try {
      const { container } = render(<SowBotAvatar />);
      const img = container.querySelector('img') as HTMLImageElement;
      boxAt(img, 100, 100);
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 900, clientY: 100 }));
      await settle();
      expect(img.style.transform).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
