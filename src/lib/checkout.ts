import { getConnectAccount, getOrCreateStripeCustomer, refreshConnectAccount, type ConnectAccountRow } from "./connect";
import { applyCouponToPrice, getCouponForSeller, normalizeCouponCode, releaseCouponUse, reserveCouponUse } from "./coupons";
import { checkDropClaimForCheckout, dropCheckoutWithoutClaimError, getDropClaim, getDropInfo, type DropClaim } from "./drops";
import { computeFee } from "./fees";
import { getListing } from "./marketplace-store";
import { createOrder, extendAuctionPaymentWindow, recordOrderAttribution, releaseReservation, reserveListing } from "./order-store";
import { fulfillmentForProductType } from "./product-types";
import { listingDisplayTitle } from "./public-listing";
import { buildSellerSignupLink, isRegisteredSeller, isUnclaimedDiscordDraft, notifySellerOfInterest, pendingTransactionPath } from "./seller-loop";
import { getStripe, stripeStatus } from "./stripe";
import type { PublicListing } from "./marketplace";

/**
 * The ONE checkout funnel (slice 16, spec §16.3). The web listing page
 * (POST /api/checkout), the Buy button embed (which links the buyer
 * here), and the public REST API (POST /api/v1/checkouts) all run this
 * function — there is no second checkout to drift.
 *
 * A Stripe Checkout Session on the seller's Connect account
 * (destination charge, fee as application_fee_amount), a one-hour
 * soft reservation, and an unpaid order the Stripe webhook flips to
 * paid. Fixed-price: price × quantity. Auctions: the winner paying
 * for a reserved auction only. The seller must have a ready Connect
 * account or the buyer gets a plain 409. Test mode only — the Stripe
 * mode guard in src/lib/stripe refuses a mismatched key before any
 * session is created.
 *
 * Merge note (slice 16 onto main 3f5dc06): the funnel re-applies, in
 * this one place, what the web route carried before the refactor —
 * the drop-claim path (slice 13: one unit per claim, session expiry,
 * no reservation for drops), product-type naming (slice 14), coupons
 * + referrals (slice 15), and the seller loop (slice 17: an
 * unregistered seller's blocked attempt pings them on Discord). The
 * order of operations is the old route's order, verbatim.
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
  /** A live-drop claim id (slice 13). A drop listing without one is rejected outright. */
  dropClaimId?: string;
  /** A coupon code for the listing seller (slice 15, fixed-price only). */
  couponCode?: string | null;
  /**
   * Cart checkout (Dec 25): several listings from ONE seller, paid
   * in a single Checkout Session. When given (2+ ids) the multi
   * branch below runs instead of the single-listing path; a single
   * id here behaves exactly like listingId. Drops and coupons never
   * ride a multi checkout — one listing at a time for those.
   */
  listingIds?: string[];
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
  getDropClaimFn?: typeof getDropClaim;
  getDropInfoFn?: typeof getDropInfo;
  getCouponForSellerFn?: typeof getCouponForSeller;
  reserveCouponUseFn?: typeof reserveCouponUse;
  releaseCouponUseFn?: typeof releaseCouponUse;
  recordOrderAttributionFn?: typeof recordOrderAttribution;
  isRegisteredSellerFn?: typeof isRegisteredSeller;
  notifySellerOfInterestFn?: typeof notifySellerOfInterest;
};

export type CheckoutResult =
  | { ok: true; url: string; orderId: string; orderIds?: string[]; testMode: boolean; amountCents: number; discountCents?: number; couponCode?: string | null }
  | { ok: false; status: number; error: string; unconfigured?: boolean; sellerNotified?: boolean };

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
  getDropClaimFn: getDropClaim,
  getDropInfoFn: getDropInfo,
  getCouponForSellerFn: getCouponForSeller,
  reserveCouponUseFn: reserveCouponUse,
  releaseCouponUseFn: releaseCouponUse,
  recordOrderAttributionFn: recordOrderAttribution,
  isRegisteredSellerFn: isRegisteredSeller,
  notifySellerOfInterestFn: notifySellerOfInterest,
};

