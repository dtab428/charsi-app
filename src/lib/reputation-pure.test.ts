import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountAgeLabel,
  computeReputationScore,
  discordAccountAgeDays,
  discordAccountCreatedAt,
  reputationBand,
  reputationBandInfo,
  reputationExplainer,
  reputationLine,
  type ReputationInputs,
} from "./reputation-pure";

// Unified reputation score (slice 10, spec §19.3): completed sales +
// disputes + Discord account age (from the snowflake) + server roles
// → one 0–100 score. Pure computation — no DB, no Discord calls.

function inputs(overrides: Partial<ReputationInputs> = {}): ReputationInputs {
  return { completedSales: 0, disputes: 0, refunds: 0, accountAgeDays: null, roles: [], ...overrides };
}

describe("discordAccountCreatedAt", () => {
  it("decodes the creation time from a Discord snowflake", () => {
    assert.equal(discordAccountCreatedAt("80351110224678912")?.toISOString(), "2015-08-10T17:26:37.529Z");
  });

  it("returns null for ids that are not snowflakes", () => {
    assert.equal(discordAccountCreatedAt("abc"), null);
    assert.equal(discordAccountCreatedAt(""), null);
    assert.equal(discordAccountCreatedAt("123"), null);
  });

  it("age in days counts from the snowflake to now", () => {
    assert.equal(discordAccountAgeDays("80351110224678912", new Date("2026-12-22T00:00:00.000Z")), 4151);
    assert.equal(discordAccountAgeDays("not-a-snowflake"), null);
  });
});

