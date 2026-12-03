import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deriveOnboardingStatus } from "./connect";

describe("deriveOnboardingStatus", () => {
  it("ready when charges and payouts are both enabled", () => {
    assert.equal(deriveOnboardingStatus({ chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true }), "ready");
  });

  it("pending when details are submitted but payouts are not enabled yet", () => {
    assert.equal(deriveOnboardingStatus({ chargesEnabled: true, payoutsEnabled: false, detailsSubmitted: true }), "pending");
    assert.equal(deriveOnboardingStatus({ chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: true }), "pending");
  });

  it("incomplete when nothing is submitted", () => {
    assert.equal(deriveOnboardingStatus({ chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false }), "incomplete");
  });
});
