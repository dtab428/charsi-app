import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotOf } from "./history";
import type { PriceQuote, VariantQuote } from "./types";

function variant(key: string, market: number | null = 10): VariantQuote {
  return { key, label: key, market, low: null, mid: null, high: null, currency: "USD", productUrl: null };
}

function quoteWithCardmarket(holoAvg7: number | null = 795.7): PriceQuote {
  return {
    source: "tcgdex",
    updatedAt: "2026-12-24T14:33:53.418Z",
    productUrl: null,
    variants: [variant("normal"), variant("holofoil"), variant("reverseHolofoil")],
    cardmarket: {
      trend: 30.25,
      avg1: 45.75,
      avg7: 38.56,
      avg30: 40.5,
      low: 7.5,
      currency: "EUR",
      updatedAt: "2026-12-24T14:33:53.418Z",
      url: null,
      holo:
        holoAvg7 == null
          ? null
          : { trend: 1197.26, avg1: 850, avg7: holoAvg7, avg30: 699.17, low: 15 },
    },
    graded: [],
    trends: [],
  };
}

test("a snapshot records the plain and the reverse-holo Cardmarket averages side by side", () => {
  const snap = snapshotOf(quoteWithCardmarket(), "2026-12-25");
  assert.ok(snap);
  assert.equal(snap?.cm?.avg7, 38.56);
  assert.equal(snap?.cmHolo?.avg7, 795.7);
  assert.equal(snap?.cmHolo?.trend, 1197.26);
});

test("a snapshot with no -holo data records a null reverse-holo series", () => {
  const snap = snapshotOf(quoteWithCardmarket(null), "2026-12-25");
  assert.ok(snap);
  assert.equal(snap?.cm?.avg7, 38.56);
  assert.equal(snap?.cmHolo, null);
});

test("a snapshot with nothing to save is null", () => {
  const quote = { ...quoteWithCardmarket(), variants: [variant("normal", null)], cardmarket: null };
  assert.equal(snapshotOf(quote, "2026-12-25"), null);
});
