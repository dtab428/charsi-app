import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GradedSalesPanel, fetchGradedSales } from "./graded-sales-panel";
import type { PriceSaleRow } from "../lib/price-history";

function row(overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
  return {
    itemId: "ebay:pop5-16:2026-12-20:PSA-8:189100",
    printKey: "pop5-16::normal",
    gradeScope: "PSA-8",
    cardId: "pop5-16",
    priceCents: 189100,
    soldAt: "2026-12-20",
    marketplace: "ebay",
    source: "ebay",
    url: "https://example.com/sale",
    title: "2007 Pokemon POP Series 5 Espeon Gold Star #16 PSA 8",
    ...overrides,
  };
}

test("graded sales panel: fetch asks /api/sales for exactly this print + grade scope", async () => {
  const seen: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    seen.push(url);
    return {
      ok: true,
      json: async () => ({
        rows: [row()],
        summary: { medianCents: 189100, estimateHidden: false, thinMarket: false, saleCount: 10, lowCents: 100000, highCents: 300000 },
      }),
    };
  }) as unknown as typeof fetch;
  try {
    const result = await fetchGradedSales("pop5-16::normal", "PSA-8");
    assert.deepEqual(seen, ["/api/sales?printKey=pop5-16%3A%3Anormal&scope=PSA-8"]);
    assert.equal(result.rows.length, 1);
    assert.equal(result.summary?.medianCents, 189100);
    // Scope isolation: a PSA-9 panel asks for PSA-9, never PSA-8 rows.
    seen.length = 0;
    await fetchGradedSales("pop5-16::normal", "PSA-9");
    assert.deepEqual(seen, ["/api/sales?printKey=pop5-16%3A%3Anormal&scope=PSA-9"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("graded sales panel: a failed fetch answers empty — the panel never errors", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;
  try {
    assert.deepEqual(await fetchGradedSales("pop5-16::normal", "PSA-8"), { rows: [], summary: null });
  } finally {
    globalThis.fetch = original;
  }
  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  try {
    assert.deepEqual(await fetchGradedSales("pop5-16::normal", "PSA-8"), { rows: [], summary: null });
  } finally {
    globalThis.fetch = original;
  }
});

test("graded sales panel: before the fetch settles it shows a loading state, not a no-data state", () => {
  const rendered = renderToStaticMarkup(<GradedSalesPanel cardId="pop5-16" printSlug="normal" company="PSA" grade="8" />);
  assert.match(rendered, /Checking recorded sales/);
  assert.doesNotMatch(rendered, /No sales recorded yet/);
});
