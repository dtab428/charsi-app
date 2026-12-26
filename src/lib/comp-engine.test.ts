import test from "node:test";
import assert from "node:assert/strict";
import {
  bidWeight,
  certTrail,
  compInputFromCanonical,
  compSummary,
  compSummaryLine,
  isUsableCompSale,
  medianCentsOf,
  recencyWeight,
  sourceLabel,
  type CompSaleInput,
} from "./comp-engine";
import type { CanonicalSale } from "./sales-adapters";

const AS_OF = new Date("2026-12-22T12:00:00Z");

function input(overrides: Partial<CompSaleInput> = {}): CompSaleInput {
  return {
    priceCents: 100_000,
    gradeScope: "PSA-8",
    soldAt: "2026-12-20T12:00:00Z",
    source: "ebay",
    bidCount: 12,
    saleType: "AUCTION",
    flags: [],
    certNumber: null,
    ...overrides,
  };
}

function canonical(overrides: Partial<CanonicalSale> = {}): CanonicalSale {
  return {
    itemId: "goldin:test:1",
    source: "goldin",
    saleType: "AUCTION",
    hammerPriceCents: 100_000,
    buyerPremiumCents: 22_000,
    allInPriceCents: 122_000,
    isGraded: true,
    grader: "PSA",
    grade: "8",
    conditionRaw: null,
    certNumber: null,
    certMissing: true,
    bidCount: 12,
    soldAt: "2026-12-20T12:00:00Z",
    sourceUrl: "https://goldin.co/item/1",
    listingTitleRaw: "Dragonite PSA 8",
    flags: [],
    tier: "Elite",
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    ...overrides,
  };
}

test("no blending: raw and PSA 8 medians are keyed strictly by grade scope", () => {
  const inputs = [
    input({ priceCents: 30_000, gradeScope: "raw", soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 31_000, gradeScope: "raw", soldAt: "2026-12-19T12:00:00Z" }),
    input({ priceCents: 260_000, gradeScope: "PSA-8", soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 270_000, gradeScope: "PSA-8", soldAt: "2026-12-19T12:00:00Z" }),
  ];
  assert.equal(compSummary(inputs, "raw", AS_OF).medianCents, 30_500);
  assert.equal(compSummary(inputs, "PSA-8", AS_OF).medianCents, 265_000);
  // The Fossil Dragonite lesson: a blended median ($145,250) would price neither copy.
  assert.notEqual(compSummary(inputs, "PSA-8", AS_OF).medianCents, 145_250);
});

test("all-in normalization: the comp price is the all-in total, never the hammer", () => {
  const sale = compInputFromCanonical(canonical({ hammerPriceCents: 100_000, allInPriceCents: 122_000 }), "PSA-8");
  assert.ok(sale);
  assert.equal(sale.priceCents, 122_000);
  assert.equal(compInputFromCanonical(canonical({ allInPriceCents: null }), "PSA-8"), null);
});

test("junk filtering: flagged, unpaid, estimate, and venue-ebay rows never enter a median", () => {
  const inputs = [
    input({ priceCents: 100_000 }),
    input({ priceCents: 101_000 }),
    input({ priceCents: 1_000_000, flags: ["lot"] }),
    input({ priceCents: 50_000, flags: ["unpaid"] }),
    input({ priceCents: 999_000, flags: ["estimate"] }),
    input({ priceCents: 5_000, flags: ["venue-ebay"] }),
    input({ priceCents: 0 }),
  ];
  const summary = compSummary(inputs, "PSA-8", AS_OF);
  assert.equal(summary.saleCount, 2);
  assert.equal(summary.medianCents, 100_500);
  assert.equal(isUsableCompSale(input({ flags: ["lot"] })), false);
  assert.equal(isUsableCompSale(input()), true);
});

test("recency weighting: 0–30d high, 30–90d medium, older low; dateless is old", () => {
  assert.equal(recencyWeight("2026-12-22T12:00:00Z", AS_OF), 1);
  assert.equal(recencyWeight("2026-11-25T12:00:00Z", AS_OF), 1);
  assert.equal(recencyWeight("2026-11-20T12:00:00Z", AS_OF), 0.6);
  assert.equal(recencyWeight("2026-09-01T12:00:00Z", AS_OF), 0.25);
  assert.equal(recencyWeight(null, AS_OF), 0.25);
  assert.equal(recencyWeight("not a date", AS_OF), 0.25);
});

