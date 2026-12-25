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
  assert.equal(sites.length, 16, "all 16 price renders must use dual(): main price, starting bid, bid rows, won/ended banners, market line, comps median/low/high, drop prices, offer rows, minimum bid");
});

test("listing detail main price keeps Best Offer for a priceless listing", () => {
  const source = readFileSync(new URL("./listing-detail.tsx", import.meta.url), "utf8");
  assert.ok(
    source.includes('displayBidCents == null ? "Best Offer" : dual(displayBidCents / 100, "USD")'),
    "priceless listing must stay Best Offer, never $0 or a bare conversion",
  );
});
