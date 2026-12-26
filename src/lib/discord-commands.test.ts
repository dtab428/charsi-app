import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  buildAskPrompt,
  cardQueryFromQuestion,
  detectPsaQuestion,
  effectiveSoldGrade,
  estimatePriceRange,
  fallbackAskAnswer,
  houseRowFromPriceSale,
  lastsoldPrintSlug,
  mergeLastsoldRows,
  parseBotGrader,
  parseBotSort,
  parseGradeAsk,
  resolveCardQuery,
  runAsk,
  runCardDetail,
  runCardDetailForCard,
  runCardLookup,
  runLastsoldLookup,
  runListingsLookup,
  runPriceLookup,
  soldPrintSlug,
  soldQueryForLastsold,
  sortListingsForBot,
  type BotCardDetail,
  type BotSoldRow,
  type LastsoldDeps,
} from "./discord-commands";
import type { PriceSaleRow } from "./price-history";
import { getCatalog, toPublic } from "./catalog";
import type { GeminiResult } from "./gemini";
import type { SoldCompsResult } from "./soldcomps";
import type { Print } from "./prints";
import type { Listing } from "./types";
import type { CollectionEntry } from "./collection-store";
import type { AlertStore, WatchStore } from "./discord-watch";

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

describe("lastsoldPrintSlug", () => {
  const holoOnly: Print[] = [
    { cardId: "ja-VS1-091", variantKey: "Holofoil", slug: "holo", label: "Holo", edition: null, finish: "holo" },
  ];
  const withNormal: Print[] = [
    { cardId: "base1-4", variantKey: "Normal", slug: "normal", label: "Normal", edition: null, finish: "normal" },
    { cardId: "base1-4", variantKey: "1stEditionHolofoil", slug: "1st-edition-holo", label: "1st Edition Holo", edition: "first", finish: "holo" },
    { cardId: "base1-4", variantKey: "Holofoil", slug: "holo", label: "Holo", edition: null, finish: "holo" },
    { cardId: "base1-4", variantKey: "ReverseHolofoil", slug: "reverse-holo", label: "Reverse Holo", edition: null, finish: "reverse" },
  ];

  it("a holo-only card with no finish asked queries its holo print, never non-holo", () => {
    assert.equal(lastsoldPrintSlug(holoOnly, null), "holo");
  });

  it("a card with a normal print keeps the non-holo default, so holo copies do not match", () => {
    assert.equal(lastsoldPrintSlug(withNormal, null), "normal");
  });

  it("an explicitly asked finish prefers the plain matching print", () => {
    assert.equal(lastsoldPrintSlug(withNormal, "holo"), "holo");
    assert.equal(lastsoldPrintSlug(withNormal, "reverse"), "reverse-holo");
  });

  it("an explicitly asked finish with no matching print names the finish itself, not another print", () => {
    assert.equal(lastsoldPrintSlug(holoOnly, "reverse"), "reverse");
    assert.equal(lastsoldPrintSlug(holoOnly, "normal"), "normal");
    assert.equal(lastsoldPrintSlug(withNormal.filter((print) => print.finish !== "reverse"), "reverse"), "reverse");
  });

  it("no prints and no finish asked is null — the query omits the finish term rather than guessing", () => {
    assert.equal(lastsoldPrintSlug([], null), null);
    assert.equal(lastsoldPrintSlug([], "holo"), "holo");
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

  it("a Gemini call that never returns degrades to the data summary instead of hanging", async () => {
    const started = Date.now();
    const result = await runAsk("how much is Karen's Umbreon PSA 8 worth?", { ask: () => new Promise<GeminiResult>(() => {}) });
    const elapsed = Date.now() - started;
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.degraded, true);
      assert.match(result.answer, /Karen's Umbreon/);
      assert.match(result.answer, /eBay isn't connected right now/);
      assert.match(result.answer, /No recent sold data on file/);
    }
    assert.ok(elapsed >= 4000, `returned suspiciously fast at ${elapsed}ms — the deadline may not have been exercised`);
    assert.ok(elapsed < 9000, `took ${elapsed}ms — the deadline did not bound the call`);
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

describe("fallbackAskAnswer", () => {
  function detailFixture(overrides: Partial<Extract<BotCardDetail, { ok: true }>> = {}): Extract<BotCardDetail, { ok: true }> {
    return {
      ok: true,
      card: {
        id: "ja-VS1-091",
        name: "Karen's Umbreon",
        setName: "Pokémon VS",
        number: "091",
        rarity: "Rare Holo",
        image: null,
        url: "/card/ja-VS1-091",
        ebayUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon",
      },
      finish: null,
      prints: [],
      requestedPrint: null,
      market: { configured: false, count: 0, min: null, max: null, searchUrl: "" },
      sold: null,
      ...overrides,
    };
  }

  it("summarizes the live range and sold median without the model", () => {
    const answer = fallbackAskAnswer(
      detailFixture({
        market: { configured: true, count: 12, min: 120.5, max: 140, searchUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon" },
        sold: { medianCents: 150000, saleCount: 6, day: "2026-12-20" },
      }),
    );
    assert.match(answer, /Karen's Umbreon — Pokémon VS #091 · Rare Holo\./);
    assert.match(answer, /Live eBay: 12 listings, \$120\.50 – \$140\.00\./);
    assert.match(answer, /Recent sales: median \$1,500 across 6 sales\./);
  });

  it("says plainly when there is nothing to summarize", () => {
    const answer = fallbackAskAnswer(detailFixture());
    assert.match(answer, /eBay isn't connected right now/);
    assert.match(answer, /No recent sold data on file/);
  });
});

describe("runCardDetail deadline", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    delete process.env.SCRYDEX_API_KEY;
    delete process.env.SCRYDEX_TEAM_ID;
    delete process.env.SOLDCOMPS_API_KEY;
    // The first fetch hangs 6s (past the 5s stage deadline); later
    // ones answer immediately so the background feed drains instead
    // of stalling the test process.
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 6000));
      return { ok: true, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("a hanging price feed degrades to empty prints instead of stalling /card", async () => {
    // A card no other detail test touches, so quotesFor can't answer
    // from the 20s miss cache — the hanging fetch must be exercised.
    const catalog = getCatalog();
    const raw = catalog.cards.find((card) => card.id !== "np-39" && card.id !== "ja-VS1-091");
    assert.ok(raw, "expected a third card in the catalog");
    const card = toPublic(catalog, raw);
    const started = Date.now();
    const result = await runCardDetailForCard(card, null);
    const elapsed = Date.now() - started;
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.prints, []);
      assert.equal(result.market.configured, false);
      assert.equal(result.sold, null);
    }
    assert.ok(elapsed >= 4000, `returned suspiciously fast at ${elapsed}ms — the deadline may not have been exercised`);
    assert.ok(elapsed < 9000, `took ${elapsed}ms — the deadline did not bound the call`);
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

describe("parseBotGrader", () => {
  it("accepts PSA, BGS, CGC case-insensitively", () => {
    assert.equal(parseBotGrader("PSA"), "PSA");
    assert.equal(parseBotGrader("bgs"), "BGS");
    assert.equal(parseBotGrader(" Cgc "), "CGC");
  });

  it("rejects anything else", () => {
    assert.equal(parseBotGrader("TAG"), null);
    assert.equal(parseBotGrader(""), null);
    assert.equal(parseBotGrader(undefined), null);
    assert.equal(parseBotGrader(8), null);
  });
});

describe("effectiveSoldGrade", () => {
  it("a grader overrides the grade's company", () => {
    assert.deepEqual(effectiveSoldGrade({ company: "PSA", grade: "8" }, "BGS"), { company: "BGS", grade: "8" });
  });

  it("no grader keeps the grade", () => {
    assert.deepEqual(effectiveSoldGrade({ company: "PSA", grade: "8" }, null), { company: "PSA", grade: "8" });
  });

  it("raw and null pass through untouched", () => {
    assert.equal(effectiveSoldGrade("raw", "BGS"), "raw");
    assert.equal(effectiveSoldGrade(null, "BGS"), null);
  });
});

describe("soldQueryForLastsold", () => {
  const resolved = resolveCardQuery("Karen's Umbreon");
  if (!resolved.card) throw new Error("Karen's Umbreon is missing from the catalog");
  const card = resolved.card;

  it("a graded ask queries the company + grade", () => {
    assert.match(soldQueryForLastsold(card, "normal", { company: "PSA", grade: "8" }, null), /"PSA 8"/);
  });

  it("a grader overrides the company in the query", () => {
    const query = soldQueryForLastsold(card, "normal", { company: "PSA", grade: "8" }, "BGS");
    assert.match(query, /"BGS 8"/);
    assert.doesNotMatch(query, /"PSA 8"/);
  });

  it("a bare grader queries the company only", () => {
    const query = soldQueryForLastsold(card, "normal", null, "CGC");
    assert.match(query, /"CGC"/);
    assert.doesNotMatch(query, /"CGC \d/);
  });

  it("no grade and no grader is the raw query", () => {
    assert.match(soldQueryForLastsold(card, "normal", null, null), /-psa -cgc -bgs -lot/);
  });

  it("raw wins over a grader — never a graded query for an ungraded ask", () => {
    const query = soldQueryForLastsold(card, "normal", "raw", "BGS");
    assert.match(query, /-psa -cgc -bgs -lot/);
    assert.doesNotMatch(query, /"BGS"/);
  });

  it("a null print slug omits the finish term instead of asserting one", () => {
    assert.equal(soldQueryForLastsold(card, null, { company: "PSA", grade: "8" }, null), `Karen's Umbreon Pokémon Card VS 091/141 "PSA 8"`);
    assert.equal(soldQueryForLastsold(card, null, null, null), "Karen's Umbreon Pokémon Card VS 091/141 -psa -cgc -bgs -lot");
  });

  it("a holo print slug names holo for the graded Karen's Umbreon query", () => {
    assert.equal(
      soldQueryForLastsold(card, "holo", { company: "PSA", grade: "8" }, null),
      `Karen's Umbreon Pokémon Card VS 091/141 holo "PSA 8"`,
    );
  });
});

describe("estimatePriceRange", () => {
  it("both inputs bound the range", () => {
    assert.deepEqual(estimatePriceRange(150000, 120.5, 140), { kind: "range", lowCents: 12050, highCents: 150000 });
  });

  it("a sold median below the live range still bounds it", () => {
    assert.deepEqual(estimatePriceRange(90000, 120.5, 140), { kind: "range", lowCents: 12050, highCents: 90000 });
  });

  it("sold-only is a single value", () => {
    assert.deepEqual(estimatePriceRange(150000, null, null), { kind: "single", cents: 150000 });
  });

  it("live-only is the live range", () => {
    assert.deepEqual(estimatePriceRange(null, 120.5, 140), { kind: "range", lowCents: 12050, highCents: 14000 });
  });

  it("neither is no estimate", () => {
    assert.deepEqual(estimatePriceRange(null, null, null), { kind: "none" });
  });

  it("a one-sided live range is no estimate", () => {
    assert.deepEqual(estimatePriceRange(null, 120.5, null), { kind: "none" });
  });
});

function soldResult(overrides: Partial<Extract<SoldCompsResult, { configured: true }>> = {}): Extract<SoldCompsResult, { configured: true }> {
  return {
    configured: true,
    medianCents: 150000,
    p25Cents: 120000,
    p75Cents: 180000,
    count: 6,
    items: [
      { itemId: "1", title: "Karen's Umbreon PSA 8", priceCents: 160000, soldAt: "2026-12-20T10:00:00.000Z", url: "https://www.ebay.com/itm/1", flags: [], bestOfferAccepted: false },
      { itemId: "2", title: "Karen's Umbreon PSA 8", priceCents: 150000, soldAt: "2026-12-18T10:00:00.000Z", url: "https://www.ebay.com/itm/2", flags: [], bestOfferAccepted: false },
      { itemId: "3", title: "Karen's Umbreon PSA 8 lot of 2", priceCents: 90000, soldAt: "2026-12-17T10:00:00.000Z", url: "https://www.ebay.com/itm/3", flags: ["lot"], bestOfferAccepted: false },
      { itemId: "4", title: "Karen's Umbreon PSA 8", priceCents: null, soldAt: "2026-12-16T10:00:00.000Z", url: "https://www.ebay.com/itm/4", flags: [], bestOfferAccepted: false },
    ],
    ...overrides,
  };
}

function soldMock(result: SoldCompsResult): { deps: LastsoldDeps; calls: { query: string; limit: number }[] } {
  const calls: { query: string; limit: number }[] = [];
  return {
    calls,
    deps: {
      fetchSold: async (query: string, limit: number) => {
        calls.push({ query, limit });
        return result;
      },
    },
  };
}

describe("runLastsoldLookup", () => {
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

  it("returns the newest real sales with the stats median, one lookup", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runLastsoldLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, null, deps);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.limit, 5);
    assert.match(calls[0]?.query ?? "", /"PSA 8"/);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.configured, true);
      assert.equal(result.medianCents, 150000);
      assert.equal(result.saleCount, 6);
      assert.equal(result.sales.length, 2);
      assert.equal(result.sales[0]?.priceCents, 160000);
      assert.equal(result.sales[0]?.source, "eBay");
      assert.equal(result.sales[1]?.priceCents, 150000);
    }
  });

  it("a grader overrides the grade's company in the query", async () => {
    const { deps, calls } = soldMock(soldResult());
    await runLastsoldLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, "BGS", deps);
    assert.match(calls[0]?.query ?? "", /"BGS 8"/);
    assert.doesNotMatch(calls[0]?.query ?? "", /"PSA 8"/);
  });

  it("a bare grader queries that grader at any grade", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runLastsoldLookup("Karen's Umbreon", null, "CGC", deps);
    assert.match(calls[0]?.query ?? "", /"CGC"/);
    assert.doesNotMatch(calls[0]?.query ?? "", /"CGC \d/);
    assert.equal(result.ok, true);
  });

  it("a grade typed in the card text is read when the grade option is blank", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runLastsoldLookup("Karen's Umbreon psa 8", null, null, deps);
    // No prints reach the lookup in tests (the feed is stubbed out),
    // so the finish term is omitted rather than guessed.
    assert.equal(calls[0]?.query, `Karen's Umbreon Pokémon Card VS 091/141 "PSA 8"`);
    assert.doesNotMatch(calls[0]?.query ?? "", /non-holo/);
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.grade, { company: "PSA", grade: "8" });
  });

  it("the grade option wins over a grade typed in the card text", async () => {
    const { deps, calls } = soldMock(soldResult());
    await runLastsoldLookup("Karen's Umbreon psa 8", { company: "BGS", grade: "9" }, null, deps);
    assert.match(calls[0]?.query ?? "", /"BGS 9"/);
    assert.doesNotMatch(calls[0]?.query ?? "", /"PSA 8"/);
  });

  it("a grader option overrides the company of a grade typed in the card text", async () => {
    const { deps, calls } = soldMock(soldResult());
    await runLastsoldLookup("Karen's Umbreon psa 8", null, "BGS", deps);
    assert.match(calls[0]?.query ?? "", /"BGS 8"/);
    assert.doesNotMatch(calls[0]?.query ?? "", /"PSA 8"/);
  });

  it("no grade anywhere is the raw query with no guessed finish term", async () => {
    const { deps, calls } = soldMock(soldResult());
    await runLastsoldLookup("Karen's Umbreon", null, null, deps);
    assert.equal(calls[0]?.query, "Karen's Umbreon Pokémon Card VS 091/141 -psa -cgc -bgs -lot");
    assert.doesNotMatch(calls[0]?.query ?? "", /non-holo/);
  });

  it("empty solds is an honest empty answer, never a fabricated price", async () => {
    const { deps } = soldMock({ configured: true, medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [] });
    const result = await runLastsoldLookup("Karen's Umbreon", null, null, deps);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.sales, []);
      assert.equal(result.medianCents, null);
      assert.equal(result.saleCount, 0);
    }
  });

  it("unconfigured SoldComps degrades to configured:false", async () => {
    const { deps } = soldMock({ configured: false });
    const result = await runLastsoldLookup("Karen's Umbreon", null, null, deps);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.configured, false);
  });

  it("a credit-guard block degrades to stored-only with configured:true and creditBlocked:true (Dec 25)", async () => {
    const { deps } = soldMock({ configured: true, medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [], blocked: true });
    const result = await runLastsoldLookup("Karen's Umbreon", null, null, deps);
    assert.equal(result.ok, true);
    if (result.ok) {
      // The key is set — the budget is spent, not the connection down.
      assert.equal(result.configured, true);
      assert.equal(result.creditBlocked, true);
      assert.deepEqual(result.sales, []);
      assert.equal(result.medianCents, null);
    }
  });

  it("an ambiguous card never calls SoldComps", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runLastsoldLookup("Charizard", null, null, deps);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "ambiguous");
      assert.ok(result.alternatives.length > 0);
    }
    assert.equal(calls.length, 0);
  });

  it("an unmatched card never calls SoldComps", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runLastsoldLookup("zzzqqqx", null, null, deps);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });
});

