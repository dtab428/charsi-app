import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Dual display (Dan, Dec 25): every price on the listing page shows
// USD first with the preferred-currency equivalent in parentheses —
// the detail page is a big client component, so this is a source
// check: no price may render through the USD-only money() formatter.
test("listing detail renders every price through the dual display", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("useCurrency"), "detail page must read the currency preference");
  assert.ok(source.includes("const { dual } = useCurrency()"), "detail page must use dual()");
  assert.ok(!source.includes("money("), "no price may render through the USD-only money() formatter");
  const sites = source.match(/dual\(/g) ?? [];
  // Dec 25: the market line lives in its own component
  // (market-price-line.tsx) and renders the aggregate + range through
  // dual() there — count both files, still 21 price renders total:
  // the restored OfferItem adds 6 (row amount + 5 history events)
  // and replaces the inline row's 1 — net +5.
  const marketLine = readFileSync(new URL("./market-price-line.tsx", import.meta.url), "utf8");
  assert.ok(marketLine.includes("useCurrency"), "market line must read the currency preference");
  assert.ok(!marketLine.includes("money("), "market line must not use the USD-only money() formatter");
  const marketSites = marketLine.match(/dual\(/g) ?? [];
  assert.equal(
    sites.length + marketSites.length,
    21,
    "all 21 price renders must use dual(): main price, starting bid, bid rows, won/ended banners, market line aggregate + range, drop prices, offer rows, offer history events, minimum bid",
  );
});

test("listing detail main price keeps Best Offer for a priceless listing", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(
    source.includes('displayBidCents == null ? "Best Offer" : dual(displayBidCents / 100, "USD")'),
    "priceless listing must stay Best Offer, never $0 or a bare conversion",
  );
});

// Fee blurb (Dan, Dec 25): the ~5% fee framing does not belong on the
// listing page — the buyer just sees the price. Fee language lives only
// where seller fees are relevant (checkout, listing creation, seller
// views, pricing page). The account-page seller verification form keeps
// its own copy; the listing detail must not render one at all.
test("listing detail carries no fee blurb", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(!source.includes("feeFraming"), "no fee-framing prop on the listing detail");
  assert.ok(!source.includes("About 5% total"), "no fee framing copy on the listing page");
  assert.ok(!source.includes("Stripe processing"), "no Stripe fee copy on the listing page");
  const page = readFileSync(new URL("../app/listings/[id]/page.tsx", import.meta.url), "utf8");
  assert.ok(!page.includes("feeFraming"), "listing page must not pass a fee framing to the detail");
  assert.ok(!page.includes("feeFramingLine"), "listing page must not import the fee framing line");
});