/** Pure: the amount a checkout charges — winning bid for an auction, price × quantity for fixed. Null for a priceless (Best Offer) fixed listing: there is no amount to charge until the seller sets a price. */
export function checkoutAmountCents(listing: PublicListing): number | null {
  if (listing.listingType === "auction") return listing.currentBidCents ?? 0;
  if (listing.priceCents === null) return null;
  return listing.priceCents * listing.quantity;
}

/** The Checkout line-item description, shared by the single and multi paths so the two can never drift. */
function checkoutLineDescription(listing: PublicListing, testMode: boolean): string {
  const soldBy = `sold by ${listing.sellerName} on Charsi${testMode ? " (test mode)" : ""}`;
  if (listing.productType === "card") {
    return `${listing.kind === "graded" ? `${listing.company} ${listing.grade}` : (listing.wear ?? "Raw")} · ${soldBy}`;
  }
  return `${fulfillmentForProductType(listing.productType).buyerLine} · ${soldBy}`;
}

/**
 * Cart checkout (Dec 25): several fixed-price listings from ONE
 * seller in a single Checkout Session — one destination, one 2% fee
 * on the session total, N orders sharing the session id. The single
 * path below is untouched; this branch returns before it.
 *
 * Money movement is unchanged: the same destination charge, the
 * same application fee, the same webhook flip — the funds hold is
 * still NOT enforced in code (destination charges pay the seller
 * immediately), and a true hold is a separate design tied to the
 * pending chargeback/dispute design.
 */
