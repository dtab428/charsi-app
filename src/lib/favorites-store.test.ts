import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asFavoritePrintSlug,
  channelSendsDiscord,
  channelSendsEmail,
  favoritesFromEntries,
  matchNewListings,
  parseAlertChannel,
  validateAlertEmail,
  type Favorite,
  type RecentListing,
} from "./favorites-store";
import type { CollectionEntry } from "./collection-store";

function entry(overrides: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    id: "entry-1",
    cardId: "fossil-4",
    kind: "raw",
    company: null,
    grade: null,
    printing: "1st-edition-holo",
    wear: null,
    quantity: 1,
    addedAt: 0,
    ...overrides,
  };
}

function recent(overrides: Partial<RecentListing> = {}): RecentListing {
  return {
    id: "listing-1",
    cardId: "fossil-4",
    printSlug: "1st-edition-holo",
    priceCents: 30000,
    sellerName: "Seller",
    sellerId: "seller-1",
    createdAt: "2026-12-02T18:00:00.000Z",
    company: null,
    grade: null,
    ...overrides,
  };
}

function favorite(overrides: Partial<Favorite> = {}): Favorite {
  return { cardId: "fossil-4", printSlug: "", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true, ...overrides };
}

const SINCE = new Date("2026-12-02T00:00:00.000Z");

test("favoritesFromEntries dedupes and uses '' for a favorite with no printing", () => {
  const favorites = favoritesFromEntries([
    entry({ id: "a" }),
    entry({ id: "b" }),
    entry({ id: "c", printing: null }),
    entry({ id: "d", cardId: "base1-4", printing: "holofoil" }),
  ]);
  assert.deepEqual(favorites, [
    { cardId: "fossil-4", printSlug: "1st-edition-holo", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true },
    { cardId: "fossil-4", printSlug: "", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true },
    { cardId: "base1-4", printSlug: "holofoil", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true },
  ]);
});

test("validateAlertEmail trims, lowercases, and rejects bad values", () => {
  assert.equal(validateAlertEmail("  Dan@Example.com "), "dan@example.com");
  assert.equal(validateAlertEmail("dan@example.com"), "dan@example.com");
  assert.equal(validateAlertEmail("not-an-email"), null);
  assert.equal(validateAlertEmail("dan@"), null);
  assert.equal(validateAlertEmail("dan@example"), null);
  assert.equal(validateAlertEmail("dan..x@example.com"), null);
  assert.equal(validateAlertEmail("dan @example.com"), null);
  assert.equal(validateAlertEmail(""), null);
  assert.equal(validateAlertEmail(null), null);
  assert.equal(validateAlertEmail(42), null);
  assert.equal(validateAlertEmail(`a@${"b".repeat(250)}.com`), null);
});

test("asFavoritePrintSlug passes a valid slug through and blanks the rest", () => {
  assert.equal(asFavoritePrintSlug("1st-edition-holo"), "1st-edition-holo");
  assert.equal(asFavoritePrintSlug(null), "");
  assert.equal(asFavoritePrintSlug("BAD SLUG"), "");
});

test("matchNewListings matches a print-specific favorite only to that print", () => {
  const favorites: Favorite[] = [favorite({ printSlug: "1st-edition-holo" })];
  const matched = matchNewListings(
    favorites,
    [recent(), recent({ id: "listing-2", printSlug: "unlimited" }), recent({ id: "listing-3", cardId: "base1-4", printSlug: "1st-edition-holo" })],
    new Set(),
    SINCE,
  );
  assert.deepEqual(
    matched.map((favorite) => favorite.listings.map((listing) => listing.id)),
    [["listing-1"]],
  );
});

test("a favorite with no printing matches every print of its card", () => {
  const favorites: Favorite[] = [favorite()];
  const matched = matchNewListings(favorites, [recent(), recent({ id: "listing-2", printSlug: "unlimited" })], new Set(), SINCE);
  assert.deepEqual(
    matched.map((favorite) => favorite.listings.map((listing) => listing.id)),
    [["listing-1", "listing-2"]],
  );
});

