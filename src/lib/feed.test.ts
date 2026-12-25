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
  assert.deepEqual(result.summary, { label: "All", liveRange: "$300–$3,093", liveCount: 3, market: "$250", marketNote: null, marketSource: "TCGplayer", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: null, compMarketNote: null });
});

test("summary leaves out parts with no data, and is null with no numbers at all", () => {
  const noData = feed(makeQuote([variant("normal", null)]), lane("empty", []), lane("empty", []));
  assert.equal(noData.summary, null);
  const marketOnly = feed(makeQuote([variant("holofoil", 250)]), lane("empty", []), lane("empty", []));
  assert.deepEqual(marketOnly.summary, { label: "All", liveRange: null, liveCount: null, market: "$250", marketNote: null, marketSource: "TCGplayer", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: null, compMarketNote: null });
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
  assert.deepEqual(result.summary, { label: "All", liveRange: null, liveCount: null, market: "$250", marketNote: null, marketSource: "TCGplayer", marketWhen: null, soldAvg7: "€41.00", soldAvg7Note: "Cardmarket · raw", compMarket: null, compMarketNote: null });
});

test("graded view labels the summary with company and grade and uses the graded market", () => {
  const result = feed(
    makeQuote([variant("holofoil", 250)], null, [{ company: "PSA", grade: "8", market: 3093, low: 3000, high: 5000, currency: "USD" }]),
    lane("live", [listing(3200)]),
    lane("live", [listing(4000)]),
    { source: "all", condition: "PSA", grade: "8", wear: "NM" },
  );
  assert.deepEqual(result.summary, { label: "PSA 8", liveRange: "$3,200–$4,000", liveCount: 2, market: "$3,093", marketNote: null, marketSource: "Scrydex", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: null, compMarketNote: null });
});

test("mixed-currency live listings use the majority currency", () => {
  const result = feed(
    makeQuote([variant("holofoil", 250)]),
    lane("live", [listing(300), listing(400)]),
    lane("live", [listing(500, "EUR")]),
  );
  assert.deepEqual(result.summary, { label: "All", liveRange: "$300–$400", liveCount: 2, market: "$250", marketNote: null, marketSource: "TCGplayer", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: null, compMarketNote: null });
});

// Karen's Umbreon: no market price anywhere, but TCGplayer has live
// listings (2 from $2,000, the cheapest Lightly Played). The feed must
// show the lowest listing as a lowest listing — never as a market price —
// and link the product page on the cheapest copy's condition.
test("no market price but live TCGplayer listings shows the lowest listing, never a market price", () => {
  const quote = makeQuote([
    {
      key: "holofoil",
      label: "Holofoil",
      market: null,
      low: 2000,
      mid: null,
      high: null,
      currency: "USD",
      productUrl: "https://www.tcgplayer.com/product/631878",
      listings: 2,
      lowCondition: "Lightly Played",
    },
  ]);
  quote.source = "tcgplayer";
  const result = feed(quote, lane("empty", []), lane("empty", []));
  const row = result.reference.find((entry) => entry.id === "lowest-listing");
  assert.ok(row);
  assert.equal(row.label, "Lowest listing");
  assert.equal(row.value, "$2,000");
  assert.match(row.sub ?? "", /Lightly Played/);
  assert.match(row.sub ?? "", /2 listings/);
  assert.ok(row.href?.includes("/product/631878"));
  assert.ok(row.href?.includes("Condition=Lightly+Played"));
  assert.equal(result.reference.some((entry) => entry.id === "market"), false);
  assert.equal(result.ended.some((entry) => entry.id === "lowest-listing"), false);
  assert.equal(result.ended.some((entry) => entry.sub === "No quote came back for this card"), false);
  // No market hero is invented from the listing low: no numbers at all
  // for the strip, so there is no summary.
  assert.equal(result.summary, null);
});

