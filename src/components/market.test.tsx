import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CurrencyProvider } from "./currency";
import { DeskThumb, DeskNav } from "./desk";
import { CardMarket, CompactSection, ConditionControls, MarketFilters, MarketStrip, RowView } from "./market";
import { PrintingPicker } from "./printing-picker";
import { buildFeed, DEFAULT_FILTERS, type FeedRow, type FeedSummary } from "../lib/feed";
import type { ListingLane, Pin, PriceQuote, PublicCard, VariantQuote } from "../lib/types";

// Desk + market cleanup (Dec 21, 2026): the market lanes stack with Live
// now first (never two side-by-side lanes inside a half-width card), the
// summary is a stat strip with Market as the hero, and a dead thumbnail
// URL degrades to the name tile instead of a broken icon.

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

const quote: PriceQuote = {
  source: "pokemon-tcg",
  updatedAt: null,
  productUrl: null,
  variants: [{ key: "holofoil", label: "holofoil", market: 250, low: null, mid: null, high: null, currency: "USD", productUrl: null }],
  cardmarket: null,
  graded: [],
  trends: [],
};

const emptyLane: ListingLane = { status: "empty", listings: [], searchUrl: "", notice: null };
const emptyPin: Pin = { source: "other", price: "", note: "" };

function marketMarkup() {
  return renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={card}
        modifiers={[]}
        quote={quote}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ ...DEFAULT_FILTERS }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
}

test("market lanes stack with Live now first and no Reference prices section", () => {
  const html = marketMarkup();
  const liveAt = html.indexOf("Live now");
  assert.ok(liveAt > -1, "Live now section renders");
  // Dec 25: the Reference prices section is gone — the graded panel
  // and the charts already carry those numbers, and the eBay link-out
  // that lived there is a discreet footer link in the sales module.
  assert.equal(html.indexOf("Reference prices"), -1, "Reference prices section does not render");
  // The feed carries no individual sale rows — market prices and links
  // out to sales are reference, so "Ended recently" has nothing to show
  // in the all-source view.
  assert.equal(html.indexOf("Ended recently"), -1, "no sales rows, so no Ended recently section");
});

test("Ended recently renders only under the Cardmarket filter, with sales averages", () => {
  const withSales: PriceQuote = {
    ...quote,
    cardmarket: { trend: null, avg1: null, avg7: 41, avg30: null, low: null, currency: "EUR", updatedAt: null, url: null, holo: null },
  };
  const html = renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={card}
        modifiers={[]}
        quote={withSales}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ ...DEFAULT_FILTERS, source: "cardmarket" }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
  const endedAt = html.indexOf("Ended recently");
  assert.ok(endedAt > -1, "Ended recently section renders for sold averages");
  assert.ok(html.includes("Sold average"), "sold average row is in Ended recently");
  assert.ok(html.includes("€41.00"), "Cardmarket figure carries its currency");
  assert.equal(html.indexOf("Reference prices"), -1, "no market rows are kept under this filter");
});

test("extra detail renders as a compact stat list, keeping every figure", () => {
  // Dan, Dec 25 ~11:43pm: the extra-detail cards (Cardmarket trend
  // price, 7-day price, lowest listing, sold average, price range, and
  // the search link-outs) were huge stacked cards. The compact list
  // keeps every figure — label, scope, source, freshness, value —
  // as two tight lines per row, with no big-card chrome: no badge
  // pill, no serif hero price.
  const rows: FeedRow[] = [
    { id: "cardmarket-1", source: "cardmarket", label: "Sold average", sub: "7-day average · raw, ungraded", value: "€41.00", when: "As of Dec 20, 2026", href: "https://www.cardmarket.com/en/Pokemon/Products/Singles/Unseen-Forces/Umbreon-ex", link: false, at: 0, order: 2 },
    { id: "trend", source: "cardmarket", label: "Trend price", sub: "Raw, ungraded", value: "€38.50", when: "As of Dec 20, 2026", href: "https://www.cardmarket.com/en/Pokemon/Products/Singles/Unseen-Forces/Umbreon-ex", link: false, at: 0, order: 1 },
    { id: "low", source: "cardmarket", label: "Lowest listing", sub: "Raw, ungraded", value: "€30.00", when: "As of Dec 20, 2026", href: "https://www.cardmarket.com/en/Pokemon/Products/Singles/Unseen-Forces/Umbreon-ex", link: false, at: 0, order: 2 },
    { id: "range", source: "tcgplayer", label: "Price range", sub: "holofoil · raw, Near Mint · Mid $275.00", value: "$200.00 – $350.00", when: "Refreshed Dec 20, 2026", href: "https://www.tcgplayer.com/product/1", link: false, at: 0, order: 0 },
    { id: "facebook", source: "pin", badge: "Facebook", label: "Marketplace search", sub: "Opens Facebook. Not scanned.", value: "Open", when: null, href: "https://www.facebook.com/marketplace/search/?query=Umbreon%20ex", link: true, at: 0, order: 8 },
  ];
  const html = renderToStaticMarkup(<CompactSection title="More" rows={rows} />);
  assert.ok(html.includes("More"), "section heading stays");
  for (const row of rows) {
    assert.ok(html.includes(row.label), `${row.label} label stays`);
    assert.ok(html.includes(row.value), `${row.label} value stays`);
    if (row.sub) assert.ok(html.includes(row.sub), `${row.label} scope stays`);
    if (row.when) assert.ok(html.includes(row.when), `${row.label} freshness stays`);
  }
  assert.ok(html.includes("Cardmarket"), "Cardmarket rows still carry their source");
  assert.ok(html.includes("TCGplayer"), "TCGplayer row still carries its source");
  assert.ok(html.includes("Facebook"), "search link-out still carries its source");
  assert.ok(html.includes("divide-y divide-white/[0.06]"), "rows share one divided list, not separate cards");
  assert.ok(!html.includes("text-xl"), "no big serif price");
  assert.ok(!html.includes("rounded-full px-2 py-0.5"), "no badge pill");
  assert.ok(html.includes("text-sm font-medium"), "values render at compact size");
});

