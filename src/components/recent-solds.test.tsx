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

test("recent solds: empty state explains collection is gradual, and shows no SoldComps attribution", () => {
  const rendered = html({ printKey: "ex10-111::normal", row: null });
  assert.match(rendered, /No sales recorded yet\./);
  assert.match(rendered, /Charsi collects sales gradually, hottest cards first/);
  assert.match(rendered, /may simply not have been covered yet — that doesn&#x27;t mean it never sells/);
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
  assert.match(rendered, /not a guaranteed price/);
  assert.doesNotMatch(rendered, /No sales recorded yet/);
});