test("a known printing with no market and no listing price links the product page", () => {
  const quote = makeQuote([
    {
      key: "holofoil",
      label: "Holofoil",
      market: null,
      low: null,
      mid: null,
      high: null,
      currency: "USD",
      productUrl: "https://www.tcgplayer.com/product/631878",
    },
  ]);
  const result = feed(quote, lane("empty", []), lane("empty", []));
  const row = result.reference.find((entry) => entry.id === "market-missing");
  assert.ok(row);
  assert.equal(row.sub, "Open the live page");
  assert.ok(row.href?.includes("/product/631878"));
  assert.equal(result.reference.some((entry) => entry.id === "market"), false);
  assert.equal(result.ended.some((entry) => entry.id === "market-missing"), false);
});

test("graded view shows the raw lowest listing beside the grade", () => {
  const quote = makeQuote([
    {
      key: "holofoil",
      label: "Holofoil",
      market: null,
      low: 2000,
      mid: null,
      high: null,
      currency: "USD",
      productUrl: "https://www.tcgplayer.com/product/631878",
      listings: 2,
      lowCondition: "Lightly Played",
    },
  ]);
  const result = feed(quote, lane("empty", []), lane("empty", []), { source: "all", condition: "PSA", grade: "8", wear: "NM" });
  const row = result.reference.find((entry) => entry.id === "raw-lowest-listing");
  assert.ok(row);
  assert.equal(row.value, "$2,000");
  assert.match(row.sub ?? "", /Lightly Played/);
  // The grade disclaimer belongs on the hero number only — never inside
  // a TCGplayer-badged row.
  assert.match(row.sub ?? "", /ungraded/);
  assert.doesNotMatch(row.sub ?? "", /not PSA 8/);
  assert.ok(row.href?.includes("/product/631878"));
  assert.equal(result.ended.some((entry) => entry.id === "raw-lowest-listing"), false);
  assert.equal(result.summary, null);
});

// Gold Star Espeon, PSA 8 (Dec 22): the free feeds carry a raw TCGplayer
// market of $1,900 refreshed May 18, 2026 and NO graded quote. The old
// feed fell back to the raw number while the chip still said "PSA 8" —
// the hero must be "—" with the raw number cited inline, labelled raw,
// with its date, and the TCGplayer row must live in Reference prices,
// never in "Ended recently".
test("graded view with no graded quote shows — for Market and cites the raw price inline", () => {
  const quote = { ...makeQuote([variant("holofoil", 1900)]), updatedAt: "2026-05-18" };
  const result = feed(quote, lane("empty", []), lane("empty", []), { source: "all", condition: "PSA", grade: "8", wear: "NM" });
  assert.equal(result.summary?.label, "PSA 8");
  assert.equal(result.summary?.market, null, "no graded quote, so no Market number under the grade chip");
  assert.equal(result.summary?.marketNote, "No PSA 8 price in free feeds — raw card $1,900, stale since May 18, 2026");
  assert.equal(result.summary?.marketSource, null);
  const row = result.reference.find((entry) => entry.id === "raw-beside-grade");
  assert.ok(row, "raw market row is in Reference prices");
  assert.equal(row.label, "TCGplayer market price");
  assert.equal(row.value, "$1,900");
  assert.match(row.sub ?? "", /raw, Near Mint, from TCGplayer sales/);
  assert.doesNotMatch(row.sub ?? "", /not PSA 8/);
  assert.equal(row.when, "Stale since May 18, 2026");
  assert.equal(result.ended.some((entry) => entry.id === "raw-beside-grade"), false);
  assert.equal(result.ended.length, 0, "Ended recently holds sales only — no market rows");
  assert.equal(result.notice, "Live rows are PSA 8 listings.");
  assert.doesNotMatch(result.notice ?? "", /market number above is the raw card/);
});

