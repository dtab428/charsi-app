import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 5 (§4.4 tooltip inventory): every visible
// explainer paragraph from the proposal now lives inside the shared
// Tooltip component, on the thing it explains — same wording, one
// tap away. Source checks: the pages are server components with DB
// calls, so they are not rendered in tests — the inventory below is
// the no-info-lost check. The rule enforced here is that each
// explainer string appears ONLY inside a <Tooltip> block: strip the
// tooltip blocks out of the source and the string must be gone, which
// proves no visible paragraph still carries it.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const hubSource = read("./account/page.tsx");
const notificationsSource = read("./account/notifications/page.tsx");
const connectedSource = read("./account/connected/page.tsx");
const sellerSource = read("./account/seller/page.tsx");
const myServersSource = read("./servers/my/page.tsx");
const settingsSource = read("./servers/[guildId]/settings/page.tsx");
const joinSource = read("./servers/join/page.tsx");

function withoutTooltips(source: string): string {
  return source.replace(/<Tooltip[\s\S]*?<\/Tooltip>/g, "");
}

function assertOnlyInTooltip(source: string, needle: string, where: string) {
  assert.ok(source.includes(needle), `${where} must still carry "${needle}"`);
  assert.ok(!withoutTooltips(source).includes(needle), `${where} must not still show "${needle}" as visible text — it belongs in a tooltip`);
}

test("fee math lives in a tooltip on the billing line in all three server surfaces", () => {
  for (const [source, where] of [
    [hubSource, "account hub Servers row"],
    [myServersSource, "/servers/my billing line"],
    [settingsSource, "storefront settings billing line"],
  ] as const) {
    assertOnlyInTooltip(source, "5% total with Stripe", where);
    assert.ok(source.includes("<Tooltip"), `${where} must use the shared Tooltip`);
  }
  // The billing line itself is the short state now — the fee math is
  // not in the visible label.
  assert.ok(myServersSource.includes("billingStateLabel"), "/servers/my must use the short billing state label");
  assert.ok(settingsSource.includes("billingStateLabel"), "settings must use the short billing state label");
  assert.ok(!myServersSource.includes("billingLabel("), "/servers/my must not still render the fee-carrying billing label");
  assert.ok(!settingsSource.includes("billingLabel("), "settings must not still render the fee-carrying billing label");
  // The join flow is NOT in the inventory: the rate stays visible
  // there, where it is part of the enlistment decision.
  assert.ok(joinSource.includes("billingLabel("), "join flow must keep the visible billing label");
});

test("notifications intro lives in tooltips on the heading and the eBay note", () => {
  assertOnlyInTooltip(notificationsSource, "Discord DMs are on by default", "notifications heading tooltip");
  assertOnlyInTooltip(notificationsSource, "eBay has no push feed", "notifications eBay note tooltip");
  assert.ok(notificationsSource.includes("Why eBay alerts are slow"), "eBay note tooltip must be labelled");
  assert.ok(notificationsSource.includes("eBay alerts can take a while to surface"), "channels section must keep the short eBay note line");
});

test("social verification explainer lives in a tooltip on the Connected accounts heading", () => {
  assertOnlyInTooltip(connectedSource, "No passwords, no OAuth tokens", "connected heading tooltip");
});

test("display-currency line lives in a tooltip on the hub currency row", () => {
  assertOnlyInTooltip(hubSource, "Checkout always charges in US dollars", "hub currency row tooltip");
});

test("mute-toggles line lives in a tooltip on the mute-toggles heading", () => {
  assertOnlyInTooltip(notificationsSource, "money-critical ones", "mute-toggles tooltip");
});

test("seller badge explainer lives in a tooltip on the badge card", () => {
  assertOnlyInTooltip(sellerSource, "trust signal, not a guarantee", "badge card tooltip");
  assertOnlyInTooltip(sellerSource, "never sold to individual users", "badge card tooltip");
});

test("referral explainer lives in a tooltip on the Referrals heading", () => {
  assertOnlyInTooltip(sellerSource, "Referrals count at sign-up", "referrals tooltip");
  assert.ok(sellerSource.includes("signed up through your link"), "referrals counts line must stay visible");
});

test("settings keeps the members-free line inside the billing tooltip", () => {
  assertOnlyInTooltip(settingsSource, "Members use the site free", "settings billing tooltip");
});