test("extra detail with no rows renders nothing", () => {
  assert.equal(renderToStaticMarkup(<CompactSection title="More" rows={[]} />), "", "empty list renders nothing");
});

test("Ended recently under the Cardmarket filter is compact too", () => {
  // The same sold-average rows land in "Ended recently" under the
  // Cardmarket filter — they were big cards there as well, so they get
  // the same compact treatment instead of staying huge under that
  // filter. Reuses the withSales fixture from the section test above.
  const withSales: PriceQuote = {
    ...quote,
    cardmarket: { trend: null, avg1: null, avg7: 41, avg30: null, low: null, currency: "EUR", updatedAt: null, url: null, holo: null },
  };
  const html = renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={card}
        modifiers={[]}
        quote={withSales}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ ...DEFAULT_FILTERS, source: "cardmarket" }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
  assert.ok(html.includes("Sold average"), "sold average still renders");
  assert.ok(html.includes("€41.00"), "figure still renders");
  assert.ok(html.includes("divide-y divide-white/[0.06]"), "Ended recently uses the compact list");
  assert.ok(!html.includes("text-xl"), "no big-card price anywhere in this view");
});

test("Extra detail toggle counts every more row, collapsed by default", () => {
  // Full raw view: price range + 3 Cardmarket averages + trend +
  // lowest listing + 4 search link-outs = 10 rows behind the toggle.
  const full: PriceQuote = {
    ...quote,
    variants: [{ key: "holofoil", label: "holofoil", market: 250, low: 200, mid: 275, high: 350, currency: "USD", productUrl: null }],
    cardmarket: { trend: 38.5, avg1: 39, avg7: 41, avg30: 45, low: 30, currency: "EUR", updatedAt: "2026-12-20", url: null, holo: null },
  };
  const html = renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={card}
        modifiers={[]}
        quote={full}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ ...DEFAULT_FILTERS }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
  assert.ok(html.includes("Extra detail (10)"), "toggle counts all ten more rows");
  assert.ok(!html.includes("Trend price"), "rows stay hidden until the toggle opens");
  assert.ok(!html.includes("divide-y divide-white/[0.06]"), "no compact list renders while collapsed");
});

test("Extra detail in a graded view counts only the raw Cardmarket averages", () => {
  // Graded views get no search link-outs in "more" — just the raw
  // Cardmarket averages beside the grade.
  const withSales: PriceQuote = {
    ...quote,
    cardmarket: { trend: 38.5, avg1: 39, avg7: 41, avg30: 45, low: 30, currency: "EUR", updatedAt: "2026-12-20", url: null, holo: null },
  };
  const html = renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={card}
        modifiers={[]}
        quote={withSales}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ ...DEFAULT_FILTERS, condition: "PSA", grade: "8" }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
  assert.ok(html.includes("Extra detail (3)"), "graded view counts the three sold averages");
});

test("Extra detail with no Cardmarket data counts only the search link-outs", () => {
  // Empty state: no Cardmarket figures at all — the toggle offers the
  // four search link-outs plus the honest "no euro sale average" row,
  // and no Cardmarket figure is invented.
  const html = marketMarkup();
  assert.ok(html.includes("Extra detail (5)"), "toggle counts the four search link-outs plus the no-data row");
  assert.ok(!html.includes("Sold average"), "no sold average without Cardmarket data");
  assert.ok(!html.includes("Trend price"), "no trend price without Cardmarket data");
  // The no-data row itself lives behind the toggle, so verify it in the
  // feed directly rather than in the collapsed markup.
  const feed = buildFeed({ card, modifiers: [], quote, variantKey: null, auctions: emptyLane, buyNow: emptyLane, pin: emptyPin, filters: { ...DEFAULT_FILTERS } });
  assert.equal(feed.more.length, 5, "five more rows: no-data row plus four search link-outs");
  assert.ok(feed.more.some((row) => row.id === "cardmarket-missing"), "the honest no-data row is in more");
  assert.ok(feed.more.some((row) => row.sub === "No euro sale average for this card"), "the no-data row says so plainly");
});