// Gold Star Espeon, PSA 8, WITH recorded sales (Dan Dec 25 ~2:22pm):
// our own sales are primary — the free-feed "no price" language never
// leads when the comp has rows, and the notice carries no free-feed
// blame either. The raw $1,900 stays out of the hero entirely.
test("graded view with recorded sales never leads with the free-feed no-price note", () => {
  const quote = { ...makeQuote([variant("holofoil", 1900)]), updatedAt: "2026-05-18" };
  const result = buildFeed({
    card,
    modifiers: [],
    quote,
    variantKey: null,
    auctions: lane("empty", []),
    buyNow: lane("empty", []),
    pin: emptyPin,
    filters: { source: "all", condition: "PSA", grade: "8", wear: "NM" },
    comp: { medianCents: 1687500, estimateHidden: false, saleCount: 10, thinMarket: false },
  });
  assert.equal(result.summary?.label, "PSA 8");
  assert.equal(result.summary?.market, null);
  assert.equal(result.summary?.marketNote, null, "recorded sales exist, so no free-feed dead end");
  assert.equal(result.summary?.compMarket, "$16,875");
  assert.equal(result.summary?.compMarketNote, "10 recorded sales · median");
  assert.equal(result.notice, "Live rows are PSA 8 listings.");
  assert.doesNotMatch(result.notice ?? "", /free feeds/);
});

// An empty auction lane is a true empty lane, not a broken search
// (Dec 22 follow-up): no PSA 8 Espeon Gold Star auction is live, so the
// auction search returns 0 results. The feed must say so plainly and
// point at the Buy It Now search instead of linking out to the dead
// auction search — and the live BIN row still renders.
test("empty auction lane says so honestly and points at Buy It Now", () => {
  const quote = makeQuote([variant("holofoil", 1900)], null, []);
  const result = feed(quote, lane("empty", []), lane("live", [listing(35000)]), { source: "all", condition: "PSA", grade: "8", wear: "NM" });
  const row = result.live.find((entry) => entry.id === "auction-link · PSA 8");
  assert.ok(row, "empty auction lane renders a row");
  assert.equal(row.label, "Auctions · PSA 8");
  assert.equal(row.sub, "No live PSA 8 auctions right now — see Buy It Now.");
  assert.equal(row.value, "Open eBay");
  assert.equal(row.quiet, true);
  const href = new URL(row.href ?? "");
  assert.equal(href.searchParams.get("LH_BIN"), "1", "the row points at the Buy It Now search");
  assert.equal(href.searchParams.has("LH_Auction"), false, "no link to the 0-result auction search");
  assert.equal(href.searchParams.get("_nkw"), "Pokemon Umbreon ex Unseen Forces #112 PSA 8", "the BIN link carries the lane's words");
  assert.equal(result.live.some((entry) => (entry.href ?? "").includes("LH_Auction")), false, "no live row links to an auction search");
  // (b) The section's only "Open eBay" link is the empty-auction row —
  // it must be the BIN search, not the dead auction search.
  const openEbay = result.live.filter((entry) => entry.value === "Open eBay");
  assert.equal(openEbay.length, 1, "one Open eBay link in the live section");
  assert.equal(new URL(openEbay[0]!.href ?? "").searchParams.get("LH_BIN"), "1");
  const bin = result.live.find((entry) => entry.id.startsWith("bin-"));
  assert.ok(bin, "the live Buy It Now listing still renders");
  assert.equal(bin.value, "$35,000");
  // (a) The fixed-price listing says Buy It Now on its face.
  assert.match(bin.sub ?? "", /^Buy It Now/);
});

