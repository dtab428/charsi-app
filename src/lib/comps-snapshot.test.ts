import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCompsSnapshot, snapshotFromSales } from "./comps-snapshot";
import type { PriceSaleRow } from "./price-history";

// Comps snapshot (slice 8, §19.3): median/low/high/count from stored
// confirmed sales only — one grade scope, never blended.

function sale(priceCents: number, overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
  return {
    itemId: `item-${priceCents}`,
    printKey: "karens-umbreon::holo",
    gradeScope: "PSA-8",
    cardId: "karens-umbreon",
    priceCents,
    soldAt: "2026-12-20T00:00:00.000Z",
    marketplace: "ebay",
    source: "soldcomps",
    url: null,
    title: "Karen's Umbreon PSA 8",
    ...overrides,
  };
}

describe("snapshotFromSales", () => {
  it("medians an odd count and reports low/high/count", () => {
    const snapshot = snapshotFromSales([sale(300_000), sale(310_000), sale(320_000)], "PSA-8");
    assert.equal(snapshot?.medianCents, 310_000);
    assert.equal(snapshot?.lowCents, 300_000);
    assert.equal(snapshot?.highCents, 320_000);
    assert.equal(snapshot?.saleCount, 3);
    assert.equal(snapshot?.gradeScope, "PSA-8");
  });

  it("medians an even count by averaging the middle two", () => {
    const snapshot = snapshotFromSales([sale(300_000), sale(320_000)], "PSA-8");
    assert.equal(snapshot?.medianCents, 310_000);
  });

  it("a single sale snapshots to itself", () => {
    const snapshot = snapshotFromSales([sale(299_999)], "raw");
    assert.equal(snapshot?.medianCents, 299_999);
    assert.equal(snapshot?.saleCount, 1);
  });

  it("returns null with no usable prices", () => {
    assert.equal(snapshotFromSales([], "PSA-8"), null);
    assert.equal(snapshotFromSales([sale(0)], "PSA-8"), null);
  });

  it("hides the estimate when the surviving sales disagree by multiples (§34.4)", () => {
    // $100 vs $2,000 — the §34.4 example: no estimate anywhere.
    assert.equal(snapshotFromSales([sale(10_000), sale(200_000)], "PSA-8"), null);
    // Inside the ratio, the median still publishes.
    assert.equal(snapshotFromSales([sale(100_000), sale(290_000)], "PSA-8")?.medianCents, 195_000);
  });
});

describe("buildCompsSnapshot", () => {
  it("returns null when the store has no sales for the print", async () => {
    // No DATABASE_URL in tests: the price_sales read degrades to [].
    const snapshot = await buildCompsSnapshot({ cardId: "karens-umbreon", printSlug: "holo", company: "PSA", grade: "8" });
    assert.equal(snapshot, null);
  });
});
