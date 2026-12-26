import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListingSalesView, sourcesTooltipBody, VERIFIED_CHECKMARK_TOOLTIP } from "./listing-sales";
import { Tooltip } from "./tooltip";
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

/** The <ul> rows only, so "sales" in the comp line can't false-pass a row check. */
function listHtml(rendered: string): string {
  const start = rendered.indexOf("<ul");
  const end = rendered.indexOf("</ul>");
  assert.ok(start >= 0 && end > start, "expected a <ul> of rows");
  return rendered.slice(start, end);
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
  // Rows: price first, then the eBay mark and the date — newest first.
  assert.match(rendered, /\$1,200/);
  assert.match(rendered, /Dec 20, 2026/);
  assert.match(rendered, /\$800/);
  assert.match(rendered, /Dec 1, 2026/);
  assert.match(rendered, /aria-label="eBay"/);
  assert.ok(rendered.indexOf("Dec 20, 2026") < rendered.indexOf("Dec 1, 2026"), "newest first");
  // Dan Dec 25: rows never repeat the word "sale", and the panel
  // credits nobody it didn't get rows from — these are eBay-source
  // rows, so no SoldComps credit and no disclaimer.
  const list = listHtml(rendered);
  assert.doesNotMatch(list, /sale/i);
  assert.doesNotMatch(list, /from manual-seed/);
  assert.doesNotMatch(rendered, /Sold data by SoldComps\.io/);
  assert.doesNotMatch(rendered, /not a guaranteed price/);
  // Provenance lives once, in the panel's "i" tooltip.
  assert.match(rendered, /About these sales/);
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
  assert.match(rendered, /\$1,200/);
  assert.match(rendered, /Dec 20, 2026/);
});

test("listing sales: no % for a priceless listing, verified checkmark with no word Verified on the row, no per-row provenance", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [row({ itemId: "v", verified: true, provenance: "chat-seeded", priceCents: 100000 })],
    priceCents: null,
  });
  assert.doesNotMatch(rendered, /This listing/);
  // Dan Dec 25 ~11:12pm: the word "Verified" itself confuses users —
  // the row carries a plain green checkmark, nothing else.
  const list = listHtml(rendered);
  assert.doesNotMatch(list, /Verified/);
  assert.doesNotMatch(list, /unverified/i);
  assert.match(list, /What this checkmark means/);
  assert.match(list, /lucide-check/);
  // The checkmark must not break the row at 390px — it is shrink-0
  // by construction, and it is NOT inside the row link (a button
  // inside an anchor would navigate when tapped).
  assert.match(list, /shrink-0/);
  for (const anchor of list.match(/<a\b[^>]*>.*?<\/a>/g) ?? []) {
    assert.doesNotMatch(anchor, /<button/);
  }
  // Provenance never renders on a row anymore.
  assert.doesNotMatch(rendered, /from Dan&#x27;s records/);
  assert.doesNotMatch(listHtml(rendered), /from /);
});

test("listing sales: unverified rows show nothing extra — no checkmark, no label", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [row({ itemId: "u", verified: false, priceCents: 100000 })],
    priceCents: null,
  });
  const list = listHtml(rendered);
  assert.doesNotMatch(list, /lucide-check/);
  assert.doesNotMatch(list, /What this checkmark means/);
  assert.doesNotMatch(list, /Verified/);
  assert.doesNotMatch(list, /unverified/i);
  // The sale itself still lists — the absence is the signal.
  assert.match(list, /\$1,000/);
});

test("listing sales: checkmark tooltip carries Dan's plain-language explanation, verbatim", () => {
  assert.match(VERIFIED_CHECKMARK_TOOLTIP, /^We triple-checked this sale: the grading cert number is on file, the all-in price was confirmed, and we opened the source page\./);
  assert.match(VERIFIED_CHECKMARK_TOOLTIP, /A sale without a checkmark is still a real completed sale — it just has one source behind it instead of three\.$/);
  const body = renderToStaticMarkup(
    <Tooltip label="What this checkmark means" defaultOpen>
      {VERIFIED_CHECKMARK_TOOLTIP}
    </Tooltip>,
  );
  assert.match(body, /We triple-checked this sale/);
  assert.match(body, /A sale without a checkmark is still a real completed sale/);
});

