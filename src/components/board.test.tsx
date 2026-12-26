import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { Board, type DeskItem, type View } from "./board";
import { CurrencyProvider } from "./currency";
import { DEFAULT_FILTERS } from "../lib/feed";
import type { ListingLane, PriceQuote, PublicCard } from "../lib/types";

// Desk graded view carries the same recorded-sales panel as the card
// page (Dan Dec 25 ~5:15pm): a graded card on the Desk used to show
// the comp number but no sales list, because GradedSalesPanel was
// card-page-only. These tests render the Desk board and check the
// panel is mounted in the graded view (its loading line is the
// server-rendered signal — the fetch itself runs client-side, as on
// the card page) and absent in the raw view, for the exact
// card+grade Dan reported: Gold Star Espeon, PSA 8.

const card: PublicCard = {
  id: "pop5-16",
  name: "Espeon ★",
  supertype: "Pokémon",
  subtypes: ["Basic"],
  hp: "70",
  types: ["Psychic"],
  setId: "pop5",
  setName: "POP Series 5",
  setCode: "P5",
  series: "POP",
  number: "16",
  printedTotal: 17,
  rarity: "Rare Holo",
  artist: "Mitsuhiro Arita",
  dex: 196,
  regulation: "",
  small: "https://images.pokemontcg.io/pop5/16.png",
  large: "https://images.pokemontcg.io/pop5/16_hires.png",
  attacks: [],
  standard: "",
  expanded: "",
  releaseDate: "2007-03-01",
  symbol: "",
  language: "en",
};

const quote: PriceQuote = {
  source: "pokemon-tcg",
  updatedAt: null,
  productUrl: null,
  variants: [{ key: "holofoil", label: "holofoil", market: 16500, low: null, mid: null, high: null, currency: "USD", productUrl: null }],
  cardmarket: null,
  graded: [],
  trends: [],
};

const emptyLane: ListingLane = { status: "empty", listings: [], searchUrl: "", notice: null };

function item(view: View): DeskItem {
  return {
    raw: "Gold Star Espeon",
    quantity: 1,
    modifiers: [],
    grading: { company: "PSA", grade: "8" },
    finish: "holo",
    stampRead: false,
    condition: null,
    rawCondition: false,
    status: "matched",
    confidence: 1,
    notes: [],
    corrections: [],
    card,
    alternatives: [],
    key: "item-1",
    slot: 0,
    included: true,
    picked: "holofoil",
    view,
  };
}

function boardMarkup(view: View): string {
  // The board tree includes AddToCollection, which calls useRouter.
  // Server-rendering outside the app router needs a stub router in
  // context; no navigation ever fires during the render.
  const stubRouter = {
    back: () => undefined,
    forward: () => undefined,
    refresh: () => undefined,
    hmrRefresh: () => undefined,
    push: () => Promise.resolve(true),
    replace: () => Promise.resolve(true),
    prefetch: () => Promise.resolve(),
    experimental_gesturePush: () => undefined,
  };
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={stubRouter as never}>
      <CurrencyProvider>
        <Board
        items={[item(view)]}
        quotes={{ "pop5-16": quote }}
        loadingQuotes={false}
        lanes={{ "pop5-16": { auctions: emptyLane, buyNow: emptyLane } }}
        pins={{}}
        filters={{ ...DEFAULT_FILTERS }}
        onPin={() => undefined}
        onInclude={() => undefined}
        onRemove={() => undefined}
        onChoose={() => undefined}
        onPick={() => undefined}
        onView={() => undefined}
        onCopy={() => undefined}
        onSave={() => undefined}
        onZoom={() => undefined}
        columns={1}
        />
      </CurrencyProvider>
    </AppRouterContext.Provider>,
  );
}

test("desk graded view: Gold Star Espeon PSA 8 mounts the recorded-sales panel", () => {
  const html = boardMarkup({ condition: "PSA", grade: "8", wear: "NM" });
  assert.match(html, /Checking recorded sales/, "the graded sales panel renders on the Desk for a graded card");
});

test("desk graded view: switching the grade keeps the panel mounted (PSA 9)", () => {
  const html = boardMarkup({ condition: "PSA", grade: "9", wear: "NM" });
  assert.match(html, /Checking recorded sales/, "the panel follows the grade selection");
});

test("desk raw view: no graded sales panel renders for a raw card", () => {
  const html = boardMarkup({ condition: "raw", grade: "any", wear: "any" });
  assert.doesNotMatch(html, /Checking recorded sales/, "raw/all views have no graded panel anywhere");
});
