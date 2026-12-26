import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dbConfigured } from "./db";
import { convertListingToAuction, createListing, createOffer, getSampleListingIds, listOfferEvents, listOffers, withoutSampleListings } from "./marketplace-store";

// Convert to auction (Dec 25, 2026 — Dan): the pure gate lives in
// auctions.test.ts; anything needing Postgres skips cleanly without
// DATABASE_URL — never require a live DB to pass the suite (same rule
// as the auction-store suite).
const HAS_DB = dbConfigured();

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

async function fixedCard(overrides: { quantity?: number; priceCents?: number; status?: "active" | "draft" } = {}) {
  return createListing({
    sellerId: "seller-1",
    sellerName: "Seller",
    sellerAvatar: null,
    cardId: "fossil-4",
    printSlug: "1st-edition-holo",
    kind: "raw",
    company: null,
    grade: null,
    wear: "near-mint",
    quantity: overrides.quantity ?? 1,
    priceCents: overrides.priceCents ?? 5500,
    notes: "",
    photos: ["https://public.blob.vercel-storage.com/listings/a.jpg"],
    certNumber: null,
    status: overrides.status ?? "active",
  });
}

describe("convertListingToAuction", () => {
  it("converts a fixed active card listing: type flips, price mirrors the starting bid, quantity drops to 1", { skip: !HAS_DB }, async () => {
    const listing = await fixedCard({ quantity: 3, priceCents: 5500 });
    const result = await convertListingToAuction(listing.id, "seller-1", 2500, 7);
    assert.ok(result);
    assert.equal(result.listing.listingType, "auction");
    assert.equal(result.listing.status, "active");
    assert.equal(result.listing.startingBidCents, 2500);
    assert.equal(result.listing.priceCents, 2500);
    assert.equal(result.listing.quantity, 1);
    assert.equal(result.listing.currentBidCents, null);
    assert.equal(result.listing.currentBidderId, null);
    assert.ok(result.listing.endsAt);
    const ends = Date.parse(result.listing.endsAt as string);
    assert.ok(ends > Date.now() + 6 * 86400_000, "ends ~7 days out");
    assert.ok(ends < Date.now() + 8 * 86400_000, "ends ~7 days out");
    assert.deepEqual(result.voidedOffers, []);
  });

  it("voids open offers with a history step each, and reports them", { skip: !HAS_DB }, async () => {
    const listing = await fixedCard();
    const first = await createOffer({ listingId: listing.id, buyerId: "buyer-1", buyerName: "Buyer One", amountCents: 4000, message: "" });
    const second = await createOffer({ listingId: listing.id, buyerId: "buyer-2", buyerName: "Buyer Two", amountCents: 4500, message: "" });
    const result = await convertListingToAuction(listing.id, "seller-1", 2500, 3);
    assert.ok(result);
    assert.deepEqual(
      result.voidedOffers.map((offer) => offer.id).sort(),
      [first.id, second.id].sort(),
    );
    assert.deepEqual(
      result.voidedOffers.map((offer) => offer.amountCents).sort(),
      [4000, 4500],
    );
    const offers = await listOffers(listing.id);
    assert.ok(offers.every((offer) => offer.status === "declined"));
    for (const offer of [first, second]) {
      const events = await listOfferEvents(offer.id);
      assert.ok(events.some((event) => event.kind === "declined" && event.actorRole === "seller"));
    }
  });

  it("a second convert is a no-op null, never a double flip", { skip: !HAS_DB }, async () => {
    const listing = await fixedCard();
    const first = await convertListingToAuction(listing.id, "seller-1", 2500, 7);
    assert.ok(first);
    assert.equal(await convertListingToAuction(listing.id, "seller-1", 3000, 7), null);
  });

  it("returns null for a non-owner and for a draft", { skip: !HAS_DB }, async () => {
    const listing = await fixedCard();
    assert.equal(await convertListingToAuction(listing.id, "buyer-1", 2500, 7), null);
    const draft = await fixedCard({ status: "draft" });
    assert.equal(await convertListingToAuction(draft.id, "seller-1", 2500, 7), null);
  });

  it("returns null for a non-card product", { skip: !HAS_DB }, async () => {
    const download = await createListing({
      sellerId: "seller-1",
      sellerName: "Seller",
      sellerAvatar: null,
      cardId: "",
      printSlug: "",
      kind: "other",
      company: null,
      grade: null,
      wear: null,
      quantity: 1,
      priceCents: 500,
      notes: "",
      photos: [],
      certNumber: null,
      productType: "digital_download",
      title: "A price guide PDF",
      productDetails: { downloadUrl: "https://example.com/guide.pdf", fileName: "guide.pdf" },
    });
    assert.equal(await convertListingToAuction(download.id, "seller-1", 250, 7), null);
  });
});
