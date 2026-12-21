import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  buildAskPrompt,
  cardQueryFromQuestion,
  detectPsaQuestion,
  parseBotSort,
  parseGradeAsk,
  resolveCardQuery,
  runAsk,
  runCardDetail,
  runCardLookup,
  runListingsLookup,
  soldPrintSlug,
  sortListingsForBot,
  type BotCardDetail,
} from "./discord-commands";
import type { GeminiResult } from "./gemini";
import type { Print } from "./prints";
import type { Listing } from "./types";

// Discord bot command logic (slice 2: /listings + /card). The resolver
// tests use the real catalog; the eBay test runs unconfigured so no
// network is involved.

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    title: "Karen's Umbreon PSA 8",
    url: "https://www.ebay.com/itm/1",
    image: null,
    price: 100,
    currency: "USD",
    bids: null,
    endsAt: null,
    listedAt: null,
    shipping: null,
    condition: null,
    itemId: "item-1",
    ...overrides,
  };
}

describe("parseGradeAsk", () => {
  it("parses company + grade", () => {
    assert.deepEqual(parseGradeAsk("PSA 8"), { company: "PSA", grade: "8" });
    assert.deepEqual(parseGradeAsk("BGS 9.5"), { company: "BGS", grade: "9.5" });
    assert.deepEqual(parseGradeAsk("PSA8"), { company: "PSA", grade: "8" });
  });

  it("a bare number means PSA", () => {
    assert.deepEqual(parseGradeAsk("8"), { company: "PSA", grade: "8" });
  });

  it("raw stays raw", () => {
    assert.equal(parseGradeAsk("raw"), "raw");
    assert.equal(parseGradeAsk("RAW"), "raw");
  });

  it("empty or unparseable is null", () => {
    assert.equal(parseGradeAsk(""), null);
    assert.equal(parseGradeAsk("banana"), null);
    assert.equal(parseGradeAsk(8), null);
    assert.equal(parseGradeAsk("PSA 8 BGS 9"), null);
  });
});

describe("parseBotSort", () => {
  it("accepts the two sorts and nothing else", () => {
    assert.equal(parseBotSort("newest"), "newest");
    assert.equal(parseBotSort("ending-soonest"), "ending-soonest");
    assert.equal(parseBotSort("banana"), null);
    assert.equal(parseBotSort(undefined), null);
  });
});

describe("sortListingsForBot", () => {
  it("newest first by listed date, dateless last", () => {
    const rows = [
      listing({ itemId: "a", listedAt: "2026-12-21T10:00:00.000Z" }),
      listing({ itemId: "b", listedAt: null }),
      listing({ itemId: "c", listedAt: "2026-12-21T12:00:00.000Z" }),
    ];
    assert.deepEqual(
      sortListingsForBot(rows, "newest").map((row) => row.itemId),
      ["c", "a", "b"],
    );
  });

  it("ending-soonest by end date, dateless last", () => {
    const rows = [
      listing({ itemId: "a", endsAt: "2026-12-22T10:00:00.000Z" }),
      listing({ itemId: "b", endsAt: null }),
      listing({ itemId: "c", endsAt: "2026-12-21T10:00:00.000Z" }),
    ];
    assert.deepEqual(
      sortListingsForBot(rows, "ending-soonest").map((row) => row.itemId),
      ["c", "a", "b"],
    );
  });
});

