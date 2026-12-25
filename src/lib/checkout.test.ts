import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkoutAmountCents, createCheckoutSession, type CheckoutDeps } from "./checkout";
import { listingDisplayTitle } from "./public-listing";
import type { ConnectAccountRow } from "./connect";
import type { PublicListing } from "./marketplace";

// Slice 16: the single checkout funnel, run against fakes — no test
// ever hits Stripe, Discord, or the database live.
function makeListing(overrides: Partial<PublicListing> = {}): PublicListing {
  return {
    id: "listing-1",
    sellerId: "seller-1",
    sellerName: "Dan",
    sellerAvatar: null,
    cardId: "card-1",
    printSlug: "print-1",
    // Merge note (slice 16 onto main): ListingRow gained these required
    // fields in slice 14 (migration 022); the funnel's test listings
    // are cards.
    productType: "card",
    title: null,
    kind: "graded",
    company: "PSA",
    grade: "8",
    wear: null,
    quantity: 2,
    priceCents: 1000,
    currency: "USD",
    notes: "",
    status: "active",
    listingType: "fixed",
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    currentBidderName: null,
    photos: [],
    certNumber: null,
    source: "charsi",
    originRef: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    card: { id: "card-1", name: "Karen's Umbreon" } as unknown as PublicListing["card"],
    printLabel: "VS #091",
    catalogImage: "",
    lotItems: null,
    ...overrides,
  };
}

