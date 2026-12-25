import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchListingMarketComp } from "./market-comp";

test("listing market comp: POSTs exactly this print + grade scope to /api/market-value", async () => {
  const seen: { url: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    seen.push({ url, body: init?.body ?? "" });
    return {
      ok: true,
      json: async () => ({
        values: [{ medianCentsUnfiltered: 788100, lowCents: 127100, highCents: 1550000, saleCount: 29, estimateHidden: true }],
      }),
    };
  }) as unknown as typeof fetch;
  try {
    const comp = await fetchListingMarketComp("ecard3-H30::normal", "PSA-9");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.url, "/api/market-value");
    assert.deepEqual(JSON.parse(seen[0]?.body ?? "{}"), { items: [{ printKey: "ecard3-H30::normal", scope: "PSA-9" }] });
    assert.deepEqual(comp, { aggregateCents: 788100, lowCents: 127100, highCents: 1550000, saleCount: 29, estimateHidden: true });
    // Scope isolation: a PSA-8 header asks for PSA-8, never PSA-9 rows.
    seen.length = 0;
    await fetchListingMarketComp("ecard3-H30::normal", "PSA-8");
    assert.deepEqual(JSON.parse(seen[0]?.body ?? "{}"), { items: [{ printKey: "ecard3-H30::normal", scope: "PSA-8" }] });
  } finally {
    globalThis.fetch = original;
  }
});

test("listing market comp: empty values answer null — the header shows the no-market state", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: true, json: async () => ({ values: [] }) })) as unknown as typeof fetch;
  try {
    assert.equal(await fetchListingMarketComp("ecard3-H30::normal", "PSA-9"), null);
  } finally {
    globalThis.fetch = original;
  }
});

test("listing market comp: a failed fetch answers null — the header never errors", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;
  try {
    assert.equal(await fetchListingMarketComp("ecard3-H30::normal", "PSA-9"), null);
  } finally {
    globalThis.fetch = original;
  }
  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  try {
    assert.equal(await fetchListingMarketComp("ecard3-H30::normal", "PSA-9"), null);
  } finally {
    globalThis.fetch = original;
  }
});