describe("resolveCardQuery", () => {
  it("matches a full card name", () => {
    const resolved = resolveCardQuery("Karen's Umbreon");
    assert.equal(resolved.status, "matched");
    assert.equal(resolved.card?.id, "ja-VS1-091");
  });

  it("is ambiguous for a bare species with many prints", () => {
    const resolved = resolveCardQuery("Umbreon");
    assert.equal(resolved.status, "ambiguous");
    assert.equal(resolved.card, null);
    assert.equal(resolved.alternatives.length, 3);
  });

  it("carries the finish even when ambiguous", () => {
    const resolved = resolveCardQuery("Rayquaza ex reverse holo");
    assert.equal(resolved.finish, "reverse");
  });

  it("reads holo and reverse holo off a bare species", () => {
    assert.equal(resolveCardQuery("Charizard reverse holo").finish, "reverse");
    assert.equal(resolveCardQuery("Charizard holo").finish, "holo");
  });

  it("is unmatched for gibberish", () => {
    const resolved = resolveCardQuery("zzzqqqx");
    assert.equal(resolved.status, "unmatched");
    assert.equal(resolved.card, null);
    assert.deepEqual(resolved.alternatives, []);
  });
});

describe("soldPrintSlug", () => {
  const prints: Print[] = [
    { cardId: "base1-4", variantKey: "Normal", slug: "normal", label: "Normal", edition: null, finish: "normal" },
    { cardId: "base1-4", variantKey: "1stEditionHolofoil", slug: "1st-edition-holo", label: "1st Edition Holo", edition: "first", finish: "holo" },
    { cardId: "base1-4", variantKey: "Holofoil", slug: "holo", label: "Holo", edition: null, finish: "holo" },
    { cardId: "base1-4", variantKey: "ReverseHolofoil", slug: "reverse-holo", label: "Reverse Holo", edition: null, finish: "reverse" },
  ];

  it("prefers the plain print with the requested finish", () => {
    assert.equal(soldPrintSlug(prints, "holo"), "holo");
    assert.equal(soldPrintSlug(prints, "reverse"), "reverse-holo");
  });

  it("falls back to the default normal print with no finish and no match", () => {
    assert.equal(soldPrintSlug(prints, null), "normal");
    assert.equal(soldPrintSlug(prints.filter((print) => print.finish !== "reverse"), "reverse"), "normal");
    assert.equal(soldPrintSlug([], "holo"), "normal");
  });
});

describe("detectPsaQuestion", () => {
  it("catches population questions", () => {
    assert.equal(detectPsaQuestion("what is the popcount of Rayquaza ex 039"), "popcount");
    assert.equal(detectPsaQuestion("what's the population of Charizard"), "popcount");
    assert.equal(detectPsaQuestion("what's the pop of Karen's Umbreon"), "popcount");
    assert.equal(detectPsaQuestion("how many PSA 10 Charizards are there"), "popcount");
    assert.equal(detectPsaQuestion("how many Charizards are graded PSA 10"), "popcount");
    assert.equal(detectPsaQuestion("how many PSA 8s are in the pop report"), "popcount");
  });

  it("catches cert and slab-photo questions", () => {
    assert.equal(detectPsaQuestion("cert 24311536"), "cert");
    assert.equal(detectPsaQuestion("look up certificate 12345678"), "cert");
    assert.equal(detectPsaQuestion("show me the slab photo"), "cert");
    assert.equal(detectPsaQuestion("what card is 180409820"), "cert");
  });

  it("leaves ordinary card questions alone", () => {
    assert.equal(detectPsaQuestion("what's Karen's Umbreon worth"), null);
    assert.equal(detectPsaQuestion("how much is Rayquaza ex 039"), null);
    assert.equal(detectPsaQuestion("is Charizard holo a good buy"), null);
    assert.equal(detectPsaQuestion("pop art Pikachu"), null);
  });
});

describe("cardQueryFromQuestion", () => {
  it("strips question scaffolding and keeps the card", () => {
    assert.equal(cardQueryFromQuestion("how much is Karen's Umbreon PSA 8 worth?"), "karen's umbreon psa 8");
    assert.equal(cardQueryFromQuestion("What's Rayquaza ex 039 reverse holo going for?"), "rayquaza ex 039 reverse holo");
    assert.equal(cardQueryFromQuestion("Karen's Umbreon"), "karen's umbreon");
  });

  it("is empty when no card is left", () => {
    assert.equal(cardQueryFromQuestion("what's it worth?"), "");
    assert.equal(cardQueryFromQuestion("how much?"), "");
  });
});

