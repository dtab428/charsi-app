import assert from "node:assert/strict";
import { test } from "node:test";
import { API_LIMITS, getMonthlyUsage, meterStatus, recordApiUsage } from "./api-usage";

// Admin panel API meters (spec §37): usage vs limit, warning at 70%,
// critical at 90%. Limits are only asserted when the repo states them —
// a provider whose limit is not known in-repo reads null, never an
// invented number.

test("meter thresholds: ok below 70%, warning at 70%, critical at 90%", () => {
  assert.equal(meterStatus(0, 2000, true), "ok");
  assert.equal(meterStatus(1399, 2000, true), "ok");
  assert.equal(meterStatus(1400, 2000, true), "warning");
  assert.equal(meterStatus(1799, 2000, true), "warning");
  assert.equal(meterStatus(1800, 2000, true), "critical");
  assert.equal(meterStatus(2500, 2000, true), "critical");
});

test("meter without a recorded call reads untracked, never ok-by-default", () => {
  assert.equal(meterStatus(0, 2000, false), "untracked");
  assert.equal(meterStatus(0, null, false), "untracked");
});

test("meter with an unknown limit never warns — it just reports usage", () => {
  assert.equal(meterStatus(999999, null, true), "ok");
});

test("limits asserted only where the repo states them", () => {
  const byProvider = new Map(API_LIMITS.map((entry) => [entry.provider, entry]));
  // SoldComps free tier: 2,000 credits/month (src/lib/soldcomps.ts).
  // The 100/month figure is CompsAPI's — the two were conflated once
  // (Dec 25, 2026) and must never be swapped again.
  assert.equal(byProvider.get("soldcomps")?.limit, 2000);
  assert.equal(byProvider.get("soldcomps")?.period, "month");
  assert.equal(byProvider.get("soldcomps")?.unit, "credits");
  // CompsAPI free plan: 100 requests/month, 10/minute (src/lib/compsapi.ts).
  assert.equal(byProvider.get("compsapi")?.limit, 100);
  assert.equal(byProvider.get("compsapi")?.period, "month");
  assert.equal(byProvider.get("compsapi")?.unit, "calls");
  // Resend free tier: 100/day — .env.example.
  assert.equal(byProvider.get("resend")?.limit, 100);
  assert.equal(byProvider.get("resend")?.period, "day");
  assert.equal(byProvider.get("resend")?.unit, "emails");
  // Everything else: limit unknown in-repo, so null — not invented.
  // ReefAPI's 1,000-credit free plan is stated in src/lib/reefapi.ts,
  // but the billing unit is credits while call sites record calls —
  // credit-accurate recording is a follow-up, not a guess here.
  for (const provider of ["gemini", "reefapi", "ebay", "scrydex", "vercel-blob"] as const) {
    assert.equal(byProvider.get(provider)?.limit, null, `${provider} must not invent a limit`);
  }
});

test("usage reads degrade without a database — never throw", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    await recordApiUsage("soldcomps", 1, 21);
    const usage = await getMonthlyUsage("soldcomps");
    assert.deepEqual(usage, { used: 0, tracked: false });
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
