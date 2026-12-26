import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slices 1–2: old /account anchors to the moved
// notification sections must land on the matching subsection of
// /account/notifications, and #payouts on /account/payouts.
// A fragment is client-side only, so the redirect lives in this client
// component — source-checked here (no jsdom in this repo's test setup).
const source = readFileSync(new URL("./account-anchor-redirect.tsx", import.meta.url), "utf8");

test("legacy account anchors redirect to the notifications page", () => {
  assert.ok(source.includes('"#notifications": "/account/notifications#notification-channels"'), "#notifications must go to the channels subsection");
  assert.ok(source.includes('"#listing-alerts": "/account/notifications#new-listing-alerts"'), "#listing-alerts must go to the new-listing-alerts subsection");
  assert.ok(source.includes('"#sales-announcements": "/account/notifications#sale-announcements"'), "#sales-announcements must go to the sale-announcements subsection");
  assert.ok(source.includes("router.replace"), "redirect must replace history, not push a new entry");
});

test("legacy account anchors redirect to the payouts page", () => {
  assert.ok(source.includes('"#payouts": "/account/payouts"'), "#payouts must go to the payouts page");
});

test("legacy account anchors redirect to the slice 3 homes", () => {
  assert.ok(source.includes('"#servers": "/servers/my"'), "#servers must go to My servers — the one home for server management");
  assert.ok(source.includes('"#connected-accounts": "/account/connected"'), "#connected-accounts must go to the connected page");
  assert.ok(source.includes('"#connected": "/account/connected"'), "#connected must go to the connected page");
  assert.ok(source.includes('"#seller-badge": "/account/seller#seller-badge"'), "#seller-badge must go to the badge card on Seller Dashboard");
  assert.ok(source.includes('"#badge": "/account/seller#seller-badge"'), "#badge must go to the badge card on Seller Dashboard");
  assert.ok(source.includes('"#support": "/support/tickets"'), "#support must go to the tickets page");
});
