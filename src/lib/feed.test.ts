import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFeed, DEFAULT_FILTERS, type Filters } from "./feed";
import type { Listing, ListingLane, Pin, PriceQuote, PublicCard, VariantQuote } from "./types";

// The market summary is the answer first, the lanes the evidence below it:
// it may only ever repeat numbers the feed already has (live listing
// prices, the market price, the Cardmarket sold average) — never invent
// one. A part with no data is left out; with no numbers there is no
// summary. The summary is structured parts (label, live range + count,
// market, sold average) so the UI can render it as a labelled stat strip.

const card: PublicCard = {
  id: "ex10-112",
  name: "Umbreon ex",
  supertype: "Pokémon",
  subtypes: ["Stage 1"],
  hp: "110",
  types: ["Darkness"],
  setId: "ex10",
  setName: "Unseen Forces",
  setCode: "UF",
  series: "EX",
  number: "112",
  printedTotal: 115,
  rarity: "Rare Holo ex",
  artist: "Ryo Ueda",
  dex: 197,
  regulation: "",
  small: "https://images.pokemontcg.io/ex10/112.png",
  large: "https://images.pokemontcg.io/ex10/112_hires.png",
  attacks: [],
  standard: "",
  expanded: "",
  releaseDate: "2005-08-01",
  symbol: "",
  language: "en",
};

function variant(key: string, market: number | null): VariantQuote {
  return { key, label: key, market, low: null, mid: null, high: null, currency: "USD", productUrl: null };
}

function makeQuote(variants: VariantQuote[], cardmarket: PriceQuote["cardmarket"] = null, graded: PriceQuote["graded"] = []): PriceQuote {
  return { source: "pokemon-tcg", updatedAt: null, productUrl: null, variants, cardmarket, graded, trends: [] };
}

function listing(price: number | null, currency = "USD"): Listing {
  return {
    title: "Umbreon ex 112/115",
    url: `https://www.ebay.com/itm/${price ?? "x"}`,
    image: null,
    price,
    currency,
    bids: null,
    endsAt: null,
    listedAt: "2026-12-20T00:00:00.000Z",
    shipping: null,
    condition: null,
    itemId: null,
  };
}

function lane(status: ListingLane["status"], listings: Listing[]): ListingLane {
  return { status, listings, searchUrl: "https://www.ebay.com/sch/i.html", notice: null };
}

const emptyPin: Pin = { source: "other", price: "", note: "" };
const allFilters: Filters = { ...DEFAULT_FILTERS };

function feed(quote: PriceQuote, auctions: ListingLane, buyNow: ListingLane, filters: Filters = allFilters) {
  return buildFeed({ card, modifiers: [], quote, variantKey: null, auctions, buyNow, pin: emptyPin, filters });
}

test("summary leads with the live range, count, and market price", () => {
  const result = feed(
    makeQuote([variant("holofoil", 250)]),
    lane("live", [listing(3093)]),
    lane("live", [listing(300), listing(450)]),
  );
  assert.deepEqual(result.summary, { label: "All", liveRange: "$300–$3,093", liveCount: 3, market: "$250", soldAvg7: null });
});

test("summary leaves out parts with no data, and is null with no numbers at all", () => {
  const noData = feed(makeQuote([variant("normal", null)]), lane("empty", []), lane("empty", []));
  assert.equal(noData.summary, null);
  const marketOnly = feed(makeQuote([variant("holofoil", 250)]), lane("empty", []), lane("empty", []));
  assert.deepEqual(marketOnly.summary, { label: "All", liveRange: null, liveCount: null, market: "$250", soldAvg7: null });
});

test("summary includes the 7-day sold average when Cardmarket has one", () => {
  const result = feed(
    makeQuote([variant("holofoil", 250)], {
      trend: null,
      avg1: null,
      avg7: 41,
      avg30: null,
      low: null,
      currency: "EUR",
      updatedAt: null,
      url: null,
      holo: null,
    }),
    lane("empty", []),
    lane("empty", []),
  );
  assert.deepEqual(result.summary, { label: "All", liveRange: null, liveCount: null, market: "$250", soldAvg7: "€41.00" });
});

test("graded view labels the summary with company and grade and uses the graded market", () => {
  const result = feed(
    makeQuote([variant("holofoil", 250)], null, [{ company: "PSA", grade: "8", market: 3093, low: 3000, high: 5000, currency: "USD" }]),
    lane("live", [listing(3200)]),
    lane("live", [listing(4000)]),
    { source: "all", condition: "PSA", grade: "8", wear: "NM" },
  );
  assert.deepEqual(result.summary, { label: "PSA 8", liveRange: "$3,200–$4,000", liveCount: 2, market: "$3,093", soldAvg7: null });
});

test("mixed-currency live listings use the majority currency", () => {
  const result = feed(
    makeQuote([variant("holofoil", 250)]),
    lane("live", [listing(300), listing(400)]),
    lane("live", [listing(500, "EUR")]),
  );
  assert.deepEqual(result.summary, { label: "All", liveRange: "$300–$400", liveCount: 2, market: "$250", soldAvg7: null });
});