test("bid-count weighting: multi-bid is a market, a 1-bid open is barely one", () => {
  assert.equal(bidWeight(input({ bidCount: 12 })), 1);
  assert.equal(bidWeight(input({ bidCount: 2 })), 1);
  assert.equal(bidWeight(input({ bidCount: 1 })), 0.5);
  assert.equal(bidWeight(input({ bidCount: 0 })), 0.5);
  assert.equal(bidWeight(input({ bidCount: null })), 0.8);
});

test("weighted median follows the weights: one-bid outliers pull less", () => {
  const inputs = [
    input({ priceCents: 100_000, soldAt: "2026-12-20T12:00:00Z", bidCount: 12 }),
    input({ priceCents: 102_000, soldAt: "2026-12-19T12:00:00Z", bidCount: 9 }),
    input({ priceCents: 150_000, soldAt: "2026-12-18T12:00:00Z", bidCount: 1 }),
  ];
  const summary = compSummary(inputs, "PSA-8", AS_OF);
  assert.equal(summary.medianCents, 102_000);
  // Weighted: 1.0 + 1.0 vs 0.5 — the 1-bid $1,500 outlier cannot drag the median to itself.
  // (A $5,000 outlier here would trip the §34.4 hide-the-estimate rule instead — see below.)
  assert.equal(summary.weightedMedianCents, 102_000);
});

test("hide-the-estimate: sales disagreeing by multiples hide the estimate, never publish a median", () => {
  // The §34.4 example: a median of two sales $1,900 apart is not a price.
  const inputs = [
    input({ priceCents: 10_000, soldAt: "2026-12-20T12:00:00Z", bidCount: 12 }),
    input({ priceCents: 200_000, soldAt: "2026-12-19T12:00:00Z", bidCount: 9 }),
  ];
  const summary = compSummary(inputs, "PSA-8", AS_OF);
  assert.equal(summary.estimateHidden, true);
  assert.equal(summary.medianCents, null);
  assert.equal(summary.weightedMedianCents, null);
  assert.equal(summary.disagreementRatio, 20);
  // The header aggregate keeps the plain median even when the
  // estimate hides — shown with the range, never as a lone estimate.
  assert.equal(summary.medianCentsUnfiltered, 105_000);
  // The absence is explainable, not silent: count, low/high, and the thin-market flag still report.
  assert.equal(summary.saleCount, 2);
  assert.equal(summary.lowCents, 10_000);
  assert.equal(summary.highCents, 200_000);
  assert.equal(summary.thinMarket, true);
  // The summary line shows nothing when there is no estimate.
  assert.equal(compSummaryLine(summary), null);
});

test("hide-the-estimate: a 3x spread hides it, a 2.9x spread does not", () => {
  const wide = compSummary(
    [input({ priceCents: 100_000 }), input({ priceCents: 300_000 })],
    "PSA-8",
    AS_OF,
  );
  assert.equal(wide.estimateHidden, true);
  assert.equal(wide.medianCents, null);
  assert.equal(wide.medianCentsUnfiltered, 200_000);
  const narrow = compSummary(
    [input({ priceCents: 100_000 }), input({ priceCents: 290_000 })],
    "PSA-8",
    AS_OF,
  );
  assert.equal(narrow.estimateHidden, false);
  assert.equal(narrow.medianCents, 195_000);
  assert.equal(narrow.medianCentsUnfiltered, 195_000);
  // A lone sale cannot disagree with itself.
  const single = compSummary([input({ priceCents: 100_000 })], "PSA-8", AS_OF);
  assert.equal(single.estimateHidden, false);
  assert.equal(single.medianCents, 100_000);
  assert.equal(single.medianCentsUnfiltered, 100_000);
});

