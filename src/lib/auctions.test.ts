import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUCTION_DURATIONS,
  DEFAULT_AUCTION_DURATION_DAYS,
  asAuctionDurationDays,
  auctionEndsAt,
  bidIncrementCents,
  canBid,
  canCancelAuction,
  canConvertToAuction,
  formatTimeLeft,
  isAuctionEnded,
  maskBidderName,
  nextMinimumBid,
  timeLeftMs,
} from "./auctions";
import type { ListingRow } from "./marketplace";

type AuctionShape = Pick<ListingRow, "listingType" | "status" | "sellerId" | "endsAt" | "currentBidCents">;

function auction(overrides: Partial<AuctionShape> = {}): AuctionShape {
  return {
    listingType: "auction",
    status: "active",
    sellerId: "seller-1",
    endsAt: "2026-12-10T12:00:00.000Z",
    currentBidCents: null,
    ...overrides,
  };
}

const NOW = new Date("2026-12-03T12:00:00.000Z");

describe("bidIncrementCents — every band edge", () => {
  it("uses the $0.50 floor band under $1", () => {
    assert.equal(bidIncrementCents(50), 5);
    assert.equal(bidIncrementCents(99), 5);
  });

  it("steps through every band boundary", () => {
    assert.equal(bidIncrementCents(100), 25);
    assert.equal(bidIncrementCents(499), 25);
    assert.equal(bidIncrementCents(500), 50);
    assert.equal(bidIncrementCents(2499), 50);
    assert.equal(bidIncrementCents(2500), 100);
    assert.equal(bidIncrementCents(9999), 100);
    assert.equal(bidIncrementCents(10000), 250);
    assert.equal(bidIncrementCents(24999), 250);
    assert.equal(bidIncrementCents(25000), 500);
    assert.equal(bidIncrementCents(49999), 500);
    assert.equal(bidIncrementCents(50000), 1000);
    assert.equal(bidIncrementCents(99999), 1000);
    assert.equal(bidIncrementCents(100000), 2500);
    assert.equal(bidIncrementCents(249999), 2500);
    assert.equal(bidIncrementCents(250000), 5000);
    assert.equal(bidIncrementCents(499999), 5000);
  });

  it("caps at the $5,000+ band", () => {
    assert.equal(bidIncrementCents(500000), 10000);
    assert.equal(bidIncrementCents(1000000), 10000);
    assert.equal(bidIncrementCents(10000000), 10000);
  });
});

describe("nextMinimumBid", () => {
  it("first bid minimum is the starting bid itself, no increment added", () => {
    assert.equal(nextMinimumBid(null, 50), 50);
    assert.equal(nextMinimumBid(null, 10000), 10000);
  });

  it("a raise is the current bid plus the band increment", () => {
    assert.equal(nextMinimumBid(50, 50), 55);
    assert.equal(nextMinimumBid(100, 50), 125);
    assert.equal(nextMinimumBid(500, 50), 550);
    assert.equal(nextMinimumBid(2500, 50), 2600);
    assert.equal(nextMinimumBid(500000, 50), 510000);
  });
});

describe("durations", () => {
  it("offers 1/3/5/7 days with 7 as the default", () => {
    assert.deepEqual([...AUCTION_DURATIONS], [1, 3, 5, 7]);
    assert.equal(DEFAULT_AUCTION_DURATION_DAYS, 7);
  });

  it("asAuctionDurationDays passes the fixed set through and rejects the rest", () => {
    assert.equal(asAuctionDurationDays(1), 1);
    assert.equal(asAuctionDurationDays(3), 3);
    assert.equal(asAuctionDurationDays(5), 5);
    assert.equal(asAuctionDurationDays(7), 7);
    assert.equal(asAuctionDurationDays(0), null);
    assert.equal(asAuctionDurationDays(2), null);
    assert.equal(asAuctionDurationDays(4), null);
    assert.equal(asAuctionDurationDays(6), null);
    assert.equal(asAuctionDurationDays(10), null);
    assert.equal(asAuctionDurationDays("7"), null);
    assert.equal(asAuctionDurationDays(7.5), null);
    assert.equal(asAuctionDurationDays(null), null);
    assert.equal(asAuctionDurationDays(undefined), null);
  });

  it("auctionEndsAt adds whole days to now", () => {
    assert.equal(auctionEndsAt(7, NOW).toISOString(), "2026-12-10T12:00:00.000Z");
    assert.equal(auctionEndsAt(1, NOW).toISOString(), "2026-12-04T12:00:00.000Z");
    assert.equal(auctionEndsAt(3, NOW).toISOString(), "2026-12-06T12:00:00.000Z");
    assert.equal(auctionEndsAt(5, NOW).toISOString(), "2026-12-08T12:00:00.000Z");
  });
});

