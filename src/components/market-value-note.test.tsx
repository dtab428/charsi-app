import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarketValueNote, marketValueKey } from "./market-value-note";

test("MarketValueNote: band + % + checkable market figure, nothing when hidden", () => {
  assert.match(
    renderToStaticMarkup(<MarketValueNote priceCents={80000} marketCents={100000} />),
    /Under value · 80% of market value · market \$1,000/,
  );
  assert.match(
    renderToStaticMarkup(<MarketValueNote priceCents={100000} marketCents={100000} />),
    /At value · 100% of market value · market \$1,000/,
  );
  assert.match(
    renderToStaticMarkup(<MarketValueNote priceCents={150000} marketCents={100000} />),
    /Over value · 150% of market value · market \$1,000/,
  );
  // No estimate, no % — the note renders nothing, not a dash.
  assert.equal(renderToStaticMarkup(<MarketValueNote priceCents={80000} marketCents={null} />), "");
  assert.equal(renderToStaticMarkup(<MarketValueNote priceCents={null} marketCents={100000} />), "");
});

test("marketValueKey joins a print and a grade scope without ambiguity", () => {
  assert.equal(marketValueKey("ex10-111::normal", "PSA-8"), "ex10-111::normal::PSA-8");
});