// Slice 18: stored house + Charsi rows merge into /lastsold.
describe("houseRowFromPriceSale + mergeLastsoldRows", () => {
  function storedRow(overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
    return {
      itemId: "goldin:a1:7",
      printKey: "VS1-091::normal",
      gradeScope: "PSA-8",
      cardId: "VS1-091",
      priceCents: 120_000,
      soldAt: "2026-12-19T12:00:00Z",
      marketplace: "goldin",
      source: "goldin",
      url: "https://goldin.co/item/1",
      title: "Karen's Umbreon PSA 8",
      ...overrides,
    };
  }

  function ebayRow(overrides: Partial<BotSoldRow> = {}): BotSoldRow {
    return {
      priceCents: 160_000,
      soldAt: "2026-12-20T10:00:00Z",
      title: "Karen's Umbreon PSA 8",
      url: "https://www.ebay.com/itm/1",
      source: "eBay",
      grade: { company: "PSA", grade: "8" },
      ...overrides,
    };
  }

  it("maps each house source to its label and skips eBay/soldcomps rows", () => {
    assert.equal(houseRowFromPriceSale(storedRow(), { company: "PSA", grade: "8" })?.source, "Goldin");
    assert.equal(houseRowFromPriceSale(storedRow({ source: "fanatics", marketplace: "fanatics" }), null)?.source, "Fanatics");
    assert.equal(houseRowFromPriceSale(storedRow({ source: "heritage", marketplace: "heritage" }), null)?.source, "Heritage");
    assert.equal(houseRowFromPriceSale(storedRow({ source: "charsi_internal", marketplace: "charsi", itemId: "charsi:ord_1" }), null)?.source, "Charsi");
    assert.equal(houseRowFromPriceSale(storedRow({ source: "soldcomps", marketplace: "ebay" }), null), null);
    assert.equal(houseRowFromPriceSale(storedRow({ source: "ebay", marketplace: "ebay" }), null), null);
    assert.equal(houseRowFromPriceSale(storedRow({ priceCents: 0 }), null), null);
  });

  it("merges newest first, caps at 5, and never double-counts one sale", () => {
    const rows = mergeLastsoldRows(
      [ebayRow(), ebayRow({ priceCents: 150_000, soldAt: "2026-12-18T10:00:00Z", url: "https://www.ebay.com/itm/2" })],
      [
        houseRowFromPriceSale(storedRow(), { company: "PSA", grade: "8" }) as BotSoldRow,
        houseRowFromPriceSale(storedRow({ source: "charsi_internal", marketplace: "charsi", itemId: "charsi:ord_1", priceCents: 110_000, soldAt: "2026-12-21T10:00:00Z", url: null, title: "Karen's Umbreon PSA 8" }), null) as BotSoldRow,
        // Same URL as the eBay row: the same sale twice — the live one wins.
        houseRowFromPriceSale(storedRow({ url: "https://www.ebay.com/itm/1" }), null) as BotSoldRow,
      ],
      5,
    );
    assert.equal(rows.length, 4);
    assert.equal(rows[0]?.source, "Charsi");
    assert.equal(rows[0]?.priceCents, 110_000);
    assert.equal(rows[1]?.source, "eBay");
    assert.equal(rows[2]?.source, "Goldin");
    assert.equal(rows[3]?.source, "eBay");
  });

  it("stored rows never leak in when the lookup names no print", async () => {
    // In tests the feed reports no prints, so the slug is null and the
    // stored merge is skipped — a stored row must not appear.
    const { deps } = soldMock(soldResult());
    const stored: PriceSaleRow[] = [storedRow()];
    const result = await runLastsoldLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, null, {
      ...deps,
      fetchStoredSales: async () => stored,
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.houseSources, []);
      assert.ok(result.sales.every((sale) => sale.source === "eBay"));
    }
  });
});

