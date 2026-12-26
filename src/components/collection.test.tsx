import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CollectionView, gradedCompKey, gradedCompKeys, gradedValueLine, type GradedComp } from "./collection";
import { CurrencyProvider } from "./currency";
import type { PublicCard } from "../lib/types";

function card(overrides: Partial<PublicCard> = {}): PublicCard {
  return {
    id: "pop5-16",
    name: "Espeon Star",
    supertype: "Pokémon",
    subtypes: [],
    hp: "",
    types: [],
    setId: "pop5",
    setName: "POP Series 5",
    setCode: "POP5",
    series: "",
    number: "16",
    printedTotal: 17,
    rarity: "Rare Holo",
    artist: "",
    symbol: "",
    language: "en",
    dex: 196,
    regulation: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    releaseDate: "2007-03-01",
    ...overrides,
  };
}

type EntryLike = Parameters<typeof gradedCompKey>[0];

function entry(overrides: Partial<EntryLike> = {}): EntryLike {
  return {
    id: "e1",
    cardId: "pop5-16",
    kind: "graded",
    company: "PSA",
    grade: "8",
    printing: "normal",
    quantity: 1,
    addedAt: 0,
    card: card(),
    ...overrides,
  };
}

function comp(overrides: Partial<GradedComp> = {}): GradedComp {
  return {
    medianCents: 189100,
    estimateHidden: false,
    thinMarket: false,
    saleCount: 10,
    lowCents: 100000,
    highCents: 300000,
    ...overrides,
  };
}

test("collection: graded comp keys dedupe and skip entries with no grade", () => {
  const keys = gradedCompKeys([
    entry({ id: "e1" }),
    entry({ id: "e2", grade: "7" }),
    entry({ id: "e3" }),
    entry({ id: "e4", kind: "raw", company: null, grade: null }),
    entry({ id: "e5", company: null, grade: null }),
  ]);
  assert.deepEqual(keys, [
    { printKey: "pop5-16::normal", scope: "PSA-8" },
    { printKey: "pop5-16::normal", scope: "PSA-7" },
  ]);
  assert.equal(gradedCompKey(entry()), "pop5-16::normal::PSA-8");
  assert.equal(gradedCompKey(entry({ kind: "raw", company: null, grade: null })), null);
  assert.equal(gradedCompKey(entry({ grade: null })), null);
});

test("collection: graded tile line shows the comp, sale count, and thin-market note", () => {
  assert.deepEqual(gradedValueLine(entry(), comp(), true), { text: "PSA 8 comp $1,891 each · 10 sales" });
  assert.deepEqual(gradedValueLine(entry(), comp({ thinMarket: true, saleCount: 1 }), true), {
    text: "PSA 8 comp $1,891 each · 1 sale · Thin market — few recent sales",
  });
});

test("collection: hidden estimate shows just the range, the reason lives in the tooltip", () => {
  const line = gradedValueLine(entry(), comp({ medianCents: null, estimateHidden: true }), true);
  assert.equal(line?.text, "$1,000–$3,000");
  assert.equal(line?.tooltip, "Recorded sales disagree too much for a comp estimate — 10 sales.");
  assert.equal(line?.tooltipLabel, "Why no comp estimate?");
  assert.doesNotMatch(line?.text ?? "", /comp estimate/);
  assert.doesNotMatch(line?.text ?? "", /across/);
});

test("collection: hidden estimate with no range still explains itself in the tooltip", () => {
  const line = gradedValueLine(entry(), comp({ medianCents: null, estimateHidden: true, lowCents: null, highCents: null }), true);
  assert.equal(line?.text, "No comp estimate");
  assert.equal(line?.tooltip, "Recorded sales disagree too much for a comp estimate — 10 sales.");
});

test("collection: no recorded sales shows just the heading — the long explanation lives in a tooltip, not on the line", () => {
  const line = gradedValueLine(entry(), comp({ medianCents: null, saleCount: 0 }), true);
  assert.equal(line?.text, "No sales recorded yet.");
  assert.equal(line?.tooltip, undefined);
  assert.doesNotMatch(line?.text ?? "", /Charsi collects sales gradually/);
  assert.doesNotMatch(line?.text ?? "", /may simply not have been covered yet/);
  assert.doesNotMatch(line?.text ?? "", /free feed/i);
  assert.doesNotMatch(line?.text ?? "", /aren't valued/i);
});

test("collection: no line while the comp fetch hasn't settled, and never for raw entries", () => {
  assert.equal(gradedValueLine(entry(), comp(), false), null);
  assert.equal(gradedValueLine(entry(), undefined, true), null);
  assert.equal(gradedValueLine(entry({ kind: "raw", company: null, grade: null }), comp(), true), null);
});

test("collection: the dead-end footer line is gone from My Collection", () => {
  const rendered = renderToStaticMarkup(
    <CurrencyProvider>
      <CollectionView />
    </CurrencyProvider>,
  );
  assert.doesNotMatch(rendered, /aren't valued/);
  assert.doesNotMatch(rendered, /no free feed/i);
});
