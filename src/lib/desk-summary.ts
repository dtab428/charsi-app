import type { ListingLane } from "./types";

/** The desk's one-line source note for a /api/prices source. The
    "tcgplayer" source is the lowest-listing fallback (PR #14): a quote
    came back, with a lowest listing and no market price — never "no
    quote". An unknown or absent source stays on the no-quote line. */
export function quoteSourceLine(source: string | undefined): string {
  if (source === "scrydex") return "Raw and graded quotes from Scrydex.";
  if (source === "tcgdex") return "TCGplayer market prices and Cardmarket sale averages, with the date they were last refreshed.";
  if (source === "pokemon-tcg") return "TCGplayer and Cardmarket quotes, with the date they were last refreshed.";
  if (source === "tcgplayer") return "TCGplayer lowest listings where no market price came back.";
  return "No quote came back. The market links still open.";
}

/** True when the market payload returned at least one live lane — the
    only thing that may back an "eBay is live" sentence. A connected
    key with empty lanes is configured, not live. */
export function marketHasLiveListings(results: { auctions: ListingLane; buyNow: ListingLane }[] | undefined): boolean {
  return (results ?? []).some((result) => result.auctions.status === "live" || result.buyNow.status === "live");
}