describe("buildAskPrompt", () => {
  const detail = (overrides: Partial<Extract<BotCardDetail, { ok: true }>> = {}): Extract<BotCardDetail, { ok: true }> => ({
    ok: true,
    card: {
      id: "ja-VS1-091",
      name: "Karen's Umbreon",
      setName: "Pokémon VS",
      number: "091",
      rarity: "Rare Holo",
      image: "https://images.pokemon.com/umbreon.png",
      url: "/card/ja-VS1-091",
      ebayUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon",
    },
    finish: "reverse",
    prints: [
      { cardId: "ja-VS1-091", variantKey: "Normal", slug: "normal", label: "Normal", edition: null, finish: "normal" },
      { cardId: "ja-VS1-091", variantKey: "Holofoil", slug: "holo", label: "Holo", edition: null, finish: "holo" },
      { cardId: "ja-VS1-091", variantKey: "ReverseHolofoil", slug: "reverse-holo", label: "Reverse Holo", edition: null, finish: "reverse" },
    ],
    requestedPrint: { cardId: "ja-VS1-091", variantKey: "ReverseHolofoil", slug: "reverse-holo", label: "Reverse Holo", edition: null, finish: "reverse" },
    market: { configured: true, count: 12, min: 45, max: 120.5, searchUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon" },
    sold: { medianCents: 15250, saleCount: 6, day: "2026-12-20" },
    ...overrides,
  });

  it("grounds the answer in Charsi data only — no PSA data anywhere", () => {
    const prompt = buildAskPrompt("how much is Karen's Umbreon reverse holo worth?", detail());
    assert.match(prompt, /Karen's Umbreon — Pokémon VS #091 · Rare Holo/);
    assert.match(prompt, /Reverse Holo \(asked about\)/);
    assert.match(prompt, /12 live listings, \$45\.00 – \$120\.50/);
    assert.match(prompt, /median \$152\.50 across 6 sales, as of 2026-12-20/);
    assert.match(prompt, /Question: how much is Karen's Umbreon reverse holo worth\?/);
    assert.doesNotMatch(prompt, /population/i);
    assert.doesNotMatch(prompt, /cert/i);
    assert.doesNotMatch(prompt, /slab/i);
  });

  it("says so when the data is empty", () => {
    const prompt = buildAskPrompt(
      "how much is it worth?",
      detail({ finish: null, requestedPrint: null, prints: [], market: { configured: false, count: 0, min: null, max: null, searchUrl: "" }, sold: null }),
    );
    assert.match(prompt, /eBay isn't connected/);
    assert.match(prompt, /no recent sold data/);
  });
});

describe("runAsk unconfigured", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    delete process.env.SCRYDEX_API_KEY;
    delete process.env.SCRYDEX_TEAM_ID;
    delete process.env.SOLDCOMPS_API_KEY;
    globalThis.fetch = (async () => {
      throw new Error("must not fetch when unconfigured");
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  function mockAsk(answer: string, seen: { prompt: string | null }): (prompt: string) => Promise<GeminiResult> {
    return async (prompt: string) => {
      seen.prompt = prompt;
      return { ok: true, text: answer };
    };
  }

  it("answers from Charsi data with a mocked model", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const result = await runAsk("how much is Karen's Umbreon PSA 8 worth?", { ask: mockAsk("About $150 based on recent sales.", seen) });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.card.id, "ja-VS1-091");
      assert.equal(result.answer, "About $150 based on recent sales.");
      assert.match(seen.prompt ?? "", /Karen's Umbreon/);
      assert.doesNotMatch(seen.prompt ?? "", /population/i);
    }
  });

  it("carries the finish through to the detail", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const result = await runAsk("how much is Karen's Umbreon reverse holo worth?", { ask: mockAsk("About $150.", seen) });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.detail.finish, "reverse");
  });

  it("ambiguous never calls the model", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const result = await runAsk("Umbreon", { ask: mockAsk("About $150.", seen) });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "ambiguous");
    assert.equal(seen.prompt, null);
  });

  it("unmatched and card-less questions never call the model", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const unmatched = await runAsk("zzzqqqx", { ask: mockAsk("About $150.", seen) });
    assert.equal(unmatched.ok, false);
    if (!unmatched.ok) assert.equal(unmatched.reason, "unmatched");
    const cardless = await runAsk("what's it worth?", { ask: mockAsk("About $150.", seen) });
    assert.equal(cardless.ok, false);
    if (!cardless.ok) assert.equal(cardless.reason, "unmatched");
    assert.equal(seen.prompt, null);
  });

  it("passes Gemini failures through without inventing an answer", async () => {
    const missing = await runAsk("how much is Karen's Umbreon worth?", { ask: async () => ({ ok: false, reason: "missing-key" as const }) });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.reason, "missing-key");
    const limited = await runAsk("how much is Karen's Umbreon worth?", { ask: async () => ({ ok: false, reason: "rate-limited" as const }) });
    assert.equal(limited.ok, false);
    if (!limited.ok) assert.equal(limited.reason, "rate-limited");
  });

  it("PSA questions bypass the model entirely", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const pop = await runAsk("what's the popcount of Rayquaza ex 039?", { ask: mockAsk("About $150.", seen) });
    assert.equal(pop.ok, false);
    if (!pop.ok) {
      assert.equal(pop.reason, "psa");
      if (pop.reason === "psa") assert.equal(pop.psaKind, "popcount");
    }
    const cert = await runAsk("cert 24311536", { ask: mockAsk("About $150.", seen) });
    assert.equal(cert.ok, false);
    if (!cert.ok) {
      assert.equal(cert.reason, "psa");
      if (cert.reason === "psa") assert.equal(cert.psaKind, "cert");
    }
    assert.equal(seen.prompt, null);
  });
});

