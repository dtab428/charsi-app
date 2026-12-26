import test from "node:test";
import assert from "node:assert/strict";
import {
  backoffMsFor,
  heatScoreForSeries,
  isSoldCompsPollSlot,
  isWalledStatus,
  minutesUntilNextSoldCompsSlot,
  orderSeriesByHeat,
  pollIndexForDate,
  pollTickPlan,
  SOLD_COMPS_DAILY_SEARCH_BUDGET,
  SOLD_COMPS_MONTHLY_CREDITS,
  SOLD_COMPS_MONTHLY_SPEND_LIMIT,
  SOLD_COMPS_SEARCH_CREDITS,
  soldCompsMonthlyCreditProjection,
  soldCompsSearchesRemaining,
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
    signal: { latestMedianCents: null, latestDay: null, setId: null },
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

test("daily SoldComps schedule projects 18x OVER the real 100/month quota — the guard, not the schedule, holds the budget (Dec 25)", () => {
  // Two limit=10 searches a day, at most 30 credits each: ~60/day, ~1,800/month.
  // That used to read as "inside the 2,000 free tier"; the quota is
  // 100/month, so the schedule overruns it 18x and the credit guard
  // (soldcomps-credits.ts) is what caps actual spend at 90/month.
  assert.equal(SOLD_COMPS_MONTHLY_CREDITS, 100);
  assert.equal(SOLD_COMPS_MONTHLY_SPEND_LIMIT, 90);
  assert.equal(SOLD_COMPS_DAILY_SEARCH_BUDGET, 2);
  assert.equal(SOLD_COMPS_DAILY_SEARCH_BUDGET * SOLD_COMPS_SEARCH_CREDITS * 30, 1800);
  assert.ok(soldCompsMonthlyCreditProjection(SOLD_COMPS_DAILY_SEARCH_BUDGET) > SOLD_COMPS_MONTHLY_CREDITS);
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

test("heat score: grade dominates, value breaks grade ties, era is NOT a sort key", () => {
  const psa9 = heatScoreForSeries("PSA-9", { latestMedianCents: 100_000, latestDay: null, setId: null });
  const psa8 = heatScoreForSeries("PSA-8", { latestMedianCents: 100_000, latestDay: null, setId: null });
  const raw = heatScoreForSeries("raw", { latestMedianCents: 100_000, latestDay: null, setId: null });
  assert.ok(psa9 > psa8);
  assert.ok(psa8 > raw);
  const pricey = heatScoreForSeries("PSA-8", { latestMedianCents: 1_000_000, latestDay: null, setId: null });
  const cheap = heatScoreForSeries("PSA-8", { latestMedianCents: 1_000, latestDay: null, setId: null });
  assert.ok(pricey > cheap);
  // Dan, Dec 25 ~00:01am: vintage PSA 8s/9s rank at the top because
  // they ARE the highest-value cards — era itself scores nothing.
  const vintageSet = heatScoreForSeries("PSA-8", { latestMedianCents: 100_000, latestDay: null, setId: "ecard1" });
  const modernSet = heatScoreForSeries("PSA-8", { latestMedianCents: 100_000, latestDay: null, setId: "sv3pt5" });
  assert.equal(vintageSet, modernSet);
  const unknown = heatScoreForSeries("PSA-8", { latestMedianCents: null, latestDay: null, setId: null });
  assert.ok(Number.isFinite(unknown));
});

test("seed set: Dan's named cards start at the top, ranked by value/heat among themselves", () => {
  // A seeded $100 PSA 8 outranks an unseeded $10,000 PSA 9 — the seed
  // set is the primary key, value/heat ranks within each group.
  const ordered = orderSeriesByHeat([
    series({ key: "x::normal", cardId: "x", gradeScope: "PSA-9", signal: { latestMedianCents: 1_000_000, latestDay: "2026-12-02", setId: null } }),
    series({ key: "ex8-107::normal", cardId: "ex8-107", gradeScope: "PSA-8", signal: { latestMedianCents: 10_000, latestDay: "2026-12-02", setId: "ex8" } }),
    series({ key: "pop5-16::normal", cardId: "pop5-16", gradeScope: "PSA-9", signal: { latestMedianCents: 500_000, latestDay: "2026-12-02", setId: "pop5" } }),
  ]);
  assert.deepEqual(ordered.map((entry) => entry.cardId), ["pop5-16", "ex8-107", "x"]);
  // A whole-set seed (Expedition, Unseen Forces) seeds every card in it.
  const setSeeded = orderSeriesByHeat([
    series({ key: "y::normal", cardId: "y", gradeScope: "PSA-9", signal: { latestMedianCents: 1_000_000, latestDay: null, setId: null } }),
    series({ key: "ecard1-99::normal", cardId: "ecard1-99", gradeScope: "raw", signal: { latestMedianCents: 1_000, latestDay: null, setId: "ecard1" } }),
  ]);
  assert.deepEqual(setSeeded.map((entry) => entry.cardId), ["ecard1-99", "y"]);
});

test("heat-ordered queue: hottest first, staleness breaks ties, never alphabetical", () => {
  const ordered = orderSeriesByHeat([
    series({ key: "a::normal", cardId: "a", gradeScope: "raw", signal: { latestMedianCents: 1_000, latestDay: "2026-11-01", setId: null } }),
    series({ key: "b::normal", cardId: "b", gradeScope: "PSA-9", signal: { latestMedianCents: 500_000, latestDay: "2026-12-02", setId: null } }),
    series({ key: "c::normal", cardId: "c", gradeScope: "PSA-8", signal: { latestMedianCents: 500_000, latestDay: "2026-11-15", setId: null } }),
  ]);
  assert.deepEqual(ordered.map((entry) => entry.cardId), ["b", "c", "a"]);
  // Equal heat falls to staleness: never refreshed first.
  const tied = orderSeriesByHeat([
    series({ key: "x::normal", cardId: "x", signal: { latestMedianCents: null, latestDay: "2026-12-02", setId: null } }),
    series({ key: "y::normal", cardId: "y", signal: { latestMedianCents: null, latestDay: null, setId: null } }),
  ]);
  assert.deepEqual(tied.map((entry) => entry.cardId), ["y", "x"]);
});

test("15-minute poll: poll index, SoldComps slot, and the credit math (Dan, Dec 25 ~00:08am)", () => {
  // One search per poll would be 96 searches/day — 2,880 credits/day,
  // ~86,400/month, 864x the 100-credit tier. The cap is 2 searches/day
  // on the schedule — but the schedule projects to 1,800/month, 18x
  // the quota, so the credit guard is what actually holds the budget.
  assert.equal(pollIndexForDate(new Date("2026-12-25T00:00:00Z")), 0);
  assert.equal(pollIndexForDate(new Date("2026-12-25T12:00:00Z")), 48);
  assert.equal(pollIndexForDate(new Date("2026-12-25T12:14:59Z")), 48);
  assert.equal(pollIndexForDate(new Date("2026-12-25T12:15:00Z")), 49);
  assert.equal(pollIndexForDate(new Date("2026-12-25T23:59:00Z")), 95);
  assert.equal(isSoldCompsPollSlot(48), true);
  assert.equal(isSoldCompsPollSlot(0), false);
  assert.equal(isSoldCompsPollSlot(49), false);
  assert.equal(soldCompsMonthlyCreditProjection(2), 1800);
  assert.ok(soldCompsMonthlyCreditProjection(2) > SOLD_COMPS_MONTHLY_CREDITS);
  // The unlimited-polls assumption, priced out: 96 searches/day blows the tier.
  assert.ok(soldCompsMonthlyCreditProjection(96) > SOLD_COMPS_MONTHLY_CREDITS);
  assert.equal(soldCompsSearchesRemaining(0), 2);
  assert.equal(soldCompsSearchesRemaining(1), 1);
  assert.equal(soldCompsSearchesRemaining(2), 0);
  assert.equal(soldCompsSearchesRemaining(9), 0);
  // Minutes until the next slot: 11:00 UTC is an hour out, 12:00 is now, 13:00 waits until tomorrow.
  assert.equal(minutesUntilNextSoldCompsSlot(new Date("2026-12-25T11:00:00Z")), 60);
  assert.equal(minutesUntilNextSoldCompsSlot(new Date("2026-12-25T12:00:00Z")), 0);
  assert.equal(minutesUntilNextSoldCompsSlot(new Date("2026-12-25T13:00:00Z")), 1380);
  const slotPlan = pollTickPlan(new Date("2026-12-25T12:00:00Z"));
  assert.equal(slotPlan.soldCompsSlot, true);
  assert.equal(slotPlan.monthlyCreditProjection, 1800);
  const idlePlan = pollTickPlan(new Date("2026-12-25T09:00:00Z"));
  assert.equal(idlePlan.soldCompsSlot, false);
  assert.equal(idlePlan.pollIndex, 36);
});
