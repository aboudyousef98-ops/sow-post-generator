// The phone-layout rule exists in three copies: `PHONE_LAYOUT_MEDIA` (JS,
// useIsMobile.ts), the sign-in / pre-App block in theme.css, and the index.html
// boot skeleton. They must not drift (CLAUDE.md "Phone vs web layout rule").
// Also pins review M3: the compact sideways-phone header is scoped by
// html[data-phone-short] (set by App from a keyboard-immune signal), never by
// a viewport-height media query, in theme.css.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PHONE_LAYOUT_MEDIA } from './useIsMobile';

/** Comments out — they may quote old queries. */
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const theme = strip(readFileSync('src/theme.css', 'utf8'));
const html = strip(readFileSync('index.html', 'utf8'));

/** Every `@media <query> {` whose query contains `(pointer: coarse)` — the phone-layout rule's copies. */
const phoneQueries = (css: string) =>
  [...css.matchAll(/@media\s+([^{]+?)\s*\{/g)].map((m) => m[1].trim()).filter((q) => q.includes('(pointer: coarse)'));

describe('the phone-layout media query has one value everywhere', () => {
  it('theme.css uses exactly PHONE_LAYOUT_MEDIA', () => {
    const qs = phoneQueries(theme);
    expect(qs.length).toBeGreaterThan(0);
    for (const q of qs) expect(q).toBe(PHONE_LAYOUT_MEDIA);
  });

  it('index.html (boot skeleton) uses exactly PHONE_LAYOUT_MEDIA', () => {
    const qs = phoneQueries(html);
    expect(qs.length).toBeGreaterThan(0);
    for (const q of qs) expect(q).toBe(PHONE_LAYOUT_MEDIA);
  });
});

describe('compact sideways-phone header (review M3)', () => {
  it('theme.css has no viewport-height media query — the keyboard would trigger it', () => {
    // The only max-height in a theme.css media query is inside the shared
    // phone-layout rule itself (the pre-App sign-in CSS).
    const bare = [...theme.matchAll(/@media\s+([^{]+?)\s*\{/g)].map((m) => m[1]).filter((q) => /max-height/.test(q));
    for (const q of bare) expect(q).toBe(PHONE_LAYOUT_MEDIA);
  });

  it('the compact rules are scoped by html[data-phone-short]', () => {
    for (const sel of [
      'html[data-phone-short] .m-app .m-head',
      'html[data-phone-short] .m-app .m-tabbar',
      'html[data-phone-short] .m-app .m-board-table td',
      'html[data-phone-short] .m-app .m-head:not(.m-head-nav) > .m-views',
    ]) {
      expect(theme).toContain(`${sel} {`);
    }
  });

  it('the boot skeleton keeps its media query (nobody boots with a keyboard open)', () => {
    expect(html).toMatch(/@media \(max-height: 480px\) \{\s*\.boot-skel \.boot-m-tabbar/);
  });
});
