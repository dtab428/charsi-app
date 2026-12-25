import { editionOf, finishOf, printingRank, variantLabel, type Edition, type Finish } from "./format";
import { printingName, printingSlug } from "./printing";
import type { VariantQuote } from "./types";

/**
 * Prints are the marketplace's unit of identity.
 *
 * The catalog has one row per card (e.g. `fossil-4` is Fossil Dragonite,
 * whether 1st edition or Unlimited), but a sale is always for one exact
 * print. A print is a card plus an edition/finish combination, identified
 * everywhere — listings, offers, URLs — by a stable key:
 *
 *   `<cardId>::<slug>`   e.g. `fossil-4::1st-edition-holo`
 *
 * The slug comes from the price feed's variant key (`1stEditionHolofoil`
 * becomes `1st-edition-holo`), so it matches the printing slugs the card
 * page already uses in its URLs. Search still returns one result per card;
 * the buyer picks the print in the UI, and the listing stores the print key.
 *
 * What this does NOT do yet: enumerate prints from the catalog at build
 * time. Edition data still only exists in the live price feed, so the prints
 * listed here are the ones the feed reports for a card. A build-time print
 * catalog (one row per print in the database) is the follow-up; see
 * docs/marketplace-slice-1.md.
 */
export type Print = {
  cardId: string;
  /** The price-feed variant key, e.g. `1stEditionHolofoil`. */
  variantKey: string;
  /** The stable URL slug, e.g. `1st-edition-holo`. */
  slug: string;
  label: string;
  edition: Edition | null;
  finish: Finish | null;
};

export function printKey(cardId: string, slug: string): string {
  return `${cardId}::${slug}`;
}

export function parsePrintKey(key: string): { cardId: string; slug: string } | null {
  const sep = key.indexOf("::");
  if (sep <= 0) return null;
  const cardId = key.slice(0, sep);
  const slug = key.slice(sep + 2);
  if (!cardId || !/^[a-z0-9-]{1,40}$/.test(slug)) return null;
  return { cardId, slug };
}

/** The prints a price feed reports for one card, deduplicated and ordered. */
export function printsForCard(cardId: string, variants: VariantQuote[]): Print[] {
  const seen = new Set<string>();
  const prints: Print[] = [];
  for (const variant of variants) {
    const slug = printingSlug(variant.key);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    prints.push({
      cardId,
      variantKey: variant.key,
      slug,
      label: variantLabel(variant.key),
      edition: editionOf(variant.key),
      finish: finishOf(variant.key),
    });
  }
  return prints.sort((a, b) => printingRank(a.variantKey) - printingRank(b.variantKey));
}

/** The finishes a price feed reports for one card, in Dan's order
    (Non-holo, Reverse holo, Holo). Editions collapse away — a finish
    is one pill whatever its editions — so the Desk picker can offer
    the variant up top. A card with one finish needs no choice; a card
    with several does, and a card whose feed fails to load reports
    none, which the picker treats as "unknown", never as a default. */
export function finishesForCard(variants: VariantQuote[]): Finish[] {
  const order: Finish[] = ["normal", "reverse", "holo"];
  const found = new Set<Finish>();
  for (const variant of variants) {
    const finish = finishOf(variant.key);
    if (finish) found.add(finish);
  }
  return order.filter((finish) => found.has(finish));
}

/** Resolve a listing's print slug back to its print, if the feed reports it. */
export function printForSlug(cardId: string, variants: VariantQuote[], slug: string | null): Print | null {
  if (!slug) return null;
  return printsForCard(cardId, variants).find((print) => print.slug === slug) ?? null;
}

export function printLabel(slug: string | null): string {
  return slug ? printingName(slug) : "";
}
