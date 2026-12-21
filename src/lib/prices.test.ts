import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { quotesFor } from "./prices";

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
