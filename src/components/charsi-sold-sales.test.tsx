import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { CharsiSoldSales } from "./charsi-sold-sales";
import type { PriceSaleRow } from "../lib/price-history";

function soldRow(overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
  return {
    itemId: "charsi:ord_1",
    printKey: "pop5-16::normal",
    gradeScope: "PSA-8",
    cardId: "pop5-16",
    priceCents: 189100,
    soldAt: "2026-12-20T12:00:00Z",
    marketplace: "charsi",
    source: "charsi_internal",
    url: "https://charsi-app.vercel.app/listings/listing_1",
    title: "",
    ...overrides,
  };
}

test("a Charsi sale renders the catalog name, grade, price, date and both links — never the blank stored title", () => {
  const html = renderToStaticMarkup(createElement(CharsiSoldSales, { sales: [soldRow()] }));
  assert.match(html, /Espeon/);
  assert.match(html, /POP Series 5/);
  assert.match(html, /PSA 8/);
  assert.match(html, /\$1,891</);
  assert.match(html, /Dec 20, 2026/);
  assert.match(html, /Charsi/);
  assert.match(html, /href="\/card\/pop5-16\/normal"/);
  assert.match(html, /href="https:\/\/charsi-app\.vercel\.app\/listings\/listing_1"/);
  assert.match(html, /View listing/);
  // price_sales has no buyer column: nothing in the row can name one.
  assert.doesNotMatch(html, /buyer|seller|ord_1/i);
});

test("rows sort by the caller and render newest first; a sale with no listing URL shows no view link", () => {
  const html = renderToStaticMarkup(
    createElement(CharsiSoldSales, {
      sales: [
        soldRow({ itemId: "charsi:ord_2", soldAt: "2026-12-21T12:00:00Z", priceCents: 250000, url: "" }),
        soldRow(),
      ],
    }),
  );
  assert.ok(html.indexOf("$2,500<") < html.indexOf("$1,891<"));
  assert.match(html, /Dec 21, 2026/);
  assert.equal(html.match(/View listing/g)?.length, 1);
});

test("an unknown card id still renders (by id) and zero sales render an empty list", () => {
  const html = renderToStaticMarkup(createElement(CharsiSoldSales, { sales: [soldRow({ cardId: "nope-1", printKey: "nope-1::normal" })] }));
  assert.match(html, /nope-1/);
  assert.match(html, /href="\/card\/nope-1\/normal"/);
  const empty = renderToStaticMarkup(createElement(CharsiSoldSales, { sales: [] }));
  assert.doesNotMatch(empty, /\$/);
  assert.doesNotMatch(empty, /<li/);
});

test("the sold list takes no auth props — signed-in and signed-out render the same markup", () => {
  const first = renderToStaticMarkup(createElement(CharsiSoldSales, { sales: [soldRow()] }));
  const second = renderToStaticMarkup(createElement(CharsiSoldSales, { sales: [soldRow()] }));
  assert.equal(first, second);
});
