import assert from "node:assert/strict";
import { describe, it } from "node:test";
// Server module re-exports the pure computation — server importers
// (listing page, account page, seller badge, sales announcements)
// keep working unchanged. The pure module itself is tested in
// reputation-pure.test.ts; this file only proves the re-export path.
import { computeReputationScore, reputationLine } from "./reputation";
import { computeReputationScore as pureCompute, reputationLine as pureLine } from "./reputation-pure";

describe("reputation (server module) re-exports the pure computation", () => {
  it("reputationLine and computeReputationScore match the pure module", () => {
    const score = computeReputationScore({ completedSales: 1, disputes: 0, refunds: 0, accountAgeDays: 3650, roles: [] });
    assert.equal(score.score, 49);
    assert.equal(reputationLine(score), pureLine(pureCompute({ completedSales: 1, disputes: 0, refunds: 0, accountAgeDays: 3650, roles: [] })));
    assert.equal(reputationLine(score), "Reputation 49 · Building trust · 1 completed sale · account 10+ years old");
  });
});
