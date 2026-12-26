import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 3: /account is a slim hub now — identity card +
// one summary row per area, each linking to the page that manages it.
// Source checks: the page is a server component with DB calls, so it is
// not rendered in tests — the inventory below is the no-info-lost check.
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const connectedSource = readFileSync(new URL("./connected/page.tsx", import.meta.url), "utf8");
const sellerSource = readFileSync(new URL("./seller/page.tsx", import.meta.url), "utf8");

// Display currency (Dan, Dec 25): the persistent home for the
// preference lives in account settings — the header switcher stays,
// but the setting itself must be findable here. Source check: the
// settings page is a server component with DB calls, so it is not
// rendered in tests.
test("account hub keeps the display currency control inline", () => {
  assert.ok(source.includes("CurrencySelect"), "hub must render the currency control");
  assert.ok(source.includes('label="Display currency"'), "hub currency control must be labelled");
  assert.ok(source.includes("Display currency"), "hub must have a Display currency row");
  assert.ok(
    source.includes("Checkout always charges in US dollars"),
    "hub must say plainly that checkout always charges in USD — the switcher is display-only",
  );
});

test("account hub has an identity card with name, account age, and sign-out", () => {
  assert.ok(source.includes("Signed in"), "hub must have the Signed in identity card");
  assert.ok(source.includes("{userName} · Discord"), "hub must show who is signed in");
  assert.ok(source.includes("accountAgeLine"), "hub must show the Discord account age");
  assert.ok(source.includes("accountAgeLabel"), "hub must label the age from the snowflake");
  assert.ok(source.includes("SignOutButton"), "hub identity card must offer sign-out");
  assert.ok(!source.includes("STRIPE_SECRET_KEY"), "hub must not show the Vercel developer line");
  assert.ok(!source.includes("stripeStatus"), "hub must not read Stripe deploy status any more");
});

test("account hub has one summary row per area, each linking to its page", () => {
  for (const [title, href] of [
    ["Payouts", "/account/payouts"],
    ["Servers", "/servers/my"],
    ["Notifications", "/account/notifications"],
    ["Connected accounts", "/account/connected"],
    ["Seller badge", "/account/seller#seller-badge"],
    ["Support", "/support/tickets"],
  ] as const) {
    assert.ok(source.includes(title), `hub must have a ${title} row`);
    assert.ok(source.includes(`href="${href}"`), `hub ${title} row must link to ${href}`);
  }
  assert.ok(source.includes("payoutSummary"), "hub must render a payout summary");
  assert.ok(source.includes("serversSummary"), "hub must render a servers summary");
  assert.ok(source.includes("notificationSummary"), "hub must render a notification summary");
  assert.ok(source.includes("connectedSummary"), "hub must render a connected-accounts summary");
  assert.ok(source.includes("badgeSummary"), "hub must render a seller-badge summary");
});

test("servers row shows live state with the viewer's role per server", () => {
  assert.ok(source.includes("listSharedServers"), "hub must read the shared servers");
  assert.ok(source.includes("getGuildConfig"), "hub must read each server's config for the role");
  assert.ok(source.includes("stakeholder"), "hub must label stakeholder servers");
  assert.ok(source.includes("member"), "hub must label member servers");
  assert.ok(source.includes("No servers yet"), "hub must cover the no-servers state");
});

test("connected-accounts row shows live state per linked account", () => {
  assert.ok(source.includes("listConnectedAccounts"), "hub must read the connected accounts");
  assert.ok(source.includes("No accounts linked yet"), "hub must cover the none-linked state");
  assert.ok(source.includes("linked ·"), "hub must count linked accounts");
});

test("seller-badge row shows the badge line or the nudge to get one", () => {
  assert.ok(source.includes("sellerBadgeLine"), "hub must show the badge line when badged");
  assert.ok(source.includes("No Seller badge yet"), "hub must cover the unbadged state");
  assert.ok(source.includes('href="/account/seller#seller-badge"'), "hub badge row must link to the badge card on Seller Dashboard");
});

test("account hub no longer duplicates the moved sections", () => {
  // Servers full cards (billing, channels, cancel, remove, leave).
  for (const moved of ["listMonitoredChannels", "billingLabel", "enlistDateLabel", "ServerIcon", "ChannelName", "SERVERS_NOTICES", "Charsi is reading"]) {
    assert.ok(!source.includes(moved), `hub must not still carry ${moved}`);
  }
  // Seller badge grant flow — lives on Seller Dashboard now.
  for (const moved of ["verifySellerBadge", "BADGE_NOTICES", "BadgeNotice", "badgeEligibilityNote", "grantSellerBadge", "Verify me as a seller"]) {
    assert.ok(!source.includes(moved), `hub must not still carry ${moved}`);
  }
  // Connected accounts forms — live on /account/connected now.
  for (const moved of ["connectSocialAccount", "verifySocialAccount", "unlinkSocialAccount", "SOCIAL_NOTICES", "Connect account"]) {
    assert.ok(!source.includes(moved), `hub must not still carry ${moved}`);
  }
  // The one home for each is the new page / dashboard.
  assert.ok(connectedSource.includes("connectSocialAccount"), "connected page must carry the connect action");
  assert.ok(sellerSource.includes("verifySellerBadge"), "seller dashboard must carry the badge grant action");
});

test("account hub shows an Admin row only for the platform admin", () => {
  // Spec §37: the hub is the admin's way in from his own account — but
  // the row must not exist for anyone else. The gate is server-side
  // (isAdminUserId on the signed-in id); the /admin page itself 404s
  // for non-admins, so this row is discoverability, not the gate.
  assert.ok(source.includes("isAdminUserId(userId)"), "hub must gate the Admin row on the signed-in id");
  assert.ok(source.includes('href="/admin"'), "hub Admin row must link to /admin");
  assert.ok(source.includes("Platform operator view"), "hub Admin row must say what lives behind it");
  assert.ok(source.includes("{isAdminUserId(userId) ? ("), "hub Admin row must be conditional, never always rendered");
});
