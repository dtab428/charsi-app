import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wishlistMatchesForDrafts, type DraftedPostListing, type WishlistUser } from "./discord-wishlist";
import type { Favorite } from "./favorites-store";

// Wishlist-match notifications (slice 8): a scraped post matching
// another user's wishlist earns them one DM for the pull run —
// grade-scoped when the favorite is, never twice, never the author.

const NOW = new Date("2026-12-22T12:00:00.000Z");
const SINCE = new Date(NOW.getTime() - 25 * 60 * 60 * 1000);

function draft(overrides: Partial<DraftedPostListing> = {}): DraftedPostListing {
  return {
    id: "listing-1",
    cardId: "karens-umbreon",
    printSlug: "holo",
    priceCents: 200_000,
    sellerName: "Dan",
    sellerId: "111111111111111111",
    createdAt: NOW.toISOString(),
    company: "PSA",
    grade: "8",
    authorId: "111111111111111111",
    ...overrides,
  };
}

function user(userId: string, favorites: Favorite[]): WishlistUser {
  return { userId, favorites };
}

const psa8: Favorite = { cardId: "karens-umbreon", printSlug: "holo", grade: { company: "PSA", grade: "8" }, maxPriceCents: null, notifyNew: true, notifySold: true };
const bare: Favorite = { cardId: "karens-umbreon", printSlug: "", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true };

describe("wishlistMatchesForDrafts", () => {
  it("a grade-scoped match fires", () => {
    const matches = wishlistMatchesForDrafts([draft()], [user("222222222222222222", [psa8])], new Map(), SINCE);
    assert.equal(matches.get("222222222222222222")?.length, 1);
  });

  it("a wrong grade does not fire", () => {
    const psa9: Favorite = { cardId: "karens-umbreon", printSlug: "holo", grade: { company: "PSA", grade: "9" }, maxPriceCents: null, notifyNew: true, notifySold: true };
    const matches = wishlistMatchesForDrafts([draft()], [user("222222222222222222", [psa9])], new Map(), SINCE);
    assert.equal(matches.size, 0);
  });

  it("a bare favorite matches any grade", () => {
    const matches = wishlistMatchesForDrafts([draft()], [user("222222222222222222", [bare])], new Map(), SINCE);
    assert.equal(matches.get("222222222222222222")?.length, 1);
  });

  it("dedupe prevents a second DM for the same listing", () => {
    const sent = new Map([["222222222222222222", new Set(["listing-1"])]]);
    const matches = wishlistMatchesForDrafts([draft()], [user("222222222222222222", [psa8])], sent, SINCE);
    assert.equal(matches.size, 0);
  });

  it("one DM per run per user: two matching drafts group into one entry", () => {
    const matches = wishlistMatchesForDrafts(
      [draft(), draft({ id: "listing-2", priceCents: 210_000 })],
      [user("222222222222222222", [psa8])],
      new Map(),
      SINCE,
    );
    assert.equal(matches.size, 1);
    assert.equal(matches.get("222222222222222222")?.length, 2);
  });

  it("the post's own author is never DM'd about their own post", () => {
    const matches = wishlistMatchesForDrafts([draft()], [user("111111111111111111", [psa8])], new Map(), SINCE);
    assert.equal(matches.size, 0);
  });

  it("a max-price favorite only fires at or under its cap", () => {
    const capped: Favorite = { ...psa8, maxPriceCents: 150_000 };
    const matches = wishlistMatchesForDrafts([draft()], [user("222222222222222222", [capped])], new Map(), SINCE);
    assert.equal(matches.size, 0);
    const cheap = wishlistMatchesForDrafts([draft({ priceCents: 150_000 })], [user("222222222222222222", [capped])], new Map(), SINCE);
    assert.equal(cheap.get("222222222222222222")?.length, 1);
  });

  it("returns nothing with no drafts or no wishers", () => {
    assert.equal(wishlistMatchesForDrafts([], [user("222222222222222222", [psa8])], new Map(), SINCE).size, 0);
    assert.equal(wishlistMatchesForDrafts([draft()], [], new Map(), SINCE).size, 0);
  });
});
