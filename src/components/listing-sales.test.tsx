import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListingSalesView } from "./listing-sales";
import type { CompSummary } from "../lib/comp-engine";
import type { PriceSaleRow } from "../lib/price-history";

function summary(overrides: Partial<CompSummary> = {}): CompSummary {
  return {
    gradeScope: "PSA-8",
    medianCents: 100000,
    medianCentsUnfiltered: 100000,
    weightedMedianCents: 100000,
    lowCents: 80000,
    highCents: 120000,
    saleCount: 5,
    recentCount: 5,
    recent30dCount: 5,
    thinMarket: false,
    estimateHidden: false,
    disagreementRatio: 1.5,
    confidence: "high",
    sources: { ebay: 5 },
    trendPct: null,
    newestSoldAt: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

function row(overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
  return {
    itemId: "1",
    printKey: "ex10-111::normal",
    gradeScope: "PSA-8",
    cardId: "ex10-111",
    priceCents: 100000,
    soldAt: "2026-12-10T00:00:00Z",
    marketplace: "ebay",
    source: "ebay",
    url: "https://www.ebay.com/itm/1",
    title: "Card PSA 8",
    saleType: "AUCTION",
    ...overrides,
  };
}

function html(props: Parameters<typeof ListingSalesView>[0]): string {
  return renderToStaticMarkup(<ListingSalesView {...props} />);
}

test("listing sales: comp estimate, this listing's % of market, and the sales list newest first", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [
      row({ itemId: "old", priceCents: 80000, soldAt: "2026-12-01T00:00:00Z" }),
      row({ itemId: "new", priceCents: 120000, soldAt: "2026-12-20T00:00:00Z" }),
    ],
    priceCents: 80000,
  });
  assert.match(rendered, /Comp estimate \$1,000/);
  assert.match(rendered, /median · 5 sales/);
  assert.match(rendered, /This listing: Under value · 80% of market value · market \$1,000/);
  assert.match(rendered, /eBay auction — \$1,200 — Dec 20, 2026/);
  assert.match(rendered, /eBay auction — \$800 — Dec 1, 2026/);
  // Newest first: the Dec 20 row comes before the Dec 1 row.
  assert.ok(rendered.indexOf("Dec 20, 2026") < rendered.indexOf("Dec 1, 2026"));
  // Rows exist, so the SoldComps attribution and the disclaimer show.
  assert.match(rendered, /Sold data by SoldComps\.io/);
  assert.match(rendered, /not a guaranteed price/);
});

test("listing sales: hidden estimate shows the range and the reason — no estimate, no %", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary({ medianCents: null, weightedMedianCents: null, estimateHidden: true, disagreementRatio: 4.2, saleCount: 2 }),
    sales: [
      row({ itemId: "a", priceCents: 20000, soldAt: "2026-12-01T00:00:00Z" }),
      row({ itemId: "b", priceCents: 120000, soldAt: "2026-12-20T00:00:00Z" }),
    ],
    priceCents: 80000,
  });
  assert.match(rendered, /Recorded sales disagree too much for a comp estimate/);
  assert.doesNotMatch(rendered, /Comp estimate/);
  assert.doesNotMatch(rendered, /% of market value/);
  assert.doesNotMatch(rendered, /This listing/);
  // The sales themselves still list — the absence is explainable, not silent.
  assert.match(rendered, /eBay auction — \$1,200 — Dec 20, 2026/);
});

test("listing sales: no % for a priceless listing, and a verified badge + provenance tag on rows that carry them", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [row({ itemId: "v", verified: true, provenance: "chat-seeded", priceCents: 100000 })],
    priceCents: null,
  });
  assert.doesNotMatch(rendered, /This listing/);
  assert.match(rendered, /✓ Verified/);
  assert.match(rendered, /from Dan&#x27;s records/);
});

