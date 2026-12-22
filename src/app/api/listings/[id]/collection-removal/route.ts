import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { listCollection } from "@/lib/collection-store";
import { decrementCollectionForSale, findSaleCollectionEntry } from "@/lib/sale-sync";

/**
 * POST /api/listings/[id]/collection-removal — the site half of the
 * slice-8 off-platform sale prompt (spec §15.2). The seller marked a
 * listing sold by hand and answered "yes, take it out of my
 * collection" on the listing page. Seller-only, and only on a sold
 * listing. Decrements the matching collection entry by the listing
 * quantity and removes it at zero — the same core function the
 * Discord yes-button calls, so both answers move the same entry once.
 *
 * Idempotent in the only way that matters: when the entry is already
 * gone (answered in Discord first, or removed by hand), the answer is
 * { alreadyRemoved: true } instead of decrementing a different copy.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  try {
    const listing = await getListing(id);
    if (!listing || listing.sellerId !== checked.user.id) {
      return Response.json({ error: "That listing isn’t yours." }, { status: 404 });
    }
    if (listing.status !== "sold") {
      return Response.json({ error: "That listing hasn’t sold yet." }, { status: 409 });
    }
    const entries = await listCollection(checked.user.id, "collections");
    const entryId = typeof input?.entryId === "string" ? input.entryId : null;
    const entry = entryId ? (entries.find((current) => current.id === entryId) ?? null) : findSaleCollectionEntry(entries, listing);
    if (!entry) return Response.json({ alreadyRemoved: true }, { headers: noStore });
    // The prompt carried the quantity the entry had when it was sent:
    // if it moved since (answered in Discord first, or edited by
    // hand), the sale is already accounted for — do not decrement the
    // same sale twice.
    const quantityAtPrompt = typeof input?.quantityAtPrompt === "number" ? input.quantityAtPrompt : null;
    if (quantityAtPrompt !== null && entry.quantity !== quantityAtPrompt) {
      return Response.json({ alreadyRemoved: true }, { headers: noStore });
    }
    const result = await decrementCollectionForSale(checked.user.id, listing, { quantity: listing.quantity });
    if (!result) return Response.json({ alreadyRemoved: true }, { headers: noStore });
    return Response.json({ removed: result.removed, remaining: result.remaining, entryId: result.entryId }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
