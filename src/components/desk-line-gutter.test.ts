import assert from "node:assert/strict";
import { test } from "node:test";
import { lineMatchStates, lineRowClass, lineShowsMatchMark, lineTextClass, pickStillApplies, type LinePick } from "./desk-line-gutter";
import type { DeskItem } from "./board";
import type { PriceQuote, PublicCard, VariantQuote } from "@/lib/types";

function card(id: string, number: string, name = "Rayquaza"): PublicCard {
  return {
    id,
    name,
    number,
    setId: "ex8",
    setName: "EX Deoxys",
    setNumber: "22",
    printedTotal: "107",
    releaseDate: "2005-02-01",
    supertype: "Pokémon",
    subtypes: [],
    types: ["Colorless"],
    small: `https://images.example/${id}.jpg`,
    large: null,
    artist: null,
    flavorText: null,
    series: "EX",
  } as unknown as PublicCard;
}

function variant(key: string): VariantQuote {
  return { key, label: key, market: null, low: null, mid: null, high: null, currency: "USD" };
}

function quote(variants: VariantQuote[]): PriceQuote {
  return { source: "scrydex", updatedAt: null, productUrl: null, variants, cardmarket: null, graded: [], trends: [] };
}

function item(overrides: Partial<DeskItem>): DeskItem {
  return {
    raw: "reverse holo Rayquaza 22",
    quantity: 1,
    modifiers: ["reverse"],
    grading: null,
    finish: "reverse",
    stampRead: false,
    condition: null,
    rawCondition: false,
    status: "matched",
    confidence: 1,
    notes: [],
    corrections: [],
    card: null,
    alternatives: [],
    key: "k1",
    slot: 0,
    included: true,
    picked: null,
    view: null,
    ...overrides,
  };
}

const quotes = { "ex8-22": quote([variant("normal"), variant("reverseHolofoil")]) };

test("a pick with a finish is matched; a bare pick needs a variant", () => {
  const lines = ["reverse holo Rayquaza 22", "Rayquaza 22", "Gold star espeon"];
  const picks: Record<number, LinePick> = {
    0: { cardId: "ex8-22", image: "https://images.example/ex8-22.jpg", name: "Rayquaza", number: "22", finish: "reverse" },
    1: { cardId: "ex8-22", image: "https://images.example/ex8-22.jpg", name: "Rayquaza", number: "22", finish: null },
  };
  const states = lineMatchStates(lines, picks, [], {});
  assert.deepEqual(
    states.map((s) => s.state),
    ["matched", "needs-variant", "unmatched"],
  );
  assert.equal(states[0]?.finish, "Reverse holo");
  assert.equal(states[1]?.finish, null);
});

test("a pick stops counting when its line no longer names the card number", () => {
  const lines = ["Espeon 4"];
  const picks: Record<number, LinePick> = {
    0: { cardId: "ex8-22", image: null, name: "Rayquaza", number: "22", finish: "reverse" },
  };
  const states = lineMatchStates(lines, picks, [], {});
  assert.equal(states[0]?.state, "unmatched");
});

test("a pulled item with a settled printing is matched; an ambiguous one needs a variant", () => {
  const ray = card("ex8-22", "22");
  const lines = ["reverse holo Rayquaza 22", "Rayquaza 22"];
  const items = [
    item({ raw: "reverse holo Rayquaza 22", slot: 0, card: ray }),
    item({ raw: "Rayquaza 22", slot: 1, card: ray, finish: null, modifiers: [], status: "ambiguous" }),
  ];
  const states = lineMatchStates(lines, {}, items, quotes);
  assert.deepEqual(
    states.map((s) => s.state),
    ["matched", "needs-variant"],
  );
});

test("a pulled line edited after the pull falls back to the pick, then unmatched", () => {
  const lines = ["PSA 8 reverse holo Rayquaza 22"];
  const items = [item({ raw: "reverse holo Rayquaza 22", slot: 0 })];
  const picks: Record<number, LinePick> = {
    0: { cardId: "ex8-22", image: null, name: "Rayquaza", number: "22", finish: "reverse" },
  };
  // raw no longer equals the line, so the pull verdict is ignored — but
  // the pick still counts: the line still names card 22 with a finish.
  assert.equal(lineMatchStates(lines, picks, items, quotes)[0]?.state, "matched");
  assert.equal(lineMatchStates(lines, {}, items, quotes)[0]?.state, "unmatched");
});

test("a single-printing card resolves matched even with no finish typed", () => {
  const lines = ["Espeon Gold Star"];
  const one = card("pop5-16", "16", "Espeon Gold Star");
  const items = [
    item({
      raw: "Espeon Gold Star",
      slot: 0,
      card: one,
      finish: null,
      modifiers: [],
      status: "matched",
    }),
  ];
  const states = lineMatchStates(lines, {}, items, { "pop5-16": quote([variant("holofoil")]) });
  assert.equal(states[0]?.state, "matched");
});

