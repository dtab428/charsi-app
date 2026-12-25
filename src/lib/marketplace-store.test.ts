import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { placeBid } from "./auction-store";
import { dbConfigured } from "./db";
import { cancelListingToDraft, canMoveListingToDraft, createListing, getSampleListingIds, withoutSampleListings } from "./marketplace-store";

// Cancel-to-draft tests (Dec 25, 2026 — Dan): cancel never deletes, it
// parks the listing in drafts. The pure gate runs always; the live
// transition tests skip cleanly without DATABASE_URL — never require a
// live DB to pass the suite (same rule as the other store suites).
const HAS_DB = dbConfigured();

function listingInput(overrides: Record<string, unknown> = {}) {
  return {
    sellerId: "seller-1",
    sellerName: "Seller",
    sellerAvatar: null,
    cardId: "fossil-4",
    printSlug: "1st-edition-holo",
    kind: "raw" as const,
    company: null,
    grade: null,
    wear: "near-mint",
    quantity: 1,
    priceCents: 5000,
    notes: "",
    photos: ["https://public.blob.vercel-storage.com/listings/a.jpg"],
    certNumber: null,
    ...overrides,
  };
}

describe("withoutSampleListings", () => {
  it("drops only the flagged ids", () => {
    const listings = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.deepEqual(withoutSampleListings(listings, new Set(["b"])), [{ id: "a" }, { id: "c" }]);
  });

  it("returns the same list when nothing is flagged", () => {
    const listings = [{ id: "a" }];
    assert.equal(withoutSampleListings(listings, new Set()), listings);
  });
});

describe("getSampleListingIds", () => {
  it("returns an empty set when the database is not set up", async () => {
    assert.deepEqual(await getSampleListingIds(["some-id"]), new Set());
  });
});

describe("canMoveListingToDraft — the cancel transition table", () => {
  it("an active fixed listing can cancel to draft", () => {
    assert.equal(canMoveListingToDraft("active", "fixed", false), true);
  });

  it("a reserved fixed listing can cancel to draft", () => {
    assert.equal(canMoveListingToDraft("reserved", "fixed", false), true);
  });

  it("an active auction with no bids can cancel to draft", () => {
    assert.equal(canMoveListingToDraft("active", "auction", false), true);
  });

  it("an active auction with bids cannot cancel — bids are binding", () => {
    assert.equal(canMoveListingToDraft("active", "auction", true), false);
  });

  it("a reserved auction cannot cancel at all — only sold or ended", () => {
    assert.equal(canMoveListingToDraft("reserved", "auction", false), false);
  });

  it("sold, cancelled, ended, and draft listings never change", () => {
    for (const status of ["sold", "cancelled", "ended", "draft"] as const) {
      assert.equal(canMoveListingToDraft(status, "fixed", false), false, status);
    }
  });
});

test("cancelListingToDraft moves an active listing to draft", { skip: !HAS_DB }, async () => {
  const listing = await createListing(listingInput());
  const result = await cancelListingToDraft(listing.id, "seller-1");
  assert.ok(result, "the cancel lands");
  assert.equal(result.listing.status, "draft");
  assert.deepEqual(result.voidedOffers, []);
  // A second cancel finds no live listing to move.
  assert.equal(await cancelListingToDraft(listing.id, "seller-1"), null);
});

test("cancelListingToDraft refuses another seller's listing", { skip: !HAS_DB }, async () => {
  const listing = await createListing(listingInput());
  assert.equal(await cancelListingToDraft(listing.id, "seller-2"), null);
});

test("cancelListingToDraft refuses an auction with bids", { skip: !HAS_DB }, async () => {
  const listing = await createListing(listingInput({ listingType: "auction", durationDays: 7, startingBidCents: 5000 }));
  const bid = await placeBid(listing.id, { id: "bidder-1", name: "Bidder" }, 5000);
  assert.equal(bid.ok, true, "the bid lands first");
  assert.equal(await cancelListingToDraft(listing.id, "seller-1"), null);
});