async function createMultiCheckoutSession(
  input: CheckoutInput,
  listingIds: string[],
  testMode: boolean,
  deps: Required<CheckoutDeps>,
): Promise<CheckoutResult> {
  // Drops and coupons check out one listing at a time.
  if (input.dropClaimId) return { ok: false, status: 400, error: "Drop claims check out one listing at a time." };
  if (input.couponCode) return { ok: false, status: 400, error: "Coupons apply to one listing at a time — check out a single listing to use one." };
  // Load and validate every listing first: nothing is reserved until
  // all of them are known good, so a bad line never locks the good ones.
  const listings: PublicListing[] = [];
  for (const id of listingIds) {
    const listing = await deps.getListingFn(id);
    if (!listing) return { ok: false, status: 404, error: "No listing like that." };
    listings.push(listing);
  }
  // One session supports ONE destination: a single seller, or 400.
  const sellerIds = [...new Set(listings.map((listing) => listing.sellerId))];
  if (sellerIds.length > 1) return { ok: false, status: 400, error: "Those listings have different sellers — check out one seller at a time." };
  const sellerId = listings[0].sellerId;
  const items: { listing: PublicListing; amountCents: number; fee: { feeCents: number; sellerReceivesCents: number } }[] = [];
  for (const listing of listings) {
    if (listing.sellerId === input.buyerId) return { ok: false, status: 400, error: "That’s your own listing." };
    if (listing.listingType === "auction") return { ok: false, status: 400, error: "Auctions check out one at a time — pay for the winning bid from the listing." };
    const priceCents = listing.priceCents;
    if (priceCents === null) return { ok: false, status: 409, error: "This listing has no price yet — make an offer and ask the seller instead." };
    const dropError = dropCheckoutWithoutClaimError(await deps.getDropInfoFn(listing.id));
    if (dropError) return { ok: false, status: 409, error: dropError };
    if (listing.status !== "active" && listing.status !== "reserved") {
      return { ok: false, status: 409, error: "That listing isn’t for sale right now." };
    }
    const amountCents = priceCents * listing.quantity;
    items.push({ listing, amountCents, fee: deps.computeFeeFn({ finalCents: amountCents, buyerId: input.buyerId, sellerId }) });
  }
  // The seller must be payable (soft gate): without a ready Connect
  // account there is nowhere for the destination charge to go.
  let connect = await deps.getConnectAccountFn(sellerId);
  if (!connect || connect.onboardingStatus !== "ready") {
    connect = await deps.refreshConnectAccountFn(sellerId);
  }
  if (!connect || connect.onboardingStatus !== "ready") {
    return { ok: false, status: 409, error: "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon." };
  }
  // One 2% fee on the SESSION total (fees.ts — never recomputed
  // here); each order still records its own 2% of its own amount, so
  // the per-order rows add up to within a cent of the session fee.
  const amountCents = items.reduce((sum, entry) => sum + entry.amountCents, 0);
  const fee = deps.computeFeeFn({ finalCents: amountCents, buyerId: input.buyerId, sellerId });
  // Reserve every listing; a failure anywhere releases the ones
  // already held, so a half-reserved cart never strands a listing.
  const reserved: PublicListing[] = [];
  for (const entry of items) {
    if (!(await deps.reserveListingFn(entry.listing.id, input.buyerId))) {
      for (const held of reserved) await deps.releaseReservationFn(held.id, input.buyerId).catch(() => undefined);
      return { ok: false, status: 409, error: "Someone else is paying for one of those listings right now." };
    }
    reserved.push(entry.listing);
  }
  let session: CheckoutSession;
  try {
    const customerId = await deps.getOrCreateStripeCustomerFn(input.buyerId);
    session = await deps.createStripeSessionFn({
      mode: "payment",
      ...(customerId ? { customer: customerId } : {}),
      line_items: items.map((entry) => ({
        price_data: {
          currency: entry.listing.currency.toLowerCase(),
          product_data: {
            name: listingDisplayTitle(entry.listing),
            description: checkoutLineDescription(entry.listing, testMode),
          },
          // One line per listing, quantity 1: the unit amount already
          // covers the listing's copies (price × quantity).
          unit_amount: entry.amountCents,
        },
        quantity: 1,
      })),
      payment_intent_data: {
        application_fee_amount: fee.feeCents,
        transfer_data: { destination: connect.stripeAccountId },
      },
      metadata: {
        listingId: listings[0].id,
        buyerId: input.buyerId,
        sellerId,
        auction: "false",
        feeCents: String(fee.feeCents),
        // The webhook's fallback (order missing) rebuilds one order
        // per listing from this — the per-listing amounts, not the
        // session total, so each order carries its own price + fee.
        cartItems: JSON.stringify(
          items.map((entry) => ({ listingId: entry.listing.id, amountCents: entry.amountCents, feeCents: entry.fee.feeCents, sellerReceivesCents: entry.fee.sellerReceivesCents })),
        ),
      },
      success_url: input.successUrl ?? `${input.origin}/cart?checkout=success`,
      cancel_url: input.cancelUrl ?? `${input.origin}/cart?checkout=cancelled`,
    });
    if (!session.url) throw new Error("Stripe returned a Checkout Session with no URL.");
  } catch (error) {
    for (const held of reserved) await deps.releaseReservationFn(held.id, input.buyerId).catch(() => undefined);
    throw error;
  }
  // N orders sharing the session id — one per listing, each with its
  // own 2% fee (migration 054: the session id is unique per
  // (session, listing), not per session alone). A null anywhere means
  // the orders table isn't there — or 054 isn't applied yet — so the
  // reservations release and the buyer gets the setup error, never a
  // half-created cart.
  const orderIds: string[] = [];
  for (const entry of items) {
    const orderId = await deps.createOrderFn({
      listingId: entry.listing.id,
      buyerId: input.buyerId,
      buyerName: input.buyerName,
      sellerId,
      finalCents: entry.amountCents,
      feeCents: entry.fee.feeCents,
      sellerReceivesCents: entry.fee.sellerReceivesCents,
      stripeCheckoutSessionId: session.id,
      dropClaimId: null,
    });
    if (!orderId) {
      for (const held of reserved) await deps.releaseReservationFn(held.id, input.buyerId).catch(() => undefined);
      return {
        ok: false,
        status: 503,
        error: "Payments aren’t set up yet. Apply db/migrations/009_payments.sql and db/migrations/054_cart_multi_order_sessions.sql in the Neon SQL Editor, then redeploy.",
        unconfigured: true,
      };
    }
    orderIds.push(orderId);
  }
  return { ok: true, url: session.url, orderId: orderIds[0], orderIds, testMode, amountCents };
}

