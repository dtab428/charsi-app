import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 1: old /account anchors to the moved notification
// sections must land on the matching subsection of /account/notifications.
// A fragment is client-side only, so the redirect lives in this client
// component — source-checked here (no jsdom in this repo's test setup).
const source = readFileSync(new URL("./account-anchor-redirect.tsx", import.meta.url), "utf8");

test("legacy account anchors redirect to the notifications page", () => {
  assert.ok(source.includes('"#notifications": "/account/notifications#notification-channels"'), "#notifications must go to the channels subsection");
  assert.ok(source.includes('"#listing-alerts": "/account/notifications#new-listing-alerts"'), "#listing-alerts must go to the new-listing-alerts subsection");
  assert.ok(source.includes('"#sales-announcements": "/account/notifications#sale-announcements"'), "#sales-announcements must go to the sale-announcements subsection");
  assert.ok(source.includes("router.replace"), "redirect must replace history, not push a new entry");
});