// Live rows say which format they are: a fixed-price listing is
// labelled Buy It Now, an auction is labelled Auction.
test("live rows label their format — Buy It Now and Auction", () => {
  const quote = makeQuote([variant("holofoil", 250)]);
  const auctionListing = { ...listing(3200), bids: 3, endsAt: "2026-12-25T00:00:00.000Z" };
  const result = feed(quote, lane("live", [auctionListing]), lane("live", [listing(4000)]), { source: "all", condition: "PSA", grade: "8", wear: "NM" });
  const auction = result.live.find((entry) => entry.id.startsWith("auction-"));
  assert.ok(auction, "the live auction listing renders");
  assert.match(auction.sub ?? "", /^Auction/);
  assert.match(auction.sub ?? "", /3 bids/);
  const bin = result.live.find((entry) => entry.id.startsWith("bin-"));
  assert.ok(bin, "the live Buy It Now listing renders");
  assert.match(bin.sub ?? "", /^Buy It Now/);
});

// The 8-day freshness split (Dec 25, Dan) reads the listed date off the
// live rows: every row carries listedAt (ms epoch) for both kinds —
// auctions age by when they were listed, not when they end — and the
// existing order is kept exactly: auctions ending soonest first, then
// Buy It Now newest first. The split itself lives in FreshFirstList.
test("live rows carry the listed date for the 8-day freshness split", () => {
  const day = 24 * 60 * 60 * 1000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const now = Date.now();
  const quote = makeQuote([variant("holofoil", 250)]);
  const auctionListing = { ...listing(3200), bids: 3, endsAt: iso(now + 60 * 60 * 1000), listedAt: iso(now - 20 * day) };
  const freshBin = { ...listing(4000), listedAt: iso(now - 1 * day) };
  const staleBin = { ...listing(3000), listedAt: iso(now - 20 * day) };
  const result = feed(quote, lane("live", [auctionListing]), lane("live", [freshBin, staleBin]), { source: "all", condition: "PSA", grade: "8", wear: "NM" });
  const rows = result.live.filter((entry) => entry.id.startsWith("auction-") || entry.id.startsWith("bin-"));
  assert.equal(rows.length, 3, "all three live rows render");
  assert.ok(rows[0]!.id.startsWith("auction-"), "auction first — ending soonest");
  assert.ok(rows[1]!.label.includes("4000") || rows[1]!.value === "$4,000", "fresh BIN second — newest first");
  for (const row of rows) assert.ok(Number.isFinite(row.listedAt), "every live row carries listedAt");
  assert.ok(rows[1]!.listedAt! > now - 8 * day, "fresh row is inside 8 days");
  assert.ok(rows[0]!.listedAt! < now - 8 * day, "stale auction ages by listed date, not by its end in an hour");
  assert.ok(rows[2]!.listedAt! < now - 8 * day, "stale BIN is older than 8 days");
});

// Same honest empty state in the raw/all view: no grade words, same
// Buy It Now pointer.
test("empty auction lane in the raw view points at Buy It Now too", () => {
  const result = feed(makeQuote([variant("holofoil", 250)]), lane("empty", []), lane("live", [listing(300)]));
  const row = result.live.find((entry) => entry.id === "auction-link");
  assert.ok(row, "empty auction lane renders a row");
  assert.equal(row.sub, "No live auctions right now — see Buy It Now.");
  assert.equal(new URL(row.href ?? "").searchParams.get("LH_BIN"), "1");
  assert.equal(result.live.some((entry) => (entry.href ?? "").includes("LH_Auction")), false);
});

// While the lanes are still loading the feed holds the "Checking eBay"
// placeholder — the honest empty state must not flash in its place.
test("empty auction lane still loading keeps the checking placeholder", () => {
  const checking: ListingLane = { status: "empty", listings: [], searchUrl: "https://www.ebay.com/sch/i.html", notice: "Checking eBay for this card." };
  const result = feed(makeQuote([variant("holofoil", 250)]), checking, lane("live", [listing(300)]), { source: "all", condition: "PSA", grade: "8", wear: "NM" });
  const row = result.live.find((entry) => entry.id === "auction-link · PSA 8");
  assert.ok(row);
  assert.equal(row.sub, "Checking eBay for this card.");
});

