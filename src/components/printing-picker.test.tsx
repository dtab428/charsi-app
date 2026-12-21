import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PrintingPicker, printingLabelFor } from "./printing-picker";
import type { VariantQuote } from "../lib/types";

// Expedition Dragonite #9 (holo) and #43 (non-holo) both have a reverse
// holo — TCGplayer products 84910 and 84912 — so the picker gets two
// reverseHolofoil variants that both read "Reverse holo". They are
// genuinely different printings (~$700 vs ~$210), so the label is
// disambiguated by number instead of hiding one.
const holo9: VariantQuote = {
  key: "holofoil",
  label: "Holo",
  market: 690,
  low: null,
  mid: null,
  high: null,
  currency: "USD",
  productUrl: "https://www.tcgplayer.com/product/84910",
  cardId: "ecard1-9",
};
const reverse9: VariantQuote = {
  key: "reverseHolofoil",
  label: "Reverse holo",
  market: 699.85,
  low: null,
  mid: null,
  high: null,
  currency: "USD",
  productUrl: "https://www.tcgplayer.com/product/84910",
  cardId: "ecard1-9",
};
const normal43: VariantQuote = {
  key: "normal",
  label: "Non-holo",
  market: 133.06,
  low: null,
  mid: null,
  high: null,
  currency: "USD",
  productUrl: "https://www.tcgplayer.com/product/84912",
  cardId: "ecard1-43",
};
const reverse43: VariantQuote = {
  key: "reverseHolofoil",
  label: "Reverse holo",
  market: 210,
  low: null,
  mid: null,
  high: null,
  currency: "USD",
  productUrl: "https://www.tcgplayer.com/product/84912",
  cardId: "ecard1-43",
};

const numbers = new Map([
  ["ecard1-9", "9"],
  ["ecard1-43", "43"],
]);

test("printing labels disambiguate same-label printings by card number", () => {
  const labelFor = printingLabelFor([holo9, reverse9, normal43, reverse43], numbers);
  assert.equal(labelFor(reverse9), "Reverse holo · #9");
  assert.equal(labelFor(reverse43), "Reverse holo · #43");
  assert.equal(labelFor(holo9), "Holo");
  assert.equal(labelFor(normal43), "Non-holo");
});

test("Dragonite's printing row shows two distinct reverse holo pills", () => {
  const variants = [holo9, reverse9, normal43, reverse43];
  const html = renderToStaticMarkup(
    <PrintingPicker
      variants={variants}
      activeKey={null}
      needsPick={false}
      missing={null}
      labelFor={printingLabelFor(variants, numbers)}
    />,
  );
  assert.ok(html.includes("Reverse holo · #9"), "the #9 reverse holo pill is labelled");
  assert.ok(html.includes("Reverse holo · #43"), "the #43 reverse holo pill is labelled");
  assert.ok(html.includes("Holo"), "the holo pill is still there");
  assert.ok(html.includes("Non-holo"), "the non-holo pill is still there");
});

test("the same printing listed twice is one pill, not two", () => {
  const variants = [reverse9, { ...reverse9 }, holo9];
  const html = renderToStaticMarkup(<PrintingPicker variants={variants} activeKey={null} needsPick={false} missing={null} />);
  const count = html.split("Reverse holo").length - 1;
  assert.equal(count, 1);
});
