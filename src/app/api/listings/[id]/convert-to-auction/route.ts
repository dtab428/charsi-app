import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { convertListingToAuction, getListing } from "@/lib/marketplace-store";
import { emitNotification } from "@/lib/notifications";
import { appOrigin } from "@/lib/session";
import { DEFAULT_AUCTION_DURATION_DAYS, asAuctionDurationDays } from "@/lib/auctions";

type Params = Promise<{ id: string }>;

/**
 * Convert a fixed-price listing to an auction (Dec 25, 2026 — Dan).
 * Every listing starts Buy It Now / Best Offer; converting is just a
 * type change — the previous price does not carry over, the seller
 * sets a fresh starting bid + duration here, and ends_at is computed
 * server-side. Open offers are voided (declined + notified), never
 * blockers: an auction has no accept-offer path, so an open offer
 * would dangle. No watcher / announce fan-out — this is a type
 * change on an already-live listing, not a new listing.
 */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const startingBidCents = asPriceCents(input.startingBidCents);
  const durationDays = asAuctionDurationDays(input.durationDays === undefined ? DEFAULT_AUCTION_DURATION_DAYS : input.durationDays);
  if (startingBidCents === null || durationDays === null) {
    return Response.json({ error: "Pick a starting bid between $0.50 and $100,000, and a duration of 1, 3, 5, or 7 days." }, { status: 400 });
  }
  try {
    const existing = await getListing(id);
    if (!existing) return Response.json({ error: "That listing isn’t yours, or it can’t be converted now." }, { status: 404 });
    if (existing.productType !== "card") {
      return Response.json({ error: "Auctions are for cards — a download, key, item, or service sells at a fixed price." }, { status: 400 });
    }
    const result = await convertListingToAuction(id, checked.user.id, startingBidCents, durationDays);
    if (!result) return Response.json({ error: "That listing isn’t yours, or it can’t be converted now." }, { status: 404 });
    // Best-effort — the conversion already landed.
    const origin = appOrigin(request);
    const cardLabel = `${result.listing.card?.name ?? result.listing.cardId}${result.listing.printLabel ? ` · ${result.listing.printLabel}` : ""}`;
    for (const voided of result.voidedOffers) {
      const amount = `$${(voided.amountCents / 100).toFixed(2)}`;
      await emitNotification(
        {
          userId: voided.buyerId,
          type: "offer_declined",
          title: `Your ${amount} offer was declined`,
          body: `The seller converted ${cardLabel} to an auction, so your offer of ${amount} was declined. You can bid in the auction instead.`,
          link: `/listings/${id}`,
          refType: "offer",
          refId: voided.id,
        },
        origin,
      ).catch(() => undefined);
    }
    return Response.json({ listing: result.listing, voidedOffers: result.voidedOffers }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
