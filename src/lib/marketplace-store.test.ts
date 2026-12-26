import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { dbConfigured, dbQuery } from "./db";
import { createListing, findExistingSellerListing, getDiscordProvenance, getSampleListingIds, withoutSampleListings } from "./marketplace-store";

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

// Live-DB regression test for the Discord pull's "could not determine
// data type of parameter $19" failure (Dec 25, 2026): createListing's
// INSERT computed ends_at as
//   CASE WHEN $19 IS NULL THEN NULL ELSE now() + ($19 || ' days')::interval END
// and a bare `$19 IS NULL` in the CASE condition leaves Postgres unable
// to infer the parameter's type (42P08) — so EVERY listing creation
// failed: fixed or auction, draft or live, Discord pull or the manual
// web flow. The pull surfaced it (32 failed per run, 0 drafts) only
// because it was the first path to create a listing since the auction
// columns landed (Dec 3). The fix drops the CASE: NULL arithmetic
// already yields NULL, and `$19::int` gives the parser an explicit
// type — `now() + ($19::int * interval '1 day')`.
//
// Skips cleanly without DATABASE_URL, like the other store suites —
// never require a live DB to pass the suite.
const HAS_DB = dbConfigured();

async function cleanupListing(id: string): Promise<void> {
  await dbQuery("DELETE FROM listings WHERE id = $1", [id]).catch(() => undefined);
}

describe("createListing — ends_at computation (Discord pull $19 regression)", () => {
  test("a fixed-price Discord draft lands with no end date", { skip: !HAS_DB }, async () => {
    const listing = await createListing({
      sellerId: "987654321098765432",
      sellerName: "Seller",
      sellerAvatar: null,
      cardId: "pop5-16",
      printSlug: "normal",
      kind: "graded",
      company: "PSA",
      grade: "8",
      wear: null,
      quantity: 1,
      priceCents: 5000,
      notes: "Draft imported from Discord — review before publishing. https://discord.com/channels/1169678288780804176/1584680973507891260/130000000000000001",
      photos: [],
      certNumber: null,
      status: "draft",
      source: "discord",
      originRef: "https://discord.com/channels/1169678288780804176/1584680973507891260/130000000000000001",
      sourceGuildId: "1169678288780804176",
      sourceMessageId: "130000000000000001",
      origin: "auto",
      compsSnapshot: null,
    });
    try {
      assert.equal(listing.status, "draft");
      assert.equal(listing.endsAt, null);
    } finally {
      await cleanupListing(listing.id);
    }
  });

  test("an auction lands ending durationDays from now", { skip: !HAS_DB }, async () => {
    const before = Date.now();
    const listing = await createListing({
      sellerId: "seller-1",
      sellerName: "Seller",
      sellerAvatar: null,
      cardId: "pop5-16",
      printSlug: "normal",
      kind: "graded",
      company: "PSA",
      grade: "8",
      wear: null,
      quantity: 1,
      priceCents: 5000,
      notes: "",
      photos: [],
      certNumber: null,
      listingType: "auction",
      durationDays: 7,
      startingBidCents: 5000,
    });
    try {
      assert.equal(listing.listingType, "auction");
      assert.equal(listing.priceCents, 5000);
      assert.ok(listing.endsAt !== null);
      const ends = Date.parse(listing.endsAt as string);
      const sevenDays = 7 * 24 * 60 * 60 * 1000;
      assert.ok(ends >= before + sevenDays - 60_000, `ends_at ${listing.endsAt} is more than a minute early`);
      assert.ok(ends <= Date.now() + sevenDays + 60_000, `ends_at ${listing.endsAt} is more than a minute late`);
    } finally {
      await cleanupListing(listing.id);
    }
  });
});

describe("findExistingSellerListing — repost rule identity (Dec 22: one listing per seller per card)", () => {
  async function makeDraft(input: { sellerId: string; grade: string; printSlug?: string; sourceMessageId: string }) {
    return createListing({
      sellerId: input.sellerId,
      sellerName: "Seller",
      sellerAvatar: null,
      cardId: "pop5-16",
      printSlug: input.printSlug ?? "normal",
      kind: "graded",
      company: "PSA",
      grade: input.grade,
      wear: null,
      quantity: 1,
      priceCents: 5000,
      notes: "Draft imported from Discord — review before publishing.",
      photos: [],
      certNumber: null,
      status: "draft",
      source: "discord",
      originRef: `https://discord.com/channels/1169678288780804176/1584680973507891260/${input.sourceMessageId}`,
      sourceGuildId: "1169678288780804176",
      sourceMessageId: input.sourceMessageId,
      origin: "auto",
      compsSnapshot: null,
    });
  }

  test("returns the seller's open listing for the exact card identity, and null otherwise", { skip: !HAS_DB }, async () => {
    const psa8 = await makeDraft({ sellerId: "seller-1", grade: "8", sourceMessageId: "130000000000000101" });
    const psa9 = await makeDraft({ sellerId: "seller-1", grade: "9", sourceMessageId: "130000000000000102" });
    const otherSeller = await makeDraft({ sellerId: "seller-2", grade: "8", sourceMessageId: "130000000000000103" });
    try {
      const found8 = await findExistingSellerListing({ sellerId: "seller-1", cardId: "pop5-16", printSlug: "normal", kind: "graded", company: "PSA", grade: "8" });
      assert.equal(found8?.id, psa8.id);
      assert.equal(found8?.status, "draft");
      // A different grade is a different listing.
      const found9 = await findExistingSellerListing({ sellerId: "seller-1", cardId: "pop5-16", printSlug: "normal", kind: "graded", company: "PSA", grade: "9" });
      assert.equal(found9?.id, psa9.id);
      // Another seller's copy is not this seller's listing.
      const foundOther = await findExistingSellerListing({ sellerId: "seller-2", cardId: "pop5-16", printSlug: "normal", kind: "graded", company: "PSA", grade: "8" });
      assert.equal(foundOther?.id, otherSeller.id);
      // A different print is a different listing.
      assert.equal(
        await findExistingSellerListing({ sellerId: "seller-1", cardId: "pop5-16", printSlug: "holo", kind: "graded", company: "PSA", grade: "8" }),
        null,
      );
      // A sold listing is gone — a repost after it ends starts fresh.
      await dbQuery("UPDATE listings SET status = 'sold' WHERE id = $1", [psa8.id]);
      assert.equal(
        await findExistingSellerListing({ sellerId: "seller-1", cardId: "pop5-16", printSlug: "normal", kind: "graded", company: "PSA", grade: "8" }),
        null,
      );
    } finally {
      await cleanupListing(psa8.id);
      await cleanupListing(psa9.id);
      await cleanupListing(otherSeller.id);
    }
  });
});

describe("getDiscordProvenance", () => {
  it("returns null when the database is not set up", async () => {
    assert.equal(await getDiscordProvenance("some-id"), null);
  });
});