test("listing sales: empty state when nothing is recorded", () => {
  const rendered = html({ scope: "raw", summary: null, sales: [], priceCents: 5000 });
  assert.match(rendered, /No sales recorded yet\./);
  // Dan Dec 25 ~3:11pm: the paragraph is too much on every card — the
  // heading is the whole visible line, the explanation lives in a
  // tooltip (tap on mobile, hover on desktop).
  assert.match(rendered, /Why no sales yet\?/);
  assert.doesNotMatch(rendered, /Charsi collects sales gradually, hottest cards first/);
  assert.doesNotMatch(rendered, /may simply not have been covered yet — that doesn&#x27;t mean it never sells/);
  assert.doesNotMatch(rendered, /% of market value/);
  // No rows, no attribution: nothing was sourced from SoldComps.
  assert.doesNotMatch(rendered, /SoldComps/);
  assert.doesNotMatch(rendered, /Sold data by/);
  assert.doesNotMatch(rendered, /not a guaranteed price/);
});

test("listing sales: every recorded sale renders — no silent 10-row cap", () => {
  // Dan Dec 25 ~2:22pm: the list is the sales, all of them. Twelve
  // rows in, twelve rows out — the 11th and 12th must be visible, not
  // silently cut.
  const sales = Array.from({ length: 12 }, (_, index) =>
    row({ itemId: `sale-${index}`, priceCents: 100000 + index * 10000, soldAt: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00Z` }),
  );
  const rendered = html({ scope: "PSA-8", summary: summary({ saleCount: 12 }), sales, priceCents: null });
  assert.equal((rendered.match(/eBay auction —/g) ?? []).length, 12, "all twelve rows render");
  assert.match(rendered, /eBay auction — \$2,100 — Dec 12, 2026/, "the 12th row is visible");
  assert.match(rendered, /median · 12 sales/, "the count matches the rows shown");
});

test("listing sales: venue tabs when more than one venue, none for a single venue", () => {
  // Dan Dec 25 ~2:28pm: the source filter lives on the table itself.
  // Tabs carry counts and default to All; a single-venue list has
  // nothing to filter, so no tabs render at all.
  const multi = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [
      row({ itemId: "e1", source: "ebay", marketplace: "ebay" }),
      row({ itemId: "e2", source: "ebay", marketplace: "ebay", priceCents: 200000 }),
      row({ itemId: "f1", source: "fanatics", marketplace: "fanatics", priceCents: 300000 }),
    ],
    priceCents: null,
  });
  assert.match(multi, /Filter sales by venue/);
  assert.match(multi, /All · 3/);
  assert.match(multi, /eBay · 2/);
  assert.match(multi, /Fanatics · 1/);
  const single = html({ scope: "PSA-8", summary: summary(), sales: [row({ itemId: "e1" })], priceCents: null });
  assert.doesNotMatch(single, /Filter sales by venue/);
});

test("listing sales: discreet See on eBay footer link only when an href is passed", () => {
  // Dan Dec 25 ~2:24pm: a small link out is fine in the module footer
  // — never its own section, never a replacement for the rows.
  const withLink = html({ scope: "PSA-8", summary: summary(), sales: [row()], priceCents: null, ebayHref: "https://www.ebay.com/sch/i.html?_nkw=test" });
  assert.match(withLink, /See on eBay/);
  assert.match(withLink, /_nkw=test/);
  assert.match(withLink, /Sold data by SoldComps\.io/, "attribution stays beside it");
  const withoutLink = html({ scope: "PSA-8", summary: summary(), sales: [row()], priceCents: null });
  assert.doesNotMatch(withoutLink, /See on eBay/);
});

test("listing sales: last-updated date + 30-day sale count show whenever there are sales", () => {
  // Cardboard Terminal model (Dec 25, slice 4): every card page says
  // when its sales were last updated and how many sales it is built
  // on in the last 30 days — both from the summary, never from a feed.
  const rendered = html({
    scope: "PSA-8",
    summary: summary({ newestSoldAt: "2026-12-20T00:00:00Z", recent30dCount: 5 }),
    sales: [row()],
    priceCents: null,
  });
  assert.match(rendered, /Last updated Dec 20, 2026 · 5 sales in the last 30 days/);
  // The explanation lives one tap away in a tooltip, not as visible text.
  assert.match(rendered, /What does this mean\?/);
  assert.doesNotMatch(rendered, /newest recorded sale for this card and grade/);
});

test("listing sales: freshness line shows the count alone when the newest sale is dateless, and the singular", () => {
  const dateless = html({
    scope: "PSA-8",
    summary: summary({ newestSoldAt: null, recent30dCount: 3 }),
    sales: [row({ soldAt: null })],
    priceCents: null,
  });
  assert.doesNotMatch(dateless, /Last updated/);
  assert.match(dateless, /3 sales in the last 30 days/);
  const one = html({
    scope: "PSA-8",
    summary: summary({ newestSoldAt: "2026-12-20T00:00:00Z", recent30dCount: 1, saleCount: 1 }),
    sales: [row()],
    priceCents: null,
  });
  assert.match(one, /Last updated Dec 20, 2026 · 1 sale in the last 30 days/);
});

test("listing sales: freshness line still shows when the estimate is hidden, and never with no sales", () => {
  const hidden = html({
    scope: "PSA-8",
    summary: summary({ medianCents: null, weightedMedianCents: null, estimateHidden: true, saleCount: 2, recent30dCount: 2 }),
    sales: [row({ itemId: "a" }), row({ itemId: "b" })],
    priceCents: null,
  });
  assert.match(hidden, /2 sales in the last 30 days/);
  const empty = html({ scope: "raw", summary: null, sales: [], priceCents: 5000 });
  assert.doesNotMatch(empty, /Last updated/);
  assert.doesNotMatch(empty, /in the last 30 days/);
});
