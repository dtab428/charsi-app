import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 1: the three notification-adjacent sections that
// used to live on /account (§7 Listing alerts, §8 Notifications, §9
// Sales announcements) now live on /account/notifications. Source
// checks: the page is a server component with DB calls, so it is not
// rendered in tests — the inventory below is the no-info-lost check.
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const accountSource = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

test("notifications page has all three subsections", () => {
  assert.ok(source.includes("Everything Charsi tells you"), "page must carry the IA heading");
  assert.ok(source.includes('id="new-listing-alerts"'), "new-listing alerts subsection must exist");
  assert.ok(source.includes('id="notification-channels"'), "notification channels subsection must exist");
  assert.ok(source.includes('id="sale-announcements"'), "sale announcements subsection must exist");
});

test("notifications page carries every control from the old §7/§8/§9", () => {
  // §7 Listing alerts: email, channel radios, on/off.
  for (const name of ['name="email"', 'name="channel"', 'name="enabled"']) {
    assert.ok(source.includes(name), `new page must carry ${name}`);
  }
  for (const value of ['value="email"', 'value="discord"', 'value="both"']) {
    assert.ok(source.includes(value), `new page must carry alert channel ${value}`);
  }
  // §8 Notification channels: channel toggles (push/SMS disabled), the
  // 7 mute checkboxes, wishlist check-in + cadence.
  for (const name of ['name="discordDm"', 'name="email"', 'name="push"', 'name="sms"', 'name="muted"', 'name="digestEnabled"', 'name="digestCadence"']) {
    assert.ok(source.includes(name), `new page must carry ${name}`);
  }
  for (const value of ["offer_received", "offer_accepted", "offer_declined", "outbid", "bid_received", "favorite_listing", "favorite_sale"]) {
    assert.ok(source.includes(`"${value}"`), `new page must carry mute kind ${value}`);
  }
  for (const value of ['value="weekly"', 'value="monthly"']) {
    assert.ok(source.includes(value), `new page must carry digest cadence ${value}`);
  }
  // §9 Sale announcements: the one opt-in checkbox.
  assert.ok(source.includes('name="announce_seller_name"'), "new page must carry the announcement opt-in");
});

test("notifications page keeps the same save actions, redirecting to itself", () => {
  for (const action of ["saveAlertEmail", "saveNotificationPrefs", "saveAnnouncementConsent"]) {
    assert.ok(source.includes(action), `new page must carry ${action}`);
  }
  assert.ok(source.includes("Save alerts"), "alerts save button must exist");
  assert.ok(source.includes("Save notifications"), "notifications save button must exist");
  assert.ok(source.includes("Save announcements"), "announcements save button must exist");
  assert.ok(source.includes('redirect("/account/notifications?alerts='), "alerts save must redirect to the new page");
  assert.ok(source.includes('redirect("/account/notifications?notifications='), "notifications save must redirect to the new page");
  assert.ok(source.includes('redirect("/account/notifications?announce='), "announcements save must redirect to the new page");
});

test("account page no longer duplicates the moved sections", () => {
  for (const moved of ["saveAlertEmail", "saveNotificationPrefs", "saveAnnouncementConsent", 'name="announce_seller_name"', 'name="digestEnabled"', 'name="muted"']) {
    assert.ok(!accountSource.includes(moved), `account page must not still carry ${moved}`);
  }
  // The one home for these settings is the new page: a summary row links there.
  assert.ok(accountSource.includes('href="/account/notifications"'), "account page must link to the notifications page");
  assert.ok(accountSource.includes("notificationSummary"), "account page must render a notification summary");
});