function readyConnect(): ConnectAccountRow {
  return {
    userId: "seller-1",
    stripeAccountId: "acct_test_seller",
    onboardingStatus: "ready",
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
}

function fakeDeps(overrides: CheckoutDeps = {}): { deps: CheckoutDeps; released: { listingId: string; buyerId?: string }[] } {
  const released: { listingId: string; buyerId?: string }[] = [];
  const deps: CheckoutDeps = {
    stripeStatusFn: () => "test",
    getListingFn: async () => makeListing(),
    getConnectAccountFn: async () => readyConnect(),
    refreshConnectAccountFn: async () => readyConnect(),
    getOrCreateStripeCustomerFn: async () => "cus_test_buyer",
    createStripeSessionFn: async () => {
      return { id: "cs_test_1", url: "https://checkout.stripe.test/pay/cs_test_1" };
    },
    reserveListingFn: async () => true,
    extendAuctionPaymentWindowFn: async () => true,
    releaseReservationFn: async (listingId, buyerId) => {
      released.push({ listingId, buyerId });
      return true;
    },
    createOrderFn: async () => "order-uuid-1",
    ...overrides,
  };
  return { deps, released };
}

describe("checkoutAmountCents", () => {
  it("charges price × quantity for fixed listings, the winning bid for auctions", () => {
    assert.equal(checkoutAmountCents(makeListing()), 2000);
    assert.equal(checkoutAmountCents(makeListing({ listingType: "auction", currentBidCents: 5000 })), 5000);
  });

  it("is null for a priceless (Best Offer) fixed listing — there is no amount to charge", () => {
    assert.equal(checkoutAmountCents(makeListing({ priceCents: null })), null);
  });
});

describe("listingDisplayTitle (checkout line item)", () => {
  it("uses card name + print, or the listing title for non-card products", () => {
    assert.equal(listingDisplayTitle(makeListing()), "Karen's Umbreon — VS #091");
    assert.equal(listingDisplayTitle({ ...makeListing(), title: "Sealed box" }), "Sealed box");
  });
});

describe("createCheckoutSession", () => {
  it("happy path: reserves, creates a Stripe session and an unpaid order", async () => {
    const { deps } = fakeDeps();
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: "Buyer", origin: "https://charsi-app.vercel.app" }, deps);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.url, "https://checkout.stripe.test/pay/cs_test_1");
    assert.equal(result.orderId, "order-uuid-1");
    assert.equal(result.testMode, true);
    assert.equal(result.amountCents, 2000);
  });

  it("refuses the seller buying their own listing", async () => {
    const { deps } = fakeDeps();
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "seller-1", buyerName: null, origin: "https://example.com" }, deps);
    assert.deepEqual(result, { ok: false, status: 400, error: "That’s your own listing." });
  });

  it("404s a missing listing and 409s one that isn’t for sale", async () => {
    const missing = fakeDeps({ getListingFn: async () => null });
    assert.deepEqual(
      await createCheckoutSession({ listingId: "nope", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, missing.deps),
      { ok: false, status: 404, error: "No listing like that." },
    );
    const sold = fakeDeps({ getListingFn: async () => makeListing({ status: "sold" }) });
    assert.deepEqual(
      await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, sold.deps),
      { ok: false, status: 409, error: "That listing isn’t for sale right now." },
    );
  });

  it("409s a priceless (Best Offer) listing — there is no amount to charge, the buyer path is an offer", async () => {
    const priceless = fakeDeps({ getListingFn: async () => makeListing({ priceCents: null }) });
    assert.deepEqual(
      await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, priceless.deps),
      { ok: false, status: 409, error: "This listing has no price yet — make an offer and ask the seller instead." },
    );
  });

  it("auctions: only the reserved winner may pay, for the winning bid", async () => {
    const reserved = fakeDeps({
      getListingFn: async () => makeListing({ listingType: "auction", status: "reserved", currentBidCents: 5000, currentBidderId: "buyer-1" }),
    });
    const ok = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, reserved.deps);
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.amountCents, 5000);
    const notWinner = fakeDeps({
      getListingFn: async () => makeListing({ listingType: "auction", status: "active", currentBidCents: 5000, currentBidderId: "other" }),
    });
    assert.deepEqual(
      await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, notWinner.deps),
      { ok: false, status: 409, error: "That auction isn’t waiting on your payment." },
    );
  });

  it("409s when the seller has no ready Connect account", async () => {
    const { deps } = fakeDeps({ getConnectAccountFn: async () => null, refreshConnectAccountFn: async () => null });
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, deps);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 409);
  });

  it("409s when someone else holds the reservation", async () => {
    const { deps } = fakeDeps({ reserveListingFn: async () => false });
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, deps);
    assert.deepEqual(result, { ok: false, status: 409, error: "Someone else is paying for that listing right now." });
  });

  it("releases the reservation when Stripe session creation fails", async () => {
    const { deps, released } = fakeDeps({
      createStripeSessionFn: async () => {
        throw new Error("stripe down");
      },
    });
    await assert.rejects(
      () => createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, deps),
      /stripe down/,
    );
    assert.deepEqual(released, [{ listingId: "listing-1", buyerId: "buyer-1" }]);
  });

  it("503s and releases when the order cannot be recorded (payments not set up)", async () => {
    const { deps, released } = fakeDeps({ createOrderFn: async () => null });
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, deps);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 503);
      assert.equal(result.unconfigured, true);
    }
    assert.deepEqual(released, [{ listingId: "listing-1", buyerId: "buyer-1" }]);
  });

  it("503s when Stripe is unconfigured, before touching the listing", async () => {
    const { deps } = fakeDeps({ stripeStatusFn: () => "unconfigured" });
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, deps);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 503);
      assert.equal(result.unconfigured, true);
    }
  });

  // Merge verification (slice 16 onto main): the drop-claim path
  // (slice 13) lives inside this funnel, not the route — a drop
  // checkout pays ONE unit at the listing price, never reserves the
  // listing, and carries the claim id on the session metadata and
  // the order. A drop listing without a claim is rejected outright.
  it("drop checkout: one unit per claim, no reservation, claim id carried", async () => {
    let sessionParams: unknown = null;
    let createdOrder: unknown = null;
    const { deps } = fakeDeps({
      getListingFn: async () => makeListing({ quantity: 3, priceCents: 5000 }),
      getDropClaimFn: async () => ({
        id: "claim-1",
        listingId: "listing-1",
        buyerId: "buyer-1",
        status: "claimed",
        createdAt: "2026-12-22T19:00:00.000Z",
        expiresAt: "2030-01-01T20:00:00.000Z",
        paidAt: null,
      }),
      getDropInfoFn: async () => ({
        listingId: "listing-1",
        startsAt: "2026-12-22T19:00:00.000Z",
        channelId: null,
        liveAt: "2026-12-22T19:00:00.000Z",
        announcedAt: null,
        soldOutAt: null,
        soldOutAnnouncedAt: null,
        stock: 3,
        activeClaims: 0,
        unitsLeft: 3,
        myClaim: null,
      }),
      reserveListingFn: async () => {
        throw new Error("a drop checkout must never reserve the listing");
      },
      createStripeSessionFn: async (params) => {
        sessionParams = params;
        return { id: "cs_test_drop", url: "https://checkout.stripe.test/pay/cs_test_drop" };
      },
      createOrderFn: async (input) => {
        createdOrder = input;
        return "order-drop-1";
      },
    });
    const result = await createCheckoutSession(
      { listingId: "listing-1", buyerId: "buyer-1", buyerName: "Buyer", origin: "https://example.com", dropClaimId: "claim-1" },
      deps,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.amountCents, 5000);
    assert.equal(result.orderId, "order-drop-1");
    const params = sessionParams as { metadata: Record<string, string>; line_items: { quantity: number }[]; expires_at: number };
    assert.equal(params.metadata.dropClaimId, "claim-1");
    assert.equal(params.line_items[0].quantity, 1);
    assert.equal(typeof params.expires_at, "number");
    assert.equal((createdOrder as { dropClaimId: string | null }).dropClaimId, "claim-1");
  });

  it("drop listing without a claim id is rejected, never sold outright", async () => {
    const { deps } = fakeDeps({
      getListingFn: async () => makeListing({ quantity: 3, priceCents: 5000 }),
      getDropInfoFn: async () => ({
        listingId: "listing-1",
        startsAt: "2026-12-22T19:00:00.000Z",
        channelId: null,
        liveAt: "2026-12-22T19:00:00.000Z",
        announcedAt: null,
        soldOutAt: null,
        soldOutAnnouncedAt: null,
        stock: 3,
        activeClaims: 0,
        unitsLeft: 3,
        myClaim: null,
      }),
    });
    const result = await createCheckoutSession({ listingId: "listing-1", buyerId: "buyer-1", buyerName: null, origin: "https://example.com" }, deps);
    assert.deepEqual(result, { ok: false, status: 409, error: "That's a live drop — claim one unit first, then pay for your claim." });
  });
});