// Upstream dates more than 30 days old are stale, never current.
test("a fresh quote is Refreshed and an old one is Stale since", () => {
  const freshDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const fresh = feed(
    { ...makeQuote([variant("holofoil", 1900)]), updatedAt: freshDate },
    lane("empty", []),
    lane("empty", []),
    { source: "all", condition: "PSA", grade: "8", wear: "NM" },
  );
  const freshRow = fresh.reference.find((entry) => entry.id === "raw-beside-grade");
  assert.ok(freshRow);
  assert.match(freshRow.when ?? "", /^Refreshed /);
  assert.doesNotMatch(freshRow.when ?? "", /Stale/);
  assert.match(fresh.summary?.marketNote ?? "", /refreshed /);
  const stale = feed(
    { ...makeQuote([variant("holofoil", 1900)]), updatedAt: "2026-05-18" },
    lane("empty", []),
    lane("empty", []),
    { source: "all", condition: "raw", grade: "10", wear: "any" },
  );
  const staleRow = stale.reference.find((entry) => entry.id === "market");
  assert.ok(staleRow);
  assert.equal(staleRow.when, "Stale since May 18, 2026");
  assert.equal(stale.summary?.market, "$1,900");
  assert.equal(stale.summary?.marketWhen, "Stale since May 18, 2026");
  assert.equal(stale.summary?.marketSource, "TCGplayer");
});

// "Ended recently" is for sales only: the only rows that may sit there
// are sold averages. Market prices and links out to sales are reference.
test("Ended recently holds only sales; market rows live in Reference prices", () => {
  const quote = makeQuote(
    [{ key: "holofoil", label: "Holofoil", market: 250, low: 200, mid: 250, high: 300, currency: "USD", productUrl: null }],
    { trend: null, avg1: 40, avg7: 41, avg30: 42, low: 30, currency: "EUR", updatedAt: "2026-07-01", url: null, holo: null },
  );
  const result = feed(quote, lane("empty", []), lane("empty", []), { source: "cardmarket", condition: "PSA", grade: "8", wear: "NM" });
  assert.ok(result.ended.length > 0, "sold averages render in Ended recently");
  for (const row of result.ended) {
    assert.equal(row.label, "Raw sold average");
    assert.match(row.value, /^€/, "Cardmarket figures carry their currency");
    assert.match(row.sub ?? "", /raw, ungraded/);
    assert.equal(row.when, "Stale since Jul 1, 2026");
  }
  const all = feed(quote, lane("empty", []), lane("empty", []));
  assert.equal(all.ended.length, 0, "no sales rows in the feed at all-source, so Ended recently is empty");
  assert.ok(all.reference.some((entry) => entry.id === "market"), "market price is reference");
  assert.ok(all.reference.some((entry) => entry.id === "ebay-sold"), "eBay sold link is reference");
  assert.ok(all.more.some((entry) => entry.id === "range"), "price range stays in extra detail");
});

// Labelling rule: every price figure renders with source (its badge),
// scope (grade/finish/condition in label or sub) and a freshness date
// (its `when`), or it does not render. A sweep over the reference,
// ended and extra-detail rows: any row whose value is a price must have
// a `when`.
test("every rendered price figure carries a freshness date", () => {
  const quote = makeQuote(
    [{ key: "holofoil", label: "Holofoil", market: 1900, low: 1800, mid: 1900, high: 2000, currency: "USD", productUrl: "https://www.tcgplayer.com/product/631878" }],
    { trend: 45, avg1: 40, avg7: 41, avg30: 42, low: 30, currency: "EUR", updatedAt: "2026-07-01", url: null, holo: null },
    [{ company: "PSA", grade: "8", market: 3093, low: 3000, high: 5000, currency: "USD" }],
  );
  quote.updatedAt = "2026-05-18";
  const priced = /^[$€£¥]/;
  for (const filters of [
    { source: "all", condition: "PSA", grade: "8", wear: "NM" },
    { source: "all", condition: "raw", grade: "10", wear: "any" },
    { source: "cardmarket", condition: "PSA", grade: "8", wear: "NM" },
  ] as Filters[]) {
    const result = feed(quote, lane("empty", []), lane("empty", []), filters);
    for (const row of [...result.reference, ...result.ended, ...result.more]) {
      if (priced.test(row.value)) {
        assert.ok(row.when, `${row.id} shows a price (${row.value}) with no freshness date`);
      }
    }
  }
});

