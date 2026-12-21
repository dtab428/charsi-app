import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ASK_FAILED,
  ASK_MISSING_KEY,
  ASK_RATE_LIMITED,
  SLASH_COMMANDS,
  buildAskBody,
  buildAskEmbed,
  buildCardEmbed,
  buildDisambiguationEmbeds,
  buildDisambiguationLabel,
  buildListingsEmbeds,
  buildNoMatchBody,
  buildPsaAskBody,
  decodeDisambiguationId,
  describeListingTiming,
  encodeAskDisambiguationId,
  encodeDisambiguationId,
  parseInteractionOptions,
} from "./discord-interactions";
import type { BotAskResult, BotCardDetail, BotListingsResult, CardSummary } from "./discord-commands";
import type { Print } from "./prints";
import type { Listing } from "./types";

// Discord interaction layer (slice 2: /listings + /card). Pure
// formatting and id encoding — no network, no token.

function summary(overrides: Partial<CardSummary> = {}): CardSummary {
  return {
    id: "ja-VS1-091",
    name: "Karen's Umbreon",
    setName: "Pokémon VS",
    number: "091",
    rarity: "Rare Holo",
    image: "https://images.pokemon.com/umbreon.png",
    url: "/card/ja-VS1-091",
    ebayUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon",
    ...overrides,
  };
}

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

describe("SLASH_COMMANDS", () => {
  it("registers listings, card, and ask with the right options", () => {
    assert.deepEqual(
      SLASH_COMMANDS.map((command) => command.name),
      ["listings", "card", "ask"],
    );
    const listings = SLASH_COMMANDS[0];
    assert.equal(listings?.options.find((option) => option.name === "card")?.required, true);
    assert.deepEqual(
      listings?.options.find((option) => option.name === "sort")?.choices?.map((choice) => choice.value),
      ["newest", "ending-soonest"],
    );
    const ask = SLASH_COMMANDS[2];
    assert.equal(ask?.options.find((option) => option.name === "question")?.required, true);
  });
});

describe("parseInteractionOptions", () => {
  it("pulls card, grade, sort out of the option list", () => {
    assert.deepEqual(
      parseInteractionOptions({
        options: [
          { name: "card", value: "Karen's Umbreon" },
          { name: "grade", value: "PSA 8" },
          { name: "sort", value: "ending-soonest" },
        ],
      }),
      { card: "Karen's Umbreon", grade: "PSA 8", sort: "ending-soonest", question: "" },
    );
  });

  it("pulls the ask question out of the option list", () => {
    assert.deepEqual(parseInteractionOptions({ options: [{ name: "question", value: "what's it worth?" }] }), {
      card: "",
      grade: undefined,
      sort: undefined,
      question: "what's it worth?",
    });
  });

  it("missing options are empty/undefined", () => {
    assert.deepEqual(parseInteractionOptions({}), { card: "", grade: undefined, sort: undefined, question: "" });
  });
});

