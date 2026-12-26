import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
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
  buildFavoriteButton,
  buildFavoritesEmbed,
  buildHelpBody,
  buildLastsoldEmbeds,
  buildListingsEmbeds,
  buildNoMatchBody,
  buildPopcountEmbeds,
  buildPriceEmbed,
  buildPsaAskBody,
  decodeClaimButtonId,
  decodeDisambiguationId,
  decodeFavoriteButtonId,
  decodeWatchDisambiguationId,
  describeListingTiming,
  editOriginalBestEffort,
  encodeAskDisambiguationId,
  encodeClaimButtonId,
  encodeDisambiguationId,
  encodeFavoriteButtonId,
  encodeLastsoldDisambiguationId,
  encodePopcountDisambiguationId,
  encodePriceDisambiguationId,
  encodeWatchDisambiguationId,
  favoriteButtonIsYours,
  parseInteractionOptions,
  runWithDeadline,
  sendFollowupBestEffort,
} from "./discord-interactions";
import type { BotAskResult, BotCardDetail, BotLastsoldResult, BotListingsResult, BotPriceResult, CardSummary } from "./discord-commands";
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
  it("registers listings, card, ask, lastsold, and price with the right options", () => {
    assert.deepEqual(
      SLASH_COMMANDS.map((command) => command.name),
      ["listings", "card", "ask", "lastsold", "price", "popcount", "watch", "unwatch", "watch-listing", "unwatch-listing", "watches", "alerts", "help", "favorite", "unfavorite", "favorites", "drop", "claim", "ticket", "report"],
    );
    const report = SLASH_COMMANDS.find((command) => command.name === "report");
    assert.equal(report?.options.find((option) => option.name === "message")?.required, true);
    assert.equal(report?.options.find((option) => option.name === "where")?.required, false);
    const watch = SLASH_COMMANDS.find((command) => command.name === "watch");
    assert.equal(watch?.options.find((option) => option.name === "card")?.required, true);
    assert.equal(watch?.options.find((option) => option.name === "max-price")?.required, false);
    const watchListing = SLASH_COMMANDS.find((command) => command.name === "watch-listing");
    assert.equal(watchListing?.options.find((option) => option.name === "link")?.required, true);
    assert.equal(watchListing?.options.find((option) => option.name === "max")?.required, false);
    assert.equal(SLASH_COMMANDS.find((command) => command.name === "unwatch-listing")?.options.find((option) => option.name === "link")?.required, true);
    assert.equal(SLASH_COMMANDS.find((command) => command.name === "watches")?.options.length, 0);
    const alerts = SLASH_COMMANDS.find((command) => command.name === "alerts");
    assert.deepEqual(
      alerts?.options.find((option) => option.name === "setting")?.choices?.map((choice) => choice.value),
      ["off", "on", "email", "discord", "both"],
    );
    assert.equal(SLASH_COMMANDS.find((command) => command.name === "help")?.options.length, 0);
    assert.equal(SLASH_COMMANDS.find((command) => command.name === "favorites")?.options.length, 0);
    const lastsold = SLASH_COMMANDS[3];
    assert.equal(lastsold?.options.find((option) => option.name === "card")?.required, true);
    assert.deepEqual(
      lastsold?.options.find((option) => option.name === "grader")?.choices?.map((choice) => choice.value),
      ["PSA", "BGS", "CGC"],
    );
    const price = SLASH_COMMANDS[4];
    assert.equal(price?.options.find((option) => option.name === "card")?.required, true);
    assert.equal(price?.options.find((option) => option.name === "grade")?.required, false);
    const listings = SLASH_COMMANDS[0];
    assert.equal(listings?.options.find((option) => option.name === "card")?.required, true);
    assert.deepEqual(
      listings?.options.find((option) => option.name === "sort")?.choices?.map((choice) => choice.value),
      ["newest", "ending-soonest"],
    );
    const ask = SLASH_COMMANDS[2];
    assert.equal(ask?.options.find((option) => option.name === "question")?.required, true);
    const drop = SLASH_COMMANDS.find((command) => command.name === "drop");
    assert.equal(drop?.options.find((option) => option.name === "card")?.required, true);
    assert.equal(drop?.options.find((option) => option.name === "price")?.required, true);
    assert.equal(drop?.options.find((option) => option.name === "stock")?.type, 4);
    assert.equal(drop?.options.find((option) => option.name === "stock")?.min_value, 1);
    assert.equal(drop?.options.find((option) => option.name === "stock")?.max_value, 100);
    assert.equal(drop?.options.find((option) => option.name === "starts")?.required, true);
    const claim = SLASH_COMMANDS.find((command) => command.name === "claim");
    assert.equal(claim?.options.find((option) => option.name === "listing")?.required, true);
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
      { card: "Karen's Umbreon", grade: "PSA 8", sort: "ending-soonest", question: "", grader: undefined, setting: undefined, maxPrice: undefined, price: undefined, stock: undefined, starts: undefined, message: "", listing: undefined, order: undefined, category: undefined, where: undefined, link: undefined, max: undefined },
    );
  });

  it("pulls the ask question out of the option list", () => {
    assert.deepEqual(parseInteractionOptions({ options: [{ name: "question", value: "what's it worth?" }] }), {
      card: "",
      grade: undefined,
      sort: undefined,
      question: "what's it worth?",
      grader: undefined,
      setting: undefined,
      maxPrice: undefined,
      price: undefined,
      stock: undefined,
      starts: undefined,
      message: "",
      listing: undefined,
      order: undefined,
      category: undefined,
      where: undefined,
      link: undefined,
      max: undefined,
    });
  });

  it("pulls the lastsold grader out of the option list", () => {
    assert.deepEqual(
      parseInteractionOptions({
        options: [
          { name: "card", value: "Karen's Umbreon" },
          { name: "grade", value: "8" },
          { name: "grader", value: "BGS" },
        ],
      }),
      { card: "Karen's Umbreon", grade: "8", sort: undefined, question: "", grader: "BGS", setting: undefined, maxPrice: undefined, price: undefined, stock: undefined, starts: undefined, message: "", listing: undefined, order: undefined, category: undefined, where: undefined, link: undefined, max: undefined },
    );
  });

  it("pulls the alerts setting and watch max price out of the option list", () => {
    assert.deepEqual(
      parseInteractionOptions({
        options: [
          { name: "card", value: "Karen's Umbreon" },
          { name: "max-price", value: "$1,200" },
        ],
      }),
      { card: "Karen's Umbreon", grade: undefined, sort: undefined, question: "", grader: undefined, setting: undefined, maxPrice: "$1,200", price: undefined, stock: undefined, starts: undefined, message: "", listing: undefined, order: undefined, category: undefined, where: undefined, link: undefined, max: undefined },
    );
    assert.equal(parseInteractionOptions({ options: [{ name: "setting", value: "discord" }] }).setting, "discord");
  });

  it("missing options are empty/undefined", () => {
    assert.deepEqual(parseInteractionOptions({}), { card: "", grade: undefined, sort: undefined, question: "", grader: undefined, setting: undefined, maxPrice: undefined, price: undefined, stock: undefined, starts: undefined, message: "", listing: undefined, order: undefined, category: undefined, where: undefined, link: undefined, max: undefined });
  });

  it("pulls the watch-listing link and max out of the option list", () => {
    const parsed = parseInteractionOptions({
      options: [
        { name: "link", value: "https://www.ebay.com/itm/117581193435" },
        { name: "max", value: "$500" },
      ],
    });
    assert.equal(parsed.link, "https://www.ebay.com/itm/117581193435");
    assert.equal(parsed.max, "$500");
  });

  it("pulls the ticket message and listing out of the option list", () => {
    assert.deepEqual(
      parseInteractionOptions({
        options: [
          { name: "message", value: "my order never arrived" },
          { name: "listing", value: "https://charsi-app.vercel.app/listings/00000000-0000-4000-8000-000000000001" },
          { name: "order", value: "00000000-0000-4000-8000-000000000002" },
          { name: "category", value: "not_received" },
        ],
      }),
      {
        card: "",
        grade: undefined,
        sort: undefined,
        question: "",
        grader: undefined,
        setting: undefined,
        maxPrice: undefined,
        price: undefined,
        stock: undefined,
        starts: undefined,
        message: "my order never arrived",
        listing: "https://charsi-app.vercel.app/listings/00000000-0000-4000-8000-000000000001",
        order: "00000000-0000-4000-8000-000000000002",
        category: "not_received",
        where: undefined,
        link: undefined,
        max: undefined,
      },
    );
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

  it("marks a degraded answer as data, not AI", () => {
    const embed = buildAskEmbed(askResult({ degraded: true, answer: "Karen's Umbreon — Pokémon VS #091." }), "https://charsi-app.vercel.app");
    assert.equal(embed.description, "Karen's Umbreon — Pokémon VS #091.");
    assert.match(embed.footer?.text ?? "", /The AI took too long/);
    assert.doesNotMatch(embed.footer?.text ?? "", /AI answer/);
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
    assert.doesNotMatch(body.content ?? "", /PSA key/);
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
  it("popcount points at /popcount and needs no PSA key", () => {
    assert.match(buildPsaAskBody("popcount").content, /\/popcount/);
    assert.doesNotMatch(buildPsaAskBody("popcount").content, /PSA key/);
  });

  it("cert points at /cert and the PSA key", () => {
    assert.match(buildPsaAskBody("cert").content, /\/cert/);
    assert.match(buildPsaAskBody("cert").content, /PSA key/);
  });
});

function lastsoldResult(overrides: Partial<Extract<BotLastsoldResult, { ok: true }>> = {}): Extract<BotLastsoldResult, { ok: true }> {
  return {
    ok: true,
    card: summary(),
    grade: { company: "PSA", grade: "8" },
    grader: null,
    finish: null,
    sales: [
      { priceCents: 160000, soldAt: "2026-12-20T10:00:00.000Z", title: "Karen's Umbreon PSA 8", url: "https://www.ebay.com/itm/1", source: "eBay", grade: { company: "PSA", grade: "8" } },
      { priceCents: 150000, soldAt: "2026-12-18T10:00:00.000Z", title: "Karen's Umbreon PSA 8", url: "https://www.ebay.com/itm/2", source: "eBay", grade: { company: "PSA", grade: "8" } },
    ],
    medianCents: 152500,
    saleCount: 6,
    configured: true,
    storedOnly: false,
    houseSources: [],
    ...overrides,
  };
}

function priceResult(overrides: Partial<Extract<BotPriceResult, { ok: true }>> = {}): Extract<BotPriceResult, { ok: true }> {
  return {
    ok: true,
    card: summary(),
    grade: { company: "PSA", grade: "8" },
    finish: null,
    estimate: { kind: "range", lowCents: 120500, highCents: 152500 },
    lastsold: lastsoldResult(),
    market: { configured: true, count: 4, min: 120.5, max: 140, searchUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon" },
    ...overrides,
  };
}

describe("lastsold and price disambiguation ids", () => {
  it("round-trips a lastsold button with grade, grader, and finish", () => {
    const id = encodeLastsoldDisambiguationId("np-39", { company: "PSA", grade: "8" }, "BGS", "reverse");
    assert.deepEqual(decodeDisambiguationId(id), {
      command: "lastsold",
      cardId: "np-39",
      grade: { company: "PSA", grade: "8" },
      sort: "newest",
      finish: "reverse",
      grader: "BGS",
    });
  });

  it("round-trips a lastsold button with no grade or grader", () => {
    const id = encodeLastsoldDisambiguationId("np-39", null, null, null);
    assert.deepEqual(decodeDisambiguationId(id), {
      command: "lastsold",
      cardId: "np-39",
      grade: null,
      sort: "newest",
      finish: null,
      grader: null,
    });
  });

  it("round-trips a price button with a grade", () => {
    const id = encodePriceDisambiguationId("np-39", { company: "PSA", grade: "8" }, null);
    assert.deepEqual(decodeDisambiguationId(id), {
      command: "price",
      cardId: "np-39",
      grade: { company: "PSA", grade: "8" },
      sort: "newest",
      finish: null,
      grader: null,
    });
  });

  it("rejects lastsold and price buttons with a bad grader or finish", () => {
    assert.equal(decodeDisambiguationId("s:np-39:PSA8:X:-"), null);
    assert.equal(decodeDisambiguationId("s:np-39:XX:-:-"), null);
    assert.equal(decodeDisambiguationId("p:np-39:-:x"), null);
  });

  it("round-trips a popcount button with grade, grader, and finish", () => {
    const id = encodePopcountDisambiguationId("VS1-091", { company: "BGS", grade: "8" }, "BGS", "holo");
    assert.deepEqual(decodeDisambiguationId(id), {
      command: "popcount",
      cardId: "VS1-091",
      grade: { company: "BGS", grade: "8" },
      sort: "newest",
      finish: "holo",
      grader: "BGS",
    });
  });
});

describe("buildLastsoldEmbeds", () => {
  it("shows the newest sales with the stats median and the grade", () => {
    const embeds = buildLastsoldEmbeds(lastsoldResult(), "https://charsi-app.vercel.app");
    assert.equal(embeds.length, 1);
    assert.match(embeds[0]?.description ?? "", /Median \$1,525 across 6 sales · PSA 8/);
    assert.equal(embeds[0]?.fields?.length, 3);
    assert.match(embeds[0]?.fields?.[0]?.name ?? "", /\$1,600 · Dec 20, 2026 · eBay/);
    assert.match(embeds[0]?.fields?.[1]?.name ?? "", /\$1,500 · Dec 18, 2026 · eBay/);
    assert.equal(embeds[0]?.footer?.text, "Sold data by SoldComps.io — past sales, not a guaranteed price.");
  });

  it("labels a grader-only lookup as any grade", () => {
    const embeds = buildLastsoldEmbeds(lastsoldResult({ grade: null, grader: "BGS" }), "https://charsi-app.vercel.app");
    assert.match(embeds[0]?.description ?? "", /BGS sales \(any grade\)/);
  });

  it("empty solds is an honest empty state", () => {
    const embeds = buildLastsoldEmbeds(
      lastsoldResult({ sales: [], medianCents: null, saleCount: 0 }),
      "https://charsi-app.vercel.app",
    );
    assert.match(embeds[0]?.description ?? "", /No recent sales found for Karen's Umbreon \(PSA 8\) on eBay/);
  });

  it("unconfigured SoldComps says so", () => {
    const embeds = buildLastsoldEmbeds(lastsoldResult({ configured: false, sales: [] }), "https://charsi-app.vercel.app");
    assert.match(embeds[0]?.description ?? "", /SoldComps isn't connected/);
  });

  it("names house sources in the footer when a shown sale came from one", () => {
    const embeds = buildLastsoldEmbeds(
      lastsoldResult({
        sales: [
          { priceCents: 160000, soldAt: "2026-12-20T10:00:00.000Z", title: "Karen's Umbreon PSA 8", url: "https://www.ebay.com/itm/1", source: "eBay", grade: { company: "PSA", grade: "8" } },
          { priceCents: 122000, soldAt: "2026-12-19T10:00:00.000Z", title: "Karen's Umbreon PSA 8", url: "https://goldin.co/item/1", source: "Goldin", grade: { company: "PSA", grade: "8" } },
        ],
        houseSources: ["Goldin"],
      }),
      "https://charsi-app.vercel.app",
    );
    assert.match(embeds[0]?.footer?.text ?? "", /eBay via SoldComps\.io \+ Goldin/);
    assert.match(embeds[0]?.fields?.[1]?.name ?? "", /Goldin/);
  });

  it("a stored-only answer says the median covers stored sales", () => {
    const embeds = buildLastsoldEmbeds(
      lastsoldResult({
        sales: [{ priceCents: 122000, soldAt: "2026-12-19T10:00:00.000Z", title: "Karen's Umbreon PSA 8", url: "https://goldin.co/item/1", source: "Goldin", grade: { company: "PSA", grade: "8" } }],
        medianCents: 122000,
        saleCount: 1,
        storedOnly: true,
        houseSources: ["Goldin"],
      }),
      "https://charsi-app.vercel.app",
    );
    assert.match(embeds[0]?.description ?? "", /Median \$1,220 across 1 stored sale · PSA 8/);
  });
});

describe("buildPriceEmbed", () => {
  it("leads with the estimate range and cites both inputs", () => {
    const embed = buildPriceEmbed(priceResult(), "https://charsi-app.vercel.app");
    assert.match(embed.description ?? "", /Estimated value: \$1,205 – \$1,525/);
    assert.match(embed.fields?.[0]?.value ?? "", /Median \$1,525 · 6 sales · PSA 8/);
    assert.match(embed.fields?.[1]?.value ?? "", /4 live listings · \$120\.50 – \$140/);
  });

  it("a sold-only estimate is a single value", () => {
    const embed = buildPriceEmbed(
      priceResult({
        estimate: { kind: "single", cents: 152500 },
        market: { configured: false, count: 0, min: null, max: null, searchUrl: "" },
      }),
      "https://charsi-app.vercel.app",
    );
    assert.match(embed.description ?? "", /Estimated value: \$1,525/);
    assert.match(embed.fields?.[1]?.value ?? "", /eBay isn't connected/);
  });

  it("no inputs means no estimate, never a made-up number", () => {
    const embed = buildPriceEmbed(
      priceResult({
        estimate: { kind: "none" },
        lastsold: lastsoldResult({ sales: [], medianCents: null, saleCount: 0 }),
        market: { configured: true, count: 0, min: null, max: null, searchUrl: "" },
      }),
      "https://charsi-app.vercel.app",
    );
    assert.match(embed.description ?? "", /No estimate — no recent sales or live listings on file/);
    assert.match(embed.fields?.[0]?.value ?? "", /No recent sales found on eBay/);
    assert.match(embed.fields?.[1]?.value ?? "", /No live listings right now/);
  });
});

describe("SLASH_COMMANDS popcount", () => {
  it("registers popcount after price with the four grader choices", () => {
    const popcount = SLASH_COMMANDS[5];
    assert.equal(popcount?.name, "popcount");
    assert.equal(popcount?.options.find((option) => option.name === "card")?.required, true);
    assert.deepEqual(
      popcount?.options.find((option) => option.name === "grader")?.choices?.map((choice) => choice.value),
      ["PSA", "BGS", "CGC", "SGC"],
    );
    assert.equal(popcount?.options.find((option) => option.name === "grade")?.required, false);
  });
});

describe("buildPopcountEmbeds", () => {
  const base = {
    ok: true as const,
    card: summary(),
    grader: "PSA" as const,
    grade: { company: "PSA", grade: "8" },
    finish: null,
    configured: true,
  };
  it("shows at / higher / share for a graded ask", () => {
    const embeds = buildPopcountEmbeds(
      { ...base, report: { grader: "PSA", matchedName: "Karen's Umbreon-Holo, 1st Edition (Pokemon Japanese VS)", specId: "1798133", totalGraded: 4106, gemRate: 23.89, grades: { "8": 713, "8.5": 5, "9": 1037, "10": 981 }, source: "compsapi", sourceUrl: "https://www.psacard.com/spec/psa/1798133", fetchedAt: "2026-12-22T00:00:00.000Z", cached: false } },
      "https://charsi-app.vercel.app",
    );
    assert.equal(embeds.length, 1);
    const psa8 = embeds[0]?.fields?.find((field) => field.name === "PSA 8");
    assert.ok(psa8?.value.includes("713"));
    assert.ok(psa8?.value.includes("2,023"));
    assert.ok(embeds[0]?.footer?.text.includes("CompsAPI"));
  });
  it("shows the ladder when no grade was given", () => {
    const embeds = buildPopcountEmbeds(
      { ...base, grade: null, report: { grader: "PSA", matchedName: "", specId: "1798133", totalGraded: 4106, gemRate: 23.89, grades: { "8": 713, "8.5": 5, "9": 1037, "10": 981 }, source: "compsapi", sourceUrl: null, fetchedAt: "2026-12-22T00:00:00.000Z", cached: true } },
      "https://charsi-app.vercel.app",
    );
    const ladder = embeds[0]?.fields?.find((field) => field.name === "By grade");
    assert.ok(ladder?.value.includes("10: 981"));
    assert.ok(embeds[0]?.footer?.text.includes("cached"));
  });
  it("is honest when unconfigured or when no census exists", () => {
    const unconfigured = buildPopcountEmbeds({ ...base, report: null, configured: false }, "https://charsi-app.vercel.app");
    assert.ok(unconfigured[0]?.description?.includes("isn't connected"));
    const noReport = buildPopcountEmbeds({ ...base, report: null }, "https://charsi-app.vercel.app");
    assert.ok(noReport[0]?.description?.includes("No PSA population report"));
  });
});

describe("buildNoMatchBody for lastsold and price", () => {
  it("lastsold buttons carry the grade and grader", () => {
    const body = buildNoMatchBody(
      "Charizard",
      { ok: false, reason: "ambiguous", alternatives: [summary(), summary({ id: "bw5-61", name: "Umbreon" })], finish: null },
      "lastsold",
      { company: "PSA", grade: "8" },
      "newest",
      null,
      "",
      "",
      "BGS",
    );
    const customId = body.components?.[0]?.components[0]?.custom_id ?? "";
    assert.deepEqual(decodeDisambiguationId(customId), {
      command: "lastsold",
      cardId: "ja-VS1-091",
      grade: { company: "PSA", grade: "8" },
      sort: "newest",
      finish: null,
      grader: "BGS",
    });
  });

  it("price buttons carry the grade", () => {
    const body = buildNoMatchBody(
      "Charizard",
      { ok: false, reason: "ambiguous", alternatives: [summary()], finish: null },
      "price",
      { company: "PSA", grade: "8" },
    );
    const customId = body.components?.[0]?.components[0]?.custom_id ?? "";
    assert.deepEqual(decodeDisambiguationId(customId), {
      command: "price",
      cardId: "ja-VS1-091",
      grade: { company: "PSA", grade: "8" },
      sort: "newest",
      finish: null,
      grader: null,
    });
  });
});

describe("sendFollowupBestEffort", () => {
  const realFetch = globalThis.fetch;

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("retries once after a rejection and succeeds", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return { ok: calls > 1 } as unknown as Response;
    }) as unknown as typeof fetch;
    assert.equal(await sendFollowupBestEffort("app", "token", { content: "hi" }), true);
    assert.equal(calls, 2);
  });

  it("returns false after two failures and never throws", async () => {
    globalThis.fetch = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    assert.equal(await sendFollowupBestEffort("app", "token", { content: "hi" }), false);
  });

  it("returns false without fetching when the app or token is missing", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return { ok: true } as unknown as Response;
    }) as unknown as typeof fetch;
    assert.equal(await sendFollowupBestEffort("", "token", { content: "hi" }), false);
    assert.equal(calls, 0);
  });
});

