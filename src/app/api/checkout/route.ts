import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { appOrigin } from "@/lib/session";
import { getStripe, stripeStatus } from "@/lib/stripe";
import { getConnectAccount, getOrCreateStripeCustomer, refreshConnectAccount } from "@/lib/connect";
import { computeFee } from "@/lib/fees";
import { createOrder, extendAuctionPaymentWindow, releaseReservation, reserveListing } from "@/lib/order-store";
import { dropStatus, getDropClaim, getDropInfo, type DropClaim } from "@/lib/drops";

/**
 * Real checkout for one listing (design Q1/Q3/Q5). Creates a Stripe
 * Checkout Session on the seller's Connect account (destination charge,
 * fee as application_fee_amount — zero until the fee model lands),
 * soft-reserves the listing for one hour, and records the order as
 * unpaid. The webhook flips the order to paid and the listing to sold
 * when the payment completes.
 *
 * Fixed-price: the listing must be active (or reserved for this buyer —
 * an accepted offer, or a session already in flight). Auctions: the
 * listing must be reserved for this buyer as the winning bidder, and the
 * amount is the winning bid — the "Pay now" path. The seller must have
 * a ready Connect account, or the buyer gets a plain 409: the seller
 * cannot be paid until payout setup finishes (soft gate, decision 4).
 * No order is recorded and no listing is reserved until migration 009
 * is applied — checkout answers 503 with setup instructions instead.
 *
 * Live drops (slice 13): a drop sells ONE unit per claim, never the
 * whole stock. The buyer passes `dropClaimId`; the claim (not a
 * listing reservation) is the hold, the amount is one unit's price,
 * and the Checkout Session expires when the claim does, so a payment
 * can never land after the hold lapsed. A drop listing without a
 * claim id is rejected outright — the normal path would sell every
 * copy at once.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "checkout");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const listingId = typeof input?.listingId === "string" ? input.listingId : "";
  if (!listingId) return Response.json({ error: "Pick a listing first." }, { status: 400 });
  const status = stripeStatus();
  if (status === "unconfigured" || status === "mismatched") {
    return Response.json(
      { error: "Checkout isn’t set up. Set STRIPE_SECRET_KEY in Vercel (a test key outside Production, a live key in Production).", unconfigured: true },
      { status: 503 },
    );
  }
  const testMode = status === "test";
  try {
    const listing = await getListing(listingId);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    // Live drops (slice 13): one unit per claim, never the whole stock.
    const dropClaimId = typeof input?.dropClaimId === "string" ? input.dropClaimId : "";
    let dropClaim: DropClaim | null = null;
    if (dropClaimId) {
      dropClaim = await getDropClaim(dropClaimId);
      if (!dropClaim || dropClaim.listingId !== listing.id) {
        return Response.json({ error: "That claim isn’t for this listing." }, { status: 409 });
      }
      if (dropClaim.buyerId !== checked.user.id) {
        return Response.json({ error: "That claim belongs to someone else." }, { status: 409 });
      }
      if (dropClaim.status !== "claimed" || Date.parse(dropClaim.expiresAt) <= Date.now()) {
        return Response.json({ error: "That claim has expired — claim again for a fresh hour." }, { status: 409 });
      }
      // Stripe needs at least 30 minutes on a Checkout Session. A
      // claim with less left than that cannot start a session — the
      // buyer claims again instead of paying into a doomed session.
      if (Date.parse(dropClaim.expiresAt) - Date.now() < 31 * 60_000) {
        return Response.json({ error: "That claim is about to expire — claim again for a fresh hour." }, { status: 409 });
      }
      const dropInfo = await getDropInfo(listing.id);
      if (!dropInfo || dropStatus(dropInfo, listing.status) !== "live") {
        return Response.json({ error: "That drop isn’t live right now." }, { status: 409 });
      }
    } else {
      const dropInfo = await getDropInfo(listingId);
      if (dropInfo) {
        return Response.json({ error: "That’s a live drop — claim one unit first, then pay for your claim." }, { status: 409 });
      }
    }
    const isAuction = listing.listingType === "auction";
    let amountCents: number;
    if (dropClaim) {
      // A drop claim is exactly one unit at the listing price.
      amountCents = listing.priceCents;
    } else if (isAuction) {
      // Auctions are won by bidding, never bought outright — the only
      // checkout is the winner paying for a reserved auction.
      if (listing.status !== "reserved" || listing.currentBidderId !== checked.user.id || listing.currentBidCents === null) {
        return Response.json({ error: "That auction isn’t waiting on your payment." }, { status: 409 });
      }
      amountCents = listing.currentBidCents;
    } else {
      if (listing.status !== "active" && listing.status !== "reserved") {
        return Response.json({ error: "That listing isn’t for sale right now." }, { status: 409 });
      }
      // A fixed listing can hold several copies of one card — buying it
      // buys them all, so the amount is price × quantity.
      amountCents = listing.priceCents * listing.quantity;
    }
    // The seller must be payable (soft gate): without a ready Connect
    // account there is nowhere for the destination charge to go.
    let connect = await getConnectAccount(listing.sellerId);
    if (!connect || connect.onboardingStatus !== "ready") {
      connect = await refreshConnectAccount(listing.sellerId);
    }
    if (!connect || connect.onboardingStatus !== "ready") {
      return Response.json({ error: "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon." }, { status: 409 });
    }
    const fee = computeFee({ finalCents: amountCents, buyerId: checked.user.id, sellerId: listing.sellerId });
    // A drop claim IS the hold — the listing is never reserved for a
    // drop checkout, or one buyer would lock the whole drop for
    // everyone else. Auctions extend their window; fixed listings
    // reserve as before.
    const reserved = dropClaim
      ? true
      : isAuction
        ? await extendAuctionPaymentWindow(listing.id, checked.user.id)
        : await reserveListing(listing.id, checked.user.id);
    if (!reserved) return Response.json({ error: "Someone else is paying for that listing right now." }, { status: 409 });
    const origin = appOrigin(request);
    const name = `${listing.card?.name ?? listing.cardId} — ${listing.printLabel}`;
    let session;
    try {
      const customerId = await getOrCreateStripeCustomer(checked.user.id);
      session = await getStripe().checkout.sessions.create({
        mode: "payment",
        ...(customerId ? { customer: customerId } : {}),
        // A drop Checkout Session expires when the claim does, so a
        // payment can never land after the hold lapsed.
        ...(dropClaim ? { expires_at: Math.floor(Date.parse(dropClaim.expiresAt) / 1000) } : {}),
        line_items: [
          {
            price_data: {
              currency: listing.currency.toLowerCase(),
              product_data: {
                name,
                description: `${listing.kind === "graded" ? `${listing.company} ${listing.grade}` : (listing.wear ?? "Raw")} · sold by ${listing.sellerName} on Charsi${testMode ? " (test mode)" : ""}`,
              },
              unit_amount: amountCents,
            },
            // Auctions are quantity 1 by construction; a fixed listing
            // sells all its copies at once; a drop claim is one unit.
            quantity: dropClaim || isAuction ? 1 : listing.quantity,
          },
        ],
        payment_intent_data: {
          application_fee_amount: fee.feeCents,
          transfer_data: { destination: connect.stripeAccountId },
        },
        metadata: { listingId: listing.id, buyerId: checked.user.id, sellerId: listing.sellerId, auction: isAuction ? "true" : "false", feeCents: String(fee.feeCents), ...(dropClaim ? { dropClaimId: dropClaim.id } : {}) },
        success_url: `${origin}/listings/${listing.id}?checkout=success`,
        cancel_url: `${origin}/listings/${listing.id}?checkout=cancelled`,
      });
    } catch (error) {
      // The session didn't start: release the reservation right away
      // instead of leaving the listing locked for an hour. A drop
      // claim is not a reservation — it stays live so the buyer can
      // retry checkout within the hour.
      if (!dropClaim) await releaseReservation(listing.id, checked.user.id).catch(() => undefined);
      throw error;
    }
    const orderId = await createOrder({
      listingId: listing.id,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      sellerId: listing.sellerId,
      finalCents: amountCents,
      feeCents: fee.feeCents,
      sellerReceivesCents: fee.sellerReceivesCents,
      stripeCheckoutSessionId: session.id,
      dropClaimId: dropClaim?.id ?? null,
    });
    if (!orderId) {
      if (!dropClaim) await releaseReservation(listing.id, checked.user.id).catch(() => undefined);
      return Response.json(
        { error: "Payments aren’t set up yet. Apply db/migrations/009_payments.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
        { status: 503 },
      );
    }
    return Response.json(
      {
        url: session.url,
        orderId,
        testMode,
        note: testMode
          ? "Test mode — no real money moves. The order appears in Order history once the webhook confirms payment."
          : "The order appears in Order history once the payment is confirmed.",
      },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "Checkout couldn’t start." }, { status: 503 });
  }
}