describe("computeReputationScore", () => {
  it("a brand-new seller scores only the dispute part", () => {
    // No sales, no disputes, unknown age, no roles: 0 + 30 + 0 + 0.
    const score = computeReputationScore(inputs());
    assert.equal(score.score, 30);
    assert.equal(score.band, "New seller");
    assert.deepEqual(score.breakdown, { sales: 0, disputes: 30, accountAge: 0, roles: 0 });
  });

  it("ten completed sales max the sales part at 40", () => {
    assert.equal(computeReputationScore(inputs({ completedSales: 10 })).breakdown.sales, 40);
    assert.equal(computeReputationScore(inputs({ completedSales: 25 })).breakdown.sales, 40);
    assert.equal(computeReputationScore(inputs({ completedSales: 3 })).breakdown.sales, 12);
  });

  it("disputes cost 10 each and refunds 5, floored at 0", () => {
    assert.equal(computeReputationScore(inputs({ disputes: 1 })).breakdown.disputes, 20);
    assert.equal(computeReputationScore(inputs({ disputes: 1, refunds: 1 })).breakdown.disputes, 15);
    assert.equal(computeReputationScore(inputs({ disputes: 5 })).breakdown.disputes, 0);
  });

  it("account age steps at 30 / 180 / 365 days", () => {
    assert.equal(computeReputationScore(inputs({ accountAgeDays: 10 })).breakdown.accountAge, 0);
    assert.equal(computeReputationScore(inputs({ accountAgeDays: 100 })).breakdown.accountAge, 5);
    assert.equal(computeReputationScore(inputs({ accountAgeDays: 200 })).breakdown.accountAge, 10);
    assert.equal(computeReputationScore(inputs({ accountAgeDays: 800 })).breakdown.accountAge, 15);
  });

  it("roles add 10 for a verified seller role and 5 for staff, capped at 15", () => {
    assert.equal(computeReputationScore(inputs({ roles: ["Verified Seller"] })).breakdown.roles, 10);
    assert.equal(computeReputationScore(inputs({ roles: ["Mod"] })).breakdown.roles, 5);
    assert.equal(computeReputationScore(inputs({ roles: ["Verified Seller", "Mod"] })).breakdown.roles, 15);
    assert.equal(computeReputationScore(inputs({ roles: ["member"] })).breakdown.roles, 0);
  });

  it("a long-standing seller with ten sales and a seller role tops out at 100", () => {
    const score = computeReputationScore(inputs({ completedSales: 12, accountAgeDays: 900, roles: ["Seller", "Trial Helper"] }));
    assert.equal(score.score, 100);
    assert.equal(score.band, "Highly trusted");
  });

  it("bands step at 90 / 70 / 40", () => {
    assert.equal(reputationBand(95), "Highly trusted");
    assert.equal(reputationBand(90), "Highly trusted");
    assert.equal(reputationBand(89), "Trusted");
    assert.equal(reputationBand(70), "Trusted");
    assert.equal(reputationBand(69), "Building trust");
    assert.equal(reputationBand(40), "Building trust");
    assert.equal(reputationBand(39), "New seller");
  });

  it("the display line names the score, band, sales, disputes, and age", () => {
    const line = reputationLine(computeReputationScore(inputs({ completedSales: 12, disputes: 1, accountAgeDays: 400 })));
    assert.match(line, /Reputation \d+ · /);
    assert.match(line, /12 completed sales/);
    assert.match(line, /1 dispute/);
    assert.match(line, /1\+ years/);
    const clean = reputationLine(computeReputationScore(inputs({ completedSales: 1 })));
    assert.match(clean, /1 completed sale$/);
    assert.doesNotMatch(clean, /dispute/);
  });

  it("band info gives each band its range and the next tier up", () => {
    assert.deepEqual(reputationBandInfo(95), { band: "Highly trusted", min: 90, max: 100, nextBand: null, nextThreshold: null });
    assert.deepEqual(reputationBandInfo(89), { band: "Trusted", min: 70, max: 89, nextBand: "Highly trusted", nextThreshold: 90 });
    assert.deepEqual(reputationBandInfo(70), { band: "Trusted", min: 70, max: 89, nextBand: "Highly trusted", nextThreshold: 90 });
    assert.deepEqual(reputationBandInfo(69), { band: "Building trust", min: 40, max: 69, nextBand: "Trusted", nextThreshold: 70 });
    assert.deepEqual(reputationBandInfo(40), { band: "Building trust", min: 40, max: 69, nextBand: "Trusted", nextThreshold: 70 });
    assert.deepEqual(reputationBandInfo(39), { band: "New seller", min: 0, max: 39, nextBand: "Building trust", nextThreshold: 40 });
    assert.deepEqual(reputationBandInfo(0), { band: "New seller", min: 0, max: 39, nextBand: "Building trust", nextThreshold: 40 });
  });

  it("account age labels read under a month / months / years", () => {
    assert.equal(accountAgeLabel(null), null);
    assert.equal(accountAgeLabel(10), "under a month");
    assert.equal(accountAgeLabel(100), "3 months");
    assert.equal(accountAgeLabel(400), "1+ years");
    assert.equal(accountAgeLabel(3650), "10+ years");
  });

  it("the explainer names the tier range, the four parts, and the next tier", () => {
    // Dan's live case: 1 sale (4) + no disputes (30) + 10-year account (15) + no web roles (0) = 49.
    const dans = computeReputationScore(inputs({ completedSales: 1, accountAgeDays: 3650 }));
    assert.equal(dans.score, 49);
    const explained = reputationExplainer(dans);
    assert.equal(explained.tier, "Building trust is the 40–69 reputation tier.");
    assert.equal(explained.parts, "Sales 4/40 · Disputes 30/30 · Account age 15/15 · Roles 0/15 (roles are only counted in Discord, not on the web).");
    assert.equal(explained.next, "Trusted starts at 70 — each completed sale adds 4 points, up to 40.");
    const top = reputationExplainer(computeReputationScore(inputs({ completedSales: 12, accountAgeDays: 900, roles: ["Seller", "Trial Helper"] })));
    assert.equal(top.next, "This is the top tier.");
    const fresh = reputationExplainer(computeReputationScore(inputs()));
    assert.equal(fresh.tier, "New seller is the 0–39 reputation tier.");
    assert.equal(fresh.next, "Building trust starts at 40 — each completed sale adds 4 points, up to 40.");
  });
});
