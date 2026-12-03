import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { appOrigin } from "@/lib/session";
import { getStripe, stripeStatus } from "@/lib/stripe";

/**
 * Test-mode checkout for one listing. Creates a Stripe Checkout Session in
 * test mode and returns its URL — no real money moves, no card is charged,
 * and no order is recorded. Order recording, webhooks and marking the
 * listing sold arrive with checkout in slice 3; until then a completed
 * test payment is only visible in the Stripe test dashboard.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "checkout");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const listingId = typeof input?.listingId === "string" ? input.listingId : "";
  if (!listingId) return Response.json({ error: "Pick a listing first." }, { status: 400 });
  if (stripeStatus() !== "test") {
    return Response.json(
      { error: "Checkout needs Stripe test keys. Set STRIPE_SECRET_KEY to a test key (sk_test_…). Live keys are refused.", unconfigured: true },
      { status: 503 },
    );
  }
  try {
    const listing = await getListing(listingId);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    // Auctions are won by bidding, never bought outright (design Q2: no Buy It Now in v1).
    if (listing.listingType === "auction") return Response.json({ error: "That’s an auction — place a bid on the listing instead of checking out." }, { status: 400 });
    if (listing.status !== "active") return Response.json({ error: "That listing isn’t for sale right now." }, { status: 409 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    const origin = appOrigin(request);
    const name = `${listing.card?.name ?? listing.cardId} — ${listing.printLabel}`;
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: listing.currency.toLowerCase(),
            product_data: {
              name,
              description: `${listing.kind === "graded" ? `${listing.company} ${listing.grade}` : (listing.wear ?? "Raw")} · sold by ${listing.sellerName} on Charsi (test mode)`,
            },
            unit_amount: listing.priceCents,
          },
          quantity: listing.quantity,
        },
      ],
      metadata: { listingId: listing.id, buyerId: checked.user.id, testMode: "true" },
      success_url: `${origin}/listings/${listing.id}?checkout=test-success`,
      cancel_url: `${origin}/listings/${listing.id}?checkout=cancelled`,
    });
    return Response.json(
      {
        url: session.url,
        testMode: true,
        note: "Test mode — no real money moves and no order is recorded yet. Checkout webhooks arrive in slice 3.",
      },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "Test checkout couldn’t start." }, { status: 503 });
  }
}