test("matchNewListings skips already-sent listings and ones older than the window", () => {
  const favorites: Favorite[] = [favorite()];
  const matched = matchNewListings(
    favorites,
    [
      recent(),
      recent({ id: "listing-2", printSlug: "unlimited" }),
      recent({ id: "listing-3", printSlug: "unlimited", createdAt: "2026-12-01T00:00:00.000Z" }),
    ],
    new Set(["listing-2"]),
    SINCE,
  );
  assert.deepEqual(
    matched.map((favorite) => favorite.listings.map((listing) => listing.id)),
    [["listing-1"]],
  );
});

test("matchNewListings leaves out favorites with no fresh listings", () => {
  const favorites: Favorite[] = [favorite(), favorite({ cardId: "base1-4", printSlug: "holofoil" })];
  const matched = matchNewListings(favorites, [recent()], new Set(), SINCE);
  assert.deepEqual(
    matched.map((favorite) => favorite.cardId),
    ["fossil-4"],
  );
});

test("parseAlertChannel accepts the three channels and nothing else", () => {
  assert.equal(parseAlertChannel("email"), "email");
  assert.equal(parseAlertChannel("discord"), "discord");
  assert.equal(parseAlertChannel("both"), "both");
  assert.equal(parseAlertChannel("sms"), null);
  assert.equal(parseAlertChannel(undefined), null);
  assert.equal(parseAlertChannel(null), null);
});

test("channelSendsEmail/Discord split the three channels", () => {
  assert.equal(channelSendsEmail("email"), true);
  assert.equal(channelSendsEmail("discord"), false);
  assert.equal(channelSendsEmail("both"), true);
  assert.equal(channelSendsDiscord("email"), false);
  assert.equal(channelSendsDiscord("discord"), true);
  assert.equal(channelSendsDiscord("both"), true);
});

test("favoritesFromEntries carries a graded entry's grade and a watch's max price", () => {
  const favorites = favoritesFromEntries([
    entry({ id: "a", kind: "graded", company: "PSA", grade: "8", printing: null, maxPriceCents: 120000 }),
    entry({ id: "b", kind: "raw", company: null, grade: null, printing: null }),
  ]);
  assert.deepEqual(favorites, [
    { cardId: "fossil-4", printSlug: "", grade: { company: "PSA", grade: "8" }, maxPriceCents: 120000, notifyNew: true, notifySold: true },
    { cardId: "fossil-4", printSlug: "", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true },
  ]);
});

test("favoritesFromEntries carries a wishlist entry's alert toggles, defaulting to on", () => {
  const favorites = favoritesFromEntries([
    entry({ id: "a", notifyNew: false }),
    entry({ id: "b", cardId: "base1-4", notifySold: false }),
    entry({ id: "c", cardId: "base1-5", notifyNew: true, notifySold: true }),
  ]);
  assert.deepEqual(
    favorites.map((favorite) => [favorite.notifyNew, favorite.notifySold]),
    [
      [false, true],
      [true, false],
      [true, true],
    ],
  );
});

test("matchNewListings never alerts for a favorite with new-listing alerts off", () => {
  const matched = matchNewListings([favorite({ notifyNew: false })], [recent()], new Set(), SINCE);
  assert.deepEqual(matched, []);
});

test("matchNewListings only fires a grade-scoped favorite for listings at that grade", () => {
  const favorites: Favorite[] = [favorite({ grade: { company: "PSA", grade: "8" } })];
  const matched = matchNewListings(
    favorites,
    [
      recent({ id: "psa-8", company: "PSA", grade: "8" }),
      recent({ id: "psa-9", company: "PSA", grade: "9" }),
      recent({ id: "bgs-8", company: "BGS", grade: "8" }),
      recent({ id: "raw", company: null, grade: null }),
    ],
    new Set(),
    SINCE,
  );
  assert.deepEqual(
    matched.map((favorite) => favorite.listings.map((listing) => listing.id)),
    [["psa-8"]],
  );
});

test("matchNewListings fires a bare favorite for every grade but honors its max price", () => {
  const favorites: Favorite[] = [favorite({ maxPriceCents: 25000 })];
  const matched = matchNewListings(
    favorites,
    [
      recent({ id: "under", priceCents: 25000, company: "PSA", grade: "8" }),
      recent({ id: "over", priceCents: 25001, company: "PSA", grade: "8" }),
    ],
    new Set(),
    SINCE,
  );
  assert.deepEqual(
    matched.map((favorite) => favorite.listings.map((listing) => listing.id)),
    [["under"]],
  );
});
