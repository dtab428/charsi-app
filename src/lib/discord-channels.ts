/**
 * Which Discord channels look like selling/trading, for the onboarding
 * default (Dan Dec 25): on the join page the owner is asked which
 * channels Charsi reads, but channels that look like selling/trading
 * are pre-checked — the owner opts OUT by unchecking — instead of
 * starting from nothing checked. Pure chat/general channels stay
 * unchecked by default.
 *
 * The rule is name-only and deliberately narrow: a channel is
 * pre-checked when one of its name tokens is a trading word
 * (buy/sell/trade/market/shop/auction/listing/deal, or the usual
 * WTS/WTB/WTT/LF/FS/FT shorthand) — unless a token says the channel
 * is dead history (sold / archive), which never pre-checks. The owner
 * can toggle any channel either way on the same checklist, and the
 * hard rule stands: an unchecked channel is never read, whatever its
 * name — this only sets the initial checkbox, never the read rule.
 */

/** Name tokens that mark a channel as a selling/trading channel. */
const TRADING_TOKENS = new Set([
  "buy",
  "buying",
  "sell",
  "selling",
  "sale",
  "sales",
  "trade",
  "trading",
  "trades",
  "market",
  "marketplace",
  "shop",
  "store",
  "auction",
  "auctions",
  "listing",
  "listings",
  "deal",
  "deals",
  "wts",
  "wtb",
  "wtt",
  "lf",
  "fs",
  "ft",
  "forsale",
  "fortrade",
]);

/** Name tokens that say a channel is dead history, never a live market. */
const HISTORY_TOKENS = new Set(["sold", "archive", "archived", "old", "closed"]);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True when the channel name looks like a selling/trading channel. */
export function looksLikeTradingChannel(name: string): boolean {
  const tokens = nameTokens(name);
  if (tokens.length === 0) return false;
  if (tokens.some((token) => HISTORY_TOKENS.has(token))) return false;
  return tokens.some((token) => TRADING_TOKENS.has(token));
}
