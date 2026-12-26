/**
 * eBay sold-item links must always carry ?nordt=true (Dan Dec 25
 * ~7:56pm, reported live): without it eBay redirects a sold /itm/
 * link to an active listing, so the click lands on the wrong listing.
 * One shared helper, applied at render time — never by rewriting
 * stored rows (the 1,100+ seed rows keep their stored URLs; the
 * helper covers them on the way out). The collector funnel uses the
 * same helper so new rows are stored correctly too.
 *
 * Only ebay.com /itm/ links are touched: search links (/sch/...),
 * aggregator citations (CardTrack, PokeDealFinder, ...), and house
 * links (Goldin, Fanatics, ...) pass through unchanged. A URL that
 * already carries nordt is returned untouched — never duplicated.
 * Unparseable input is returned unchanged rather than mangled.
 * Pure and client-safe: the card page's sales list is a client
 * component, so this takes no server-only dependency.
 */
export function ebaySoldItemUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "ebay.com" && !host.endsWith(".ebay.com")) return url;
  if (!parsed.pathname.startsWith("/itm/")) return url;
  if (parsed.searchParams.has("nordt")) return url;
  parsed.searchParams.set("nordt", "true");
  return parsed.toString();
}
