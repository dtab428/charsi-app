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
    createdAt: "2026-12-02T18:00:00.000Z",
    ...overrides,
  };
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
    { cardId: "fossil-4", printSlug: "1st-edition-holo" },
    { cardId: "fossil-4", printSlug: "" },
    { cardId: "base1-4", printSlug: "holofoil" },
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
  const favorites: Favorite[] = [{ cardId: "fossil-4", printSlug: "1st-edition-holo" }];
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
  const favorites: Favorite[] = [{ cardId: "fossil-4", printSlug: "" }];
  const matched = matchNewListings(favorites, [recent(), recent({ id: "listing-2", printSlug: "unlimited" })], new Set(), SINCE);
  assert.deepEqual(
    matched.map((favorite) => favorite.listings.map((listing) => listing.id)),
    [["listing-1", "listing-2"]],
  );
});

test("matchNewListings skips already-sent listings and ones older than the window", () => {
  const favorites: Favorite[] = [{ cardId: "fossil-4", printSlug: "" }];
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
  const favorites: Favorite[] = [
    { cardId: "fossil-4", printSlug: "" },
    { cardId: "base1-4", printSlug: "holofoil" },
  ];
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