describe("runCardLookup", () => {
  it("returns the card summary for a match", () => {
    const result = runCardLookup("Rayquaza ex 039");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.card.id, "np-39");
      assert.equal(result.card.name, "Rayquaza ex");
      assert.equal(result.card.url, "/card/np-39");
      assert.match(result.card.ebayUrl, /ebay\.com/);
    }
  });

  it("returns unmatched for gibberish", () => {
    const result = runCardLookup("zzzqqqx");
    assert.equal(result.ok, false);
  });
});

describe("runListingsLookup unconfigured", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    globalThis.fetch = (async () => {
      throw new Error("must not fetch when unconfigured");
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("returns configured:false without calling eBay", async () => {
    const result = await runListingsLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, "newest");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.configured, false);
      assert.deepEqual(result.listings, []);
    }
  });
});

describe("runCardDetail unconfigured", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    delete process.env.SCRYDEX_API_KEY;
    delete process.env.SCRYDEX_TEAM_ID;
    delete process.env.SOLDCOMPS_API_KEY;
    globalThis.fetch = (async () => {
      throw new Error("must not fetch when unconfigured");
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("returns the card with empty market, prints, and solds — never a failed answer", async () => {
    const result = await runCardDetail("Rayquaza ex 039");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.card.id, "np-39");
      assert.equal(result.finish, null);
      assert.deepEqual(result.prints, []);
      assert.equal(result.requestedPrint, null);
      assert.equal(result.market.configured, false);
      assert.equal(result.market.count, 0);
      assert.equal(result.sold, null);
    }
  });

  it("carries the finish through to the detail", async () => {
    const result = await runCardDetail("Karen's Umbreon reverse holo");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.card.id, "ja-VS1-091");
      assert.equal(result.finish, "reverse");
    }
  });

  it("carries the finish on the ambiguous failure branch", async () => {
    const result = await runCardDetail("Umbreon reverse holo");
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.finish, "reverse");
  });
});