test("market summary is a stat strip with Market as the hero", () => {
  // Dan's words (Dec 21): the old one-line string ("PSA 8 · Live
  // $2,640–$15,000 · 14 listings · Market $690 · Sold avg (7d) $196.25")
  // was not easy to parse. The strip keeps every number but labels them,
  // with Market largest and in the accent color.
  const full: FeedSummary = { label: "PSA 8", liveRange: "$2,640–$15,000", liveCount: 14, market: "$690", marketNote: null, marketSource: "Scrydex", marketWhen: "Refreshed Dec 20, 2026", soldAvg7: "$196.25", soldAvg7Note: "Cardmarket · raw · As of Dec 20, 2026" };
  const html = renderToStaticMarkup(<MarketStrip summary={full} />);
  assert.ok(html.includes("Market summary"), "strip is labelled");
  assert.ok(html.includes("text-3xl"), "hero value is the largest type in the strip");
  assert.ok(html.includes("$690"), "hero shows the market price");
  assert.ok(html.includes("PSA 8"), "grade label stays attached to the numbers");
  assert.ok(html.includes("$2,640–$15,000"), "live range still appears");
  assert.ok(html.includes(">14</div>"), "listing count still appears");
  assert.ok(html.includes("$196.25"), "sold average still appears");
  assert.ok(html.includes("Sold avg (7d)"), "sold average is labelled");
  assert.ok(html.includes("Scrydex"), "market price carries its source");
  assert.ok(html.includes("Refreshed Dec 20, 2026"), "market price carries its freshness");
  assert.ok(html.includes("Cardmarket · raw"), "sold average carries source and scope");
  assert.ok(html.includes("eBay · live listings"), "live range carries its source");
});

test("stat strip shows — with the raw number cited inline when no graded quote exists", () => {
  // Gold Star Espeon, PSA 8: no graded quote, raw card $1,900 from
  // May 18. The hero must be a dash — never the raw number under the
  // grade chip — with the raw number cited inline, labelled raw, dated.
  const noGraded: FeedSummary = {
    label: "PSA 8",
    liveRange: "$3,200–$4,000",
    liveCount: 2,
    market: null,
    marketNote: "No PSA 8 price in free feeds — raw card $1,900, stale since May 18, 2026",
    marketSource: null,
    marketWhen: null,
    soldAvg7: null,
    soldAvg7Note: null,
  };
  const html = renderToStaticMarkup(<MarketStrip summary={noGraded} />);
  assert.ok(html.includes("text-3xl"), "the dash is the hero");
  assert.ok(html.includes(">—</div>"), "hero is a dash, not a number");
  assert.ok(html.includes("No PSA 8 price in free feeds"), "the inline text explains the dash");
  assert.ok(html.includes("raw card $1,900"), "the raw number is cited, labelled raw");
  assert.ok(html.includes("stale since May 18, 2026"), "the raw number carries its date");
  assert.ok(html.includes("$3,200–$4,000"), "live range still shows");
});

test("stat strip market note wraps inside its column instead of pinning the strip to 320px", () => {
  // The no-graded-quote note at max-w-xs (320px) with shrink-0 pinned
  // the strip to 320px — wider than the desk panel's ~224px column at
  // 390px, so the whole page went 474px wide and clipped on both edges.
  // Below sm the note's block takes the full row and the note wraps
  // inside it; sm+ keeps the old capped width.
  const noGraded: FeedSummary = {
    label: "PSA 8",
    liveRange: "$3,200–$4,000",
    liveCount: 2,
    market: null,
    marketNote: "No PSA 8 price in free feeds — raw card $1,900, stale since May 18, 2026",
    marketSource: null,
    marketWhen: null,
    soldAvg7: null,
    soldAvg7Note: null,
  };
  const html = renderToStaticMarkup(<MarketStrip summary={noGraded} />);
  assert.ok(html.includes("No PSA 8 price in free feeds"), "the honesty copy is unchanged");
  assert.ok(html.includes("stale since May 18, 2026"), "the raw number still carries its date");
  assert.ok(html.includes("w-full min-w-0 sm:w-auto"), "the note block takes the full row below sm");
  assert.ok(html.includes("max-w-full"), "the note wraps inside its column below sm");
  assert.ok(html.includes("sm:max-w-xs"), "the note keeps its capped width at sm+");
});

test("stat strip omits Market gracefully when the feeds have none", () => {
  // Market is intermittently absent — the strip must handle it by
  // omitting the hero, never inventing a number.
  const noMarket: FeedSummary = { label: "PSA 8", liveRange: "$3,200–$4,000", liveCount: 2, market: null, marketNote: null, marketSource: null, marketWhen: null, soldAvg7: null, soldAvg7Note: null };
  const html = renderToStaticMarkup(<MarketStrip summary={noMarket} />);
  assert.ok(!html.includes("text-3xl"), "no hero without a market price");
  assert.ok(html.includes("PSA 8"), "grade label still shows");
  assert.ok(html.includes("$3,200–$4,000"), "live range still shows");
  assert.ok(html.includes(">2</div>"), "listing count still shows");
});

test("the feed notice lives inside the strip, not below the feed", () => {
  const full: FeedSummary = { label: "PSA 8", liveRange: "$2,640–$15,000", liveCount: 14, market: "$690", marketNote: null, marketSource: "Scrydex", marketWhen: null, soldAvg7: null, soldAvg7Note: null };
  const html = renderToStaticMarkup(<MarketStrip summary={full} notice="Live rows are PSA 8 listings." />);
  assert.ok(html.includes("Live rows are PSA 8 listings."), "notice renders in the strip");
  assert.ok(html.indexOf("Live rows are PSA 8 listings.") > html.indexOf("Market summary"), "notice sits inside the strip element");
  assert.ok(!marketMarkup().includes("border-dashed"), "no dashed notice box below the feed");
});

