import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SLASH_COMMANDS,
  buildCardEmbed,
  buildListingsEmbeds,
  buildNoMatchBody,
  decodeDisambiguationId,
  describeListingTiming,
  encodeDisambiguationId,
  parseInteractionOptions,
} from "./discord-interactions";
import type { BotListingsResult, CardSummary } from "./discord-commands";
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
  it("registers listings and card with the right options", () => {
    assert.deepEqual(
      SLASH_COMMANDS.map((command) => command.name),
      ["listings", "card"],
    );
    const listings = SLASH_COMMANDS[0];
    assert.equal(listings?.options.find((option) => option.name === "card")?.required, true);
    assert.deepEqual(
      listings?.options.find((option) => option.name === "sort")?.choices?.map((choice) => choice.value),
      ["newest", "ending-soonest"],
    );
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
      { card: "Karen's Umbreon", grade: "PSA 8", sort: "ending-soonest" },
    );
  });

  it("missing options are empty/undefined", () => {
    assert.deepEqual(parseInteractionOptions({}), { card: "", grade: undefined, sort: undefined });
  });
});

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

  it("rejects garbage", () => {
    assert.equal(decodeDisambiguationId("garbage"), null);
    assert.equal(decodeDisambiguationId("l:np-39:XX:n:-"), null);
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

describe("buildCardEmbed", () => {
  it("links the title to the Charsi page and shows the image", () => {
    const embed = buildCardEmbed(summary(), "https://charsi-app.vercel.app");
    assert.equal(embed.title, "Karen's Umbreon");
    assert.equal(embed.url, "https://charsi-app.vercel.app/card/ja-VS1-091");
    assert.equal(embed.image?.url, "https://images.pokemon.com/umbreon.png");
    assert.match(embed.description ?? "", /Pokémon VS/);
  });

  it("omits the image when the card has none", () => {
    const embed = buildCardEmbed(summary({ image: null }), "https://charsi-app.vercel.app");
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

  it("unmatched with no candidates is plain text", () => {
    const body = buildNoMatchBody("zzzqqqx", { ok: false, reason: "unmatched", alternatives: [] }, "card");
    assert.match(body.content, /couldn't find/);
    assert.equal(body.components, undefined);
  });
});
