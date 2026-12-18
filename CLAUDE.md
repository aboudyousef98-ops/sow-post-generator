
## Skeleton loading screens (rule added 2026-11-01)

Every screen ships with a skeleton loading state. Pattern: pulse animation on
the bones only (never on card/hero surfaces), the app's own design tokens,
logical properties only (RTL-safe), sr-only `role="status"` loading text in
the app's language(s), `prefers-reduced-motion` disables the pulse.
**When adding or redesigning a screen, add/update its matching skeleton in
the same change** — a new screen without one is incomplete.
Skeleton code lives in: `index.html` boot skeleton (keep in sync with the topbar), `src/components/Skeleton.tsx`, `.skel-bone` in `src/theme.css`.

## Phone app parity (rule added 2026-12-18)

Whenever we update the platform, the change must also be implemented in the
phone app. The phone layout (phones, upright tablets, windows ≤ 480 px — see
"Phone vs web layout rule" below; `src/mobile/`) and the
web layout share the same data, so any new or changed feature, field, rule or
screen on the web must work the same way on the phone, in the same change.
A change that only lands on the web is incomplete. If something truly cannot
or should not be on the phone, say so explicitly and get Aboud's agreement
before leaving it out.

## Phone vs web layout rule (added 2026-12-18)

The phone layout ("screens 480 px wide or less" above) is decided in ONE
place: `wantsPhoneLayout()` in `src/mobile/useIsMobile.ts`. Phone layout
when ANY of:
1. viewport width ≤ `PHONE_MAX_WIDTH` (480) — `(max-width: 480px)`, any device;
2. touch-first `(pointer: coarse)` AND the device SCREEN's shorter side
   (`Math.min(screen.width, screen.height)`) ≤ `PHONE_MAX_SHORT_SIDE` (480) —
   a phone held sideways; falls back to `(max-height: 480px)` when `screen`
   is unusable. The screen, not the viewport, so an on-screen keyboard
   cannot flip the layout mid-typing;
3. touch-first AND viewport width ≤ `TOUCH_PHONE_LAYOUT_MAX_WIDTH` (900) —
   `(max-width: 900px)`, a tablet held upright.

Otherwise web. Mouse devices keep the web layout at every width > 480.
No `matchMedia` (jsdom) → web. CSS that runs before React (index.html boot
skeleton, sign-in screen) uses `PHONE_LAYOUT_MEDIA`:
`(max-width: 480px), (pointer: coarse) and (max-height: 480px), (pointer: coarse) and (max-width: 900px)`.

| Device | Layout |
|---|---|
| phone 390×844 / 844×390 / 932×430 (touch) | phone |
| tablet 820×1180 upright (touch) | phone |
| tablet 1180×820 sideways (touch) | web |
| touch 900 wide / 901 wide (short side > 480) | phone / web |
| desktop mouse 1280, 481, 844×390 window | web |
| desktop mouse 480 window | phone |

**Layout latch** (`src/lib/layoutLatch.ts`, used by App.tsx): a switch is
DEFERRED while typed, unsent text is on screen (any textarea / text-like
input / contenteditable the user typed into that is still on the page and
non-empty) and applied as soon as there is none; the first layout is never
deferred. Exempt: search/filter boxes (`type="search"`, `role="searchbox"`,
aria-label/placeholder starting "Search"/"Filter"), anything inside
`[data-latch-exempt]`, and anything inside `[data-autosaved]` (fields saved
on every keystroke by App — Compose, Settings default phrases; a local-state
box inside opts back in with `data-autosaved="false"`). A new composer is
covered automatically; mark it only if it saves itself or is a filter.

**CSS for the phone shell must be scoped by the phone-shell class/attribute
(`.m-app …`, `.m-app ~ …`, or `html[data-layout='phone'] …` set by App), not
by `max-width: 480px`** — the phone app also renders at 844×390 and 820×1180.

**Compact sideways-phone header** (`<html data-phone-short>`, set by App
from `usePhoneShort()` / `wantsCompactPhone()` in `src/mobile/useIsMobile.ts`,
only while the phone shell shows): touch device whose SCREEN's shorter side
≤ 480 AND held sideways — read from `screen.orientation.type`, else the
legacy `window.orientation`, else viewport WIDTH > screen short side (never
the viewport height, never `(orientation: landscape)`: an on-screen keyboard
changes both). Unknown screen/orientation, or a mouse device → `(max-height:
480px)`. Tablets are never compact. Compact CSS is scoped by
`html[data-phone-short] …` — **never** `@media (max-height: 480px)`, which an
upright Android phone matches as soon as its keyboard opens. Only the
pre-React boot skeleton in index.html keeps the media query. The three copies
of `PHONE_LAYOUT_MEDIA` (useIsMobile.ts, theme.css, index.html) are pinned
equal by `src/mobile/layoutMedia.test.ts`.
