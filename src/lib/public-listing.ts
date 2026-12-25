import type { PublicListing } from "./marketplace";

/**
 * The public shape of a listing — what the Buy button embed, the
 * public REST API, and the developers page may show. Nothing in here
 * identifies a payout account, an email, or any other private seller
 * data: a listing is public by design, and this is the whole of what
 * an unauthenticated reader gets.
 *
 * `title` is forward-compatible with slice 14's sell-anything catalog:
 * on main today every listing is a card, so the title is the card name
 * + print; a non-card listing (once slice 14 merges) carries its own
 * title and this reads it instead. The checkout itself never reads
 * card-specific fields except for this display name, so the same flow
 * sells a download, a key, or a physical item unchanged.
 */
export type PublicListingSummary = {
  id: string;
  title: string;
  cardName: string | null;
  printLabel: string;
  /** Null for a priceless (Best Offer) listing. */
  priceCents: number | null;
  currency: string;
  status: string;
  listingType: string;
  quantity: number;
  kind: string;
  grade: string | null;
  company: string | null;
  wear: string | null;
  sellerName: string;
  /** The Charsi page that runs the checkout — the Buy button links here. */
  buyUrl: string;
};

/** Pure: the display title for a listing — its own title when it has one, else card + print. */
export function listingDisplayTitle(listing: PublicListing & { title?: string | null }): string {
  const own = typeof listing.title === "string" ? listing.title.trim() : "";
  if (own) return own;
  return `${listing.card?.name ?? listing.cardId} — ${listing.printLabel}`;
}

/** Pure: strip a full listing down to the public summary. */
export function publicListingSummary(listing: PublicListing & { title?: string | null }): PublicListingSummary {
  return {
    id: listing.id,
    title: listingDisplayTitle(listing),
    cardName: listing.card?.name ?? null,
    printLabel: listing.printLabel,
    priceCents: listing.priceCents,
    currency: listing.currency,
    status: listing.status,
    listingType: listing.listingType,
    quantity: listing.quantity,
    kind: listing.kind,
    grade: listing.grade,
    company: listing.company,
    wear: listing.wear,
    sellerName: listing.sellerName,
    buyUrl: `/listings/${listing.id}`,
  };
}
