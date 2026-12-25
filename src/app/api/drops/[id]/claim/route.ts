import { claimDropUnit, claimErrorMessage, dropClaimMessage, getDropInfo } from "@/lib/drops";
import { getListing } from "@/lib/marketplace-store";
import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { appOrigin } from "@/lib/session";
import { DatabaseUnavailableError } from "@/lib/db";

/**
 * Claim one unit of a live drop from the web listing page (slice 13).
 * Same claim as /claim and the announcement's Claim button — one
 * funnel (claimDropUnit), one unit per buyer, first come first
 * served. The response carries the claim so the page can show the
 * Pay now button, which posts to /api/checkout with the claim id.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const checked = await guardWrite(request, "drop-claim");
  if ("response" in checked) return checked.response;
  const { id } = await params;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    const info = await getDropInfo(id);
    if (!info) return Response.json({ error: "That listing isn't a drop." }, { status: 404 });
    // A claim is one unit at the listing price — a priceless listing
    // has no price to claim at.
    if (listing.priceCents === null) {
      return Response.json({ error: "This listing has no price yet — make an offer and ask the seller to set one." }, { status: 409, headers: noStore });
    }
    const result = await claimDropUnit(id, checked.user.id);
    if (!result.ok) {
      const status = result.reason === "not-setup" ? 503 : result.reason === "not-a-drop" ? 404 : 409;
      return Response.json({ error: claimErrorMessage(result.reason) }, { status, headers: noStore });
    }
    // Drops are priced by construction — a priceless listing cannot
    // hold a claim; this guards the type, not a real path.
    if (listing.priceCents === null) return Response.json({ error: "That listing has no price yet." }, { status: 409, headers: noStore });
    const origin = appOrigin(request);
    return Response.json(
      {
        claim: { id: result.claim.id, expiresAt: result.claim.expiresAt },
        unitsLeft: result.unitsLeft,
        listingUrl: `${origin}/listings/${id}`,
        message: dropClaimMessage({
          cardName: listing.card?.name ?? "that card",
          priceCents: listing.priceCents,
          listingUrl: `${origin}/listings/${id}`,
          unitsLeft: result.unitsLeft,
        }),
      },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That claim didn’t go through." }, { status: 503 });
  }
}