describe("isAuctionEnded", () => {
  it("is true once the end time has passed while still active", () => {
    assert.equal(isAuctionEnded(auction({ endsAt: "2026-12-03T12:00:00.000Z" }), NOW), true);
    assert.equal(isAuctionEnded(auction({ endsAt: "2026-12-03T11:59:59.000Z" }), NOW), true);
  });

  it("is false before the end time", () => {
    assert.equal(isAuctionEnded(auction({ endsAt: "2026-12-03T12:00:01.000Z" }), NOW), false);
  });

  it("is true for already-closed auctions and false for fixed listings", () => {
    assert.equal(isAuctionEnded(auction({ status: "ended", endsAt: null }), NOW), true);
    assert.equal(isAuctionEnded(auction({ status: "reserved" }), NOW), true);
    assert.equal(isAuctionEnded(auction({ status: "sold" }), NOW), true);
    assert.equal(isAuctionEnded(auction({ listingType: "fixed", endsAt: "2026-12-01T00:00:00.000Z" }), NOW), false);
  });

  it("is false for a draft auction with no end time, and for a cancelled one", () => {
    assert.equal(isAuctionEnded(auction({ status: "draft", endsAt: null }), NOW), false);
    assert.equal(isAuctionEnded(auction({ status: "cancelled" }), NOW), false);
  });
});

describe("canBid matrix", () => {
  it("allows another signed-in user on a live auction", () => {
    assert.deepEqual(canBid(auction(), "buyer-1", NOW), { ok: true });
  });

  it("rejects the seller bidding on their own auction", () => {
    assert.deepEqual(canBid(auction(), "seller-1", NOW), { ok: false, reason: "own-listing" });
  });

  it("rejects an anonymous bidder", () => {
    assert.deepEqual(canBid(auction(), null, NOW), { ok: false, reason: "signed-out" });
  });

  it("rejects a fixed-price listing", () => {
    assert.deepEqual(canBid(auction({ listingType: "fixed" }), "buyer-1", NOW), { ok: false, reason: "not-auction" });
  });

  it("rejects a non-active auction", () => {
    assert.deepEqual(canBid(auction({ status: "cancelled" }), "buyer-1", NOW), { ok: false, reason: "not-active" });
    assert.deepEqual(canBid(auction({ status: "reserved" }), "buyer-1", NOW), { ok: false, reason: "not-active" });
    assert.deepEqual(canBid(auction({ status: "draft" }), "buyer-1", NOW), { ok: false, reason: "not-active" });
  });

  it("rejects an auction whose end time has passed", () => {
    assert.deepEqual(canBid(auction({ endsAt: "2026-12-03T12:00:00.000Z" }), "buyer-1", NOW), { ok: false, reason: "ended" });
  });

  it("the below-minimum rule lives in nextMinimumBid, which placeBid enforces", () => {
    // A $55 bid on a $50 current bid clears the $5 increment; $54 does not.
    const minimum = nextMinimumBid(50, 50);
    assert.equal(minimum, 55);
    assert.ok(55 >= minimum);
    assert.ok(54 < minimum);
  });
});