test("comp window runs three years back, keeping the recency weights", () => {
  const old = input({ priceCents: 100_000, soldAt: "2024-06-01T12:00:00Z" });
  const ancient = input({ priceCents: 100_000, soldAt: "2022-06-01T12:00:00Z" });
  // 2.5 years old is inside the window; 4.5 years old is outside it.
  assert.equal(compSummary([old], "PSA-8", AS_OF).saleCount, 1);
  assert.equal(compSummary([ancient], "PSA-8", AS_OF).saleCount, 0);
  // Older sales still count inside the window, at the lowest weight.
  assert.equal(recencyWeight("2024-06-01T12:00:00Z", AS_OF), 0.25);
});

test("30-day count: the Cardboard Terminal freshness denominator counts stored rows in the window", () => {
  const inputs = [
    input({ priceCents: 100_000, soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 101_000, soldAt: "2026-11-25T12:00:00Z" }),
    input({ priceCents: 102_000, soldAt: "2026-11-20T12:00:00Z" }),
    input({ priceCents: 103_000, soldAt: "2026-09-01T12:00:00Z" }),
  ];
  const summary = compSummary(inputs, "PSA-8", AS_OF);
  // Dec 20 (2d) and Nov 25 (27d) are inside 30 days; Nov 20 (32d) is
  // 90-day only; Sep 1 is older than both.
  assert.equal(summary.recent30dCount, 2);
  assert.equal(summary.recentCount, 3);
  assert.equal(summary.saleCount, 4);
  // A dateless sale is evidence, not recent evidence — it counts in
  // the total but in neither window.
  const dateless = compSummary([input({ soldAt: null })], "PSA-8", AS_OF);
  assert.equal(dateless.saleCount, 1);
  assert.equal(dateless.recent30dCount, 0);
  assert.equal(dateless.recentCount, 0);
});

test("qualified grades never blend: PSA-9 (OC) sales never enter the PSA-9 median, and vice versa", () => {
  const inputs = [
    input({ priceCents: 100_000, gradeScope: "PSA-9", soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 101_000, gradeScope: "PSA-9", soldAt: "2026-12-19T12:00:00Z" }),
    input({ priceCents: 50_000, gradeScope: "PSA-9 (OC)", soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 51_000, gradeScope: "PSA-9 (OC)", soldAt: "2026-12-19T12:00:00Z" }),
  ];
  const plain = compSummary(inputs, "PSA-9", AS_OF);
  assert.equal(plain.saleCount, 2);
  assert.equal(plain.medianCents, 100_500);
  const qualified = compSummary(inputs, "PSA-9 (OC)", AS_OF);
  assert.equal(qualified.saleCount, 2);
  assert.equal(qualified.medianCents, 50_500);
  // A blended median ($75,750) would price neither series.
  assert.notEqual(plain.medianCents, 75_750);
});

test("thin-market flag: fewer than 3 recent sales is thin, 3–4 is medium, 5+ is high", () => {
  const two = [input({ soldAt: "2026-12-20T12:00:00Z" }), input({ soldAt: "2026-12-19T12:00:00Z" })];
  const thin = compSummary(two, "PSA-8", AS_OF);
  assert.equal(thin.recentCount, 2);
  assert.equal(thin.thinMarket, true);
  assert.equal(thin.confidence, "low");

  const four = [...two, input({ soldAt: "2026-12-18T12:00:00Z" }), input({ soldAt: "2026-12-17T12:00:00Z" })];
  const medium = compSummary(four, "PSA-8", AS_OF);
  assert.equal(medium.thinMarket, false);
  assert.equal(medium.confidence, "medium");

  const six = [...four, input({ soldAt: "2026-12-16T12:00:00Z" }), input({ soldAt: "2026-12-15T12:00:00Z" })];
  assert.equal(compSummary(six, "PSA-8", AS_OF).confidence, "high");

  // Old sales do not cure a thin market: 10 sales, all over 90 days old.
  const stale = Array.from({ length: 10 }, (_, i) => input({ soldAt: `2026-06-0${(i % 9) + 1}T12:00:00Z` }));
  const staleSummary = compSummary(stale, "PSA-8", AS_OF);
  assert.equal(staleSummary.saleCount, 10);
  assert.equal(staleSummary.recentCount, 0);
  assert.equal(staleSummary.thinMarket, true);
});