// Slice 18C (§34.7): % of market value on the live eBay rows — the
// row's price against the comp estimate for the exact card+grade —
// and the comp estimate as a strip stat. The % hides with the
// estimate: a hidden estimate annotates nothing and the strip says
// why instead of showing a number.
test("comp estimate annotates live eBay rows with % of market value and the strip stat", () => {
  const comp = { medianCents: 100000, estimateHidden: false, saleCount: 5, thinMarket: false };
  const result = buildFeed({
    card,
    modifiers: [],
    quote: makeQuote([variant("holofoil", 250)]),
    variantKey: null,
    auctions: lane("live", [listing(800)]),
    buyNow: lane("live", [listing(1000), listing(1500)]),
    pin: emptyPin,
    filters: allFilters,
    comp,
  });
  assert.deepEqual(
    result.live.filter((row) => row.pctOfMarket).map((row) => row.pctOfMarket),
    [
      { pct: 80, marketCents: 100000, band: "under" },
      { pct: 100, marketCents: 100000, band: "at" },
      { pct: 150, marketCents: 100000, band: "over" },
    ],
  );
  assert.equal(result.summary?.compMarket, "$1,000");
  assert.equal(result.summary?.compMarketNote, "5 recorded sales · median");
});

test("comp estimate hidden: no % on any row, strip says the sales disagree", () => {
  const comp = { medianCents: null, estimateHidden: true, saleCount: 2, thinMarket: true };
  const result = buildFeed({
    card,
    modifiers: [],
    quote: makeQuote([variant("holofoil", 250)]),
    variantKey: null,
    auctions: lane("live", [listing(800)]),
    buyNow: lane("live", [listing(1000)]),
    pin: emptyPin,
    filters: allFilters,
    comp,
  });
  assert.equal(result.live.filter((row) => row.pctOfMarket).length, 0);
  assert.equal(result.summary?.compMarket, null);
  assert.equal(result.summary?.compMarketNote, "Sales disagree — no comp estimate");
});

test("comp estimate: no % on non-USD rows — a % across currencies would be invented", () => {
  const comp = { medianCents: 100000, estimateHidden: false, saleCount: 5, thinMarket: false };
  const result = buildFeed({
    card,
    modifiers: [],
    quote: makeQuote([variant("holofoil", 250)]),
    variantKey: null,
    auctions: lane("live", [listing(800, "EUR")]),
    buyNow: lane("live", [listing(1000)]),
    pin: emptyPin,
    filters: allFilters,
    comp,
  });
  assert.equal(result.live.filter((row) => row.pctOfMarket).length, 1);
  assert.equal(result.live.find((row) => row.pctOfMarket)?.pctOfMarket?.pct, 100);
});

test("comp estimate: thin market is stated beside the sale count", () => {
  const comp = { medianCents: 100000, estimateHidden: false, saleCount: 2, thinMarket: true };
  const result = buildFeed({
    card,
    modifiers: [],
    quote: makeQuote([variant("holofoil", 250)]),
    variantKey: null,
    auctions: lane("live", [listing(800)]),
    buyNow: lane("live", []),
    pin: emptyPin,
    filters: allFilters,
    comp,
  });
  assert.equal(result.summary?.compMarket, "$1,000");
  assert.equal(result.summary?.compMarketNote, "2 recorded sales · median · thin market");
});
