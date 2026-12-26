import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { saleAverages } from "./facts";
import { fromTcgdex, holoSibling, quotesFor } from "./prices";
import type { VariantQuote } from "./types";

// Karen's Umbreon (ja-VS1-091): TCGdex EN 404s, TCGdex JA has the card
// with pricing null, pokemontcg.io 404s — so the price feeds never price
// it. TCGplayer itself has the product (631878) with 2 listings from
// $2,000 and no market price. The fallback must surface the lowest
// listing as a lowest listing — never as a market price — and link the
// product page.
describe("quotesFor TCGplayer listing fallback", () => {
  const realFetch = globalThis.fetch;
  const japanQueries: string[] = [];

  // Live TCGplayer search data for product 631878, as returned by
  // mp-search-api.tcgplayer.com on Dec 21, 2026: the $2,000 copy is
  // Lightly Played, the $6,500 copy Near Mint, market price null.
  const tcgplayerFixture = {
    results: [
      {
        totalResults: 1,
        results: [
          {
            productId: 631878,
            productName: "Karen's Umbreon",
            setName: "Pokemon VS",
            customAttributes: { number: "091/141" },
            totalListings: 2,
            lowestPrice: 2000,
            listings: [
              { price: 2000, condition: "Lightly Played", printing: "Holofoil" },
              { price: 6500, condition: "Near Mint", printing: "Holofoil" },
            ],
          },
        ],
      },
    ],
  };

  before(() => {
    globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input);
      if (url.includes("mp-search-api.tcgplayer.com")) {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        const lines: string[] = body?.filters?.term?.productLineName ?? [];
        const q = new URL(url).searchParams.get("q") ?? "";
        if (lines.includes("pokemon-japan")) japanQueries.push(q);
        // Only the Pokemon Japan line knows this card; the pokemon line
        // returns nothing, and other cards match nothing in this fixture.
        const hit = q.includes("Umbreon") && lines.includes("pokemon-japan");
        return {
          ok: true,
          status: 200,
          json: async () => (hit ? tcgplayerFixture : { results: [{ results: [], totalResults: 0 }] }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("returns the lowest TCGplayer listing for Karen's Umbreon, never a market price", async () => {
    const quotes = await quotesFor(["ja-VS1-091"]);
    const quote = quotes["ja-VS1-091"];
    assert.ok(quote);
    assert.equal(quote.source, "tcgplayer");
    assert.equal(quote.productUrl, "https://www.tcgplayer.com/product/631878");
    assert.equal(quote.variants.length, 1);
    const variant = quote.variants[0]!;
    assert.equal(variant.key, "holofoil");
    assert.equal(variant.market, null);
    assert.equal(variant.low, 2000);
    assert.equal(variant.listings, 2);
    assert.equal(variant.lowCondition, "Lightly Played");
    assert.equal(variant.productUrl, "https://www.tcgplayer.com/product/631878");
    // The search query is name plus set only: a "091/141" fraction in the
    // query returns zero rows from TCGplayer's search, live. The number
    // is matched client-side instead.
    assert.ok(japanQueries.length > 0);
    assert.ok(japanQueries.some((q) => q.includes("Pokémon Card VS")));
    assert.ok(japanQueries.every((q) => !q.includes("/")));
  });

  it("returns null when TCGplayer has no product for the card", async () => {
    const quotes = await quotesFor(["ja-VS1-090"]);
    assert.equal(quotes["ja-VS1-090"], null);
  });
});

// fromTcgdex Cardmarket gate: a card whose Cardmarket data exists ONLY
// in the "-holo" fields still has real reverse-holo figures. The old
// gate required the plain fields, so those cards got cardmarket: null
// and showed nothing on their reverse-holo page (PR #81 fixed the same
// inversion one layer down, in saleAverages).
describe("fromTcgdex keeps Cardmarket data that exists only in -holo fields", () => {
  function tcgdexCard(cardmarket: Record<string, unknown>): Record<string, unknown> {
    return { pricing: { cardmarket: { updated: "2026-12-25", ...cardmarket } } };
  }

  function variant(key: string): VariantQuote {
    return { key, label: key, market: null, low: null, mid: null, high: null, currency: "USD", productUrl: null };
  }

  it("keeps a reverse-only card's Cardmarket figures and the reverse page reads them", () => {
    const quote = fromTcgdex(
      tcgdexCard({ "trend-holo": 1197.26, "avg1-holo": 850, "avg7-holo": 795.7, "avg30-holo": 699.17, "low-holo": 500 }),
    );
    assert.ok(quote);
    assert.ok(quote.cardmarket);
    assert.equal(quote.cardmarket.avg7, null);
    assert.equal(quote.cardmarket.holo?.avg7, 795.7);
    assert.equal(quote.cardmarket.holo?.trend, 1197.26);
    assert.equal(saleAverages(quote, variant("reverseHolofoil"))?.avg7, 795.7);
    // No plain data exists, so the normal finish still shows nothing.
    assert.equal(saleAverages(quote, variant("normal")), null);
  });

  it("leaves plain-only data unchanged", () => {
    const quote = fromTcgdex(tcgdexCard({ trend: 30.25, avg1: 40, avg7: 38.56, avg30: 35, low: 20 }));
    assert.ok(quote);
    assert.ok(quote.cardmarket);
    assert.equal(quote.cardmarket.avg7, 38.56);
    assert.equal(quote.cardmarket.holo, null);
    assert.equal(saleAverages(quote, variant("reverseHolofoil"))?.avg7, 38.56);
    assert.equal(saleAverages(quote, variant("normal"))?.avg7, 38.56);
  });

  it("still returns null when neither series has data", () => {
    assert.equal(fromTcgdex(tcgdexCard({})), null);
  });
});

// holoSibling must stay within the same Pokémon line: the old substring
// check let a different card that shares a holo pattern match — "Dark
// Dragonite" for a "Dragonite" search, "Espeon ex" for "Espeon". Only
// the card's own name (optionally with a trailing finish marker) counts,
// and a Japanese card is looked up by its English alias in the Pokemon
// Japan line, where its set name is the English alias too.
describe("holoSibling stays within the same Pokémon line", () => {
  const realFetch = globalThis.fetch;
  const queriedLines: string[] = [];
  const queriedQs: string[] = [];
  let rowsFor: (line: string) => Record<string, unknown>[];

  const foilRow = (productId: number, productName: string, setName: string, number: string) => ({
    productId,
    productName,
    setName,
    customAttributes: { number },
    foilOnly: true,
  });

  before(() => {
    globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input);
      if (url.includes("mpapi.tcgplayer.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ printingType: "Foil", marketPrice: 450, lowPrice: 400, listedMedianPrice: 425 }],
        };
      }
      if (url.includes("mp-search-api.tcgplayer.com")) {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        const line: string = body?.filters?.term?.productLineName?.[0] ?? "";
        queriedLines.push(line);
        queriedQs.push(new URL(url).searchParams.get("q") ?? "");
        return { ok: true, status: 200, json: async () => ({ results: [{ results: rowsFor(line), totalResults: 1 }] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("never matches Dark Dragonite for Dragonite", async () => {
    rowsFor = () => [foilRow(1001, "Dark Dragonite", "Expedition Base Set", "9/165")];
    assert.equal(await holoSibling("ecard1-9"), null);
  });

  it("never matches a suffixed card such as Dragonite V", async () => {
    rowsFor = () => [foilRow(1002, "Dragonite V", "Expedition Base Set", "9/165")];
    assert.equal(await holoSibling("ecard1-9"), null);
  });

  it("matches the same Pokémon by its own name", async () => {
    rowsFor = () => [foilRow(1003, "Dragonite", "Expedition Base Set", "9/165")];
    const sibling = await holoSibling("ecard1-9");
    assert.ok(sibling);
    assert.equal(sibling.key, "holofoil");
    assert.equal(sibling.market, 450);
    assert.equal(sibling.currency, "USD");
  });

  it("matches the same Pokémon with a trailing finish marker", async () => {
    rowsFor = () => [foilRow(1004, "Dragonite (Holofoil)", "Expedition Base Set", "9/165")];
    const sibling = await holoSibling("ecard1-9");
    assert.ok(sibling);
    assert.equal(sibling.market, 450);
  });

  it("still rejects a same-name product with the wrong number", async () => {
    rowsFor = () => [foilRow(1005, "Dragonite", "Expedition Base Set", "43/165")];
    assert.equal(await holoSibling("ecard1-9"), null);
  });

  it("finds a Japanese card by its English alias in the Pokemon Japan line", async () => {
    queriedLines.length = 0;
    queriedQs.length = 0;
    rowsFor = (line) =>
      line === "pokemon-japan" ? [foilRow(1006, "Karen's Umbreon", "Pokémon Card VS", "091/141")] : [];
    const sibling = await holoSibling("ja-VS1-091");
    assert.ok(sibling);
    assert.equal(sibling.market, 450);
    assert.equal(queriedLines[0], "pokemon-japan");
    assert.ok(queriedQs.some((q) => q.includes("Karen's Umbreon") && q.includes("Pokémon Card VS")));
    assert.ok(queriedQs.every((q) => !q.includes("カレン")));
  });
});