test("market summary strip renders the market hero on the card", () => {
  const html = marketMarkup();
  assert.ok(html.includes("Market summary"), "strip is labelled");
  assert.ok(html.includes("$250"), "strip shows the market price");
  assert.ok(html.includes("text-3xl"), "market price is the hero");
});

test("no stat strip when the feed has no numbers at all", () => {
  const noQuote: PriceQuote = { ...quote, variants: [{ key: "holofoil", label: "holofoil", market: null, low: null, mid: null, high: null, currency: "USD", productUrl: null }] };
  const html = renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={card}
        modifiers={[]}
        quote={noQuote}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ ...DEFAULT_FILTERS }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
  assert.ok(!html.includes("Market summary"), "no strip with no numbers");
});

test("an empty auctions lane collapses to a quiet row, not a listing card", () => {
  // "Auctions · PSA 8 / No live listings right now. Open eBay to check."
  // is a placeholder for absent listings, not a listing — it must not
  // render as a full-height card with a badge and a price. Below sm the
  // message drops to its own line in full instead of truncating to
  // "No li…" in the desk panel's narrow column; at sm+ it is one line.
  const row = {
    id: "auction-link",
    source: "ebay" as const,
    label: "Auctions · PSA 8",
    sub: "No live listings right now. Open eBay to check.",
    value: "Open eBay",
    when: null,
    href: "https://www.ebay.com/sch/i.html",
    link: true,
    quiet: true,
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(html.includes("data-quiet"), "quiet row is marked");
  assert.ok(html.includes("No live listings right now"), "the message still reads");
  assert.ok(html.includes("Open eBay"), "the eBay link is still there");
  assert.ok(!html.includes("bg-[#c9503f]/25"), "no source badge on a quiet row");
  assert.ok(html.includes("basis-full"), "the message gets its own line below sm");
  assert.ok(html.includes("sm:truncate"), "the message still truncates to one line at sm+");
});

test("a live eBay title truncates to one line, with a chevron to expand it", () => {
  // Dan Dec 25: the full eBay title runs long and makes every live row
  // a different height, so live rows truncate to one line with an
  // ellipsis — uniform height wins on a phone, and the card page
  // already names the card. The full title is behind its own chevron,
  // not the title itself: tapping the title still opens eBay, because
  // the row is a link. Desktop hover still gets the full title.
  const row = {
    id: "bin-1",
    source: "ebay" as const,
    label: "Pokémon Umbreon/Noval ex 112/115 – Unseen Forces 2005 – Holo PSA 8",
    sub: "Free shipping · Graded",
    value: "$3,093",
    when: "Listed 46h ago",
    image: null,
    href: "https://www.ebay.com/itm/1",
    link: false,
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(html.includes("flex-1 truncate"), "title truncates to one line with an ellipsis");
  assert.ok(!html.includes("line-clamp-3"), "no three-line clamp on a live eBay title");
  assert.ok(!html.includes("sm:line-clamp-2"), "no two-line clamp at sm+ either");
  assert.ok(html.includes('title="Pokémon Umbreon/Noval ex 112/115 – Unseen Forces 2005 – Holo PSA 8"'), "full title on hover");
  assert.ok(html.includes('role="button"'), "the expand affordance is its own control");
  assert.ok(html.includes('aria-expanded="false"'), "collapsed by default");
  assert.ok(html.includes("Show full title"), "the control says what it does");
  assert.ok(html.includes("Pokémon Umbreon/Noval ex 112/115"), "title text is still in the DOM");
  assert.ok(html.includes("$3,093"), "price is still there");
  assert.ok(html.includes("Listed 46h ago"), "date is still there");
  assert.ok(html.includes("bg-[#c9503f]/25"), "eBay badge is still there");
});

test("a short live eBay title has no expand chevron", () => {
  // The affordance only appears when the title actually truncates —
  // a short title needs nothing expanded, so no control renders.
  const row = {
    id: "bin-2",
    source: "ebay" as const,
    label: "Espeon Gold Star PSA 8",
    sub: "Buy It Now · Free shipping",
    value: "$16,875",
    when: "Listed 2h ago",
    image: null,
    href: "https://www.ebay.com/itm/2",
    link: false,
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(html.includes("flex-1 truncate"), "still one line");
  assert.ok(!html.includes('role="button"'), "no expand control for a title that fits");
  assert.ok(html.includes("Espeon Gold Star PSA 8"), "title text is still in the DOM");
});

test("a non-eBay feed row keeps the multi-line clamp and gets no chevron", () => {
  // The one-line rule is for live eBay titles only. Reference rows
  // ("TCGplayer market price") are short labels that never reach the
  // clamp, and Charsi's own listing titles are never rendered here.
  const row = {
    id: "market",
    source: "tcgplayer" as const,
    label: "TCGplayer market price",
    sub: "Espeon Gold Star · raw, Near Mint, from TCGplayer sales.",
    value: "$1,900",
    when: "Stale since May 18, 2026",
    href: "https://www.tcgplayer.com/product/1",
    link: false,
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(html.includes("line-clamp-3"), "non-eBay rows keep the three-line clamp below sm");
  assert.ok(html.includes("sm:line-clamp-2"), "and the two-line clamp at sm+");
  assert.ok(!html.includes('role="button"'), "no expand control on a non-eBay row");
});

test("the expand chevron never navigates to eBay", () => {
  // The row is a link, so the chevron must swallow its own tap:
  // without preventDefault the tap opens eBay instead of expanding,
  // and without stopPropagation the anchor's handlers still fire.
  const source = readFileSync(new URL("./market.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("event.preventDefault();"), "the toggle prevents the link navigation");
  assert.ok(source.includes("event.stopPropagation();"), "the toggle stops the tap reaching the row link");
  assert.ok(source.includes("setExpanded((current) => !current)"), "the toggle flips the expanded state");
});

test("thumbnail with an image renders the direct URL", () => {
  const html = renderToStaticMarkup(<DeskThumb card={card} />);
  assert.ok(html.includes('src="https://images.pokemontcg.io/ex10/112.png"'), "direct small URL is used first");
  assert.ok(!html.includes("Umbreon ex"), "no name tile when an image URL exists");
});

test("thumbnail with no image renders the name tile, never an empty img", () => {
  const imageless = { ...card, small: "", large: "" };
  const html = renderToStaticMarkup(<DeskThumb card={imageless} />);
  assert.ok(!html.includes("<img"), "no img element without a URL");
  assert.ok(html.includes("Umbreon ex"), "name tile shows the card name");
});

test("reverse-holo cards no longer show the set-logo caption", () => {
  // The caption was an internal note ("Set logo placed on the holo
  // photo.") rendered under the picture on the card page, the wishlist,
  // and the board. The image itself already signals the variant.
  const sources = ["card-page", "collection", "board"] as const;
  for (const name of sources) {
    const text = readFileSync(new URL(`./${name}.tsx`, import.meta.url), "utf8");
    assert.ok(!text.includes("Set logo placed on the holo photo."), `${name}.tsx has no caption`);
  }
});

test("a LEGEND's non-holo printing is labelled the World Championship deck version", () => {
  // The pack print of a LEGEND is holo-only; the only non-holo print is
  // the World Championship deck version (a separate product with a
  // different back, not tournament legal). The variant feed still calls
  // it "normal", so a bare "Non-holo" reads like an ordinary printing.
  const variants: VariantQuote[] = [
    { key: "normal", label: "Non-holo", market: 40, low: null, mid: null, high: null, currency: "USD" },
    { key: "holofoil", label: "Holo", market: 599, low: null, mid: null, high: null, currency: "USD" },
  ];
  const html = renderToStaticMarkup(
    <PrintingPicker variants={variants} activeKey={null} needsPick missing={null} worldChampionship />,
  );
  assert.ok(html.includes("Non-holo · World Championship deck"), "non-holo option names the World Championship deck");
  assert.ok(html.includes("Different back, not tournament legal."), "note discloses the different back");
  const plain = renderToStaticMarkup(
    <PrintingPicker variants={variants} activeKey={null} needsPick missing={null} />,
  );
  assert.ok(plain.includes("Non-holo"), "other cards keep the plain label");
  assert.ok(!plain.includes("World Championship"), "other cards get no WC label");
});

test("the desk thumbnail strip sticks below the header at every width", () => {
  // Round-2 live check (Dec 21): the strip scrolled away. Root cause was
  // the offset, not the stickiness: below lg the site header wraps to two
  // rows (~144px tall), so a top-16 bar slid underneath the taller header
  // and vanished. Round 4 (Dec 22): top-36 fixed two rows but the header
  // wraps to THREE rows at ~390px (~180px+ tall, more when signed in), so
  // the bar slid under it again on Dan's phone. The offset is no longer
  // a guess at all: SiteHeader measures its real height and publishes it
  // as --site-header-height, and the bar sticks at exactly that height
  // below lg (9rem is only the pre-measure fallback). Round 5 (Dec 25,
  // Dan on desktop): the same failure on the other viewport — the
  // "single-row header at lg+" the lg:top-16 override assumed is gone
  // (the header cluster outgrew the 1200px container, so the desktop
  // header wraps to two rows, ~101px), and top-16 slid the strip ~37px
  // under it. The measured variable now governs at EVERY width; no
  // lg: override is left. The bar is also no longer a flex item, and
  // its horizontal scroll lives on an inner wrapper, so the sticky
  // element itself has visible overflow.
  const rayquaza: PublicCard = { ...card, id: "dpp-DP47", name: "Rayquaza C LV.X", number: "DP47" };
  const html = renderToStaticMarkup(<DeskNav items={[{ key: "a", card }, { key: "b", card: rayquaza }]} />);
  const navAt = html.indexOf("<nav");
  assert.ok(navAt > -1, "nav renders");
  const navTag = html.slice(navAt, html.indexOf(">", navAt));
  assert.ok(navTag.includes("sticky"), "nav is sticky");
  assert.ok(navTag.includes("top-[var(--site-header-height,9rem)]"), "nav sticks at the header's measured height");
  assert.ok(!navTag.includes("top-36"), "no hard-coded two-row guess left on the nav");
  assert.ok(!navTag.includes("lg:top-"), "no desktop override left — the measured height governs at every width");
  assert.ok(navTag.includes("z-20"), "nav sits above the cards");
  assert.ok(!navTag.includes("overflow-x-auto"), "the sticky element itself has visible overflow");
  assert.ok(html.includes("overflow-x-auto"), "the thumbnail row still scrolls horizontally, on an inner wrapper");
  assert.ok(html.includes("Jump to Umbreon ex"), "first thumbnail jumps to its card");
  assert.ok(html.includes("Jump to Rayquaza C LV.X"), "second thumbnail jumps to its card");
});

test("the desk thumbnail strip highlights the card currently in view", () => {
  // Scroll-spy (Dec 25): on a long desk the strip marks the card under
  // it, so Dan can see which section he is in. Only one thumbnail is
  // ever active, and the highlight is the same on mobile and desktop
  // (the strip is the same element at both). Dec 25 follow-up (Dan on
  // phone): the gold ring was barely visible and clashed with the
  // yellow borders of the card art itself — the active card now sits
  // on a solid sky-blue tile (a color that never appears on a card
  // border) with a dark separator and a lift, and the nav buttons
  // have no border radius.
  const rayquaza: PublicCard = { ...card, id: "dpp-DP47", name: "Rayquaza C LV.X", number: "DP47" };
  const plain = renderToStaticMarkup(<DeskNav items={[{ key: "a", card }, { key: "b", card: rayquaza }]} />);
  assert.ok(!plain.includes("aria-current"), "no thumbnail is active without an active key");
  const html = renderToStaticMarkup(<DeskNav items={[{ key: "a", card }, { key: "b", card: rayquaza }]} activeKey="b" />);
  const activeAt = html.indexOf('aria-current="true"');
  assert.ok(activeAt > -1, "the active thumbnail is marked aria-current");
  assert.equal((html.match(/aria-current="true"/g) ?? []).length, 1, "only one thumbnail is active at a time");
  assert.equal((html.match(/bg-\[#5ec8f2\]/g) ?? []).length, 1, "exactly one tile marks the active card");
  const buttonAt = html.lastIndexOf("<button", activeAt);
  const buttonTag = html.slice(buttonAt, html.indexOf(">", buttonAt));
  assert.ok(buttonTag.includes("scale-110"), "the active thumbnail lifts");
  assert.ok(buttonTag.includes("border-[#14110e]"), "the active thumbnail has a dark separator");
  assert.ok(!buttonTag.includes("rounded-lg"), "the nav buttons have no border radius");
  assert.ok(!html.includes("ring-[#f0d7a4]"), "the gold ring is gone — it clashed with the card art");
  assert.ok(buttonTag.includes('data-nav-key="b"'), "the active button is the one for the active card");
  assert.ok(html.indexOf("Jump to Rayquaza C LV.X") > activeAt - 200, "the jump target is unchanged by the highlight");
});

test("card jump targets clear the measured header plus the sticky strip", () => {
  // Clicking a thumbnail scrolls the card to the top of the viewport; the
  // old 224px margin guessed the header height the same way the old
  // top-36 did — and it only ever cleared because the strip itself sat
  // too high. Once the strip sits at the header's measured height, a
  // jumped-to card needs header (~180px at 390px) + strip (~66px) ≈
  // 246px of clearance, more than 224px. The margin now reads the same
  // measured variable and adds the strip's height, so the jumped-to card
  // lands below the strip at every width. Dec 25: the lg:scroll-mt-36
  // override is gone with the strip's lg:top-16 — it was tuned for the
  // strip sitting at 64px, and with the strip at the measured height
  // the same formula clears it on desktop too.
  const board = readFileSync(new URL("./board.tsx", import.meta.url), "utf8");
  assert.ok(board.includes("scroll-mt-[calc(var(--site-header-height,9rem)+4.5rem)]"), "card anchors use the measured header height plus the strip");
  assert.ok(!board.includes("scroll-mt-56"), "no hard-coded jump margin left");
  assert.ok(!board.includes("lg:scroll-mt-"), "no desktop jump-margin override left — the measured formula governs at every width");
});

test("stat strip leaves no blank cell when a card has no 7-day sold average", () => {
  // Rayquaza C LV.X DP47: TCGdex has no pricing for it at all, and the
  // Pokemon TCG fallback carries no Cardmarket block, so there is
  // genuinely no 7-day sold average — the strip omits the stat instead
  // of reserving a blank cell for it. Never invent a number.
  const dp47: FeedSummary = { label: "All", liveRange: "$1.25–$1,550", liveCount: 17, market: "$629", marketNote: null, marketSource: "TCGplayer", marketWhen: null, soldAvg7: null, soldAvg7Note: null };
  const html = renderToStaticMarkup(<MarketStrip summary={dp47} />);
  assert.ok(html.includes("$629"), "market hero still shows");
  assert.ok(html.includes("$1.25–$1,550"), "live range still shows");
  assert.ok(html.includes(">17</div>"), "listing count still shows");
  assert.ok(!html.includes("Sold avg"), "no sold-average stat and no blank cell for it");
});

test("a live row stacks the price below the title on narrow screens", () => {
  // At ~500px the price column (with its long "28h left · Dec 22, 9:44
  // PM ET" line) crushed the title to a few characters. The row is a
  // column below sm — title nearly full width, price on its own
  // right-aligned line — and the same three-across row at sm+.
  const row = {
    id: "auction-1",
    source: "ebay" as const,
    label: "2007 Pokemon Diamond & Pearl Black Star Promos Rayquaza C LV.X #DP47 Damage",
    sub: "9 bids · +5.75 shipping · Ungraded",
    value: "$16.50",
    when: "28h left · Dec 22, 9:44 PM ET",
    image: null,
    href: "https://www.ebay.com/itm/1",
    link: false,
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(html.includes("flex-col"), "row stacks below sm");
  assert.ok(html.includes("sm:flex-row"), "row is three-across at sm+");
  assert.ok(html.includes("2007 Pokemon Diamond &amp; Pearl Black Star Promos"), "full title is in the DOM");
  assert.ok(html.includes("$16.50"), "price is still in the DOM");
});

test("Gold Star Espeon PSA 8 page shows — for Market, the raw price inline, and a clean eBay link", () => {
  // The Dec 22 bug, end to end at component level: raw TCGplayer market
  // $1,900 refreshed May 18, 2026, no graded quote. The page must show
  // "—" for Market with the raw number cited inline (labelled raw,
  // stale-dated), no "Ended recently" section (no sales rows), and eBay
  // click-throughs whose _nkw carries #16 and the PSA 8 grade words —
  // the same words as the lane query — never the 16/17 fraction.
  // Dec 25: the Reference prices section is gone, so the TCGplayer row
  // that used to live there no longer renders on the page at all.
  const espeon: PublicCard = {
    ...card,
    id: "pop5-16",
    name: "Espeon ★",
    setId: "pop5",
    setName: "POP Series 5",
    number: "16",
    printedTotal: 17,
  };
  const espeonQuote: PriceQuote = {
    source: "pokemon-tcg",
    updatedAt: "2026-05-18",
    productUrl: null,
    variants: [{ key: "holofoil", label: "Holofoil", market: 1900, low: null, mid: null, high: null, currency: "USD", productUrl: null }],
    cardmarket: null,
    graded: [],
    trends: [],
  };
  const html = renderToStaticMarkup(
    <CurrencyProvider>
      <CardMarket
        card={espeon}
        modifiers={[]}
        quote={espeonQuote}
        loading={false}
        auctions={emptyLane}
        buyNow={emptyLane}
        pin={emptyPin}
        onPin={() => undefined}
        filters={{ source: "all", condition: "PSA", grade: "8", wear: "any" }}
        variantKey={null}
      />
    </CurrencyProvider>,
  );
  assert.ok(html.includes("Market summary"), "strip renders");
  assert.ok(html.includes(">—</div>"), "Market hero is a dash, not the raw $1,900");
  assert.ok(html.includes("No PSA 8 price in free feeds"), "inline text explains the dash");
  assert.ok(html.includes("raw card $1,900"), "raw number cited inline, labelled raw");
  assert.ok(html.includes("stale since May 18, 2026"), "raw number carries its stale date");
  assert.ok(html.includes("Live rows are PSA 8 listings."), "notice lives in the strip");
  assert.equal(html.indexOf("Reference prices"), -1, "Reference prices section is gone — no TCGplayer row on the page");
  assert.ok(!html.includes("not PSA 8"), "no grade disclaimer inside a TCGplayer-badged row");
  assert.equal(html.indexOf("Ended recently"), -1, "no sales rows, so no Ended recently section");
  assert.ok(html.includes("_nkw=Pokemon+Espeon+Gold+Star+POP+Series+5+%2316+PSA+8"), "eBay link queries #16 PSA 8 — the lane's words");
  assert.ok(!html.includes("16%2F17"), "no 16/17 fraction in any eBay link");
  assert.ok(!html.includes("16/17"), "no raw 16/17 fraction anywhere on the page");
});

// Slice 18C (§34.7): % of market value on a live eBay row — the band
// word, the %, and the market figure it was computed from — and the
// comp estimate as a strip stat. A hidden estimate shows the reason,
// never a number.
test("live eBay row shows its % of market value beside the market figure", () => {
  const row = {
    id: "bin-1",
    source: "ebay" as const,
    label: "Umbreon ex 112/115 PSA 8",
    sub: "Buy It Now · Free shipping",
    value: "$800",
    when: "Listed 2h ago",
    image: null,
    href: "https://www.ebay.com/itm/1",
    link: false,
    pctOfMarket: { pct: 80, marketCents: 100000, band: "under" as const },
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(html.includes("Under value · 80% of market value · market $1,000"), "band + % + checkable market figure");
});

test("live eBay row without an estimate shows no % at all", () => {
  const row = {
    id: "bin-1",
    source: "ebay" as const,
    label: "Umbreon ex 112/115 PSA 8",
    sub: "Buy It Now · Free shipping",
    value: "$800",
    when: "Listed 2h ago",
    image: null,
    href: "https://www.ebay.com/itm/1",
    link: false,
    at: 0,
    order: 0,
  };
  const html = renderToStaticMarkup(<RowView row={row} />);
  assert.ok(!html.includes("% of market value"), "no % without an estimate");
});

test("stat strip shows the comp estimate with its sale count, and the reason when hidden", () => {
  const withComp: FeedSummary = { label: "PSA 8", liveRange: "$800–$1,500", liveCount: 3, market: "$690", marketNote: null, marketSource: "Scrydex", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: "$1,000", compMarketNote: "5 recorded sales · median" };
  const html = renderToStaticMarkup(<MarketStrip summary={withComp} />);
  assert.ok(html.includes("Comp estimate"), "comp estimate is labelled");
  assert.ok(html.includes("$1,000"), "comp estimate value shows");
  assert.ok(html.includes("5 recorded sales · median"), "sale count behind it shows");

  const hidden: FeedSummary = { label: "PSA 8", liveRange: "$800–$1,500", liveCount: 3, market: "$690", marketNote: null, marketSource: "Scrydex", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: null, compMarketNote: "Sales disagree — no comp estimate" };
  const hiddenHtml = renderToStaticMarkup(<MarketStrip summary={hidden} />);
  assert.ok(hiddenHtml.includes("Comp estimate"), "comp stat still renders when hidden");
  assert.ok(hiddenHtml.includes("Sales disagree — no comp estimate"), "the reason shows instead of a number");
});

test("stat strip hides the comp estimate when the graded panel carries it", () => {
  // Dec 25 one-module rule: in the graded view the sales panel above
  // shows the comp estimate with the sales list, so the strip must not
  // show the same number a second time. Raw/all views keep the stat —
  // there is no panel there.
  const withComp: FeedSummary = { label: "PSA 8", liveRange: "$800–$1,500", liveCount: 3, market: "$690", marketNote: null, marketSource: "Scrydex", marketWhen: null, soldAvg7: null, soldAvg7Note: null, compMarket: "$1,000", compMarketNote: "5 recorded sales · median" };
  const hiddenHtml = renderToStaticMarkup(<MarketStrip summary={withComp} hideComp />);
  assert.doesNotMatch(hiddenHtml, /Comp estimate/, "no duplicate comp stat in the graded view");
  assert.ok(hiddenHtml.includes("$800–$1,500"), "live range still shows");
  const shownHtml = renderToStaticMarkup(<MarketStrip summary={withComp} />);
  assert.ok(shownHtml.includes("Comp estimate"), "comp stat shows without hideComp");
});

test("market filters: card page hides the source filter, Desk keeps it", () => {
  // Dan Dec 25 ~2:28pm: the source filter does not belong at the top
  // of the card page. The Desk keeps it — it filters live lanes there.
  const desk = renderToStaticMarkup(<MarketFilters filters={DEFAULT_FILTERS} onChange={() => undefined} />);
  assert.ok(desk.includes("All sources"), "Desk shows the source filter");
  assert.ok(desk.includes("TCGplayer"), "Desk shows the source options");
  const cardPage = renderToStaticMarkup(<MarketFilters filters={DEFAULT_FILTERS} onChange={() => undefined} conditionLabel="Condition" showSource={false} />);
  assert.ok(!cardPage.includes("All sources"), "card page has no source filter");
  assert.ok(!cardPage.includes("TCGplayer"), "card page has no source options");
  assert.ok(cardPage.includes("Condition"), "condition filter stays on the card page");
  assert.ok(cardPage.includes("PSA"), "grade companies stay on the card page");
});

test("Ended recently is hidden in the graded view and kept in raw/all views", () => {
  // Dec 25 one-module rule: in the graded view the sales live in the
  // graded panel — the eBay link-out rows must not render a second
  // sales section. In raw/all views there is no panel, so the section
  // stays as the only per-sale evidence.
  const withSales: PriceQuote = {
    ...quote,
    cardmarket: { trend: null, avg1: null, avg7: 41, avg30: null, low: null, currency: "EUR", updatedAt: null, url: null, holo: null },
  };
  const render = (filters: { source: "cardmarket"; condition: "PSA" | "all"; grade: string; wear: "any" }) =>
    renderToStaticMarkup(
      <CurrencyProvider>
        <CardMarket
          card={card}
          modifiers={[]}
          quote={withSales}
          loading={false}
          auctions={emptyLane}
          buyNow={emptyLane}
          pin={emptyPin}
          onPin={() => undefined}
          filters={filters}
          variantKey={null}
        />
      </CurrencyProvider>,
    );
  assert.equal(render({ source: "cardmarket", condition: "PSA", grade: "8", wear: "any" }).indexOf("Ended recently"), -1, "graded view: no link-out sales section");
  assert.ok(render({ source: "cardmarket", condition: "all", grade: "10", wear: "any" }).includes("Ended recently"), "raw/all view: section stays");
});

test("condition row is one nowrap row of seven pills, SGC never orphaned (Dan, Dec 25)", () => {
  // At 390px the label sat inline and the flex-wrap row ran out of
  // room, leaving SGC alone on a second line. The label now sits above
  // the pills on a phone and the seven pills share the row equally
  // (flex-1, no wrap). Width budget: 7 pills x (logo 36 + px-1 8) +
  // 6 gaps x 4 = 332px, inside the ~334px the card page gives at 390px.
  const html = renderToStaticMarkup(<ConditionControls condition="PSA" grade="8" onChange={() => undefined} />);
  assert.ok(html.includes("This card") || html.includes("Condition"), "label renders");
  assert.match(html, /flex flex-nowrap items-center gap-1/, "pills sit in one nowrap row");
  assert.equal((html.match(/max-sm:flex-1/g) ?? []).length, 7, "all seven pills share the row on mobile");
  assert.equal((html.match(/aria-pressed/g) ?? []).length, 7, "All, Raw, and the five graders");
  for (const company of ["PSA", "BGS", "CGC", "TAG", "SGC"]) {
    assert.ok(html.includes(`aria-label="${company} logo"`), `${company} logo renders in the row`);
  }
});

test("condition row keeps grade 10 as 10 for BGS, never Pristine by default", () => {
  // A BGS slab with no usable grade falls back to "10" in the pickers,
  // never to "10 Pristine" — Pristine is only ever chosen explicitly.
  const html = renderToStaticMarkup(<ConditionControls condition="BGS" grade="10" onChange={() => undefined} />);
  const selected = html.match(/aria-selected="true"[^>]*>([^<]*)</)?.[1];
  assert.equal(selected, "10");
});
