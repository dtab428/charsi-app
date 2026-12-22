import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeReputationScore,
  discordAccountAgeDays,
  discordAccountCreatedAt,
  reputationBand,
  reputationLine,
  type ReputationInputs,
} from "./reputation";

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
});