function detail(overrides: Partial<Extract<BotCardDetail, { ok: true }>> = {}): Extract<BotCardDetail, { ok: true }> {
  const prints: Print[] = [
    { cardId: "ja-VS1-091", variantKey: "Normal", slug: "normal", label: "Normal", edition: null, finish: "normal" },
    { cardId: "ja-VS1-091", variantKey: "Holofoil", slug: "holo", label: "Holo", edition: null, finish: "holo" },
    { cardId: "ja-VS1-091", variantKey: "ReverseHolofoil", slug: "reverse-holo", label: "Reverse Holo", edition: null, finish: "reverse" },
  ];
  return {
    ok: true,
    card: summary(),
    finish: null,
    prints,
    requestedPrint: null,
    market: { configured: true, count: 12, min: 45, max: 120.5, searchUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon" },
    sold: { medianCents: 15250, saleCount: 6, day: "2026-12-20" },
    ...overrides,
  };
}

describe("disambiguation ids", () => {
  it("round-trips a listings button with grade, sort, and finish", () => {
    const id = encodeDisambiguationId("listings", "np-39", { company: "PSA", grade: "8" }, "ending-soonest", "reverse");
    assert.deepEqual(decodeDisambiguationId(id), {
      command: "listings",
      cardId: "np-39",
      grade: { company: "PSA", grade: "8" },
      sort: "ending-soonest",
      finish: "reverse",
    });
  });

  it("round-trips a card button", () => {
    assert.deepEqual(decodeDisambiguationId(encodeDisambiguationId("card", "np-39", null, "newest")), {
      command: "card",
      cardId: "np-39",
      grade: null,
      sort: "newest",
      finish: null,
    });
  });

  it("round-trips a card button with a finish", () => {
    assert.deepEqual(decodeDisambiguationId(encodeDisambiguationId("card", "np-39", null, "newest", "reverse")), {
      command: "card",
      cardId: "np-39",
      grade: null,
      sort: "newest",
      finish: "reverse",
    });
    assert.deepEqual(decodeDisambiguationId(encodeDisambiguationId("card", "np-39", null, "newest", "holo")), {
      command: "card",
      cardId: "np-39",
      grade: null,
      sort: "newest",
      finish: "holo",
    });
  });

  it("still decodes a legacy card button without a finish part", () => {
    assert.deepEqual(decodeDisambiguationId("c:np-39"), {
      command: "card",
      cardId: "np-39",
      grade: null,
      sort: "newest",
      finish: null,
    });
  });

  it("rejects garbage", () => {
    assert.equal(decodeDisambiguationId("garbage"), null);
    assert.equal(decodeDisambiguationId("l:np-39:XX:n:-"), null);
    assert.equal(decodeDisambiguationId("c:np-39:x"), null);
    assert.equal(decodeDisambiguationId(""), null);
  });
});

describe("describeListingTiming", () => {
  const now = new Date("2026-12-21T12:00:00.000Z");

  it("counts down to an end date", () => {
    assert.equal(describeListingTiming(listing({ endsAt: "2026-12-23T16:00:00.000Z", listedAt: null }), now), "ends in 2d 4h");
  });

  it("counts up from a listed date", () => {
    assert.equal(describeListingTiming(listing({ listedAt: "2026-12-21T07:30:00.000Z", endsAt: null }), now), "listed 4h 30m ago");
  });

  it("is empty with no dates", () => {
    assert.equal(describeListingTiming(listing({}), now), "");
  });
});

describe("buildDisambiguationLabel", () => {
  const charizards = [
    summary({ id: "base1-4", name: "Charizard", setName: "Base Set", number: "4", rarity: "Rare Holo" }),
    summary({ id: "base2-4", name: "Charizard", setName: "Jungle", number: "4", rarity: "Rare Holo" }),
    summary({ id: "ecard-6", name: "Charizard", setName: "Expedition Base Set", number: "6", rarity: "Rare Holo" }),
  ];

  it("gives same-name candidates distinct labels with set and number", () => {
    const labels = charizards.map((card) => buildDisambiguationLabel(card));
    assert.equal(new Set(labels).size, 3);
    assert.deepEqual(labels, [
      "Charizard · Base Set #4 · Rare Holo",
      "Charizard · Jungle #4 · Rare Holo",
      "Charizard · Expedition Base Set #6 · Rare Holo",
    ]);
  });

  it("adds the requested reverse-holo finish when it adds information", () => {
    assert.equal(
      buildDisambiguationLabel(charizards[0] as CardSummary, "reverse"),
      "Charizard · Base Set #4 · Rare Holo · Reverse Holo",
    );
    // A holo ask is already in the rarity — don't repeat it.
    assert.equal(buildDisambiguationLabel(charizards[0] as CardSummary, "holo"), "Charizard · Base Set #4 · Rare Holo");
  });

  it("never exceeds Discord's 80-character label limit", () => {
    const label = buildDisambiguationLabel(
      summary({ name: "Charizard", setName: "Pokémon Trading Card Game Classic Collection Extra Long Set Name", number: "151", rarity: "Rare Holo" }),
    );
    assert.ok(label.length <= 80);
    assert.match(label, /Charizard/);
    assert.match(label, /#151/);
  });
});

describe("buildDisambiguationEmbeds", () => {
  it("one embed per candidate with its own image, set, and number", () => {
    const cards = [
      summary({ id: "base1-4", name: "Charizard", setName: "Base Set", number: "4", image: "https://images.pokemon.com/zard-base.png" }),
      summary({ id: "base2-4", name: "Charizard", setName: "Jungle", number: "4", image: "https://images.pokemon.com/zard-jungle.png" }),
    ];
    const embeds = buildDisambiguationEmbeds(cards, null, "https://charsi-app.vercel.app");
    assert.equal(embeds.length, 2);
    assert.equal(embeds[0]?.title, "Charizard · Base Set #4");
    assert.equal(embeds[0]?.image?.url, "https://images.pokemon.com/zard-base.png");
    assert.equal(embeds[1]?.title, "Charizard · Jungle #4");
    assert.equal(embeds[1]?.image?.url, "https://images.pokemon.com/zard-jungle.png");
  });

  it("shows the requested finish on each candidate", () => {
    const [embed] = buildDisambiguationEmbeds([summary()], "reverse", "https://charsi-app.vercel.app");
    assert.match(embed?.description ?? "", /Reverse Holo/);
  });
});

describe("buildCardEmbed", () => {
  it("leads with the card: image, set, number, rarity", () => {
    const embed = buildCardEmbed(detail(), "https://charsi-app.vercel.app");
    assert.equal(embed.title, "Karen's Umbreon");
    assert.equal(embed.url, "https://charsi-app.vercel.app/card/ja-VS1-091");
    assert.equal(embed.image?.url, "https://images.pokemon.com/umbreon.png");
    assert.match(embed.description ?? "", /Pokémon VS · #091 · Rare Holo/);
  });

  it("lists the prints and marks the requested one", () => {
    const holo = detail({ finish: "holo", requestedPrint: detail().prints[1] ?? null });
    const embed = buildCardEmbed(holo, "https://charsi-app.vercel.app");
    const prints = embed.fields?.find((field) => field.name === "Prints");
    assert.match(prints?.value ?? "", /Normal, \*\*Holo\*\*, Reverse Holo/);
    assert.match(embed.description ?? "", /Holo$/);
  });

  it("summarizes the market as a count and a range, not a listing", () => {
    const embed = buildCardEmbed(detail(), "https://charsi-app.vercel.app");
    const market = embed.fields?.find((field) => field.name === "Live eBay");
    assert.match(market?.value ?? "", /12 live listings · \$45\.00 – \$120\.50/);
    const joined = (embed.fields ?? []).map((field) => `${field.name} ${field.value}`).join("\n");
    assert.doesNotMatch(joined, /ebay\.com\/itm/);
  });

  it("shows the cached sold median with attribution", () => {
    const embed = buildCardEmbed(detail(), "https://charsi-app.vercel.app");
    const sold = embed.fields?.find((field) => field.name === "Recent sales");
    assert.match(sold?.value ?? "", /Median \$152\.50 · 6 sales · as of Dec 20, 2026/);
    assert.match(embed.footer?.text ?? "", /SoldComps/);
  });

  it("degrades cleanly with no market, prints, or solds", () => {
    const embed = buildCardEmbed(
      detail({ prints: [], requestedPrint: null, market: { configured: false, count: 0, min: null, max: null, searchUrl: "" }, sold: null }),
      "https://charsi-app.vercel.app",
    );
    const market = embed.fields?.find((field) => field.name === "Live eBay");
    assert.match(market?.value ?? "", /isn't connected/);
    const sold = embed.fields?.find((field) => field.name === "Recent sales");
    assert.match(sold?.value ?? "", /No recent sold data/);
    assert.equal(embed.fields?.find((field) => field.name === "Prints"), undefined);
  });

  it("omits the image when the card has none", () => {
    const embed = buildCardEmbed(detail({ card: summary({ image: null }) }), "https://charsi-app.vercel.app");
    assert.equal(embed.image, undefined);
  });
});

describe("buildListingsEmbeds", () => {
  const okResult = (overrides: Partial<Extract<BotListingsResult, { ok: true }>> = {}): Extract<BotListingsResult, { ok: true }> => ({
    ok: true,
    card: summary(),
    grade: { company: "PSA", grade: "8" },
    sort: "newest",
    listings: [],
    searchUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon",
    configured: true,
    ...overrides,
  });

  it("says eBay is not connected when unconfigured", () => {
    const [embed] = buildListingsEmbeds(okResult({ configured: false }), "https://charsi-app.vercel.app");
    assert.match(embed?.description ?? "", /isn't connected/);
  });

  it("says so when there are no live listings", () => {
    const [embed] = buildListingsEmbeds(okResult(), "https://charsi-app.vercel.app");
    assert.match(embed?.description ?? "", /No live listings/);
  });

  it("one field per listing plus a Charsi link", () => {
    const rows = [
      listing({ itemId: "a", title: "Karen's Umbreon PSA 8", price: 100, listedAt: "2026-12-21T10:00:00.000Z", url: "https://www.ebay.com/itm/a" }),
      listing({ itemId: "b", title: "Karen's Umbreon PSA 8 holo", price: 250.5, bids: 3, endsAt: "2026-12-22T10:00:00.000Z", url: "https://www.ebay.com/itm/b" }),
    ];
    const [embed] = buildListingsEmbeds(okResult({ listings: rows }), "https://charsi-app.vercel.app");
    assert.equal(embed?.fields?.length, 3);
    assert.match(embed?.fields?.[0]?.name ?? "", /\$100\.00/);
    assert.match(embed?.fields?.[1]?.name ?? "", /3 bids/);
    assert.match(embed?.fields?.[2]?.value ?? "", /Open card page/);
  });
});

describe("buildNoMatchBody", () => {
  it("ambiguous with candidates offers buttons", () => {
    const body = buildNoMatchBody(
      "Umbreon",
      { ok: false, reason: "ambiguous", alternatives: [summary(), summary({ id: "bw5-61", name: "Umbreon" })], finish: null },
      "listings",
      null,
      "newest",
    );
    assert.match(body.content, /which one did you mean/);
    assert.equal(body.components?.[0]?.components.length, 2);
    const customId = body.components?.[0]?.components[0]?.custom_id ?? "";
    assert.equal(decodeDisambiguationId(customId)?.cardId, "ja-VS1-091");
  });

  it("ambiguous shows a preview embed per candidate and distinct labels", () => {
    const candidates = [
      summary({ id: "base1-4", name: "Charizard", setName: "Base Set", number: "4", rarity: "Rare Holo", image: "https://images.pokemon.com/zard-base.png" }),
      summary({ id: "base2-4", name: "Charizard", setName: "Jungle", number: "4", rarity: "Rare Holo", image: "https://images.pokemon.com/zard-jungle.png" }),
      summary({ id: "ecard-6", name: "Charizard", setName: "Expedition Base Set", number: "6", rarity: "Rare Holo", image: "https://images.pokemon.com/zard-exp.png" }),
    ];
    const body = buildNoMatchBody("Charizard", { ok: false, reason: "ambiguous", alternatives: candidates, finish: null }, "card");
    assert.equal(body.embeds?.length, 3);
    assert.equal(body.embeds?.[0]?.image?.url, "https://images.pokemon.com/zard-base.png");
    assert.equal(body.embeds?.[1]?.title, "Charizard · Jungle #4");
    const labels = body.components?.[0]?.components.map((button) => button.label) ?? [];
    assert.equal(new Set(labels).size, 3);
    assert.ok(labels.every((label) => /#(?:4|6)/.test(label)));
  });
});

describe("ask disambiguation ids", () => {
  it("round-trips an ask button with the question", () => {
    const id = encodeAskDisambiguationId("np-39", "reverse", "what's it worth?");
    assert.ok(id);
    assert.deepEqual(decodeDisambiguationId(id ?? ""), {
      command: "ask",
      cardId: "np-39",
      grade: null,
      sort: "newest",
      finish: "reverse",
      question: "what's it worth?",
    });
  });

  it("a question that doesn't fit returns null", () => {
    assert.equal(
      encodeAskDisambiguationId("np-39", null, "what is the price of this card and should I buy it right now or wait for it to go down a bit please"),
      null,
    );
  });

  it("rejects an ask button with an empty question or a bad finish", () => {
    assert.equal(decodeDisambiguationId("a:np-39:-:"), null);
    assert.equal(decodeDisambiguationId("a:np-39:x:hello"), null);
  });
});

describe("buildAskEmbed", () => {
  function askResult(overrides: Partial<Extract<BotAskResult, { ok: true }>> = {}): Extract<BotAskResult, { ok: true }> {
    return {
      ok: true,
      question: "how much is Karen's Umbreon worth?",
      card: summary(),
      detail: detail(),
      answer: "About $150 based on recent sales.",
      ...overrides,
    };
  }

  it("leads with the AI answer and shows the grounding data", () => {
    const embed = buildAskEmbed(askResult(), "https://charsi-app.vercel.app");
    assert.equal(embed.title, "Karen's Umbreon");
    assert.equal(embed.description, "About $150 based on recent sales.");
    assert.equal(embed.image?.url, "https://images.pokemon.com/umbreon.png");
    const market = embed.fields?.find((field) => field.name === "Live eBay");
    assert.match(market?.value ?? "", /12 live listings/);
    const sold = embed.fields?.find((field) => field.name === "Recent sales");
    assert.match(sold?.value ?? "", /Median \$152\.50/);
    assert.match(embed.footer?.text ?? "", /AI answer/);
    assert.match(embed.footer?.text ?? "", /not a price guarantee/);
  });
});

describe("buildAskBody", () => {
  const origin = "https://charsi-app.vercel.app";

  it("ok renders the ask embed", () => {
    const body = buildAskBody(
      { ok: true, question: "how much?", card: summary(), detail: detail(), answer: "About $150." },
      origin,
      "how much?",
    );
    assert.equal(body.embeds?.length, 1);
    assert.equal(body.embeds?.[0]?.description, "About $150.");
  });

  it("psa renders the deterministic bypass with no model involved", () => {
    const body = buildAskBody({ ok: false, reason: "psa", psaKind: "popcount" }, origin, "what's the popcount?");
    assert.match(body.content ?? "", /\/popcount/);
    assert.match(body.content ?? "", /PSA key/);
  });

  it("missing key, rate limit, and failure are plain text", () => {
    assert.match(buildAskBody({ ok: false, reason: "missing-key" }, origin, "how much?").content ?? "", /Gemini key/);
    assert.match(buildAskBody({ ok: false, reason: "rate-limited" }, origin, "how much?").content ?? "", /give it a minute/);
    assert.match(buildAskBody({ ok: false, reason: "failed" }, origin, "how much?").content ?? "", /Try again/);
    assert.equal(ASK_MISSING_KEY.length > 0 && ASK_RATE_LIMITED.length > 0 && ASK_FAILED.length > 0, true);
  });

  it("ambiguous renders the no-match body with ask buttons", () => {
    const body = buildAskBody(
      { ok: false, reason: "ambiguous", alternatives: [summary()], finish: null },
      origin,
      "how much is Umbreon worth?",
    );
    assert.match(body.content ?? "", /which one did you mean/);
    const customId = body.components?.[0]?.components[0]?.custom_id ?? "";
    assert.equal(decodeDisambiguationId(customId)?.command, "ask");
  });
});

describe("buildNoMatchBody for ask", () => {
  const origin = "https://charsi-app.vercel.app";

  it("short question gets buttons carrying the question", () => {
    const body = buildNoMatchBody(
      "how much is Umbreon worth?",
      { ok: false, reason: "ambiguous", alternatives: [summary()], finish: null },
      "ask",
      null,
      "newest",
      null,
      origin,
      "how much is Umbreon worth?",
    );
    assert.equal(body.components?.[0]?.components.length, 1);
    const decoded = decodeDisambiguationId(body.components?.[0]?.components[0]?.custom_id ?? "");
    assert.equal(decoded?.command, "ask");
    assert.equal(decoded?.question, "how much is Umbreon worth?");
  });

  it("a question too long for the buttons falls back to text", () => {
    const longQuestion = "what is the price of this card and should I buy it right now or wait for it to go down a bit please tell me";
    const body = buildNoMatchBody(
      longQuestion,
      { ok: false, reason: "ambiguous", alternatives: [summary()], finish: null },
      "ask",
      null,
      "newest",
      null,
      origin,
      longQuestion,
    );
    assert.equal(body.components, undefined);
    assert.match(body.content, /Ask again with the exact card name/);
    assert.equal(body.embeds?.length, 1);
  });
});

describe("buildPsaAskBody", () => {
  it("popcount points at /popcount and the PSA key", () => {
    assert.match(buildPsaAskBody("popcount").content, /\/popcount/);
    assert.match(buildPsaAskBody("popcount").content, /PSA key/);
  });

  it("cert points at /cert and the PSA key", () => {
    assert.match(buildPsaAskBody("cert").content, /\/cert/);
    assert.match(buildPsaAskBody("cert").content, /PSA key/);
  });
});