describe("runPriceLookup", () => {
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

  it("estimates from the sold median when listings are unconfigured, one sold lookup", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runPriceLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, deps);
    assert.equal(calls.length, 1);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.estimate, { kind: "single", cents: 150000 });
      assert.equal(result.lastsold.medianCents, 150000);
      assert.equal(result.lastsold.saleCount, 6);
      assert.equal(result.market.configured, false);
    }
  });

  it("no solds and no listings means no estimate", async () => {
    const { deps } = soldMock({ configured: true, medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [] });
    const result = await runPriceLookup("Karen's Umbreon", null, deps);
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.estimate, { kind: "none" });
  });

  it("a grade typed in the card text reaches the sold lookup", async () => {
    const { deps, calls } = soldMock(soldResult());
    await runPriceLookup("Karen's Umbreon psa 8", null, deps);
    assert.match(calls[0]?.query ?? "", /"PSA 8"/);
  });

  it("an ambiguous card never looks anything up", async () => {
    const { deps, calls } = soldMock(soldResult());
    const result = await runPriceLookup("Charizard", null, deps);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });
});

describe("runAsk favorite intents (slice 5)", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    globalThis.fetch = (async () => {
      throw new Error("must not fetch when unconfigured");
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  function memoryStores(): {
    watchStore: WatchStore;
    alertStore: AlertStore;
    entries: () => CollectionEntry[];
    alertsOn: () => boolean;
  } {
    let entries: CollectionEntry[] = [];
    let alertsEnabled = false;
    let seq = 0;
    return {
      watchStore: {
        list: async () => [...entries],
        add: async (_userId, entry) => {
          const match = entries.find(
            (current) =>
              current.cardId === entry.cardId &&
              current.kind === entry.kind &&
              current.company === entry.company &&
              current.grade === entry.grade,
          );
          if (!match) entries.push({ ...entry, quantity: 1, id: `entry-${++seq}`, addedAt: seq });
          return [...entries];
        },
        remove: async (_userId, id) => {
          entries = entries.filter((entry) => entry.id !== id);
          return [...entries];
        },
      },
      alertStore: {
        get: async () => (alertsEnabled ? { email: null, enabled: true, channel: "discord" as const } : null),
        ensureEnabled: async () => {
          alertsEnabled = true;
          return { email: null, enabled: true, channel: "discord" as const };
        },
        set: async (_userId, input) => {
          alertsEnabled = input.enabled;
          return { email: null, enabled: input.enabled, channel: input.channel };
        },
      },
      entries: () => entries,
      alertsOn: () => alertsEnabled,
    };
  }

  function mockAsk(seen: { prompt: string | null }): (prompt: string) => Promise<GeminiResult> {
    return async (prompt: string) => {
      seen.prompt = prompt;
      return { ok: true, text: "About $150 based on recent sales." };
    };
  }

  it("favorites the card deterministically and never calls the model", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const stores = memoryStores();
    const result = await runAsk("favorite Karen's Umbreon PSA 8", {
      ask: mockAsk(seen),
      userId: "123456789012345678",
      watchStore: stores.watchStore,
      alertStore: stores.alertStore,
    });
    assert.equal(seen.prompt, null);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.favoriteAction, "favorite");
      assert.match(result.answer, /Added Karen's Umbreon · PSA 8 to your wishlist/);
    }
    assert.equal(stores.entries().length, 1);
    assert.equal(stores.entries()[0]?.kind, "graded");
    assert.equal(stores.entries()[0]?.grade, "8");
  });

  it("watches the card and turns alerts on, still without a model call", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const stores = memoryStores();
    const result = await runAsk("watch Karen's Umbreon", {
      ask: mockAsk(seen),
      userId: "123456789012345678",
      watchStore: stores.watchStore,
      alertStore: stores.alertStore,
    });
    assert.equal(seen.prompt, null);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.favoriteAction, "watch");
      assert.match(result.answer, /Watching Karen's Umbreon/);
    }
    assert.equal(stores.alertsOn(), true);
  });

  it("an ambiguous favorite intent asks for the exact name instead of guessing", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const stores = memoryStores();
    const result = await runAsk("favorite Umbreon", {
      ask: mockAsk(seen),
      userId: "123456789012345678",
      watchStore: stores.watchStore,
      alertStore: stores.alertStore,
    });
    assert.equal(seen.prompt, null);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "favorite-ambiguous");
    assert.equal(stores.entries().length, 0);
  });

  it("a favorite intent with no user cannot be written", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const stores = memoryStores();
    const result = await runAsk("favorite Karen's Umbreon", {
      ask: mockAsk(seen),
      watchStore: stores.watchStore,
      alertStore: stores.alertStore,
    });
    assert.equal(seen.prompt, null);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "favorite-no-user");
    assert.equal(stores.entries().length, 0);
  });

  it("a normal question still reaches the model", async () => {
    const seen: { prompt: string | null } = { prompt: null };
    const stores = memoryStores();
    const result = await runAsk("how much is Karen's Umbreon worth?", {
      ask: mockAsk(seen),
      userId: "123456789012345678",
      watchStore: stores.watchStore,
      alertStore: stores.alertStore,
    });
    assert.equal(result.ok, true);
    assert.notEqual(seen.prompt, null);
    assert.equal(stores.entries().length, 0);
  });
});
