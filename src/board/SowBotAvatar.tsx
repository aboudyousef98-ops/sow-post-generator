// SOW Bot's face (Aboud 2026-12-01) — one component for every place the bot
// appears as an author, so the art, the size, the tooltip and the animation
// can never drift between the Updates thread, the pinned note card and the
// change log.
//
// The art is a plain <img> from /public, not an inline SVG or a sprite: it is
// one 12 KB PNG the browser caches once and every instance reuses, which is
// the lightest thing that can work and needs no library.

import { useRef } from 'react';
import { isSowBotAuthor } from '../lib/sowBotNotes';
import { useSowBotLook } from './useSowBotLook';

/** Aboud's wording, 2026-12-01 — one string, used by every instance. */
export const SOW_BOT_TOOLTIP = 'SOW Bot · SOW helper';

export const SOW_BOT_AVATAR_SRC = '/sow-bot-avatar.png';

export default function SowBotAvatar({
  /** Faster pulse while a SOW Bot request is actually in flight. */
  thinking = false,
  /** Extra class for a host that needs its own sizing (the mobile thread). */
  className,
}: {
  thinking?: boolean;
  className?: string;
}) {
  const classes = ['sb-avatar', thinking ? 'thinking' : '', className].filter(Boolean).join(' ');
  // FOUR elements, one transform each, so nothing fights. Every one of these
  // effects is a rotate or a translate; sharing an element would mean the
  // last writer silently wins.
  //   .sb-avatar      — the disc + glow pulse   (box-shadow, CSS)
  //   .sb-avatar-face — the slow float          (translateY, CSS)
  //   .sb-avatar-spin — the periodic barrel roll(rotate,     CSS)
  //   <img>           — the look-at-cursor lean (transform,  JS)
  const lookRef = useRef<HTMLImageElement | null>(null);
  useSowBotLook(lookRef);
  return (
    <span className={classes} title={SOW_BOT_TOOLTIP}>
      <span className="sb-avatar-face">
        <span className="sb-avatar-spin">
          {/* alt="" on purpose: every site that renders this also prints the
              author's name as text immediately beside it, so announcing the
              image too would just say the same thing twice. The tooltip
              carries the extra "what is this thing" detail for a sighted
              reader. */}
          <img ref={lookRef} src={SOW_BOT_AVATAR_SRC} alt="" width={24} height={24} draggable={false} />
        </span>
      </span>
    </span>
  );
}

/**
 * The bot's face where the author IS the bot, the ordinary initials bubble
 * otherwise. Written as one helper because three call sites had to make the
 * same choice and a fourth (mobile) was about to.
 */
export function AuthorAvatar({
  by,
  initials,
  className,
}: {
  by: string;
  /** What the host would have rendered for a human. */
  initials: string;
  /** Class for the HUMAN bubble — the bot avatar brings its own. */
  className: string;
}) {
  if (isSowBotAuthor(by)) return <SowBotAvatar />;
  return <span className={className}>{initials}</span>;
}