test("listing sales: panel tooltip explains sources and Verified once, for manual-seed rows", () => {
  const body = renderToStaticMarkup(
    <Tooltip label="About these sales" defaultOpen>
      {sourcesTooltipBody(true)}
    </Tooltip>,
  );
  assert.match(body, /hand-assembled from public archives/);
  assert.match(body, /CardTrack/);
  assert.match(body, /eBay&#x27;s own sold pages disappear after about 90 days/);
  assert.match(body, /Each row links to where that sale was recorded/);
  assert.match(body, /Verified means the cert number is on file/);
  assert.match(body, /still a real completed sale/);
  const mixed = renderToStaticMarkup(
    <Tooltip label="About these sales" defaultOpen>
      {sourcesTooltipBody(false)}
    </Tooltip>,
  );
  assert.match(mixed, /collected live by Charsi&#x27;s tracker/);
  assert.doesNotMatch(mixed, /hand-assembled from public archives — CardTrack/);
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
  assert.equal((rendered.match(/<li/g) ?? []).length, 12, "all twelve rows render");
  assert.match(rendered, /\$2,100/, "the 12th row's price is visible");
  assert.match(rendered, /Dec 12, 2026/, "the 12th row is visible");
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

test("listing sales: SoldComps credited only when a shown row came through it", () => {
  // Dan Dec 25: the footer must reflect only the sources actually in
  // the rows shown. eBay-source rows alone earn no SoldComps credit.
  const ebayOnly = html({ scope: "PSA-8", summary: summary(), sales: [row()], priceCents: null });
  assert.doesNotMatch(ebayOnly, /Sold data by SoldComps\.io/);
  const withSoldComps = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [row({ itemId: "s", source: "soldcomps", marketplace: "ebay" }), row({ itemId: "e" })],
    priceCents: null,
  });
  assert.match(withSoldComps, /Sold data by SoldComps\.io/);
  // Filtering the venue to eBay hides the SoldComps row — the credit
  // follows the rows actually shown. (Static render can't click the
  // tab, so this is covered by the filter logic: shown rows drive it.)
  assert.doesNotMatch(ebayOnly, /not a guaranteed price/);
  assert.doesNotMatch(withSoldComps, /not a guaranteed price/);
});

test("listing sales: discreet See on eBay footer link only when an href is passed", () => {
  // Dan Dec 25 ~2:24pm: a small link out is fine in the module footer
  // — never its own section, never a replacement for the rows.
  const withLink = html({ scope: "PSA-8", summary: summary(), sales: [row()], priceCents: null, ebayHref: "https://www.ebay.com/sch/i.html?_nkw=test" });
  assert.match(withLink, /See on eBay/);
  assert.match(withLink, /_nkw=test/);
  const withoutLink = html({ scope: "PSA-8", summary: summary(), sales: [row()], priceCents: null });
  assert.doesNotMatch(withoutLink, /See on eBay/);
});

test("listing sales: auction rows keep a small type tag, fixed-price rows keep none", () => {
  const rendered = html({
    scope: "PSA-8",
    summary: summary(),
    sales: [
      row({ itemId: "a", saleType: "AUCTION", priceCents: 100000 }),
      row({ itemId: "b", saleType: "FIXED_PRICE", priceCents: 200000 }),
    ],
    priceCents: null,
  });
  const list = listHtml(rendered);
  assert.match(list, /auction/);
  assert.doesNotMatch(list, /Buy It Now/);
  assert.doesNotMatch(list, /sale/i);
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