test("trend: last-30d median vs 30–90d median, as a percent", () => {
  const inputs = [
    input({ priceCents: 110_000, soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 110_000, soldAt: "2026-12-19T12:00:00Z" }),
    input({ priceCents: 100_000, soldAt: "2026-11-10T12:00:00Z" }),
    input({ priceCents: 100_000, soldAt: "2026-11-09T12:00:00Z" }),
  ];
  assert.equal(compSummary(inputs, "PSA-8", AS_OF).trendPct, 10);
  const oneSide = [input({ priceCents: 110_000, soldAt: "2026-12-20T12:00:00Z" })];
  assert.equal(compSummary(oneSide, "PSA-8", AS_OF).trendPct, null);
});

test("sources are counted per source, and the summary line reads at a glance", () => {
  const inputs = [
    input({ priceCents: 100_000, source: "ebay", soldAt: "2026-12-20T12:00:00Z" }),
    input({ priceCents: 120_000, source: "goldin", soldAt: "2026-12-19T12:00:00Z" }),
    input({ priceCents: 110_000, source: "charsi_internal", soldAt: "2026-12-18T12:00:00Z" }),
    input({ priceCents: 115_000, source: "fanatics", soldAt: "2026-12-17T12:00:00Z" }),
    input({ priceCents: 105_000, source: "heritage", soldAt: "2026-12-16T12:00:00Z" }),
  ];
  const summary = compSummary(inputs, "PSA-8", AS_OF);
  assert.deepEqual(summary.sources, { ebay: 1, goldin: 1, charsi_internal: 1, fanatics: 1, heritage: 1 });
  assert.equal(summary.medianCents, 110_000);
  const line = compSummaryLine(summary);
  assert.ok(line);
  assert.match(line, /Median \$1,100/);
  assert.match(line, /5 sales \(eBay 1, Goldin 1, Charsi 1, Fanatics 1, Heritage 1\)/);
  assert.equal(compSummaryLine(compSummary([], "PSA-8", AS_OF)), null);
});

test("thin-market line says so plainly", () => {
  const line = compSummaryLine(compSummary([input()], "PSA-8", AS_OF));
  assert.ok(line);
  assert.match(line, /Thin market — few recent sales/);
});

test("cert trail: one slab's repeat sales, newest first — junk excluded", () => {
  const inputs = [
    input({ priceCents: 100_000, soldAt: "2026-12-20T12:00:00Z", certNumber: "20368562" }),
    input({ priceCents: 90_000, soldAt: "2026-11-01T12:00:00Z", certNumber: "20368562" }),
    input({ priceCents: 95_000, soldAt: "2026-12-10T12:00:00Z", certNumber: "99999999" }),
    input({ priceCents: 80_000, soldAt: "2026-12-21T12:00:00Z", certNumber: "20368562", flags: ["lot"] }),
  ];
  const trail = certTrail(inputs, "20368562");
  assert.equal(trail.length, 2);
  assert.equal(trail[0]?.priceCents, 100_000);
  assert.equal(trail[1]?.priceCents, 90_000);
  assert.deepEqual(certTrail(inputs, ""), []);
  assert.deepEqual(certTrail(inputs, "nope"), []);
});

test("median helper: odd, even, empty", () => {
  assert.equal(medianCentsOf([100, 200, 300]), 200);
  assert.equal(medianCentsOf([100, 200]), 150);
  assert.equal(medianCentsOf([]), null);
  assert.equal(medianCentsOf([0, -5]), null);
});

test("source labels: charsi_internal reads as Charsi, soldcomps as eBay", () => {
  assert.equal(sourceLabel("charsi_internal"), "Charsi");
  assert.equal(sourceLabel("soldcomps"), "eBay");
  assert.equal(sourceLabel("goldin"), "Goldin");
  assert.equal(sourceLabel("fanatics"), "Fanatics");
  assert.equal(sourceLabel("heritage"), "Heritage");
  assert.equal(sourceLabel("alt"), "Alt");
});
