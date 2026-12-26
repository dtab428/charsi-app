import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMemorySoldCompsCreditStore,
  soldCompsMonthKey,
  soldCompsSearchActualCost,
  soldCompsSearchCostEstimate,
} from "./soldcomps-credits";
import { SOLD_COMPS_MONTHLY_CREDITS, SOLD_COMPS_MONTHLY_SPEND_LIMIT } from "./collector-rules";

test("quota is 100/month with a 10-credit reserve — the 2,000 figure was never real (Dec 25)", () => {
  assert.equal(SOLD_COMPS_MONTHLY_CREDITS, 100);
  assert.equal(SOLD_COMPS_MONTHLY_SPEND_LIMIT, 90);
});

test("month key is the UTC YYYY-MM", () => {
  assert.equal(soldCompsMonthKey(new Date("2026-12-25T23:11:00Z")), "2026-12");
  assert.equal(soldCompsMonthKey(new Date("2027-01-01T00:30:00Z")), "2027-01");
  // 23:30 EST Dec 31 is already January in UTC.
  assert.equal(soldCompsMonthKey(new Date("2026-12-31T23:30:00-05:00")), "2027-01");
});

test("cost estimate is 20 + limit, clamped; actual cost is 20 + sales returned", () => {
  assert.equal(soldCompsSearchCostEstimate(10), 30);
  assert.equal(soldCompsSearchCostEstimate(5), 25);
  assert.equal(soldCompsSearchCostEstimate(50), 70);
  assert.equal(soldCompsSearchCostEstimate(0), 70);
  assert.equal(soldCompsSearchCostEstimate(500), 220);
  assert.equal(soldCompsSearchActualCost(0), 20);
  assert.equal(soldCompsSearchActualCost(10), 30);
  assert.equal(soldCompsSearchActualCost(-3), 20);
});

test("memory store: a fresh month reads 0 and reserves up to the limit", async () => {
  const store = createMemorySoldCompsCreditStore();
  assert.equal(await store.spent("2026-12"), 0);
  assert.deepEqual(await store.reserve("2026-12", 30), { ok: true, spent: 30 });
  assert.deepEqual(await store.reserve("2026-12", 30), { ok: true, spent: 60 });
  assert.deepEqual(await store.reserve("2026-12", 30), { ok: true, spent: 90 });
  assert.equal(await store.spent("2026-12"), 90);
});

test("memory store: a reserve that would pass 90 is refused and spends nothing", async () => {
  const store = createMemorySoldCompsCreditStore({ "2026-12": 80 });
  assert.deepEqual(await store.reserve("2026-12", 30), { ok: false, reason: "over-limit", spent: 80 });
  assert.equal(await store.spent("2026-12"), 80);
  // Exactly reaching 90 is allowed.
  assert.deepEqual(await store.reserve("2026-12", 10), { ok: true, spent: 90 });
});

test("memory store: release settles a reserve down and never goes below 0", async () => {
  const store = createMemorySoldCompsCreditStore({ "2026-12": 30 });
  await store.release("2026-12", 10);
  assert.equal(await store.spent("2026-12"), 20);
  await store.release("2026-12", 999);
  assert.equal(await store.spent("2026-12"), 0);
  // Months are independent.
  assert.equal(await store.spent("2027-01"), 0);
  assert.deepEqual(store.snapshot(), { "2026-12": 0 });
});

test("memory store: the December seed (40 used) fits one max-cost reserve; a second needs a settle first", async () => {
  const store = createMemorySoldCompsCreditStore({ "2026-12": 40 });
  // 40 + 30 = 70: fits. A second 30 reserve on top (70 + 30 = 100)
  // does not — the first search must settle (e.g. to 20 with no
  // sales returned) before the next reserve fits.
  assert.deepEqual(await store.reserve("2026-12", 30), { ok: true, spent: 70 });
  assert.deepEqual(await store.reserve("2026-12", 30), { ok: false, reason: "over-limit", spent: 70 });
});