describe("editOriginalBestEffort", () => {
  const realFetch = globalThis.fetch;

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("retries once and edits the original message", async () => {
    const urls: string[] = [];
    let calls = 0;
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      calls += 1;
      return { ok: calls > 1 } as unknown as Response;
    }) as unknown as typeof fetch;
    assert.equal(await editOriginalBestEffort("app", "token", { content: "hi" }), true);
    assert.ok(urls.every((url) => url.includes("/messages/@original")));
  });
});

describe("runWithDeadline", () => {
  it("delivers the work's answer when it finishes in time", async () => {
    const delivered: Record<string, unknown>[] = [];
    const deliver = async (body: Record<string, unknown>) => {
      delivered.push(body);
      return true;
    };
    await runWithDeadline(
      async (send) => {
        await send({ content: "answer" });
      },
      deliver,
      { content: "too slow" },
      { content: "failed" },
      100,
    );
    assert.deepEqual(delivered, [{ content: "answer" }]);
  });

  it("sends the timeout body when the work never finishes, and drops the late answer", async () => {
    const delivered: Record<string, unknown>[] = [];
    const deliver = async (body: Record<string, unknown>) => {
      delivered.push(body);
      return true;
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = runWithDeadline(
      async (send) => {
        await gate;
        await send({ content: "late answer" });
      },
      deliver,
      { content: "too slow" },
      { content: "failed" },
      50,
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(delivered, [{ content: "too slow" }]);
    release();
    await run;
    assert.deepEqual(delivered, [{ content: "too slow" }]);
  });

  it("sends the fallback body when the work throws", async () => {
    const delivered: Record<string, unknown>[] = [];
    const deliver = async (body: Record<string, unknown>) => {
      delivered.push(body);
      return true;
    };
    await runWithDeadline(
      async () => {
        throw new Error("boom");
      },
      deliver,
      { content: "too slow" },
      { content: "failed" },
      100,
    );
    assert.deepEqual(delivered, [{ content: "failed" }]);
  });

  it("never throws when the delivery itself throws", async () => {
    const deliver = async () => {
      throw new Error("discord down");
    };
    await runWithDeadline(
      async (send) => {
        await send({ content: "answer" });
      },
      deliver,
      { content: "too slow" },
      { content: "failed" },
      100,
    );
  });
});

describe("buildHelpBody (slice 5)", () => {
  it("lists every live command by name", () => {
    const body = buildHelpBody();
    for (const command of SLASH_COMMANDS) {
      assert.match(body.content, new RegExp(`/${command.name} —`));
    }
    assert.match(body.content, /wishlist/);
  });
});

describe("Favorite button ids (slice 5)", () => {
  it("round-trips card, finish, and caller, and rejects other users", () => {
    const id = encodeFavoriteButtonId("ja-VS1-091", "reverse", "123456789012345678");
    assert.deepEqual(decodeFavoriteButtonId(id), { cardId: "ja-VS1-091", finish: "reverse", callerId: "123456789012345678" });
    const decoded = decodeFavoriteButtonId(id);
    assert.ok(decoded);
    assert.equal(favoriteButtonIsYours(decoded, "123456789012345678"), true);
    assert.equal(favoriteButtonIsYours(decoded, "999999999999999999"), false);
    assert.equal(favoriteButtonIsYours(decoded, null), false);
    assert.equal(decodeFavoriteButtonId("f:ja-VS1-091:-:not-a-snowflake"), null);
    assert.equal(decodeFavoriteButtonId("garbage"), null);
  });

  it("builds a bound button, and none without a caller", () => {
    const components = buildFavoriteButton(summary(), "reverse", "123456789012345678");
    assert.equal(components?.[0]?.components[0]?.custom_id, "f:ja-VS1-091:r:123456789012345678");
    assert.equal(buildFavoriteButton(summary(), null, null), undefined);
  });
});

describe("watch-family disambiguation ids (slice 5)", () => {
  it("round-trips all four actions with grade, max price, and finish", () => {
    for (const action of ["watch", "favorite", "unwatch", "unfavorite"] as const) {
      const id = encodeWatchDisambiguationId(action, "ja-VS1-091", { company: "PSA", grade: "8" }, 120000, "reverse");
      assert.deepEqual(decodeWatchDisambiguationId(id), {
        action,
        cardId: "ja-VS1-091",
        grade: { company: "PSA", grade: "8" },
        maxPriceCents: 120000,
        finish: "reverse",
      });
    }
    const bare = encodeWatchDisambiguationId("favorite", "ja-VS1-091", null, null, null);
    assert.deepEqual(decodeWatchDisambiguationId(bare), {
      action: "favorite",
      cardId: "ja-VS1-091",
      grade: null,
      maxPriceCents: null,
      finish: null,
    });
    assert.equal(decodeWatchDisambiguationId("w:z:ja-VS1-091:-:-:-"), null);
    assert.equal(decodeWatchDisambiguationId("garbage"), null);
  });

  it("buildNoMatchBody for /watch carries watch buttons, not card buttons", () => {
    const body = buildNoMatchBody(
      "Umbreon",
      { ok: false, reason: "ambiguous", alternatives: [summary()], finish: null },
      "watch",
      { company: "PSA", grade: "8" },
      "newest",
      null,
      "",
      "",
      null,
      120000,
    );
    const customId = body.components?.[0]?.components[0]?.custom_id ?? "";
    assert.ok(customId.startsWith("w:w:ja-VS1-091:PSA8:120000:"));
  });
});

describe("buildFavoritesEmbed (slice 5)", () => {
  it("shows the empty state and the list with a count", () => {
    const empty = buildFavoritesEmbed([], "https://charsi-app.vercel.app");
    assert.match(empty.description ?? "", /Nothing on your wishlist yet/);
    const full = buildFavoritesEmbed(
      [
        { label: "Karen's Umbreon · PSA 8", url: "https://charsi-app.vercel.app/card/ja-VS1-091" },
        { label: "Rayquaza ex", url: "https://charsi-app.vercel.app/card/np-39" },
      ],
      "https://charsi-app.vercel.app",
    );
    assert.equal(full.title, "Your wishlist (2)");
    assert.match(full.description ?? "", /Karen's Umbreon · PSA 8/);
  });
});

describe("drop and claim options (slice 13)", () => {
  it("pulls the drop price, stock, and starts out of the option list", () => {
    const parsed = parseInteractionOptions({
      options: [
        { name: "card", value: "Karen's Umbreon" },
        { name: "grade", value: "PSA 8" },
        { name: "price", value: "$50" },
        { name: "stock", value: 3 },
        { name: "starts", value: "in 2h" },
      ],
    });
    assert.equal(parsed.card, "Karen's Umbreon");
    assert.equal(parsed.grade, "PSA 8");
    assert.equal(parsed.price, "$50");
    assert.equal(parsed.stock, 3);
    assert.equal(parsed.starts, "in 2h");
    assert.equal(parsed.listing, undefined);
  });

  it("pulls the claim listing out of the option list", () => {
    const parsed = parseInteractionOptions({ options: [{ name: "listing", value: "https://charsi-app.vercel.app/listings/abc" }] });
    assert.equal(parsed.listing, "https://charsi-app.vercel.app/listings/abc");
  });
});

describe("claim button ids (slice 13)", () => {
  it("round-trips a listing id and rejects anything else", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    assert.deepEqual(decodeClaimButtonId(encodeClaimButtonId(id)), { listingId: id });
    assert.equal(decodeClaimButtonId("claim:not-a-uuid"), null);
    assert.equal(decodeClaimButtonId("f:ja-VS1-091:-:123456789"), null);
    assert.equal(decodeClaimButtonId("garbage"), null);
  });
});
