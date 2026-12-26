import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  badgeEligibility,
  badgeEligibilityNote,
  sellerBadgeEmbedField,
  sellerBadgeLine,
  SELLER_BADGE_LABEL,
  SELLER_BADGE_MIN_ACCOUNT_AGE_DAYS,
  type SellerBadge,
} from "./seller-badge";

// Seller badge (slice 12, spec §16.3, §17.3): the verification step is
// short on purpose — Discord account at least 30 days old + a one-click
// attestation. Members are never charged for the badge. Pure
// eligibility and display — the DB grant is the live check.

// Dan's own Discord id is old enough by years; a fresh snowflake is
// not. 80351110224678912 was created 2015-08-10 (seller-feedback.test.ts).
const OLD_ACCOUNT_DAYS = 4151;
const NEW_ACCOUNT_DAYS = 5;

function badge(overrides: Partial<SellerBadge> = {}): SellerBadge {
  return {
    userId: "80351110224678912",
    grantedAt: new Date("2026-12-22T12:00:00.000Z"),
    method: "attestation_30d",
    attestedAt: new Date("2026-12-22T12:00:00.000Z"),
    revokedAt: null,
    ...overrides,
  };
}

describe("badgeEligibility", () => {
  it("the step is 30 days + attestation, nothing else", () => {
    assert.equal(SELLER_BADGE_MIN_ACCOUNT_AGE_DAYS, 30);
    assert.deepEqual(badgeEligibility({ accountAgeDays: OLD_ACCOUNT_DAYS, attested: true, alreadyBadged: false }), {
      eligible: true,
      reasons: [],
    });
  });

  it("grants at exactly 30 days, withholds at 29", () => {
    assert.equal(badgeEligibility({ accountAgeDays: 30, attested: true, alreadyBadged: false }).eligible, true);
    assert.equal(badgeEligibility({ accountAgeDays: 29, attested: true, alreadyBadged: false }).eligible, false);
  });

  it("withholds before the step and names the missing piece", () => {
    const tooNew = badgeEligibility({ accountAgeDays: NEW_ACCOUNT_DAYS, attested: true, alreadyBadged: false });
    assert.equal(tooNew.eligible, false);
    assert.deepEqual(tooNew.reasons, ["account-too-new"]);

    const noAttest = badgeEligibility({ accountAgeDays: OLD_ACCOUNT_DAYS, attested: false, alreadyBadged: false });
    assert.equal(noAttest.eligible, false);
    assert.deepEqual(noAttest.reasons, ["attestation-required"]);

    const unknownAge = badgeEligibility({ accountAgeDays: null, attested: true, alreadyBadged: false });
    assert.equal(unknownAge.eligible, false);
    assert.deepEqual(unknownAge.reasons, ["unknown-account-age"]);
  });

  it("an already-badged seller is not eligible again — the grant is idempotent", () => {
    const again = badgeEligibility({ accountAgeDays: OLD_ACCOUNT_DAYS, attested: true, alreadyBadged: true });
    assert.equal(again.eligible, false);
    assert.deepEqual(again.reasons, ["already-badged"]);
  });

  it("the human note says what is missing, in plain words", () => {
    assert.match(badgeEligibilityNote(badgeEligibility({ accountAgeDays: OLD_ACCOUNT_DAYS, attested: true, alreadyBadged: false })), /attest below/);
    assert.match(badgeEligibilityNote(badgeEligibility({ accountAgeDays: NEW_ACCOUNT_DAYS, attested: true, alreadyBadged: false })), /30 days old/);
    assert.match(badgeEligibilityNote(badgeEligibility({ accountAgeDays: OLD_ACCOUNT_DAYS, attested: false, alreadyBadged: false })), /attestation below/);
    assert.match(badgeEligibilityNote(badgeEligibility({ accountAgeDays: OLD_ACCOUNT_DAYS, attested: true, alreadyBadged: true })), /already have/);
  });
});

describe("sellerBadgeLine / sellerBadgeEmbedField", () => {
  it("the line names the badge and the verified date", () => {
    assert.equal(sellerBadgeLine(badge()), "✓ Seller badge — verified December 22, 2026");
  });

  it("the embed field carries the same words as the web line", () => {
    assert.deepEqual(sellerBadgeEmbedField(badge()), { name: "Seller", value: "✓ Seller badge — verified December 22, 2026" });
    assert.equal(SELLER_BADGE_LABEL, "✓ Seller badge");
  });
});
