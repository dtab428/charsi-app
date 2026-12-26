import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { billingStateLabel } from "./billing-state-label";
import { testServerDefault, type GuildConfig } from "./guild-config";

function config(overrides: Partial<GuildConfig> = {}): GuildConfig {
  return {
    ...testServerDefault(),
    guildId: "123456789012345678",
    name: "Test Server",
    ownerId: "111111111111111111",
    categories: [],
    categoriesSource: "auto",
    billingStatus: "pilot",
    pilotStartedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("billingStateLabel (IA slice 5) — same billing state, fee math taken out", () => {
  it("pilot keeps the days left, drops the 'then $19/mo' tail", () => {
    assert.equal(billingStateLabel(config(), new Date("2026-12-15T12:00:00.000Z")), "Free 30-day pilot — 16 days left");
  });

  it("active is just 'Active'", () => {
    assert.equal(billingStateLabel(config({ billingStatus: "active" })), "Active");
  });

  it("other statuses pass through unchanged", () => {
    assert.equal(billingStateLabel(config({ billingStatus: "past_due" })), "Past due — update billing to keep the storefront live");
    assert.equal(billingStateLabel(config({ billingStatus: "cancelled" })), "Cancelled");
  });

  it("never carries fee math in any status", () => {
    for (const billingStatus of ["pilot", "active", "past_due", "canceling", "cancelled"] as const) {
      assert.doesNotMatch(billingStateLabel(config({ billingStatus })), /\$19|2% per sale|5% total/);
    }
  });
});
