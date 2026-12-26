import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompSummary } from "./comp-engine";
import {
  dealBand,
  dealForPrice,
  dealLine,
  marketValueLine,
  pctOfMarket,
  pctOfMarketLabel,
  previousSaleRow,
  provenanceLabel,
  rankDeals,
  saleRowLabel,
  saleRowParts,
  saleTypeLabel,
} from "./market-value";
import type { PriceSaleRow } from "./price-history";

function summary(overrides: Partial<CompSummary> = {}): CompSummary {
  return {
    gradeScope: "PSA-8",
    medianCents: 100000,
    medianCentsUnfiltered: 100000,
    weightedMedianCents: 100000,
    lowCents: 80000,
    highCents: 120000,
    saleCount: 5,
    recentCount: 5,
    recent30dCount: 5,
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
    gradeScope: "PSA-8.5",
    cardId: "ex10-111",
    priceCents: 167200,
    soldAt: "2026-12-10T02:23:00Z",
    marketplace: "ebay",
    source: "ebay",
    url: "https://www.ebay.com/itm/1",
    title: "Tyranitar EX PSA 8.5",
    saleType: "AUCTION",
    fetchedAt: "2026-12-10T03:00:00Z",
    ...overrides,
  };
}

test("pctOfMarket: $800 vs $1,000 market is 80%", () => {
  assert.equal(pctOfMarket(80000, 100000), 80);
  assert.equal(pctOfMarket(100000, 100000), 100);
  assert.equal(pctOfMarket(150000, 100000), 150);
});

test("pctOfMarket hides with the estimate: null market, null price, or non-positive either side", () => {
  assert.equal(pctOfMarket(80000, null), null);
  assert.equal(pctOfMarket(null, 100000), null);
  assert.equal(pctOfMarket(80000, 0), null);
  assert.equal(pctOfMarket(0, 100000), null);
  assert.equal(pctOfMarketLabel(80000, null), null);
  assert.equal(marketValueLine(80000, null), null);
});

test("pctOfMarketLabel and marketValueLine show the % beside the checkable market figure", () => {
  assert.equal(pctOfMarketLabel(80000, 100000), "80% of market value");
  assert.equal(marketValueLine(80000, 100000), "80% of market value · market $1,000");
});

test("dealBand: under below 95, at 95–105, over above 105", () => {
  assert.equal(dealBand(80), "under");
  assert.equal(dealBand(94), "under");
  assert.equal(dealBand(95), "at");
  assert.equal(dealBand(100), "at");
  assert.equal(dealBand(105), "at");
  assert.equal(dealBand(106), "over");
  assert.equal(dealBand(null), null);
});

test("dealForPrice returns the deal from the comp estimate, never from a raw listing price", () => {
  assert.deepEqual(dealForPrice(80000, summary()), { pct: 80, band: "under", marketCents: 100000 });
  assert.deepEqual(dealForPrice(100000, summary()), { pct: 100, band: "at", marketCents: 100000 });
  assert.deepEqual(dealLine(80000, summary()), "Under value · 80% of market value · market $1,000");
});

test("dealForPrice hides when the estimate is hidden — no %, no band, no line", () => {
  const hidden = summary({ medianCents: null, weightedMedianCents: null, estimateHidden: true, disagreementRatio: 4.2 });
  assert.equal(dealForPrice(80000, hidden), null);
  assert.equal(dealLine(80000, hidden), null);
  assert.equal(dealForPrice(80000, null), null);
  assert.equal(dealLine(80000, null), null);
});

test("saleRowParts splits the row so the view can color the price alone", () => {
  // Same words as saleRowLabel, joined the same way — the parts can
  // never disagree with the label about what a row says.
  assert.deepEqual(saleRowParts(row()), { lead: "eBay auction", price: "$1,672", date: "Dec 10, 2026" });
  const parts = saleRowParts(row());
  assert.equal(`${parts.lead} — ${parts.price} — ${parts.date}`, saleRowLabel(row()));
  assert.deepEqual(saleRowParts(row({ source: "soldcomps", saleType: "best_offer_accepted", priceCents: 90000, soldAt: null })), {
    lead: "eBay best offer",
    price: "$900",
    date: "date unknown",
  });
});

