import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { lowestAsk, readAskRequest } from "./asks";

// asks.ts had no Japan handling at all: every request searched the
// English "pokemon" line with language "English", so a Japanese card's
// lowest ask always came back null. Japanese cards must price from the
// "Pokemon Japan" line with language "Japanese"; English cards are
// unchanged.
describe("lowestAsk Japanese pricing", () => {
  const realFetch = globalThis.fetch;
  const seen: { line: string[]; language: string[]; q: string }[] = [];
  // One fixture per product line, so a cross-line cache leak shows up
  // as the wrong amount.
  const pricesByLine: Record<string, number> = { "pokemon-japan": 2000, pokemon: 150 };

  before(() => {
    globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      const line: string[] = body?.filters?.term?.productLineName ?? [];
      const language: string[] = body?.listingSearch?.filters?.term?.language ?? [];
      seen.push({ line, language, q: new URL(url).searchParams.get("q") ?? "" });
      const key = line[0] ?? "";
      const price = pricesByLine[key] ?? 0;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              results: [
                {
                  productId: 631878,
                  listings: [
                    // Cheaper, but the wrong condition and the wrong
                    // printing — the ask must ignore both.
                    { price: 100, condition: "Near Mint", printing: "Holofoil" },
                    { price: 500, condition: "Lightly Played", printing: "Normal" },
                    { price, condition: "Lightly Played", printing: "Holofoil" },
                  ],
                },
              ],
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  const japanese = { productId: 631878, name: "Karen's Umbreon", setName: "Pokémon Card VS", number: "091", printing: "holofoil", wear: "LP" as const, language: "ja" as const };
  // Same product id in both languages: the fixture prices by line, so
  // the language-scoped cache key is what keeps the two amounts apart.
  const english = { ...japanese, language: "en" as const };

  it("prices a Japanese card from the Pokemon Japan line in Japanese", async () => {
    const amount = await lowestAsk(japanese);
    assert.equal(amount, 2000);
    const call = seen.find((entry) => entry.q.includes("Karen"));
    assert.ok(call);
    assert.deepEqual(call.line, ["pokemon-japan"]);
    assert.deepEqual(call.language, ["Japanese"]);
  });

  it("leaves English pricing on the pokemon line in English", async () => {
    const amount = await lowestAsk(english);
    assert.equal(amount, 150);
    const call = seen.find((entry) => entry.line.includes("pokemon") && !entry.line.includes("pokemon-japan"));
    assert.ok(call);
    assert.deepEqual(call.line, ["pokemon"]);
    assert.deepEqual(call.language, ["English"]);
  });

  it("keeps the Japanese and English caches apart", async () => {
    assert.equal(await lowestAsk(japanese), 2000);
    assert.equal(await lowestAsk(english), 150);
  });
});

describe("readAskRequest language", () => {
  const base = { productId: 631878, name: "Karen's Umbreon", setName: "Pokémon Card VS", number: "091", printing: "holofoil", wear: "LP" };

  it("accepts ja", () => {
    assert.equal(readAskRequest({ ...base, language: "ja" })?.language, "ja");
  });

  it("defaults to en when language is absent", () => {
    assert.equal(readAskRequest(base)?.language, "en");
  });

  it("treats anything that is not ja as en", () => {
    assert.equal(readAskRequest({ ...base, language: "jp" })?.language, "en");
    assert.equal(readAskRequest({ ...base, language: "Japanese" })?.language, "en");
    assert.equal(readAskRequest({ ...base, language: 42 })?.language, "en");
  });

  it("still rejects a bad product", () => {
    assert.equal(readAskRequest({ ...base, language: "ja", productId: 0 }), null);
    assert.equal(readAskRequest({ ...base, language: "ja", name: "" }), null);
  });
});
