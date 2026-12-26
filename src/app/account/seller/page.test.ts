import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 3: the account page's Seller badge section (§5)
// — badge status, the grant flow, and the eligibility explainer —
// now lives on the Seller Dashboard as a status card. Source checks:
// the page is a server component with DB calls, so it is not rendered
// in tests — the inventory below is the no-info-lost check. The card
// moved as-is (same store, same grant funnel, same copy).
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const accountSource = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

test("seller dashboard carries the badge status card", () => {
  assert.ok(source.includes('id="seller-badge"'), "badge card must be anchorable from the hub row");
  assert.ok(source.includes("Seller badge"), "dashboard must carry the Seller badge card");
  assert.ok(source.includes("sellerBadgeLine"), "card must show the badge line when badged");
  assert.ok(source.includes("badgeEligibilityNote"), "card must show the eligibility note when unbadged");
  assert.ok(source.includes("feeFramingLine"), "card must keep the fee framing line");
  assert.ok(source.includes("Verify me as a seller"), "card must carry the grant button");
  assert.ok(source.includes('name="attested"'), "card must carry the attestation checkbox");
  assert.ok(source.includes("I confirm the cards I list are mine to sell"), "card must carry the attestation copy");
  assert.ok(source.includes("trust signal, not a guarantee"), "card must carry the trust-signal explainer");
  assert.ok(source.includes("never sold to individual users"), "card must carry the never-sold line");
});

test("badge grant keeps the same funnel, redirecting to the dashboard", () => {
  assert.ok(source.includes("verifySellerBadge"), "dashboard must carry the grant action");
  assert.ok(source.includes("grantSellerBadge"), "grant must go through the single funnel");
  assert.ok(source.includes('redirect("/account/seller?badge=granted"'), "grant must redirect to the dashboard");
  assert.ok(source.includes('redirect("/account/seller?badge=already"'), "already-badged must redirect to the dashboard");
  assert.ok(!source.includes('redirect("/account?badge='), "no grant outcome may still redirect to the old /account landing");
});

test("badge card renders even when the dashboard data is unconfigured", () => {
  assert.ok(source.includes("<SellerBadgeCard userId={user.id} />"), "badge card must render in the page, outside SellerBody");
  assert.ok(source.includes("migration 020"), "badge card must keep the migration-020 notice for the unapplied state");
});

test("account hub no longer duplicates the badge section", () => {
  for (const moved of ["verifySellerBadge", "BADGE_NOTICES", "BadgeNotice", "badgeEligibilityNote", "grantSellerBadge", "Verify me as a seller"]) {
    assert.ok(!accountSource.includes(moved), `hub must not still carry ${moved}`);
  }
  assert.ok(accountSource.includes("badgeSummary"), "hub must render a badge summary");
  assert.ok(accountSource.includes('href="/account/seller#seller-badge"'), "hub must link to the badge card");
});
