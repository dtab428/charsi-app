import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ListCopyForm, type ListableEntry } from "./list-copy-form";
import type { PublicCard } from "@/lib/types";

// Dec 26, 2026 — Dan: the List a copy page left big dead areas and the
// HEIC/WebP explainer sat as full visible text. The tidy-up packs the
// page (880px column, short fields two-across from sm up) and tucks the
// explainer into the shared Tooltip. These tests pin the invariants a
// layout-only change must not break: every field stays present and
// reachable, the explainer is one tap away instead of visible text,
// and the card stays identifiable — including a card with no image,
// which renders a name tile instead of an empty picture.

const card: PublicCard = {
  id: "pop5-16",
  name: "Espeon",
  supertype: "Pokémon",
  subtypes: ["Stage 1"],
  hp: "80",
  types: ["Psychic"],
  setId: "pop5",
  setName: "POP Series 5",
  setCode: "pop5",
  series: "POP",
  number: "16",
  printedTotal: 17,
  rarity: "Rare",
  artist: "Mitsuhiro Arita",
  dex: 196,
  regulation: "",
  small: "https://images.pokemontcg.io/pop5/16.png",
  large: "https://images.pokemontcg.io/pop5/16_hires.png",
  attacks: ["Psybeam"],
  standard: "",
  expanded: "",
  releaseDate: "2007/03/01",
  symbol: "",
  language: "en",
};

const gradedEntry: ListableEntry = {
  id: "entry-1",
  cardId: "pop5-16",
  kind: "graded",
  company: "PSA",
  grade: "9",
  printing: null,
  wear: null,
  quantity: 1,
  certNumber: "41085631",
  slabPhotos: [],
};

const rawEntry: ListableEntry = {
  id: "entry-2",
  cardId: "pop5-16",
  kind: "raw",
  company: null,
  grade: null,
  printing: "holo",
  wear: null,
  quantity: 2,
};

function markup(entry: ListableEntry, cardOverride: PublicCard = card): string {
  // Same stub-router pattern as board.test.tsx: the form calls
  // useRouter (submit pushes to the new listing); no navigation ever
  // fires during the render.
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
      <ListCopyForm entry={entry} card={cardOverride} />
    </AppRouterContext.Provider>,
  );
}

test("list-copy: graded form keeps every field — photos, cert, how to sell, price, notes, submit", () => {
  const html = markup(gradedEntry);
  assert.match(html, /Espeon/, "card name stays visible");
  assert.match(html, /POP Series 5/, "set line stays visible");
  assert.match(html, /PSA 9/, "graded condition stays visible");
  assert.match(html, /Photos of the actual card or slab/, "photos section stays");
  assert.match(html, /Add photos/, "photo upload stays");
  assert.match(html, /Cert number/, "cert field stays for a graded copy");
  assert.match(html, /How to sell it/, "how-to-sell stays");
  assert.match(html, /Fixed price/, "fixed-price toggle stays");
  assert.match(html, /Auction/, "auction toggle stays");
  assert.match(html, /Price \(USD\)/, "price field stays");
  assert.match(html, /Notes for the buyer/, "notes stay");
  assert.match(html, /List this copy/, "submit stays");
});

test("list-copy: raw copy needing a condition shows the condition picker and no cert field", () => {
  const html = markup(rawEntry);
  assert.match(html, /Condition \(required for raw cards\)/, "condition picker stays");
  assert.match(html, /Pick a condition/, "condition options stay");
  assert.doesNotMatch(html, /Cert number/, "no cert field for a raw copy");
  assert.match(html, /Copies to list \(you hold 2\)/, "quantity stays when the entry holds more than one");
});

test("list-copy: short fields pack two-across from sm up, one column on a phone", () => {
  const html = markup(gradedEntry);
  assert.match(html, /grid gap-4 sm:grid-cols-2/, "short fields sit in a two-across grid from sm up");
});

test("list-copy: the HEIC/WebP explainer is a tooltip, not visible text", () => {
  const html = markup(gradedEntry);
  assert.match(html, /aria-label="About iPhone photos"/, "the explainer has a tooltip trigger next to the photo area");
  assert.doesNotMatch(html, /iPhone photos \(HEIC\) welcome/, "the explainer is not full visible text any more");
  assert.doesNotMatch(html, /converted on your device/, "no part of the explainer leaks into visible text");
});

test("list-copy: a card with no image still shows the name tile and the whole form", () => {
  const html = markup(rawEntry, { ...card, small: "", large: "" });
  assert.match(html, /Espeon/, "name tile identifies the card when there is no image");
  assert.doesNotMatch(html, /<img/, "no broken image element for a card with no picture");
  assert.match(html, /Photos of the actual card or slab/, "photos stay");
  assert.match(html, /Price \(USD\)/, "price stays");
  assert.match(html, /List this copy/, "submit stays");
});
