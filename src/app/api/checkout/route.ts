import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { appOrigin } from "@/lib/session";
import { getStripe, stripeStatus } from "@/lib/stripe";
import { getConnectAccount, getOrCreateStripeCustomer, refreshConnectAccount } from "@/lib/connect";
import { applyCouponToPrice, getCouponForSeller, normalizeCouponCode, releaseCouponUse, reserveCouponUse } from "@/lib/coupons";
import { computeFee } from "@/lib/fees";
import { displayTitleForListing, fulfillmentForProductType } from "@/lib/product-types";
import { createOrder, extendAuctionPaymentWindow, recordOrderAttribution, releaseReservation, reserveListing } from "@/lib/order-store";
import { dropCheckoutWithoutClaimError, checkDropClaimForCheckout, getDropClaim, getDropInfo, type DropClaim } from "@/lib/drops";
import {
  buildSellerSignupLink,
  isRegisteredSeller,
  isUnclaimedDiscordDraft,
  notifySellerOfInterest,
  pendingTransactionPath,
} from "@/lib/seller-loop";
import { normalizeReferrerId, referrerFromCookieHeader } from "@/lib/referrals";

/**
 * Real checkout for one listing (design Q1/Q3/Q5). Creates a Stripe
 * Checkout Session on the seller's Connect account (destination charge,
 * fee as application_fee_amount — 1% per sale, decided Dec 22, spec
 * §17.3), soft-reserves the listing for one hour, and records the order
 * as unpaid. The webhook flips the order to paid and the listing to
 * sold when the payment completes.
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
  // Slice 15: an optional coupon code (the seller's own coupon) and an
  // optional referral code (whoever shared the link that brought the
  // buyer — /r/<sellerId> remembers it in a cookie, a listing link can
  // carry it as ?ref=). Neither is required; both are validated below.
  const couponCode = typeof input?.couponCode === "string" ? input.couponCode : null;
  const referralCode = typeof input?.referralCode === "string" ? input.referralCode : null;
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
    // Slice 17: whether the seller ever signed in decides whether a
    // blocked purchase attempt pings them (the loop) or just fails
    // (the existing message). Null — table missing, lookup failed —
    // reads as "cannot tell", so no DM ever fires on a guess.
    const sellerUnregistered = (await isRegisteredSeller(listing.sellerId)) === false;
    const origin = appOrigin(request);
    // Slice 17: the purchase half of the loop. The DM goes only to
    // this listing's own seller, once per listing per buyer, with a
    // sign-up link landing on the listing. Best-effort — a failed DM
    // never fails the checkout answer.
    const pingPurchaseAttempt = async () => {
      const result = await notifySellerOfInterest({
        listingId: listing.id,
        sellerId: listing.sellerId,
        cardLabel: `${listing.card?.name ?? listing.cardId} · ${listing.printLabel}`,
        priceCents: listing.priceCents,
        kind: "purchase",
        refId: `${listing.id}:${checked.user.id}`,
        buyerId: checked.user.id,
        buyerName: checked.user.name,
        listingUrl: `${origin}/listings/${listing.id}`,
        signupUrl: buildSellerSignupLink(origin, pendingTransactionPath(listing.id, { kind: "purchase" })),
      });
      return result.sent;
    };
    // Live drops (slice 13): the claim id, if any. Validation runs
    // inside the amount block below — after the seller-loop block
    // above, so each side keeps its own hunk — and still before any
    // Connect or reservation work below.
    const dropClaimId = typeof input?.dropClaimId === "string" ? input.dropClaimId : "";
    const isAuction = listing.listingType === "auction";
    let amountCents: number;
    let dropClaim: DropClaim | null = null;
    let dropSessionExpiresAt: number | null = null;
    if (dropClaimId) {
      // A drop claim is exactly one unit at the listing price, and
      // the session expires when the claim does (checkDropClaimForCheckout,
      // drops.ts — the tested money path).
      const claim = await getDropClaim(dropClaimId);
      const dropInfo = await getDropInfo(listing.id);
      const checkedDrop = checkDropClaimForCheckout({
        claim,
        listingId: listing.id,
        buyerId: checked.user.id,
        priceCents: listing.priceCents,
        dropInfo,
        listingStatus: listing.status,
      });
      if (!checkedDrop.ok) {
        return Response.json({ error: checkedDrop.error }, { status: 409 });
      }
      dropClaim = checkedDrop.claim;
      amountCents = checkedDrop.amountCents;
      dropSessionExpiresAt = checkedDrop.sessionExpiresAt;
    } else if (isAuction) {
      // Auctions are won by bidding, never bought outright — the only
      // checkout is the winner paying for a reserved auction.
      if (listing.status !== "reserved" || listing.currentBidderId !== checked.user.id || listing.currentBidCents === null) {
        return Response.json({ error: "That auction isn’t waiting on your payment." }, { status: 409 });
      }
      amountCents = listing.currentBidCents;
    } else {
      // A drop listing without a claim id is never bought outright —
      // the normal path would sell every copy at once.
      const dropInfo = await getDropInfo(listingId);
      const dropError = dropCheckoutWithoutClaimError(dropInfo);
      if (dropError) {
        return Response.json({ error: dropError }, { status: 409 });
      }
      if (listing.status !== "active" && listing.status !== "reserved") {
        // Slice 17: a purchase attempt on an unclaimed Discord draft
        // is buyer interest too — the draft stays a draft, no order
        // is created, and the seller gets the DM instead of the buyer
        // getting a dead end.
        if (listing.status === "draft" && isUnclaimedDiscordDraft(listing) && sellerUnregistered) {
          const sellerNotified = await pingPurchaseAttempt();
          return Response.json(
            {
              error: sellerNotified
                ? "The seller hasn’t joined Charsi yet — we’ve DM’d them on Discord to claim this listing and set up payouts, so check back soon."
                : "That listing isn’t for sale right now.",
              sellerNotified,
            },
            { status: 409 },
          );
        }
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
      // Slice 17: an unregistered seller has no Connect account by
      // definition — the blocked attempt is the loop's trigger, not
      // just a dead end. A registered seller keeps the existing
      // message; no DM, they already have an account page.
      if (sellerUnregistered) {
        const sellerNotified = await pingPurchaseAttempt();
        return Response.json(
          {
            error: sellerNotified
              ? "The seller hasn’t joined Charsi yet — we’ve DM’d them on Discord to claim this listing and set up payouts, so check back soon."
              : "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon.",
            sellerNotified,
          },
          { status: 409 },
        );
      }
      return Response.json({ error: "The seller hasn’t finished payout setup yet, so this card can’t be paid for right now. Check back soon." }, { status: 409 });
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
    if (couponCode) {
      if (isAuction) return Response.json({ error: "Coupons apply to fixed-price listings, not auctions." }, { status: 400 });
      const coupon = await getCouponForSeller(listing.sellerId, couponCode);
      if (!coupon) return Response.json({ error: "That coupon code doesn’t match this seller." }, { status: 400 });
      const applied = applyCouponToPrice(coupon, amountCents);
      if ("error" in applied) return Response.json({ error: applied.error }, { status: 400 });
      if (!(await reserveCouponUse(coupon.id))) return Response.json({ error: "That coupon has been used up." }, { status: 400 });
      couponReserved = true;
      appliedCouponId = coupon.id;
      appliedCouponCode = normalizeCouponCode(coupon.code);
      discountCents = applied.discountCents;
      amountCents = applied.finalCents;
    }
    // Slice 15 — referrals: the referrer is whoever shared the link
    // (usually the seller themself). A buyer referring themself is not
    // attribution. Recorded on the order below, shown on the dashboard.
    const referrerId = normalizeReferrerId(referralCode ?? referrerFromCookieHeader(request.headers.get("cookie")), checked.user.id);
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
    if (!reserved) {
      // Someone else is paying — give the coupon use back too (slice 15).
      if (couponReserved && appliedCouponId) await releaseCouponUse(appliedCouponId).catch(() => undefined);
      return Response.json({ error: "Someone else is paying for that listing right now." }, { status: 409 });
    }
    // Slice 14: a non-card listing is named by its title, and the
    // checkout line says plainly how it reaches the buyer — a download
    // or a key is delivered after payment, a service is coordinated,
    // a physical item ships like a card. Cards keep the grade/condition
    // line they already had. (origin is defined once above.)
    const name =
      listing.productType === "card"
        ? `${listing.card?.name ?? listing.cardId} — ${listing.printLabel}`
        : (listing.title ?? "Item");
    const description =
      listing.productType === "card"
        ? `${listing.kind === "graded" ? `${listing.company} ${listing.grade}` : (listing.wear ?? "Raw")} · sold by ${listing.sellerName} on Charsi${testMode ? " (test mode)" : ""}`
        : `${fulfillmentForProductType(listing.productType).buyerLine} · sold by ${listing.sellerName} on Charsi${testMode ? " (test mode)" : ""}`;
    let session;
    try {
      const customerId = await getOrCreateStripeCustomer(checked.user.id);
      session = await getStripe().checkout.sessions.create({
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
        metadata: { listingId: listing.id, buyerId: checked.user.id, sellerId: listing.sellerId, auction: isAuction ? "true" : "false", feeCents: String(fee.feeCents), ...(dropClaim ? { dropClaimId: dropClaim.id } : {}) },
        success_url: `${origin}/listings/${listing.id}?checkout=success`,
        cancel_url: `${origin}/listings/${listing.id}?checkout=cancelled`,
      });
    } catch (error) {
      // The session didn't start: release the reservation right away
      // instead of leaving the listing locked for an hour. A drop
      // claim is not a reservation — it stays live so the buyer can
      // retry checkout within the hour. And give the coupon use back,
      // since no checkout is in flight (slice 15).
      if (!dropClaim) await releaseReservation(listing.id, checked.user.id).catch(() => undefined);
      if (couponReserved && appliedCouponId) await releaseCouponUse(appliedCouponId).catch(() => undefined);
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
      if (couponReserved && appliedCouponId) await releaseCouponUse(appliedCouponId).catch(() => undefined);
      return Response.json(
        { error: "Payments aren’t set up yet. Apply db/migrations/009_payments.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
        { status: 503 },
      );
    }
    // Slice 15: record the coupon + referral on the order (best-effort
    // — a pre-023 database answers false and checkout still succeeds).
    await recordOrderAttribution(orderId, {
      couponCode: appliedCouponCode ?? undefined,
      discountCents: discountCents > 0 ? discountCents : undefined,
      referrerId: referrerId ?? undefined,
    }).catch(() => undefined);
    return Response.json(
      {
        url: session.url,
        orderId,
        testMode,
        ...(discountCents > 0 ? { discountCents, couponCode: appliedCouponCode } : {}),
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
