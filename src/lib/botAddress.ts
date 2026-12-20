// The card's main address written through the bot API (2026-12-20).
//
// WHERE IT LIVES. The address a person sees is the Compose record's Site
// address (`PostRecord.sf.siteAddress`) — the record is client-owned, and an
// open Compose copy never takes in remote changes, so the server never writes
// it. The bot's value is stored on the BOARD ROW instead (`address`), through
// the same merge, activity log, revert and row-lock machinery as every other
// bot field. A Compose draft linked to the row ADOPTS it by the rule below —
// on the device where the draft is open — and remembers what it adopted
// (`botAddress`), which is how "a person typed this" is told apart from
// "this came from the bot".
//
// THE RULE (Aboud's preference, 2026-12-20): fill when empty; follow a later
// bot correction while the field still holds the bot's own earlier value;
// never replace an address a person typed — unless the bot sent
// `overwriteAddress: true`, which stamps the row with `addressOverwriteAt`.
// A draft takes each stamp ONCE (`botAddressAt`), so a person who corrects the
// address after an overwrite keeps their correction.
//
// Pure and dependency-free: imported by the browser bundle (App.tsx,
// designStamp) AND the Netlify bot function (precedent: ahjs.mts imports
// src/lib/ahj), so the API reports exactly what Compose will show.

/** The row fields this module reads (BoardProject / the bot's Project). */
export interface BotAddressRow {
  address?: string;
  addressOverwriteAt?: string;
}

/** The record fields this module reads (PostRecord / the bot's RecordLike). */
export interface BotAddressRecord {
  sf?: { siteAddress?: string };
  botAddress?: string;
  botAddressAt?: string;
}

/** One line, single spaces, trimmed — the same cleanup the API applies. */
export function normAddress(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** Same address, ignoring spacing and case. Both blank counts as the same. */
export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  return normAddress(a).toLowerCase() === normAddress(b).toLowerCase();
}

/**
 * The Site address a PERSON typed on this record, or '' when there is none —
 * blank, or still exactly the bot value the record adopted.
 */
export function humanSiteAddress(rec: BotAddressRecord | null | undefined): string {
  const site = normAddress(rec?.sf?.siteAddress);
  if (!site) return '';
  if (rec?.botAddress && sameAddress(site, rec.botAddress)) return '';
  return site;
}

/**
 * The record after taking the row's bot address, or null when nothing would
 * change. Never touches anything but `sf.siteAddress`, `botAddress` and
 * `botAddressAt`, and never bumps `updatedAt` (the caller's write does).
 */
export function adoptBotAddress<R extends BotAddressRecord>(rec: R, row: BotAddressRow | null | undefined): R | null {
  const bot = normAddress(row?.address);
  if (!bot) return null;
  const stamp = row?.addressOverwriteAt || undefined;
  const seen = stamp ? { botAddressAt: stamp } : {};
  const site = normAddress(rec.sf?.siteAddress);
  if (sameAddress(site, bot)) {
    // Already shows it. Remember it as the bot's (so a later correction
    // follows) and mark any overwrite stamp as taken (so it cannot fire later
    // over a person's edit) — but only when either is not already recorded.
    if (rec.botAddress === bot && (!stamp || rec.botAddressAt === stamp)) return null;
    return { ...rec, botAddress: bot, ...seen };
  }
  const forced = !!stamp && rec.botAddressAt !== stamp;
  if (humanSiteAddress(rec) && !forced) return null;
  return { ...rec, sf: { ...rec.sf, siteAddress: bot }, botAddress: bot, ...seen };
}

export type AddressSource = 'compose' | 'bot';

/**
 * The card's address as Compose shows it (or will, once the linked draft is
 * next open): the posted record's (frozen — a post never adopts), else the
 * draft's after adoption, else the row's bot value. `source` is `compose`
 * when a person typed it, `bot` when it came through the API.
 */
export function effectiveAddress(
  posted: BotAddressRecord | null | undefined,
  draft: BotAddressRecord | null | undefined,
  row: BotAddressRow | null | undefined,
): { address: string | null; source: AddressSource | null } {
  const postedSite = normAddress(posted?.sf?.siteAddress);
  if (postedSite) return { address: postedSite, source: humanSiteAddress(posted) ? 'compose' : 'bot' };
  if (draft) {
    const shown = adoptBotAddress(draft, row) ?? draft;
    const site = normAddress(shown.sf?.siteAddress);
    if (site) return { address: site, source: humanSiteAddress(shown) ? 'compose' : 'bot' };
  }
  const bot = normAddress(row?.address);
  return bot ? { address: bot, source: 'bot' } : { address: null, source: null };
}