describe("canCancelAuction matrix", () => {
  it("allows the seller to cancel before the first bid", () => {
    assert.equal(canCancelAuction(auction(), "seller-1"), true);
  });

  it("blocks cancel once a bid has landed", () => {
    assert.equal(canCancelAuction(auction({ currentBidCents: 5000 }), "seller-1"), false);
  });

  it("blocks non-sellers, fixed listings, and non-active auctions", () => {
    assert.equal(canCancelAuction(auction(), "buyer-1"), false);
    assert.equal(canCancelAuction(auction(), null), false);
    assert.equal(canCancelAuction(auction({ listingType: "fixed" }), "seller-1"), false);
    assert.equal(canCancelAuction(auction({ status: "reserved", currentBidCents: 5000 }), "seller-1"), false);
    assert.equal(canCancelAuction(auction({ status: "cancelled" }), "seller-1"), false);
  });
});

describe("canConvertToAuction matrix", () => {
  type ConvertShape = Pick<ListingRow, "listingType" | "status" | "sellerId" | "productType">;

  function fixed(overrides: Partial<ConvertShape> = {}): ConvertShape {
    return { listingType: "fixed", status: "active", sellerId: "seller-1", productType: "card", ...overrides };
  }

  it("allows the owner to convert a fixed active card listing", () => {
    assert.equal(canConvertToAuction(fixed(), "seller-1"), true);
  });

  it("blocks non-owners and signed-out viewers", () => {
    assert.equal(canConvertToAuction(fixed(), "buyer-1"), false);
    assert.equal(canConvertToAuction(fixed(), null), false);
  });

  it("blocks auctions, drafts, and terminal listings", () => {
    assert.equal(canConvertToAuction(fixed({ listingType: "auction" }), "seller-1"), false);
    for (const status of ["draft", "reserved", "sold", "cancelled", "ended"] as const) {
      assert.equal(canConvertToAuction(fixed({ status }), "seller-1"), false, status);
    }
  });

  it("blocks non-card products", () => {
    assert.equal(canConvertToAuction(fixed({ productType: "digital_download" }), "seller-1"), false);
    assert.equal(canConvertToAuction(fixed({ productType: "physical_item" }), "seller-1"), false);
  });
});

describe("timeLeftMs", () => {
  it("returns the remaining milliseconds and clamps at zero", () => {
    assert.equal(timeLeftMs("2026-12-03T12:00:10.000Z", NOW), 10000);
    assert.equal(timeLeftMs("2026-12-03T12:00:00.000Z", NOW), 0);
    assert.equal(timeLeftMs("2026-12-03T11:00:00.000Z", NOW), 0);
    assert.equal(timeLeftMs(null, NOW), 0);
    assert.equal(timeLeftMs("not-a-date", NOW), 0);
  });
});

describe("formatTimeLeft", () => {
  it("shows days and hours, then hours and minutes, then minutes, then seconds", () => {
    assert.equal(formatTimeLeft(2 * 86400000 + 4 * 3600000 + 30 * 60000), "2d 4h");
    assert.equal(formatTimeLeft(3 * 3600000 + 12 * 60000), "3h 12m");
    assert.equal(formatTimeLeft(45 * 60000), "45m");
    assert.equal(formatTimeLeft(12000), "12s");
  });

  it("says Ended at zero, below zero, and for non-finite input", () => {
    assert.equal(formatTimeLeft(0), "Ended");
    assert.equal(formatTimeLeft(-5000), "Ended");
    assert.equal(formatTimeLeft(Number.NaN), "Ended");
  });
});

describe("maskBidderName", () => {
  it("keeps the first and last character with *** between", () => {
    assert.equal(maskBidderName("DragoniteFan"), "D***n");
    assert.equal(maskBidderName("Al"), "A***l");
  });

  it("leaves a one-character name alone", () => {
    assert.equal(maskBidderName("X"), "X");
    assert.equal(maskBidderName(""), "");
  });
});
