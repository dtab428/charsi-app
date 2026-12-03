import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePrintKey, printKey, printLabel, printsForCard } from "./prints";
import type { VariantQuote } from "./types";

function variant(key: string): VariantQuote {
  return { key, label: key, market: null, low: null, mid: null, high: null, currency: "USD" };
}

test("Fossil Dragonite has four prints, 1st edition holo first", () => {
  const prints = printsForCard("fossil-4", [
    variant("unlimitedHolofoil"),
    variant("1stEditionNormal"),
    variant("unlimited"),
    variant("1stEditionHolofoil"),
  ]);
  assert.deepEqual(
    prints.map((print) => print.slug),
    ["1st-edition-normal", "1st-edition-holo", "unlimited", "unlimited-holo"],
  );
  assert.equal(prints[1]?.label, "1st edition holo");
  assert.equal(prints[1]?.edition, "first");
  assert.equal(prints[1]?.finish, "holo");
});

test("a print key round-trips through parse", () => {
  const key = printKey("fossil-4", "1st-edition-holo");
  assert.equal(key, "fossil-4::1st-edition-holo");
  assert.deepEqual(parsePrintKey(key), { cardId: "fossil-4", slug: "1st-edition-holo" });
  assert.equal(parsePrintKey("no-separator"), null);
  assert.equal(parsePrintKey("fossil-4::BAD SLUG"), null);
});

test("duplicate variant keys collapse to one print", () => {
  const prints = printsForCard("base1-4", [variant("holofoil"), variant("holofoil"), variant("normal")]);
  assert.deepEqual(
    prints.map((print) => print.slug),
    ["normal", "holofoil"],
  );
});

test("print labels come from the slug", () => {
  assert.equal(printLabel("1st-edition-holo"), "1st Edition Holo");
  assert.equal(printLabel("reverse-holo"), "Reverse Holo");
  assert.equal(printLabel(null), "");
});
