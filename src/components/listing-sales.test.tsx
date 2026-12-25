import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListingSalesView } from "./listing-sales";
import type { CompSummary } from "../lib/comp-engine";
import type { PriceSaleRow } from "../lib/price-history";

function summary(overrides: Partial<CompSummary> = {}): CompSummary {
  return {
    gradeScope: "PSA-8",
    medianCents: 100000,
    weightedMedianCents: 100000,
    lowCents: 80000,
    highCents: 120000,
    saleCount: 5,
    recentCount: 5,
    thinMarket: false,
    estimateHidden: false,
    disagreementRatio: 1.5,
    confidence: "high",
    sources: { ebay: 5 },
    trendPct: null,
    newestSoldAt: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

function row(overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
  return {
    itemId: "1",
    printKey: "ex10-111::normal",
    gradeScope: "PSA-8",
    cardId: "ex10-111",
    priceCents: 100000,
    soldAt: "2026-12-10T00:00:00Z",
    marketplace: "ebay",
    source: "ebay",
    url: "https://www.ebay.com/itm/1",
    title: "Card PSA 8",
    saleType: "AUCTION",
    ...overrides,
  };
}

function html(props: Parameters<typeof ListingSalesView>[0]): string {
  return renderToStaticMarkup(<ListingSalesView {...props} />);
}

test("listing sales: comp estimate, this listing's % of market, and the sales list newest first", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [
      row({ itemId: "old", priceCents: 80000, soldAt: "2026-12-01T00:00:00Z" }),
      row({ itemId: "new", priceCents: 120000, soldAt: "2026-12-20T00:00:00Z" }),
    ],
    priceCents: 80000,
  });
  assert.match(rendered, /Comp estimate \$1,000/);
  assert.match(rendered, /median · 5 sales/);
  assert.match(rendered, /This listing: Under value · 80% of market value · market \$1,000/);
  assert.match(rendered, /eBay auction — \$1,200 — Dec 20, 2026/);
  assert.match(rendered, /eBay auction — \$800 — Dec 1, 2026/);
  // Newest first: the Dec 20 row comes before the Dec 1 row.
  assert.ok(rendered.indexOf("Dec 20, 2026") < rendered.indexOf("Dec 1, 2026"));
  // Rows exist, so the SoldComps attribution and the disclaimer show.
  assert.match(rendered, /Sold data by SoldComps\.io/);
  assert.match(rendered, /not a guaranteed price/);
});

test("listing sales: hidden estimate shows the range and the reason — no estimate, no %", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary({ medianCents: null, weightedMedianCents: null, estimateHidden: true, disagreementRatio: 4.2, saleCount: 2 }),
    sales: [
      row({ itemId: "a", priceCents: 20000, soldAt: "2026-12-01T00:00:00Z" }),
      row({ itemId: "b", priceCents: 120000, soldAt: "2026-12-20T00:00:00Z" }),
    ],
    priceCents: 80000,
  });
  assert.match(rendered, /Recorded sales disagree too much for a comp estimate/);
  assert.doesNotMatch(rendered, /Comp estimate/);
  assert.doesNotMatch(rendered, /% of market value/);
  assert.doesNotMatch(rendered, /This listing/);
  // The sales themselves still list — the absence is explainable, not silent.
  assert.match(rendered, /eBay auction — \$1,200 — Dec 20, 2026/);
});

test("listing sales: no % for a priceless listing, and a verified badge + provenance tag on rows that carry them", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [row({ itemId: "v", verified: true, provenance: "chat-seeded", priceCents: 100000 })],
    priceCents: null,
  });
  assert.doesNotMatch(rendered, /This listing/);
  assert.match(rendered, /✓ Verified/);
  assert.match(rendered, /from Dan&#x27;s records/);
});

test("listing sales: empty state when nothing is recorded", () => {
  const rendered = html({ scope: "raw", summary: null, sales: [], priceCents: 5000 });
  assert.match(rendered, /No sales recorded yet\./);
  assert.match(rendered, /Charsi collects sales gradually, hottest cards first/);
  assert.match(rendered, /may simply not have been covered yet — that doesn&#x27;t mean it never sells/);
  assert.doesNotMatch(rendered, /% of market value/);
  // No rows, no attribution: nothing was sourced from SoldComps.
  assert.doesNotMatch(rendered, /SoldComps/);
  assert.doesNotMatch(rendered, /Sold data by/);
  assert.doesNotMatch(rendered, /not a guaranteed price/);
});