test("saleRowLabel reads source + sale type + price + date", () => {
  assert.equal(saleRowLabel(row()), "eBay auction — $1,672 — Dec 10, 2026");
  assert.equal(saleRowLabel(row({ source: "goldin", saleType: "AUCTION", priceCents: 42334, soldAt: "2026-12-21T04:00:00Z" })), "Goldin auction — $423 — Dec 21, 2026");
  assert.equal(saleRowLabel(row({ source: "fanatics", saleType: "FIXED_PRICE", priceCents: 50000, soldAt: "2026-11-02" })), "Fanatics Buy It Now — $500 — Nov 2, 2026");
  assert.equal(saleRowLabel(row({ source: "soldcomps", saleType: "best_offer_accepted", priceCents: 90000, soldAt: null })), "eBay best offer — $900 — date unknown");
  assert.equal(saleRowLabel(row({ source: "charsi_internal", saleType: null, priceCents: 120000 })), "Charsi sale — $1,200 — Dec 10, 2026");
});

test("saleTypeLabel never guesses a format the source did not state", () => {
  assert.equal(saleTypeLabel(null), "sale");
  assert.equal(saleTypeLabel("AUCTION"), "auction");
  assert.equal(saleTypeLabel("FIXED_PRICE"), "Buy It Now");
  assert.equal(saleTypeLabel("best_offer_accepted"), "best offer");
});

test("provenanceLabel is silent for collector rows and plain for chat-seeded ones", () => {
  assert.equal(provenanceLabel("collector"), null);
  assert.equal(provenanceLabel(null), null);
  assert.equal(provenanceLabel(undefined), null);
  assert.equal(provenanceLabel("chat-seeded"), "from Dan's records");
});

test("previousSaleRow is the newest row other than the newest sale itself", () => {
  const rows = [
    row({ itemId: "old", priceCents: 60000, soldAt: "2026-11-01T00:00:00Z" }),
    row({ itemId: "newest", priceCents: 80000, soldAt: "2026-12-20T00:00:00Z" }),
    row({ itemId: "middle", priceCents: 70000, soldAt: "2026-12-01T00:00:00Z" }),
  ];
  assert.equal(previousSaleRow(rows, "newest")?.itemId, "middle");
  // Order of arrival does not matter.
  assert.equal(previousSaleRow([...rows].reverse(), "newest")?.itemId, "middle");
  // A lone sale has no previous sale.
  assert.equal(previousSaleRow([rows[1]!], "newest"), null);
  assert.equal(previousSaleRow([], "newest"), null);
  // Dateless rows sort last — a dated earlier sale wins over a dateless one.
  const dateless = row({ itemId: "dateless", priceCents: 65000, soldAt: null, fetchedAt: "2026-12-19T00:00:00Z" });
  assert.equal(previousSaleRow([dateless, rows[0]!], "newest")?.itemId, "old");
});

test("rankDeals orders best deal first and leaves priceless / estimate-less rows last", () => {
  const ranked = rankDeals([
    { id: "over", priceCents: 150000, marketCents: 100000 },
    { id: "noprice", priceCents: null, marketCents: 100000 },
    { id: "under", priceCents: 80000, marketCents: 100000 },
    { id: "noestimate", priceCents: 50000, marketCents: null },
    { id: "at", priceCents: 100000, marketCents: 100000 },
  ]);
  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["under", "at", "over", "noprice", "noestimate"],
  );
  assert.deepEqual(
    ranked.map((entry) => entry.pct),
    [80, 100, 150, null, null],
  );
  assert.deepEqual(
    ranked.map((entry) => entry.band),
    ["under", "at", "over", null, null],
  );
});
