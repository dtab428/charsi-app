import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PrintingPicker, printingLabelFor, type PrintingMeta } from "./printing-picker";
import type { VariantQuote } from "../lib/types";

// Expedition Dragonite #9 (holo) and #43 (non-holo) both have a reverse
// holo — TCGplayer products 84910 and 84912. Dan's model (Dec 25): the
// card has exactly three finishes — Non-holo, Reverse holo, Holo — and
// the two reverse holos are numbered PRINTINGS inside the Reverse holo
// finish (~$700 vs ~$210), never separate top-level variants.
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

const printings = new Map<string, PrintingMeta>([
  ["ecard1-9", { number: "9", printedTotal: 165, rarity: "Holo Rare" }],
  ["ecard1-43", { number: "43", printedTotal: 165, rarity: "Rare" }],
]);

const variants = [holo9, reverse9, normal43, reverse43];

test("printing labels disambiguate same-label printings by card number", () => {
  const labelFor = printingLabelFor(variants, numbers);
  assert.equal(labelFor(reverse9), "Reverse holo · #9");
  assert.equal(labelFor(reverse43), "Reverse holo · #43");
  assert.equal(labelFor(holo9), "Holo");
  assert.equal(labelFor(normal43), "Non-holo");
});

test("Dragonite's finish row shows exactly three pills, in Dan's order", () => {
  const html = renderToStaticMarkup(
    <PrintingPicker
      variants={variants}
      activeKey="reverseHolofoil"
      activeCardId="ecard1-9"
      needsPick={false}
      missing={null}
      labelFor={printingLabelFor(variants, numbers)}
      printings={printings}
    />,
  );
  const nonHolo = html.indexOf("Non-holo");
  const reverse = html.indexOf("Reverse holo");
  const holo = html.indexOf(">Holo<");
  assert.ok(nonHolo > -1, "the non-holo pill is there");
  assert.ok(reverse > -1, "the reverse holo pill is there");
  assert.ok(holo > -1, "the holo pill is there");
  assert.ok(nonHolo < reverse && reverse < holo, "pills read Non-holo, Reverse holo, Holo");
  assert.ok(!html.includes("Reverse holo · #9"), "no per-number reverse holo pill");
  assert.ok(!html.includes("Reverse holo · #43"), "no per-number reverse holo pill");
});

test("Reverse holo selected lists both numbered printings with their own prices", () => {
  const html = renderToStaticMarkup(
    <PrintingPicker
      variants={variants}
      activeKey="reverseHolofoil"
      activeCardId="ecard1-9"
      needsPick={false}
      missing={null}
      labelFor={printingLabelFor(variants, numbers)}
      printings={printings}
    />,
  );
  assert.ok(html.includes("#9/165 · Holo Rare"), "the #9 reverse holo printing is listed");
  assert.ok(html.includes("$700 raw"), "the #9 reverse holo carries its own price");
  assert.ok(html.includes("#43/165 · Rare"), "the #43 reverse holo printing is listed");
  assert.ok(html.includes("$210 raw"), "the #43 reverse holo carries its own price");
});

test("a single-printing finish shows no sub-list", () => {
  const html = renderToStaticMarkup(
    <PrintingPicker
      variants={variants}
      activeKey="normal"
      activeCardId="ecard1-43"
      needsPick={false}
      missing={null}
      labelFor={printingLabelFor(variants, numbers)}
      printings={printings}
    />,
  );
  assert.ok(!html.includes("#43/165"), "non-holo has one printing, so no sub-list");
  assert.ok(!html.includes("#9/165"), "no reverse printings leak in either");
});

test("without printing meta the sub-rows fall back to the card number", () => {
  const html = renderToStaticMarkup(
    <PrintingPicker
      variants={variants}
      activeKey="reverseHolofoil"
      activeCardId="ecard1-43"
      needsPick={false}
      missing={null}
      captionFor={(entry) => (entry.cardId === "ecard1-9" ? "9/165" : entry.cardId === "ecard1-43" ? "43/165" : "")}
    />,
  );
  assert.ok(html.includes("#9/165"), "the #9 printing is listed from its caption");
  assert.ok(html.includes("#43/165"), "the #43 printing is listed from its caption");
  assert.ok(html.includes("$700 raw"), "prices still follow the exact printing");
});

test("which-printing mode shows three finish cards, reverse listing both printings", () => {
  const html = renderToStaticMarkup(
    <PrintingPicker
      variants={variants}
      activeKey={null}
      needsPick
      missing={null}
      labelFor={printingLabelFor(variants, numbers)}
      printings={printings}
    />,
  );
  assert.ok(html.includes("Which printing do you mean?"), "the prompt stays");
  assert.ok(html.includes("Non-holo"), "the non-holo finish card is there");
  assert.ok(html.includes("Reverse holo"), "the reverse holo finish card is there");
  assert.ok(html.includes("Holo"), "the holo finish card is there");
  assert.ok(html.includes("#9/165 · Holo Rare"), "the reverse card lists the #9 printing");
  assert.ok(html.includes("#43/165 · Rare"), "the reverse card lists the #43 printing");
  assert.ok(html.includes("Foil everywhere except the art."), "the reverse finish note stays");
});

test("the same printing listed twice is one pill, not two", () => {
  const html = renderToStaticMarkup(
    <PrintingPicker variants={[reverse9, { ...reverse9 }, holo9]} activeKey={null} needsPick={false} missing={null} />,
  );
  const count = html.split("Reverse holo").length - 1;
  assert.equal(count, 1);
});
