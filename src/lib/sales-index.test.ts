import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateIndex, indexSummaryFromRows } from "./sales-index";
import type { PriceSaleRow } from "./price-history";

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
    url: null,
    title: "Card",
    ...overrides,
  };
}

test("aggregateIndex is the median of the cards' comp estimates", () => {
  const index = aggregateIndex([
    { cardId: "a", medianCents: 100000, saleCount: 5 },
    { cardId: "b", medianCents: 200000, saleCount: 3 },
    { cardId: "c", medianCents: 300000, saleCount: 4 },
  ]);
  assert.deepEqual(index, {
    cardCount: 3,
    pricedCardCount: 3,
    saleCount: 12,
    medianCents: 200000,
    lowCents: 100000,
    highCents: 300000,
    thinMarket: false,
  });
});

test("aggregateIndex: an unpriced card counts in the set but not in the value", () => {
  const index = aggregateIndex([
    { cardId: "a", medianCents: 100000, saleCount: 5 },
    { cardId: "b", medianCents: null, saleCount: 0 },
    { cardId: "c", medianCents: 300000, saleCount: 4 },
  ]);
  assert.equal(index?.cardCount, 3);
  assert.equal(index?.pricedCardCount, 2);
  assert.equal(index?.medianCents, 200000);
  assert.equal(index?.thinMarket, true);
});

test("aggregateIndex is null when no card prices — an index of unpriced cards is not an index", () => {
  assert.equal(aggregateIndex([]), null);
  assert.equal(
    aggregateIndex([
      { cardId: "a", medianCents: null, saleCount: 0 },
      { cardId: "b", medianCents: null, saleCount: 0 },
    ]),
    null,
  );
});

test("indexSummaryFromRows runs each card through the comp engine — a card whose sales disagree contributes no median", () => {
  const rowsByCard = new Map<string, PriceSaleRow[]>();
  // Card A: three agreeing sales — median $1,000.
  rowsByCard.set("card-a", [
    row({ itemId: "a1", cardId: "card-a", priceCents: 90000, soldAt: "2026-12-01T00:00:00Z" }),
    row({ itemId: "a2", cardId: "card-a", priceCents: 100000, soldAt: "2026-12-05T00:00:00Z" }),
    row({ itemId: "a3", cardId: "card-a", priceCents: 110000, soldAt: "2026-12-09T00:00:00Z" }),
  ]);
  // Card B: two sales $100 and $1,000 apart — wild disagreement, estimate hidden, no median.
  rowsByCard.set("card-b", [
    row({ itemId: "b1", cardId: "card-b", priceCents: 10000, soldAt: "2026-12-01T00:00:00Z" }),
    row({ itemId: "b2", cardId: "card-b", priceCents: 100000, soldAt: "2026-12-05T00:00:00Z" }),
  ]);
  // Card C: two agreeing sales — median $3,000.
  rowsByCard.set("card-c", [
    row({ itemId: "c1", cardId: "card-c", priceCents: 290000, soldAt: "2026-12-01T00:00:00Z" }),
    row({ itemId: "c2", cardId: "card-c", priceCents: 310000, soldAt: "2026-12-05T00:00:00Z" }),
  ]);
  const index = indexSummaryFromRows(rowsByCard, "PSA-8", new Date("2026-12-25T00:00:00Z"));
  assert.equal(index?.cardCount, 3);
  assert.equal(index?.pricedCardCount, 2);
  // Median of $1,000 and $3,000 — card B's hidden estimate cannot anchor the index.
  assert.equal(index?.medianCents, 200000);
  assert.equal(index?.saleCount, 7);
  assert.equal(index?.thinMarket, true);
});

test("indexSummaryFromRows ignores rows of another grade scope", () => {
  const rowsByCard = new Map<string, PriceSaleRow[]>();
  rowsByCard.set("card-a", [
    row({ itemId: "a1", cardId: "card-a", priceCents: 100000, gradeScope: "PSA-8", soldAt: "2026-12-01T00:00:00Z" }),
    row({ itemId: "a2", cardId: "card-a", priceCents: 50000, gradeScope: "PSA-9", soldAt: "2026-12-01T00:00:00Z" }),
  ]);
  const index = indexSummaryFromRows(rowsByCard, "PSA-8", new Date("2026-12-25T00:00:00Z"));
  assert.equal(index?.medianCents, 100000);
  assert.equal(index?.saleCount, 1);
});