export async function createCheckoutSession(input: CheckoutInput, depsInput: CheckoutDeps = {}): Promise<CheckoutResult> {
  const deps = { ...defaultDeps, ...depsInput };
  if (!input.listingId && !(input.listingIds?.length)) return { ok: false, status: 400, error: "Pick a listing first." };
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
  // Cart checkout (Dec 25): 2+ listings from one seller take the
  // multi branch above; a single id falls through to the path below,
  // exactly as before.
  const listingIds = input.listingIds?.length ? [...new Set(input.listingIds)] : [input.listingId];
  if (listingIds.length > 1) return createMultiCheckoutSession(input, listingIds, testMode, deps);
  const listing = await deps.getListingFn(listingIds[0]);
  if (!listing) return { ok: false, status: 404, error: "No listing like that." };
  if (listing.sellerId === input.buyerId) return { ok: false, status: 400, error: "That’s your own listing." };
  // Slice 17: whether the seller ever signed in decides whether a
  // blocked purchase attempt pings them (the loop) or just fails
  // (the existing message). Null — table missing, lookup failed —
  // reads as "cannot tell", so no DM ever fires on a guess.
  const sellerUnregistered = (await deps.isRegisteredSellerFn(listing.sellerId)) === false;
  // Slice 17: the purchase half of the loop. The DM goes only to
  // this listing's own seller, once per listing per buyer, with a
  // sign-up link landing on the listing. Best-effort — a failed DM
  // never fails the checkout answer.
  const pingPurchaseAttempt = async () => {
    const result = await deps.notifySellerOfInterestFn({
      listingId: listing.id,
      sellerId: listing.sellerId,
      cardLabel: `${listing.card?.name ?? listing.cardId} · ${listing.printLabel}`,
      priceCents: listing.priceCents,
      kind: "purchase",
      refId: `${listing.id}:${input.buyerId}`,
      buyerId: input.buyerId,
      buyerName: input.buyerName ?? "A buyer",
      listingUrl: `${input.origin}/listings/${listing.id}`,
      signupUrl: buildSellerSignupLink(input.origin, pendingTransactionPath(listing.id, { kind: "purchase" })),
    });
    return result.sent;
  };
  // Live drops (slice 13): the claim id, if any. Validation runs
  // inside the amount block below — after the seller-loop block
  // above, so each side keeps its own hunk — and still before any
  // Connect or reservation work below.
  const dropClaimId = typeof input.dropClaimId === "string" ? input.dropClaimId : "";
  const isAuction = listing.listingType === "auction";
  // Priceless (Best Offer) listings cannot check out — there is no
  // amount to charge. The buyer path is an offer, not a purchase.
  // (Auctions never have a null price: price_cents mirrors the
  // starting bid there.) This sits before the drop branch too, since
  // a drop claim is also priced off listing.priceCents.
  if (listing.priceCents === null) {
    return { ok: false, status: 409, error: "This listing has no price yet — make an offer and ask the seller instead." };
  }
  let amountCents: number;
  let dropClaim: DropClaim | null = null;
  let dropSessionExpiresAt: number | null = null;
  if (dropClaimId) {
    const claim = await deps.getDropClaimFn(dropClaimId);
    const dropInfo = await deps.getDropInfoFn(listing.id);
    const checkedDrop = checkDropClaimForCheckout({
      claim,
      listingId: listing.id,
      buyerId: input.buyerId,
      priceCents: listing.priceCents,
      dropInfo,
      listingStatus: listing.status,
    });
    if (!checkedDrop.ok) {
      return { ok: false, status: 409, error: checkedDrop.error };
    }
    dropClaim = checkedDrop.claim;
    amountCents = checkedDrop.amountCents;
    dropSessionExpiresAt = checkedDrop.sessionExpiresAt;
  } else if (isAuction) {
    // Auctions are won by bidding, never bought outright — the only
    // checkout is the winner paying for a reserved auction.
    if (listing.status !== "reserved" || listing.currentBidderId !== input.buyerId || listing.currentBidCents === null) {
      return { ok: false, status: 409, error: "That auction isn’t waiting on your payment." };
    }
    amountCents = listing.currentBidCents;
  } else {
    // A drop listing without a claim id is never bought outright —
    // the normal path would sell every copy at once.
    const dropInfo = await deps.getDropInfoFn(listing.id);
    const dropError = dropCheckoutWithoutClaimError(dropInfo);
    if (dropError) {
      return { ok: false, status: 409, error: dropError };
    }
    if (listing.status !== "active" && listing.status !== "reserved") {
      // Slice 17: a purchase attempt on an unclaimed Discord draft
      // is buyer interest too — the draft stays a draft, no order
      // is created, and the seller gets the DM instead of the buyer
      // getting a dead end.
      if (listing.status === "draft" && isUnclaimedDiscordDraft(listing) && sellerUnregistered) {
        const sellerNotified = await pingPurchaseAttempt();
        return {
          ok: false,
          status: 409,
          error: sellerNotified
            ? "The seller hasn’t joined Charsi yet — we’ve DM’d them on Discord to claim this listing and set up payouts, so check back soon."
            : "That listing isn’t for sale right now.",
          sellerNotified,
        };
      }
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
    // Slice 17: an unregistered seller has no Connect account by
    // definition — the blocked attempt is the loop's trigger, not
    // just a dead end. A registered seller keeps the existing
    // message; no DM, they already have an account page.
    if (sellerUnregistered) {
      const sellerNotified = await pingPurchaseAttempt();
      return {
        ok: false,
        status: 409,
        error: sellerNotified
          ? "The seller hasn’t joined Charsi yet — we’ve DM’d them on Discord to claim this listing and set up payouts, so check back soon."
          : "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon.",
        sellerNotified,
      };
    }
    return { ok: false, status: 409, error: "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon." };
  }
  // Slice 15 — coupons: only the listing seller's coupons, only on
  // fixed-price listings (an auction's amount is the winning bid, not
  // a price a coupon can cut). The use is reserved here, atomically,
  // before the listing is reserved, so a bad coupon never locks the
  // listing — and so the last use cannot be spent twice. The order
  // records the code + discount below; that record is the §25
  // `coupon.used` event's single creation point (see coupons.ts).
  let discountCents = 0;
  let appliedCouponCode: string | null = null;
  let appliedCouponId: string | null = null;
  let couponReserved = false;
  if (input.couponCode) {
    if (isAuction) return { ok: false, status: 400, error: "Coupons apply to fixed-price listings, not auctions." };
    const coupon = await deps.getCouponForSellerFn(listing.sellerId, input.couponCode);
    if (!coupon) return { ok: false, status: 400, error: "That coupon code doesn’t match this seller." };
    const applied = applyCouponToPrice(coupon, amountCents);
    if ("error" in applied) return { ok: false, status: 400, error: applied.error };
    if (!(await deps.reserveCouponUseFn(coupon.id))) return { ok: false, status: 400, error: "That coupon has been used up." };
    couponReserved = true;
    appliedCouponId = coupon.id;
    appliedCouponCode = normalizeCouponCode(coupon.code);
    discountCents = applied.discountCents;
    amountCents = applied.finalCents;
  }
  // Slice 15 (redesigned, spec §16.3): referrals are NOT attributed
  // at checkout — a /r/ link cannot attribute a purchase, so no
  // referrer is read here and none is recorded on the order.
  // Attribution happens at sign-up (users.referred_by, migration
  // 030); the old orders.referrer_id column keeps its history but
  // nothing writes it anymore.
  const fee = deps.computeFeeFn({ finalCents: amountCents, buyerId: input.buyerId, sellerId: listing.sellerId });
  // A drop claim IS the hold — the listing is never reserved for a
  // drop checkout, or one buyer would lock the whole drop for
  // everyone else. Auctions extend their window; fixed listings
  // reserve as before.
  const reserved = dropClaim
    ? true
    : isAuction
      ? await deps.extendAuctionPaymentWindowFn(listing.id, input.buyerId)
      : await deps.reserveListingFn(listing.id, input.buyerId);
  if (!reserved) {
    // Someone else is paying — give the coupon use back too (slice 15).
    if (couponReserved && appliedCouponId) await deps.releaseCouponUseFn(appliedCouponId).catch(() => undefined);
    return { ok: false, status: 409, error: "Someone else is paying for that listing right now." };
  }
  // Slice 14: a non-card listing is named by its title, and the
  // checkout line says plainly how it reaches the buyer — a download
  // or a key is delivered after payment, a service is coordinated,
  // a physical item ships like a card. Cards keep the grade/condition
  // line they already had.
  const name = listingDisplayTitle(listing);
  const description = checkoutLineDescription(listing, testMode);
  let session: CheckoutSession;
  try {
    const customerId = await deps.getOrCreateStripeCustomerFn(input.buyerId);
    session = await deps.createStripeSessionFn({
      mode: "payment",
      ...(customerId ? { customer: customerId } : {}),
      // A drop Checkout Session expires when the claim does, so a
      // payment can never land after the hold lapsed.
      ...(dropSessionExpiresAt !== null ? { expires_at: dropSessionExpiresAt } : {}),
      line_items: [
        {
          price_data: {
            currency: listing.currency.toLowerCase(),
            product_data: {
              name,
              description,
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
      metadata: { listingId: listing.id, buyerId: input.buyerId, sellerId: listing.sellerId, auction: isAuction ? "true" : "false", feeCents: String(fee.feeCents), ...(dropClaim ? { dropClaimId: dropClaim.id } : {}) },
      success_url: input.successUrl ?? `${input.origin}/listings/${listing.id}?checkout=success`,
      cancel_url: input.cancelUrl ?? `${input.origin}/listings/${listing.id}?checkout=cancelled`,
    });
    if (!session.url) throw new Error("Stripe returned a Checkout Session with no URL.");
  } catch (error) {
    // The session didn't start: release the reservation right away
    // instead of leaving the listing locked for an hour. A drop
    // claim is not a reservation — it stays live so the buyer can
    // retry checkout within the hour. And give the coupon use back,
    // since no checkout is in flight (slice 15).
    if (!dropClaim) await deps.releaseReservationFn(listing.id, input.buyerId).catch(() => undefined);
    if (couponReserved && appliedCouponId) await deps.releaseCouponUseFn(appliedCouponId).catch(() => undefined);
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
    dropClaimId: dropClaim?.id ?? null,
  });
  if (!orderId) {
    if (!dropClaim) await deps.releaseReservationFn(listing.id, input.buyerId).catch(() => undefined);
    if (couponReserved && appliedCouponId) await deps.releaseCouponUseFn(appliedCouponId).catch(() => undefined);
    return {
      ok: false,
      status: 503,
      error: "Payments aren’t set up yet. Apply db/migrations/009_payments.sql in the Neon SQL Editor, then redeploy.",
      unconfigured: true,
    };
  }
  // Slice 15: record the coupon on the order (best-effort — a pre-023
  // database answers false and checkout still succeeds).
  await deps.recordOrderAttributionFn(orderId, {
    couponCode: appliedCouponCode ?? undefined,
    discountCents: discountCents > 0 ? discountCents : undefined,
  }).catch(() => undefined);
  return { ok: true, url: session.url, orderId, testMode, amountCents, ...(discountCents > 0 ? { discountCents, couponCode: appliedCouponCode } : {}) };
}
