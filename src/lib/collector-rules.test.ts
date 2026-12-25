import test from "node:test";
import assert from "node:assert/strict";
import {
  backoffMsFor,
  heatScoreForSeries,
  isWalledStatus,
  orderSeriesByHeat,
  SOLD_COMPS_DAILY_SEARCH_BUDGET,
  SOLD_COMPS_SEARCH_CREDITS,
  SOURCE_TOLERANCE,
  type HeatSeries,
} from "./collector-rules";

function series(overrides: Partial<HeatSeries> = {}): HeatSeries {
  return {
    key: "fossil-4::normal",
    cardId: "fossil-4",
    printSlug: "normal",
    grade: null,
    gradeScope: "raw",
    signal: { latestMedianCents: null, latestDay: null, releaseDate: null },
    ...overrides,
  };
}

test("eBay is the strictest lane: SoldComps only, never a direct eBay hit", () => {
  assert.equal(SOURCE_TOLERANCE.soldcomps.lane, "api");
  assert.equal(SOURCE_TOLERANCE.tcgplayer.lane, "none");
  assert.equal(SOURCE_TOLERANCE.goldin.lane, "scrape");
  assert.equal(SOURCE_TOLERANCE.fanatics.lane, "scrape");
  assert.equal(SOURCE_TOLERANCE.heritage.lane, "scrape");
});

test("daily SoldComps budget holds inside the 2,000 free credits a month", () => {
  // Two limit=10 searches a day, at most 30 credits each: ~60/day, ~1,800/month.
  assert.equal(SOLD_COMPS_DAILY_SEARCH_BUDGET, 2);
  assert.equal(SOLD_COMPS_DAILY_SEARCH_BUDGET * SOLD_COMPS_SEARCH_CREDITS * 30, 1800);
});

test("a wall is a 429 or 403 — and backoff doubles per consecutive wall, capped", () => {
  assert.equal(isWalledStatus(429), true);
  assert.equal(isWalledStatus(403), true);
  assert.equal(isWalledStatus(401), false);
  assert.equal(isWalledStatus(500), false);
  assert.equal(backoffMsFor("soldcomps", 1), 60_000);
  assert.equal(backoffMsFor("soldcomps", 2), 120_000);
  assert.equal(backoffMsFor("soldcomps", 10), 600_000);
  assert.equal(backoffMsFor("tcgplayer", 3), 0);
});

test("heat score: grade dominates, value breaks grade ties, vintage lifts WotC-era cards", () => {
  const psa9 = heatScoreForSeries("PSA-9", { latestMedianCents: 100_000, latestDay: null, releaseDate: "1999-10-10" });
  const psa8 = heatScoreForSeries("PSA-8", { latestMedianCents: 100_000, latestDay: null, releaseDate: "1999-10-10" });
  const raw = heatScoreForSeries("raw", { latestMedianCents: 100_000, latestDay: null, releaseDate: "1999-10-10" });
  assert.ok(psa9 > psa8);
  assert.ok(psa8 > raw);
  const pricey = heatScoreForSeries("PSA-8", { latestMedianCents: 1_000_000, latestDay: null, releaseDate: "1999-10-10" });
  const cheap = heatScoreForSeries("PSA-8", { latestMedianCents: 1_000, latestDay: null, releaseDate: "1999-10-10" });
  assert.ok(pricey > cheap);
  const vintage = heatScoreForSeries("PSA-8", { latestMedianCents: 100_000, latestDay: null, releaseDate: "1999-10-10" });
  const modern = heatScoreForSeries("PSA-8", { latestMedianCents: 100_000, latestDay: null, releaseDate: "2023-01-01" });
  assert.ok(vintage > modern);
  const unknown = heatScoreForSeries("PSA-8", { latestMedianCents: null, latestDay: null, releaseDate: null });
  assert.ok(Number.isFinite(unknown));
});

test("heat-ordered queue: hottest first, staleness breaks ties, never alphabetical", () => {
  const ordered = orderSeriesByHeat([
    series({ key: "a::normal", cardId: "a", gradeScope: "raw", signal: { latestMedianCents: 1_000, latestDay: "2026-11-01", releaseDate: "2023-01-01" } }),
    series({ key: "b::normal", cardId: "b", gradeScope: "PSA-9", signal: { latestMedianCents: 500_000, latestDay: "2026-12-02", releaseDate: "1999-10-10" } }),
    series({ key: "c::normal", cardId: "c", gradeScope: "PSA-8", signal: { latestMedianCents: 500_000, latestDay: "2026-11-15", releaseDate: "1999-10-10" } }),
  ]);
  assert.deepEqual(ordered.map((entry) => entry.cardId), ["b", "c", "a"]);
  // Equal heat falls to staleness: never refreshed first.
  const tied = orderSeriesByHeat([
    series({ key: "x::normal", cardId: "x", signal: { latestMedianCents: null, latestDay: "2026-12-02", releaseDate: null } }),
    series({ key: "y::normal", cardId: "y", signal: { latestMedianCents: null, latestDay: null, releaseDate: null } }),
  ]);
  assert.deepEqual(tied.map((entry) => entry.cardId), ["y", "x"]);
});
