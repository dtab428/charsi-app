import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListingCard } from "./listings";
import { CurrencyProvider } from "./currency";
import type { PublicListing } from "../lib/marketplace";

function fixture(overrides: Partial<PublicListing> = {}): PublicListing {
  return {
    id: "listing-1",
    sellerId: "seller-1",
    sellerName: "Vexius",
    sellerAvatar: null,
    cardId: "swsh12pt5-001",
    printSlug: "normal",
    kind: "raw",
    company: null,
    grade: null,
    wear: null,
    quantity: 1,
    priceCents: 120000,
    currency: "USD",
    notes: "",
    status: "active",
    listingType: "fixed",
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    currentBidderName: null,
    photos: [],
    certNumber: null,
    source: "charsi",
    originRef: null,
    productType: "card",
    title: null,
    lotItems: null,
    card: null,
    printLabel: "Normal",
    catalogImage: "",
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

function html(listing: PublicListing): string {
  return renderToStaticMarkup(
    <CurrencyProvider>
      <ListingCard listing={listing} />
    </CurrencyProvider>,
  );
}

test("listing grid card shows the USD price", () => {
  // Server render: preferred currency is USD and no fx table has
  // loaded yet, so the dual display falls back to the plain USD price.
  const rendered = html(fixture());
  assert.ok(rendered.includes("$1,200"), "grid card must show the USD price");
  assert.ok(!rendered.includes("≈"), "no parenthetical when the preferred currency is USD");
});

test("listing grid card keeps Best Offer for a priceless listing", () => {
  const rendered = html(fixture({ priceCents: null }));
  assert.ok(rendered.includes("Best Offer"), "priceless listing must stay Best Offer, never $0");
});

test("listing grid card prices through the dual display, not a plain USD formatter", () => {
  // Dan, Dec 25: the grid price must gain the preferred-currency
  // equivalent in parentheses once a non-USD preference is set — so
  // the card renders through dual(), which falls back to plain USD
  // when the preference is USD or no rate has loaded.
  const source = readFileSync(new URL("./listings.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("dual(displayCents / 100, \"USD\")"), "grid card price must render through dual()");
  assert.ok(!source.includes("listingPrice(displayCents)"), "grid card must not use the USD-only formatter");
});
