import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 2: the account page's Payouts section (§4) —
// Stripe Connect onboarding + status — now lives on /account/payouts.
// Source checks: the page is a server component with DB calls, so it is
// not rendered in tests — the inventory below is the no-info-lost check.
// The section itself moved as-is (same component, same store, same
// copy), so the component's inventory is checked against its own file.
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const accountSource = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
const sectionSource = readFileSync(new URL("../../../components/payouts-section.tsx", import.meta.url), "utf8");
const connectSource = readFileSync(new URL("../../../lib/connect.ts", import.meta.url), "utf8");
const sellerSource = readFileSync(new URL("../seller/page.tsx", import.meta.url), "utf8");

test("payouts page renders the moved PayoutsSection with its notice", () => {
  assert.ok(source.includes("PayoutsSection"), "page must render the PayoutsSection component");
  assert.ok(source.includes("initial={payoutsInitial}"), "page must pass the loaded Connect state in");
  assert.ok(source.includes("notice={payoutsNotice}"), "page must pass the landing notice through");
  assert.ok(source.includes('title: "Payouts · Charsi"'), "page must carry the Payouts title");
  assert.ok(source.includes("Get paid for your sales"), "page must carry the payouts heading");
});

test("payouts page keeps the landing notices and the refresh-on-landing re-read", () => {
  assert.ok(source.includes("payout setup is complete on Stripe’s side"), "page must carry the done notice");
  assert.ok(source.includes("You left payout setup part-way"), "page must carry the refresh notice");
  assert.ok(source.includes("refreshConnectAccount(userId)"), "page must re-read from Stripe on the done/refresh landing");
  assert.ok(source.includes('payoutsParam === "done"'), "page must re-read on the done landing");
  assert.ok(source.includes('payoutsParam === "refresh"'), "page must re-read on the refresh landing");
});

test("Stripe onboarding sends the seller back to the new payouts page", () => {
  assert.ok(connectSource.includes("return_url: `${origin}/account/payouts?payouts=done`"), "onboarding return must land on the payouts page");
  assert.ok(connectSource.includes("refresh_url: `${origin}/account/payouts?payouts=refresh`"), "onboarding refresh must land on the payouts page");
  assert.ok(!connectSource.includes("/account?payouts="), "no Stripe URL may still point at the old /account landing");
});

test("PayoutsSection still carries every state, action, and line from the old §4", () => {
  // States: ready (bank last-4 + dashboard), pending, incomplete, not started.
  for (const copy of ["Payouts ready", "bank ••", "Verification in progress", "Payout setup isn’t finished yet", "Payouts aren’t set up yet"]) {
    assert.ok(sectionSource.includes(copy), `section must carry ${copy}`);
  }
  // Actions: onboard, dashboard, refresh.
  for (const copy of ["Connect your bank to get paid", "Finish payout setup", "Open payout dashboard", "Refresh status"]) {
    assert.ok(sectionSource.includes(copy), `section must carry ${copy}`);
  }
  for (const endpoint of ["/api/stripe/connect/onboard", "/api/stripe/connect/dashboard", "/api/stripe/connect/status"]) {
    assert.ok(sectionSource.includes(endpoint), `section must call ${endpoint}`);
  }
  // The explainer: Stripe holds the bank details, listing before setup is fine.
  assert.ok(sectionSource.includes("Charsi never sees them"), "section must keep the bank-details explainer");
  assert.ok(sectionSource.includes("You can list cards before setup finishes"), "section must keep the list-before-setup line");
});

test("account page no longer duplicates the Payouts section", () => {
  for (const moved of ["PayoutsSection", "PAYOUT_NOTICES", "payoutsNotice", "payoutsParam"]) {
    assert.ok(!accountSource.includes(moved), `account page must not still carry ${moved}`);
  }
  // The one home for payouts is the new page: a summary row links there.
  assert.ok(accountSource.includes('href="/account/payouts"'), "account page must link to the payouts page");
  assert.ok(accountSource.includes("payoutSummary"), "account page must render a payout summary");
  for (const state of ["Not set up — Connect your bank to get paid", "Payouts ready", "Verification in progress", "Payout setup isn't finished yet"]) {
    assert.ok(accountSource.includes(state), `account summary must cover ${state}`);
  }
});

test("account page drops the Stripe/Vercel developer line (proposal P7)", () => {
  assert.ok(!accountSource.includes("STRIPE_SECRET_KEY"), "account page must not show the Vercel developer line");
  assert.ok(!accountSource.includes("stripeStatus"), "account page must not read Stripe deploy status any more");
});

test("Seller Dashboard links to the payouts page", () => {
  assert.ok(sellerSource.includes('href="/account/payouts"'), "seller dashboard must link to the payouts page");
  assert.ok(sellerSource.includes("Payouts →"), "seller dashboard must label the link Payouts");
});
