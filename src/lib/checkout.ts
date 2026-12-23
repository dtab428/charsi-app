import { getConnectAccount, getOrCreateStripeCustomer, refreshConnectAccount, type ConnectAccountRow } from "./connect";
import { computeFee } from "./fees";
import { getListing } from "./marketplace-store";
import { createOrder, extendAuctionPaymentWindow, releaseReservation, reserveListing } from "./order-store";
import { listingDisplayTitle } from "./public-listing";
import { getStripe, stripeStatus } from "./stripe";
import type { PublicListing } from "./marketplace";

/**
 * The ONE checkout funnel (slice 16, spec §16.3). The web listing page
 * (POST /api/checkout), the Buy button embed (which links the buyer
 * here), and the public REST API (POST /api/v1/checkouts) all run this
 * function — there is no second checkout to drift.
 *
 * Extracted verbatim from the web checkout route: a Stripe Checkout
 * Session on the seller's Connect account (destination charge, fee as
 * application_fee_amount), a one-hour soft reservation, and an unpaid
 * order the Stripe webhook flips to paid. Fixed-price: price ×
 * quantity. Auctions: the winner paying for a reserved auction only.
 * The seller must have a ready Connect account or the buyer gets a
 * plain 409. Test mode only — the Stripe mode guard in src/lib/stripe
 * refuses a mismatched key before any session is created.
 *
 * Dependencies are injected so tests can run the whole funnel against
 * fakes — no test ever hits Stripe, Discord, or the database live.
 */

export type CheckoutInput = {
  listingId: string;
  buyerId: string;
  /** Display name for the order; null when the caller does not know it. */
  buyerName: string | null;
  /** Site origin for the success/cancel URLs, e.g. https://charsi-app.vercel.app. */
  origin: string;
  /** Optional caller-provided return URLs (API only) — https, validated by the route. */
  successUrl?: string;
  cancelUrl?: string;
};

export type CheckoutSession = { id: string; url: string | null };

export type CheckoutDeps = {
  getListingFn?: typeof getListing;
  getConnectAccountFn?: (sellerId: string) => Promise<ConnectAccountRow | null>;
  refreshConnectAccountFn?: (sellerId: string) => Promise<ConnectAccountRow | null>;
  getOrCreateStripeCustomerFn?: (userId: string) => Promise<string | null>;
  createStripeSessionFn?: (params: Parameters<ReturnType<typeof getStripe>["checkout"]["sessions"]["create"]>[0]) => Promise<CheckoutSession>;
  reserveListingFn?: typeof reserveListing;
  extendAuctionPaymentWindowFn?: typeof extendAuctionPaymentWindow;
  releaseReservationFn?: typeof releaseReservation;
  createOrderFn?: typeof createOrder;
  computeFeeFn?: typeof computeFee;
  stripeStatusFn?: typeof stripeStatus;
};

export type CheckoutResult =
  | { ok: true; url: string; orderId: string; testMode: boolean; amountCents: number }
  | { ok: false; status: number; error: string; unconfigured?: boolean };

const defaultDeps: Required<CheckoutDeps> = {
  getListingFn: getListing,
  getConnectAccountFn: getConnectAccount,
  refreshConnectAccountFn: refreshConnectAccount,
  getOrCreateStripeCustomerFn: getOrCreateStripeCustomer,
  createStripeSessionFn: (params) => getStripe().checkout.sessions.create(params),
  reserveListingFn: reserveListing,
  extendAuctionPaymentWindowFn: extendAuctionPaymentWindow,
  releaseReservationFn: releaseReservation,
  createOrderFn: createOrder,
  computeFeeFn: computeFee,
  stripeStatusFn: stripeStatus,
};

/** Pure: the amount a checkout charges — winning bid for an auction, price × quantity for fixed. */
export function checkoutAmountCents(listing: PublicListing): number {
  return listing.listingType === "auction" ? (listing.currentBidCents ?? 0) : listing.priceCents * listing.quantity;
}

