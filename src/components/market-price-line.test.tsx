import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CurrencyProvider } from "./currency";
import { MarketPriceLine } from "./market-price-line";
import type { ListingMarketComp } from "../lib/market-comp";

function html(comp: ListingMarketComp | null | undefined): string {
  return renderToStaticMarkup(
    <CurrencyProvider>
      <MarketPriceLine comp={comp} />
    </CurrencyProvider>,
  );
}

const wide: ListingMarketComp = {
  aggregateCents: 788100,
  lowCents: 127100,
  highCents: 1550000,
  saleCount: 29,
  estimateHidden: true,
};

test("market price line: wide spread shows the aggregate with the range, never 'no market price'", () => {
  const rendered = html(wide);
  assert.match(rendered, /Market ~\$7,881 · \$1,271–\$15,500 across 29 sales/);
  assert.doesNotMatch(rendered, /No market price/);
});

test("market price line: a clean estimate shows no '~'", () => {
  const rendered = html({ aggregateCents: 100000, lowCents: 80000, highCents: 120000, saleCount: 5, estimateHidden: false });
  assert.match(rendered, /Market \$1,000 · \$800–\$1,200 across 5 sales/);
  assert.doesNotMatch(rendered, /~/);
  assert.doesNotMatch(rendered, /No market price/);
});

test("market price line: one sale reads as one sale, with no range", () => {
  const rendered = html({ aggregateCents: 50000, lowCents: 50000, highCents: 50000, saleCount: 1, estimateHidden: false });
  assert.match(rendered, /Market \$500 · 1 sale/);
  assert.doesNotMatch(rendered, /across/);
});

test("market price line: genuinely zero recorded sales is the only 'no market price'", () => {
  const rendered = html({ aggregateCents: null, lowCents: null, highCents: null, saleCount: 0, estimateHidden: false });
  assert.match(rendered, /No market price for this printing yet\./);
  assert.equal(html(null), rendered);
});

test("market price line: while loading it shows a skeleton, not a no-data state", () => {
  const rendered = html(undefined);
  assert.match(rendered, /Loading market price/);
  assert.doesNotMatch(rendered, /No market price/);
});
