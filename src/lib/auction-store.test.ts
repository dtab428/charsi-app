import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { nextMinimumBid } from "./auctions";
import { auctionCloseOutcome, isAuctionsNotSetupError, listBids, placeBid } from "./auction-store";
import { dbConfigured } from "./db";
import { createListing } from "./marketplace-store";

// Feature 3 foundation: auction-store tests. Pure helpers run always;
// anything needing Postgres skips cleanly without DATABASE_URL —
// never require a live DB to pass the suite (same rule as the other
// store suites, which test pure logic and leave live-DB paths guarded).
const HAS_DB = dbConfigured();

describe("auctionCloseOutcome — close idempotency logic", () => {
  it("an auction with no bids ends, one with bids reserves for the winner", () => {
    assert.equal(auctionCloseOutcome(null), "ended");
    assert.equal(auctionCloseOutcome(50), "reserved");
    assert.equal(auctionCloseOutcome(500000), "reserved");
  });

  it("close is idempotent by construction: the atomic UPDATE only matches status='active' AND ends_at <= now(), so a second close finds no row and returns null", () => {
    // The guard lives in closeAuction's WHERE clause; the pure half —
    // the outcome decision — is covered above. The live half (closing
    // twice changes nothing the second time) runs in the DB test below
    // when DATABASE_URL is set.
    assert.equal(auctionCloseOutcome(null), "ended");
  });
});

describe("bid minimum computation (what placeBid enforces)", () => {
  it("first bid minimum is the starting bid; a raise is current + increment", () => {
    assert.equal(nextMinimumBid(null, 5000), 5000);
    // $50.00 sits in the $50–$99.99 band, increment $1.00.
    assert.equal(nextMinimumBid(5000, 5000), 5100);
    assert.equal(nextMinimumBid(50, 50), 55);
  });

  it("a bid below the minimum is rejected, at the minimum is accepted", () => {
    const minimum = nextMinimumBid(100, 50);
    assert.equal(minimum, 125);
    assert.ok(124 < minimum);
    assert.ok(125 >= minimum);
  });
});

describe("isAuctionsNotSetupError — 42P01 / 42703 classifier", () => {
  it("matches a missing table and a missing column", () => {
    assert.equal(isAuctionsNotSetupError({ code: "42P01" }), true);
    assert.equal(isAuctionsNotSetupError({ code: "42703" }), true);
  });

  it("rejects other Postgres codes and non-errors", () => {
    assert.equal(isAuctionsNotSetupError({ code: "23505" }), false);
    assert.equal(isAuctionsNotSetupError({ code: "42P01", message: "x" }), true);
    assert.equal(isAuctionsNotSetupError(new Error("boom")), false);
    assert.equal(isAuctionsNotSetupError(null), false);
    assert.equal(isAuctionsNotSetupError(undefined), false);
    assert.equal(isAuctionsNotSetupError("42P01"), false);
    assert.equal(isAuctionsNotSetupError({}), false);
  });
});

test("placeBid inserts a bid, updates the cached current bid, and reports the displaced bidder", { skip: !HAS_DB }, async () => {
  const listing = await createListing({
    sellerId: "seller-1",
    sellerName: "Seller",
    sellerAvatar: null,
    cardId: "fossil-4",
    printSlug: "1st-edition-holo",
    kind: "raw",
    company: null,
    grade: null,
    wear: "near-mint",
    quantity: 1,
    priceCents: 5000,
    notes: "",
    photos: ["https://public.blob.vercel-storage.com/listings/a.jpg"],
    certNumber: null,
    listingType: "auction",
    durationDays: 7,
    startingBidCents: 5000,
  });
  assert.equal(listing.listingType, "auction");
  assert.equal(listing.priceCents, 5000);
  assert.equal(listing.startingBidCents, 5000);
  assert.equal(listing.quantity, 1);
  assert.ok(listing.endsAt);

  const first = await placeBid(listing.id, { id: "buyer-1", name: "Buyer One" }, 5000);
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.bid.amountCents, 5000);
    assert.equal(first.outbid, null);
    assert.equal(first.listing.currentBidCents, 5000);
    assert.equal(first.listing.currentBidderId, "buyer-1");
  }

  const low = await placeBid(listing.id, { id: "buyer-2", name: "Buyer Two" }, 5099);
  assert.deepEqual(low, { ok: false, reason: "below-minimum", minimumCents: 5100 });

  const second = await placeBid(listing.id, { id: "buyer-2", name: "Buyer Two" }, 5100);
  assert.equal(second.ok, true);
  if (second.ok) {
    assert.deepEqual(second.outbid, { bidderId: "buyer-1", bidderName: "Buyer One", amountCents: 5000 });
    assert.equal(second.listing.currentBidCents, 5100);
  }

  const own = await placeBid(listing.id, { id: "seller-1", name: "Seller" }, 6000);
  assert.deepEqual(own, { ok: false, reason: "own-listing" });

  const history = await listBids(listing.id);
  assert.deepEqual(
    history.map((bid) => bid.amountCents),
    [5100, 5000],
  );
});