test("gutter slots take the measured line heights, so a wrapped line keeps its thumbnail on its own row", () => {
  // Dec 25, Dan on phone: lines wrapped, so a fixed 26px slot per
  // logical line put the thumbnails on the wrong rows. The Desk
  // measures each line's real height and passes it in; a two-row line
  // gets a 52px slot, and the next slot starts below it.
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { DeskLineGutter } = require("./desk-line-gutter");
  const html = renderToStaticMarkup(
    createElement(DeskLineGutter, {
      lines: ["Gold star espeon", "a very long line that wraps onto a second row at 390px", "Charizard expedition"],
      matches: [
        { state: "unmatched", image: null, name: "Gold star espeon", finish: null },
        { state: "unmatched", image: null, name: "a very long line", finish: null },
        { state: "unmatched", image: null, name: "Charizard expedition", finish: null },
      ],
      innerRef: { current: null },
      lineHeights: [26, 52, 26],
    }),
  ) as string;
  const heights = [...html.matchAll(/height:(\d+)px/g)].map((match) => Number(match[1]));
  assert.deepEqual(heights, [26, 52, 26]);
});

// December 25, 2026 — Dan on his phone: pressing Enter on the top line
// unmatched every line below. Picks and pulled items are recorded by
// line INDEX, so a newline above shifted every slot below by one and
// the old slot lookup aligned each pick with the wrong line. The match
// is by content now — an exact slot hit wins, but a pick whose line
// moved still attaches to the line that still reads as it did.
test("Enter on the top line keeps every line below matched, with its photo", () => {
  const picks: Record<number, LinePick> = {
    0: { cardId: "dpp-DP38", image: "https://images.example/dp38.jpg", name: "Giratina LV.X", number: "DP38", finish: "holo" },
    1: { cardId: "ex7-15", image: "https://images.example/ex7-15.jpg", name: "Dark Dragonite", number: "15", finish: "reverse" },
    2: { cardId: "np-39", image: "https://images.example/np-39.jpg", name: "Rayquaza ex", number: "39", finish: "holo" },
  };
  const before = ["Giratina LV.X DP38 · Holo", "Dark Dragonite 15 · Reverse holo", "Rayquaza ex 39 · Holo"];
  assert.deepEqual(
    lineMatchStates(before, picks, [], {}).map((s) => s.state),
    ["matched", "matched", "matched"],
  );
  // A newline on the top line: every matched line shifts down one slot.
  const after = ["Giratina lv x", ...before];
  const states = lineMatchStates(after, picks, [], {});
  assert.deepEqual(
    states.map((s) => s.state),
    ["unmatched", "matched", "matched", "matched"],
  );
  assert.equal(states[1]?.image, "https://images.example/dp38.jpg");
  assert.equal(states[2]?.image, "https://images.example/ex7-15.jpg");
  assert.equal(states[3]?.image, "https://images.example/np-39.jpg");
});

test("a pulled item follows its line down after a newline above it", () => {
  const ray = card("ex8-22", "22");
  const items = [item({ raw: "reverse holo Rayquaza 22", slot: 0, card: ray })];
  const states = lineMatchStates(["", "reverse holo Rayquaza 22"], {}, items, quotes);
  assert.deepEqual(
    states.map((s) => s.state),
    ["unmatched", "matched"],
  );
});

test("two identical lines share one pick: the first takes it, the second stays unmatched", () => {
  const picks: Record<number, LinePick> = {
    0: { cardId: "ex8-22", image: null, name: "Rayquaza", number: "22", finish: "reverse" },
  };
  const states = lineMatchStates(["Rayquaza 22 · Reverse holo", "Rayquaza 22 · Reverse holo"], picks, [], {});
  assert.deepEqual(
    states.map((s) => s.state),
    ["matched", "unmatched"],
  );
});

test("a bare number never attaches a pick to the wrong card", () => {
  const pick: LinePick = { cardId: "ex7-15", image: null, name: "Dark Dragonite", number: "15", finish: "reverse" };
  // "15" sits inside "151" — the number alone would attach the
  // Dark Dragonite pick to Mew ex 151. The name has to be there too.
  assert.equal(pickStillApplies("Mew ex 151 · Holo", pick), false);
  assert.equal(pickStillApplies("Dark Dragonite 15 · Reverse holo", pick), true);
  assert.equal(lineMatchStates(["Mew ex 151 · Holo"], { 0: pick }, [], {})[0]?.state, "unmatched");
});

test("lineTextClass: matched reads resolved, the rest stay visibly distinct", () => {
  assert.equal(lineTextClass("matched"), "desk-line-matched");
  assert.equal(lineTextClass("needs-variant"), "desk-line-needs-variant");
  assert.equal(lineTextClass("unmatched"), "desk-line-unmatched");
});

test("lineRowClass + lineShowsMatchMark: matched earns the wash and the check, nothing else does", () => {
  // The row wash and the checkmark are claims the line is resolved —
  // only an exact card + exact finish earns them. needs-variant stays
  // plain (its card is known but the printing isn't), unmatched stays
  // plain and faded.
  assert.equal(lineRowClass("matched"), "desk-line-row-matched");
  assert.equal(lineRowClass("needs-variant"), "");
  assert.equal(lineRowClass("unmatched"), "");
  assert.equal(lineShowsMatchMark("matched"), true);
  assert.equal(lineShowsMatchMark("needs-variant"), false);
  assert.equal(lineShowsMatchMark("unmatched"), false);
});
