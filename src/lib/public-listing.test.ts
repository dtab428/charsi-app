import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listingDisplayTitle, publicListingSummary } from "./public-listing";
import type { PublicListing } from "./marketplace";

// Slice 16: the public listing summary — what the embed and the
// public API may show. Nothing private may leak through it.
function makeListing(overrides: Partial<PublicListing> & { title?: string | null } = {}): PublicListing & { title?: string | null } {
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
    quantity: 1,
    priceCents: 34700,
    currency: "USD",
    notes: "",
    status: "active",
    listingType: "fixed",
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    currentBidderName: null,
    photos: ["https://example.com/photo.jpg"],
    certNumber: null,
    source: "charsi",
    originRef: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    card: { id: "card-1", name: "Karen's Umbreon", set: "VS", number: "091", image: null } as unknown as PublicListing["card"],
    printLabel: "VS #091",
    catalogImage: "",
    lotItems: null,
    ...overrides,
  };
}

describe("listingDisplayTitle", () => {
  it("uses card name + print for card listings", () => {
    assert.equal(listingDisplayTitle(makeListing()), "Karen's Umbreon — VS #091");
  });

  it("prefers the listing's own title when it has one (non-card products)", () => {
    assert.equal(listingDisplayTitle(makeListing({ title: "Sealed booster box" })), "Sealed booster box");
  });
});

describe("publicListingSummary", () => {
  it("keeps the public fields and the buy URL", () => {
    const summary = publicListingSummary(makeListing());
    assert.equal(summary.id, "listing-1");
    assert.equal(summary.title, "Karen's Umbreon — VS #091");
    assert.equal(summary.priceCents, 34700);
    assert.equal(summary.currency, "USD");
    assert.equal(summary.status, "active");
    assert.equal(summary.sellerName, "Dan");
    assert.equal(summary.buyUrl, "/listings/listing-1");
  });

  it("carries the status through, so the embed can render Sold honestly", () => {
    assert.equal(publicListingSummary(makeListing({ status: "sold" })).status, "sold");
  });

  it("exposes no payout, email, or Connect data", () => {
    const summary = publicListingSummary(makeListing());
    const keys = Object.keys(summary);
    assert.deepEqual(
      keys.sort(),
      ["buyUrl", "cardName", "company", "currency", "grade", "id", "kind", "listingType", "priceCents", "printLabel", "quantity", "sellerName", "status", "title", "wear"].sort(),
    );
  });
});
