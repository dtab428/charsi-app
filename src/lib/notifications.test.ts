import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildNotificationDMEmbed,
  DEFAULT_NOTIFICATION_PREFERENCES,
  favoriteMatchesSale,
  formatSaleAlertBody,
  parseGradeScope,
  type WatchedSale,
} from "./notifications";
import type { Favorite } from "./favorites-store";

function sale(overrides: Partial<WatchedSale> = {}): WatchedSale {
  return {
    itemId: "goldin-1",
    cardId: "pop5-16",
    cardName: "Espeon Star",
    printSlug: "",
    gradeCompany: "PSA",
    grade: "9",
    conditionRaw: null,
    priceCents: 1880000,
    soldAt: "2026-12-25T10:00:00.000Z",
    url: "https://goldin.example/lot/1",
    marketplace: "goldin",
    ...overrides,
  };
}

function favorite(overrides: Partial<Favorite> = {}): Favorite {
  return {
    cardId: "pop5-16",
    printSlug: "",
    grade: { company: "PSA", grade: "9" },
    maxPriceCents: null,
    notifyNew: true,
    notifySold: true,
    ...overrides,
  };
}

test("parseGradeScope splits a price_sales grade scope", () => {
  assert.deepEqual(parseGradeScope("PSA-9"), { company: "PSA", grade: "9" });
  assert.deepEqual(parseGradeScope("CGC-8.5"), { company: "CGC", grade: "8.5" });
  assert.deepEqual(parseGradeScope("raw"), { company: null, grade: null });
  assert.deepEqual(parseGradeScope(null), { company: null, grade: null });
  assert.deepEqual(parseGradeScope("PSA"), { company: null, grade: null });
});

test("favoriteMatchesSale matches card, print, grade, and cap — forward-only", () => {
  // Favorite added Dec 24; sale Dec 25 — fires.
  assert.equal(favoriteMatchesSale(favorite(), sale(), Date.parse("2026-12-24T00:00:00.000Z")), true);
  // Favorite added Dec 26 — after the sale. Never the past.
  assert.equal(favoriteMatchesSale(favorite(), sale(), Date.parse("2026-12-26T00:00:00.000Z")), false);
  // Print scope: a print-scoped favorite ignores other prints; a blank print watches all.
  assert.equal(favoriteMatchesSale(favorite({ printSlug: "unseen-forces" }), sale({ printSlug: "pop5" }), null), false);
  assert.equal(favoriteMatchesSale(favorite({ printSlug: "" }), sale({ printSlug: "pop5" }), null), true);
  // Grade scope: wrong grade or raw sale never matches a graded favorite.
  assert.equal(favoriteMatchesSale(favorite(), sale({ grade: "8" }), null), false);
  assert.equal(favoriteMatchesSale(favorite(), sale({ gradeCompany: null, grade: null }), null), false);
  // An ungraded favorite watches every grade.
  assert.equal(favoriteMatchesSale(favorite({ grade: null }), sale(), null), true);
  // Max price cap.
  assert.equal(favoriteMatchesSale(favorite({ grade: null, maxPriceCents: 100 }), sale(), null), false);
  // A favorite with sale alerts off never fires, whatever else matches.
  assert.equal(favoriteMatchesSale(favorite({ notifySold: false }), sale(), null), false);
});

test("formatSaleAlertBody carries the previous sale for the same card/grade", () => {
  const body = formatSaleAlertBody(sale(), { priceCents: 1750000, soldAt: "2026-12-12T15:00:00.000Z", marketplace: "goldin" });
  assert.equal(body, "Espeon Star · PSA 9 sold for $18800.00 on goldin. Last sold $17500.00 on Dec 12, 2026.");
  // No previous sale on record: the sentence is omitted, not faked.
  assert.equal(formatSaleAlertBody(sale(), null), "Espeon Star · PSA 9 sold for $18800.00 on goldin.");
  // A previous sale with no date still shows its price, with no date attached.
  assert.equal(
    formatSaleAlertBody(sale(), { priceCents: 1750000, soldAt: null, marketplace: "ebay" }),
    "Espeon Star · PSA 9 sold for $18800.00 on goldin. Last sold $17500.00.",
  );
});

// Rich sale alerts (Dec 25, ~01:28am): set and number identify the
// card, so a sale of one Rayquaza never reads as just "Rayquaza sold".
test("formatSaleAlertBody names the set and number when the sale carries them", () => {
  const body = formatSaleAlertBody(sale({ cardName: "Shining Mew", setName: "CoroCoro Comic Promos", setNumber: "151", gradeCompany: "PSA", grade: "8" }), null);
  assert.equal(body, "Shining Mew — CoroCoro Comic Promos #151 · PSA 8 sold for $18800.00 on goldin.");
});

test("buildNotificationDMEmbed carries the title, body, and link", () => {
  const embed = buildNotificationDMEmbed({ title: "New offer", body: "Someone offered $50.", link: "https://charsi-app.vercel.app/listings/abc" });
  assert.equal(embed.title, "New offer");
  assert.match(embed.description ?? "", /Someone offered \$50\./);
  assert.match(embed.description ?? "", /View on Charsi/);
  assert.equal(embed.color, 0xd4a574);
});

test("notification defaults are Discord DM on, everything else off", () => {
  assert.deepEqual(DEFAULT_NOTIFICATION_PREFERENCES, {
    discordDm: true,
    email: false,
    push: false,
    sms: false,
    mutedTypes: [],
    digestEnabled: false,
    digestCadence: "weekly",
    digestLastSentAt: null,
  });
});

test("buildNotificationDMEmbed: a counter / thread DM carries the message start and a thread link", () => {
  const embed = buildNotificationDMEmbed({
    title: "New message from Vexius",
    body: "Vexius on Espeon Gold Star · POP Series 5: “Is this still available?”",
    link: "https://charsi-app.vercel.app/messages/abc-123",
    thumbnailUrl: "https://example.com/photo.jpg",
  });
  assert.equal(embed.title, "New message from Vexius");
  assert.match(embed.description ?? "", /Is this still available\?/);
  assert.match(embed.description ?? "", /\[View on Charsi\]\(https:\/\/charsi-app\.vercel\.app\/messages\/abc-123\)/);
  assert.equal(embed.thumbnail?.url, "https://example.com/photo.jpg");
});

test("buildNotificationDMEmbed: a non-http thumbnail is dropped, never rendered broken", () => {
  const embed = buildNotificationDMEmbed({ title: "T", body: "B", link: "https://charsi-app.vercel.app/messages/abc", thumbnailUrl: "not-a-url" });
  assert.equal(embed.thumbnail, undefined);
});
