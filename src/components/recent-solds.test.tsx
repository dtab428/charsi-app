import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RecentSoldsView } from "./recent-solds";
import type { PriceHistoryRow } from "../lib/price-history";

function row(overrides: Partial<PriceHistoryRow> = {}): PriceHistoryRow {
  return {
    printKey: "ex10-111::normal",
    day: "2026-12-20",
    medianCents: 100000,
    p25Cents: 80000,
    p75Cents: 120000,
    saleCount: 5,
    source: "soldcomps",
    fetchedAt: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

function html(props: Parameters<typeof RecentSoldsView>[0]): string {
  return renderToStaticMarkup(<RecentSoldsView {...props} />);
}

test("recent solds: empty state is just the heading plus a tooltip, and shows no SoldComps attribution", () => {
  const rendered = html({ printKey: "ex10-111::normal", row: null });
  assert.match(rendered, /No sales recorded yet\./);
  // Dan Dec 25 ~3:11pm: the paragraph is too much on every card — the
  // heading is the whole visible line, the explanation lives in a
  // tooltip (tap on mobile, hover on desktop).
  assert.match(rendered, /Why no sales yet\?/);
  assert.doesNotMatch(rendered, /Charsi collects sales gradually, hottest cards first/);
  assert.doesNotMatch(rendered, /may simply not have been covered yet — that doesn&#x27;t mean it never sells/);
  assert.doesNotMatch(rendered, /SoldComps/);
  assert.doesNotMatch(rendered, /Sold data by/);
  assert.doesNotMatch(rendered, /not a guaranteed price/);
});

test("recent solds: a stored row shows the median and the SoldComps attribution", () => {
  const rendered = html({ printKey: "ex10-111::normal", row: row() });
  assert.match(rendered, /\$1,000/);
  assert.match(rendered, /median · 5 sales/);
  assert.match(rendered, /Middle half: \$800 – \$1,200/);
  assert.match(rendered, /Sold data by SoldComps\.io/);
  // Dan Dec 25: the "not a guaranteed price" note is gone — readers
  // know what a past sale is.
  assert.doesNotMatch(rendered, /not a guaranteed price/);
  assert.doesNotMatch(rendered, /No sales recorded yet/);
});

test("recent solds: no SoldComps credit when the stored row came from elsewhere", () => {
  // Dan Dec 25: attribution names only the source actually in the
  // row shown. price_history is SoldComps-fed today, but the
  // component must not assume it.
  const rendered = html({ printKey: "ex10-111::normal", row: row({ source: "ebay" }) });
  assert.match(rendered, /\$1,000/);
  assert.doesNotMatch(rendered, /Sold data by SoldComps\.io/);
  assert.doesNotMatch(rendered, /SoldComps/);
});
