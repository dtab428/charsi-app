import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asListingFavoriteId,
  buildListingFavoriteAlert,
  recentListingFromPublic,
  type ListingFavoriteEvent,
} from "./listing-favorites-store";
import type { RecentListing } from "./favorites-store";
import type { PublicListing } from "./marketplace";

function listing(overrides: Partial<RecentListing> & { cardName?: string } = {}): RecentListing & { cardName: string } {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    cardId: "pop5-16",
    cardName: "Espeon Gold Star",
    printSlug: "holo",
    priceCents: 1650000,
    sellerName: "Seller",
    sellerId: "seller-1",
    createdAt: "2026-12-26T00:00:00.000Z",
    company: "PSA",
    grade: "9",
    ...overrides,
  };
}

const TITLE = "Espeon Gold Star — POP Series 5 #16 · Holo · PSA 9";

function alertFor(
  event: ListingFavoriteEvent,
  overrides: { listing?: Partial<RecentListing> & { cardName?: string }; oldPriceCents?: number | null } = {},
) {
  return buildListingFavoriteAlert({
    listing: listing(overrides.listing ?? {}),
    event,
    title: TITLE,
    thumbnailUrl: "https://example.com/thumb.jpg",
    ...(overrides.oldPriceCents !== undefined ? { oldPriceCents: overrides.oldPriceCents } : {}),
  });
}

test("asListingFavoriteId accepts a UUID and rejects anything else", () => {
  assert.equal(asListingFavoriteId("11111111-1111-1111-1111-111111111111"), "11111111-1111-1111-1111-111111111111");
  assert.equal(asListingFavoriteId("not-a-uuid"), "");
  assert.equal(asListingFavoriteId(""), "");
  assert.equal(asListingFavoriteId(null), "");
  assert.equal(asListingFavoriteId(42), "");
});

test("price change alert shows now and was, and dedupes per new price", () => {
  const alert = alertFor("price_changed", { oldPriceCents: 1800000 });
  assert.equal(alert.type, "listing_price_changed");
  assert.equal(alert.title, `Price changed on a listing you favorited: ${TITLE}`);
  assert.equal(alert.body, `${TITLE} — now $16500.00 (was $18000.00).`);
  assert.equal(alert.link, "/listings/11111111-1111-1111-1111-111111111111");
  assert.equal(alert.refType, "listing_favorite");
  assert.equal(alert.refId, "11111111-1111-1111-1111-111111111111:price:1650000");
});

test("price change alert without a previous price says just the new price", () => {
  const alert = alertFor("price_changed");
  assert.equal(alert.body, `${TITLE} — now $16500.00.`);
});

test("price change alert never renders a null price as $0", () => {
  const alert = buildListingFavoriteAlert({ listing: listing({ priceCents: null }), event: "price_changed", title: TITLE, thumbnailUrl: null });
  assert.equal(alert.body, `${TITLE} — price not shown.`);
  assert.equal(alert.refId, "11111111-1111-1111-1111-111111111111:price:none");
});

test("sold alert carries the sale price and fires once per listing", () => {
  const alert = alertFor("sold");
  assert.equal(alert.type, "listing_sold");
  assert.equal(alert.title, `A listing you favorited just sold: ${TITLE}`);
  assert.equal(alert.body, `${TITLE} — sold for $16500.00.`);
  assert.equal(alert.refId, "11111111-1111-1111-1111-111111111111:sold");
});

test("sold alert for a priceless listing says just sold", () => {
  const alert = buildListingFavoriteAlert({ listing: listing({ priceCents: null }), event: "sold", title: TITLE, thumbnailUrl: null });
  assert.equal(alert.body, `${TITLE} — sold.`);
});

test("removed alert says the seller removed it and fires once per listing", () => {
  const alert = alertFor("removed");
  assert.equal(alert.type, "listing_removed");
  assert.equal(alert.title, `A listing you favorited was removed: ${TITLE}`);
  assert.equal(alert.body, `${TITLE} — the seller removed it, so it is no longer available on Charsi.`);
  assert.equal(alert.refId, "11111111-1111-1111-1111-111111111111:removed");
});

test("recentListingFromPublic carries the card name and the listing fields", () => {
  const pub = {
    id: "11111111-1111-1111-1111-111111111111",
    cardId: "pop5-16",
    card: { name: "Espeon Gold Star" },
    printSlug: "holo",
    priceCents: 1650000,
    sellerName: "Seller",
    sellerId: "seller-1",
    createdAt: "2026-12-26T00:00:00.000Z",
    company: "PSA",
    grade: "9",
  } as unknown as PublicListing;
  assert.deepEqual(recentListingFromPublic(pub), {
    id: "11111111-1111-1111-1111-111111111111",
    cardId: "pop5-16",
    cardName: "Espeon Gold Star",
    printSlug: "holo",
    priceCents: 1650000,
    sellerName: "Seller",
    sellerId: "seller-1",
    createdAt: "2026-12-26T00:00:00.000Z",
    company: "PSA",
    grade: "9",
  });
});

test("recentListingFromPublic falls back to the title, then the card id, for a non-card listing", () => {
  const pub = {
    id: "22222222-2222-2222-2222-222222222222",
    cardId: "",
    card: null,
    title: "Sealed booster box",
    printSlug: "normal",
    priceCents: null,
    sellerName: "Seller",
    sellerId: "seller-1",
    createdAt: "2026-12-26T00:00:00.000Z",
    company: null,
    grade: null,
  } as unknown as PublicListing;
  assert.equal(recentListingFromPublic(pub).cardName, "Sealed booster box");
});