export async function createCheckoutSession(input: CheckoutInput, depsInput: CheckoutDeps = {}): Promise<CheckoutResult> {
  const deps = { ...defaultDeps, ...depsInput };
  if (!input.listingId) return { ok: false, status: 400, error: "Pick a listing first." };
  const status = deps.stripeStatusFn();
  if (status === "unconfigured" || status === "mismatched") {
    return {
      ok: false,
      status: 503,
      error: "Checkout isn’t set up. Set STRIPE_SECRET_KEY in Vercel (a test key outside Production, a live key in Production).",
      unconfigured: true,
    };
  }
  const testMode = status === "test";
  const listing = await deps.getListingFn(input.listingId);
  if (!listing) return { ok: false, status: 404, error: "No listing like that." };
  if (listing.sellerId === input.buyerId) return { ok: false, status: 400, error: "That’s your own listing." };
  const isAuction = listing.listingType === "auction";
  let amountCents: number;
  if (isAuction) {
    // Auctions are won by bidding, never bought outright — the only
    // checkout is the winner paying for a reserved auction.
    if (listing.status !== "reserved" || listing.currentBidderId !== input.buyerId || listing.currentBidCents === null) {
      return { ok: false, status: 409, error: "That auction isn’t waiting on your payment." };
    }
    amountCents = listing.currentBidCents;
  } else {
    if (listing.status !== "active" && listing.status !== "reserved") {
      return { ok: false, status: 409, error: "That listing isn’t for sale right now." };
    }
    // A fixed listing can hold several copies of one card — buying it
    // buys them all, so the amount is price × quantity.
    amountCents = listing.priceCents * listing.quantity;
  }
  // The seller must be payable (soft gate): without a ready Connect
  // account there is nowhere for the destination charge to go.
  let connect = await deps.getConnectAccountFn(listing.sellerId);
  if (!connect || connect.onboardingStatus !== "ready") {
    connect = await deps.refreshConnectAccountFn(listing.sellerId);
  }
  if (!connect || connect.onboardingStatus !== "ready") {
    return { ok: false, status: 409, error: "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon." };
  }
  const fee = deps.computeFeeFn({ finalCents: amountCents, buyerId: input.buyerId, sellerId: listing.sellerId });
  const reserved = isAuction
    ? await deps.extendAuctionPaymentWindowFn(listing.id, input.buyerId)
    : await deps.reserveListingFn(listing.id, input.buyerId);
  if (!reserved) return { ok: false, status: 409, error: "Someone else is paying for that listing right now." };
  const name = listingDisplayTitle(listing);
  let session: CheckoutSession;
  try {
    const customerId = await deps.getOrCreateStripeCustomerFn(input.buyerId);
    session = await deps.createStripeSessionFn({
      mode: "payment",
      ...(customerId ? { customer: customerId } : {}),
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
          // sells all its copies at once.
          quantity: isAuction ? 1 : listing.quantity,
        },
      ],
      payment_intent_data: {
        application_fee_amount: fee.feeCents,
        transfer_data: { destination: connect.stripeAccountId },
      },
      metadata: { listingId: listing.id, buyerId: input.buyerId, sellerId: listing.sellerId, auction: isAuction ? "true" : "false", feeCents: String(fee.feeCents) },
      success_url: input.successUrl ?? `${input.origin}/listings/${listing.id}?checkout=success`,
      cancel_url: input.cancelUrl ?? `${input.origin}/listings/${listing.id}?checkout=cancelled`,
    });
    if (!session.url) throw new Error("Stripe returned a Checkout Session with no URL.");
  } catch (error) {
    // The session didn't start: release the reservation right away
    // instead of leaving the listing locked for an hour.
    await deps.releaseReservationFn(listing.id, input.buyerId).catch(() => undefined);
    throw error;
  }
  const orderId = await deps.createOrderFn({
    listingId: listing.id,
    buyerId: input.buyerId,
    buyerName: input.buyerName,
    sellerId: listing.sellerId,
    finalCents: amountCents,
    feeCents: fee.feeCents,
    sellerReceivesCents: fee.sellerReceivesCents,
    stripeCheckoutSessionId: session.id,
  });
  if (!orderId) {
    await deps.releaseReservationFn(listing.id, input.buyerId).catch(() => undefined);
    return {
      ok: false,
      status: 503,
      error: "Payments aren’t set up yet. Apply db/migrations/009_payments.sql in the Neon SQL Editor, then redeploy.",
      unconfigured: true,
    };
  }
  return { ok: true, url: session.url, orderId, testMode, amountCents };
}
