import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CurrencyProvider } from "./currency";
import { DeskThumb } from "./desk";
import { CardMarket } from "./market";
import { PrintingPicker } from "./printing-picker";
import { DEFAULT_FILTERS } from "../lib/feed";
import type { ListingLane, Pin, PriceQuote, PublicCard, VariantQuote } from "../lib/types";

// Desk + market cleanup (Dec 21, 2026): the market lanes stack with Live
// now first (never two side-by-side lanes inside a half-width card), the
// summary line leads with real numbers, and a dead thumbnail URL degrades
// to the name tile instead of a broken icon.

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

test("market summary leads with the real market number", () => {
  const html = marketMarkup();
  assert.ok(html.includes("Market summary"), "summary is labelled");
  assert.ok(html.includes("Market $250"), "summary shows the market price");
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
