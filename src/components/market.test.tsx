import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CurrencyProvider } from "./currency";
import { DeskThumb, DeskNav } from "./desk";
import { CardMarket, MarketStrip, RowView } from "./market";
import { PrintingPicker } from "./printing-picker";
import { DEFAULT_FILTERS, type FeedSummary } from "../lib/feed";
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

test("market lanes stack with Live now above Ended recently", () => {
  const html = marketMarkup();
  const liveAt = html.indexOf("Live now");
  const endedAt = html.indexOf("Ended recently");
  assert.ok(liveAt > -1, "Live now section renders");
  assert.ok(endedAt > -1, "Ended recently section renders");
  assert.ok(liveAt < endedAt, "Live now comes first in the DOM");
});

test("market summary is a stat strip with Market as the hero", () => {
  // Dan's words (Dec 21): the old one-line string ("PSA 8 · Live
  // $2,640–$15,000 · 14 listings · Market $690 · Sold avg (7d) $196.25")
  // was not easy to parse. The strip keeps every number but labels them,
  // with Market largest and in the accent color.
  const full: FeedSummary = { label: "PSA 8", liveRange: "$2,640–$15,000", liveCount: 14, market: "$690", soldAvg7: "$196.25" };
  const html = renderToStaticMarkup(<MarketStrip summary={full} />);
  assert.ok(html.includes("Market summary"), "strip is labelled");
  assert.ok(html.includes("text-3xl"), "hero value is the largest type in the strip");
  assert.ok(html.includes("$690"), "hero shows the market price");
  assert.ok(html.includes("PSA 8"), "grade label stays attached to the numbers");
  assert.ok(html.includes("$2,640–$15,000"), "live range still appears");
  assert.ok(html.includes(">14</div>"), "listing count still appears");
  assert.ok(html.includes("$196.25"), "sold average still appears");
  assert.ok(html.includes("Sold avg (7d)"), "sold average is labelled");
});

test("stat strip omits Market gracefully when the feeds have none", () => {
  // Market is intermittently absent — the strip must handle it by
  // omitting the hero, never inventing a number.
  const noMarket: FeedSummary = { label: "PSA 8", liveRange: "$3,200–$4,000", liveCount: 2, market: null, soldAvg7: null };
  const html = renderToStaticMarkup(<MarketStrip summary={noMarket} />);
  assert.ok(!html.includes("text-3xl"), "no hero without a market price");
  assert.ok(html.includes("PSA 8"), "grade label still shows");
  assert.ok(html.includes("$3,200–$4,000"), "live range still shows");
  assert.ok(html.includes(">2</div>"), "listing count still shows");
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

test("an empty auctions lane collapses to a single quiet line", () => {
  // "Auctions · PSA 8 / No live listings right now. Open eBay to check."
  // is a placeholder for absent listings, not a listing — it must not
  // render as a full-height card with a badge and a price.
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
});

test("a listing title clamps to two lines", () => {
  // Round 1 used hand-rolled -webkit-box properties alongside `block`,
  // which left the clamp unapplied — Dan's screenshot showed 3-line
  // titles. The built-in line-clamp utility owns the display value.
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
  assert.ok(html.includes("line-clamp-2"), "title uses the two-line clamp");
  assert.ok(html.includes("Pokémon Umbreon/Noval ex 112/115"), "title text is still in the DOM");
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
  // below lg (9rem is only the pre-measure fallback). At lg+ the header
  // is a single row, so top-16 stays and desktop behavior does not change.
  // The bar is also no longer a flex item, and its horizontal scroll lives
  // on an inner wrapper, so the sticky element itself has visible overflow.
  const rayquaza: PublicCard = { ...card, id: "dpp-DP47", name: "Rayquaza C LV.X", number: "DP47" };
  const html = renderToStaticMarkup(<DeskNav items={[{ key: "a", card }, { key: "b", card: rayquaza }]} />);
  const navAt = html.indexOf("<nav");
  assert.ok(navAt > -1, "nav renders");
  const navTag = html.slice(navAt, html.indexOf(">", navAt));
  assert.ok(navTag.includes("sticky"), "nav is sticky");
  assert.ok(navTag.includes("top-[var(--site-header-height,9rem)]"), "nav sticks at the header's measured height below lg");
  assert.ok(!navTag.includes("top-36"), "no hard-coded two-row guess left on the nav");
  assert.ok(navTag.includes("lg:top-16"), "nav clears the single-row header at lg+");
  assert.ok(navTag.includes("z-20"), "nav sits above the cards");
  assert.ok(!navTag.includes("overflow-x-auto"), "the sticky element itself has visible overflow");
  assert.ok(html.includes("overflow-x-auto"), "the thumbnail row still scrolls horizontally, on an inner wrapper");
  assert.ok(html.includes("Jump to Umbreon ex"), "first thumbnail jumps to its card");
  assert.ok(html.includes("Jump to Rayquaza C LV.X"), "second thumbnail jumps to its card");
});

test("card jump targets clear the measured header plus the sticky strip", () => {
  // Clicking a thumbnail scrolls the card to the top of the viewport; the
  // old 224px margin guessed the header height the same way the old
  // top-36 did — and it only ever cleared because the strip itself sat
  // too high. Once the strip sits at the header's measured height, a
  // jumped-to card needs header (~180px at 390px) + strip (~66px) ≈
  // 246px of clearance, more than 224px. The margin now reads the same
  // measured variable and adds the strip's height, so the jumped-to card
  // lands below the strip at every width.
  const board = readFileSync(new URL("./board.tsx", import.meta.url), "utf8");
  assert.ok(board.includes("scroll-mt-[calc(var(--site-header-height,9rem)+4.5rem)]"), "card anchors use the measured header height plus the strip");
  assert.ok(!board.includes("scroll-mt-56"), "no hard-coded jump margin left");
  assert.ok(board.includes("lg:scroll-mt-36"), "desktop jump margin unchanged");
});

test("stat strip leaves no blank cell when a card has no 7-day sold average", () => {
  // Rayquaza C LV.X DP47: TCGdex has no pricing for it at all, and the
  // Pokemon TCG fallback carries no Cardmarket block, so there is
  // genuinely no 7-day sold average — the strip omits the stat instead
  // of reserving a blank cell for it. Never invent a number.
  const dp47: FeedSummary = { label: "All", liveRange: "$1.25–$1,550", liveCount: 17, market: "$629", soldAvg7: null };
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
