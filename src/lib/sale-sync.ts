import { listCollection, removeFromCollection, setQuantity, type CollectionEntry } from "./collection-store";
import type { PublicListing } from "./marketplace";

/**
 * Sale → collection sync (slice 8, spec §15.2). Canonical core logic —
 * no Discord, no Stripe, no channel code in here (spec §22: the
 * connector layer sends the messages; this module only moves the
 * numbers). A sale decrements the seller's matching collection entry
 * by the sold quantity and removes the entry at zero.
 *
 * Two paths, one rule: a Charsi-checkout sale decrements automatically
 * (payment confirms the sale — the webhook calls recordCharsiSale);
 * a sale elsewhere is ask-first (the seller confirms via the DM or
 * site prompt — the connector calls decrementCollectionForSale only
 * after a yes). Nothing here ever silently deletes on a guess: no
 * matching entry means no change, and the caller decides what to tell
 * the seller.
 *
 * Identity (§22): userId is an opaque backend id here — this module
 * never assumes it is a Discord id or any other channel id.
 */

export type SaleDecrementResult = {
  /** The entry that moved. */
  entryId: string;
  /** Copies left after the decrement; 0 means the entry was removed. */
  remaining: number;
  removed: boolean;
};

/** The seller's entry for the sold listing, or null. A cert match wins over a grade match — two graded copies with different certs are different slabs. */
export function findSaleCollectionEntry(entries: CollectionEntry[], listing: Pick<PublicListing, "cardId" | "kind" | "company" | "grade" | "printSlug" | "certNumber">): CollectionEntry | null {
  const candidates = entries.filter((entry) => {
    if (entry.cardId !== listing.cardId) return false;
    if (entry.kind !== listing.kind) return false;
    if (listing.kind === "graded") {
      if ((entry.company ?? "").toUpperCase() !== (listing.company ?? "").toUpperCase()) return false;
      if ((entry.grade ?? "") !== (listing.grade ?? "")) return false;
    }
    if ((entry.printing ?? "") !== "" && (listing.printSlug ?? "") !== "" && entry.printing !== listing.printSlug) return false;
    return true;
  });
  if (candidates.length === 0) return null;
  if (listing.certNumber) {
    const certHit = candidates.find((entry) => entry.certNumber === listing.certNumber);
    if (certHit) return certHit;
  }
  return candidates[0] ?? null;
}

/**
 * Decrement the seller's matching entry by `quantity` (default 1) and
 * remove it at zero. Returns null when the seller has no matching
 * entry. Store functions are injectable so tests never touch the real
 * store; production passes the collection-store functions.
 */
export async function decrementCollectionForSale(
  sellerId: string,
  listing: Pick<PublicListing, "cardId" | "kind" | "company" | "grade" | "printSlug" | "certNumber" | "quantity">,
  opts: {
    quantity?: number;
    list?: (userId: string, bucket: "collections") => Promise<CollectionEntry[]>;
    setQty?: (userId: string, id: string, quantity: number, bucket: "collections") => Promise<CollectionEntry[]>;
    remove?: (userId: string, id: string, bucket: "collections") => Promise<CollectionEntry[]>;
  } = {},
): Promise<SaleDecrementResult | null> {
  const list = opts.list ?? ((userId: string) => listCollection(userId, "collections"));
  const setQty = opts.setQty ?? ((userId: string, id: string, qty: number) => setQuantity(userId, id, qty, "collections"));
  const remove = opts.remove ?? ((userId: string, id: string) => removeFromCollection(userId, id, "collections"));
  const quantity = Math.max(1, Math.floor(opts.quantity ?? listing.quantity ?? 1));
  let entries: CollectionEntry[];
  try {
    entries = await list(sellerId, "collections");
  } catch {
    return null;
  }
  const entry = findSaleCollectionEntry(entries, listing);
  if (!entry) return null;
  const remaining = entry.quantity - quantity;
  try {
    if (remaining <= 0) {
      await remove(sellerId, entry.id, "collections");
      return { entryId: entry.id, remaining: 0, removed: true };
    }
    await setQty(sellerId, entry.id, remaining, "collections");
    return { entryId: entry.id, remaining, removed: false };
  } catch {
    return null;
  }
}

/**
 * The Charsi-checkout path (called by the Stripe webhook once the
 * order flips unpaid → paid): the listing is already marked sold by
 * the caller, and the collection follows automatically. Best-effort —
 * a store failure never fails the webhook; the seller can still remove
 * the copy by hand.
 */
export async function recordCharsiSale(
  sellerId: string,
  listing: Pick<PublicListing, "cardId" | "kind" | "company" | "grade" | "printSlug" | "certNumber" | "quantity">,
  opts?: Parameters<typeof decrementCollectionForSale>[2],
): Promise<SaleDecrementResult | null> {
  return decrementCollectionForSale(sellerId, listing, opts).catch(() => null);
}

/** Pure data for the ask-first prompt (DM or site): what sold, and which entry the yes would move. The connector renders it; this module never builds a Discord message. */
export function buildSaleRemovalPrompt(
  listing: Pick<PublicListing, "cardId" | "kind" | "company" | "grade" | "printSlug" | "certNumber" | "quantity"> & { cardName: string },
  entry: CollectionEntry,
): { entryId: string; quantityAtPrompt: number; title: string; description: string } {
  const label =
    listing.kind === "graded" && listing.company && listing.grade
      ? `${listing.cardName} ${listing.company} ${listing.grade}`
      : listing.cardName;
  return {
    entryId: entry.id,
    quantityAtPrompt: entry.quantity,
    title: "Take it out of your collection?",
    description: `You sold ${label} — take ${listing.quantity > 1 ? `${listing.quantity} ${listing.quantity > 1 ? "copies" : "copy"} out of` : "it out of"} your collection?`,
  };
}
