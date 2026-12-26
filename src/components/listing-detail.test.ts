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
  // dual() there — count both files, still 17 price renders total.
  const marketLine = readFileSync(new URL("./market-price-line.tsx", import.meta.url), "utf8");
  assert.ok(marketLine.includes("useCurrency"), "market line must read the currency preference");
  assert.ok(!marketLine.includes("money("), "market line must not use the USD-only money() formatter");
  const marketSites = marketLine.match(/dual\(/g) ?? [];
  assert.equal(
    sites.length + marketSites.length,
    17,
    "all 17 price renders must use dual(): main price, starting bid, bid rows, won/ended banners, market line aggregate + range, drop prices, offer rows, minimum bid, convert dialog old price",
  );
});

test("listing detail main price keeps Best Offer for a priceless listing", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(
    source.includes('displayBidCents == null ? "Best Offer" : dual(displayBidCents / 100, "USD")'),
    "priceless listing must stay Best Offer, never $0 or a bare conversion",
  );
});

// Convert to auction (Dec 25, 2026 — Dan): every listing starts
// fixed / Best Offer; converting is just a type change. The dialog
// lives in the "Your listing" box, gated on the pure gate, and posts
// to the convert route with a fresh starting bid + duration — the
// old price never carries over, and open offers are voided with a
// notification, never left dangling.
test("listing detail converts to auction from the Your listing box", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("canConvertToAuction(listing, viewerId)"), "convert button must be gated on the pure gate");
  assert.ok(source.includes("Convert to auction"), "convert action must be labelled plainly");
  assert.ok(source.includes("/convert-to-auction"), "convert must post to the convert route");
  assert.ok(source.includes("doesn’t carry over"), "dialog must say the old price does not carry over");
  assert.ok(source.includes("will be declined"), "dialog must name the open offers it will decline");
  assert.ok(source.includes("auctions 1 copy"), "dialog must say a multi-copy listing auctions one copy");
  assert.ok(source.includes("AUCTION_DURATIONS"), "dialog must offer the fixed 1/3/5/7-day durations");
  assert.ok(source.includes("startConvertOpen"), "My Listings ?convert=1 must open the dialog on landing");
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
