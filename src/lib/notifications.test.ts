import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildNotificationDMEmbed,
  DEFAULT_NOTIFICATION_PREFERENCES,
  favoriteMatchesSale,
  formatSaleAlertBody,
  parseGradeScope,
  parseSavedSearchInput,
  savedSearchMatchesListing,
  savedSearchMatchesSale,
  type SavedSearch,
  type WatchedSale,
} from "./notifications";
import type { Favorite } from "./favorites-store";

function search(overrides: Partial<SavedSearch> = {}): SavedSearch {
  return {
    id: "search-1",
    userId: "user-1",
    name: "Espeon Gold Star",
    targetType: "card",
    cardId: null,
    query: "espeon gold star",
    maxPriceCents: null,
    printSlug: "",
    gradeCompany: null,
    grade: null,
    condition: null,
    notifyNew: true,
    notifySold: false,
    createdAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

const LISTING = { cardId: "pop5-16", cardName: "Espeon Star", printLabel: "POP Series 5", priceCents: 5000 };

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

test("savedSearchMatchesListing matches every query word against name + print", () => {
  assert.equal(savedSearchMatchesListing(search(), LISTING), true);
  assert.equal(savedSearchMatchesListing(search({ query: "espeon gold star psa" }), LISTING), false);
  assert.equal(savedSearchMatchesListing(search({ query: "umbreon" }), LISTING), false);
  // One-letter words are ignored, so a bare "a" never blocks a match.
  assert.equal(savedSearchMatchesListing(search({ query: "espeon a" }), LISTING), true);
});

test("savedSearchMatchesListing respects the card scope and the max price", () => {
  assert.equal(savedSearchMatchesListing(search({ cardId: "pop5-16" }), LISTING), true);
  assert.equal(savedSearchMatchesListing(search({ cardId: "pop5-17" }), LISTING), false);
  assert.equal(savedSearchMatchesListing(search({ maxPriceCents: 5000 }), LISTING), true);
  assert.equal(savedSearchMatchesListing(search({ maxPriceCents: 4999 }), LISTING), false);
  // A priceless listing passes the cap — there is nothing to compare.
  assert.equal(savedSearchMatchesListing(search({ maxPriceCents: 100 }), { ...LISTING, priceCents: 0 }), true);
});

test("parseSavedSearchInput needs a name and a card or a query", () => {
  assert.equal(parseSavedSearchInput({}), null);
  assert.equal(parseSavedSearchInput({ name: "  " }), null);
  assert.equal(parseSavedSearchInput({ name: "Gold stars" }), null);
  assert.deepEqual(parseSavedSearchInput({ name: "Espeon", cardId: "pop5-16" }), {
    name: "Espeon",
    targetType: "card",
    cardId: "pop5-16",
    query: "",
    maxPriceCents: null,
    printSlug: "",
    gradeCompany: null,
    grade: null,
    condition: null,
    notifyNew: true,
    notifySold: false,
  });
  assert.deepEqual(parseSavedSearchInput({ name: "Cheap gold stars", query: "gold star", maxPriceCents: 10000, notifySold: true }), {
    name: "Cheap gold stars",
    targetType: "card",
    cardId: null,
    query: "gold star",
    maxPriceCents: 10000,
    printSlug: "",
    gradeCompany: null,
    grade: null,
    condition: null,
    notifyNew: true,
    notifySold: true,
  });
  // Grade filter needs both halves; a lone company or grade is dropped, not guessed.
  assert.deepEqual(parseSavedSearchInput({ name: "PSA 9s", cardId: "pop5-16", gradeCompany: "psa", grade: "9", condition: "Near Mint" }), {
    name: "PSA 9s",
    targetType: "card",
    cardId: "pop5-16",
    query: "",
    maxPriceCents: null,
    printSlug: "",
    gradeCompany: "PSA",
    grade: "9",
    condition: "Near Mint",
    notifyNew: true,
    notifySold: false,
  });
  const loneGrade = parseSavedSearchInput({ name: "No company", cardId: "pop5-16", grade: "9" });
  assert.equal(loneGrade?.gradeCompany, null);
  assert.equal(loneGrade?.grade, null);
});

test("savedSearchMatchesListing enforces the print filter", () => {
  const reverseHolo = { ...LISTING, printSlug: "reverse-holo", printLabel: "Reverse holo" };
  const holo = { ...LISTING, printSlug: "holo", printLabel: "Holo" };
  // A print-scoped search matches only its own print.
  assert.equal(savedSearchMatchesListing(search({ printSlug: "reverse-holo" }), reverseHolo), true);
  assert.equal(savedSearchMatchesListing(search({ printSlug: "reverse-holo" }), holo), false);
  // Blank print watches every print.
  assert.equal(savedSearchMatchesListing(search({ printSlug: "" }), reverseHolo), true);
  assert.equal(savedSearchMatchesListing(search({ printSlug: "" }), holo), true);
  // A print-scoped search never matches a listing with no print recorded.
  assert.equal(savedSearchMatchesListing(search({ printSlug: "reverse-holo" }), LISTING), false);
  // The same filter applies to sales.
  assert.equal(savedSearchMatchesSale(search({ notifySold: true, printSlug: "reverse-holo" }), sale({ printSlug: "reverse-holo" })), true);
  assert.equal(savedSearchMatchesSale(search({ notifySold: true, printSlug: "reverse-holo" }), sale({ printSlug: "holo" })), false);
});

test("parseSavedSearchInput normalizes the print slug and drops junk", () => {
  assert.equal(parseSavedSearchInput({ name: "Rev holo", cardId: "ex8-22", printSlug: "Reverse-Holo" })?.printSlug, "reverse-holo");
  assert.equal(parseSavedSearchInput({ name: "Rev holo", cardId: "ex8-22", printSlug: "reverse holo" })?.printSlug, "");
  assert.equal(parseSavedSearchInput({ name: "Rev holo", cardId: "ex8-22", printSlug: 42 })?.printSlug, "");
});

test("savedSearchMatchesListing enforces the grade and condition filters", () => {
  const graded = { ...LISTING, company: "PSA", grade: "9", wear: null };
  const raw = { ...LISTING, company: null, grade: null, wear: "Near Mint" };
  // Grade filter: company is case-insensitive, grade is exact.
  assert.equal(savedSearchMatchesListing(search({ gradeCompany: "PSA", grade: "9" }), graded), true);
  assert.equal(savedSearchMatchesListing(search({ gradeCompany: "psa", grade: "9" }), graded), true);
  assert.equal(savedSearchMatchesListing(search({ gradeCompany: "PSA", grade: "8" }), graded), false);
  assert.equal(savedSearchMatchesListing(search({ gradeCompany: "CGC", grade: "9" }), graded), false);
  // A grade filter never matches a raw listing.
  assert.equal(savedSearchMatchesListing(search({ gradeCompany: "PSA", grade: "9" }), raw), false);
  // Condition filter: raw wear must match; a graded listing never matches.
  assert.equal(savedSearchMatchesListing(search({ condition: "Near Mint" }), raw), true);
  assert.equal(savedSearchMatchesListing(search({ condition: "near mint" }), raw), true);
  assert.equal(savedSearchMatchesListing(search({ condition: "Lightly Played" }), raw), false);
  assert.equal(savedSearchMatchesListing(search({ condition: "Near Mint" }), graded), false);
  // No filters set: both match.
  assert.equal(savedSearchMatchesListing(search(), graded), true);
  assert.equal(savedSearchMatchesListing(search(), raw), true);
});

test("savedSearchMatchesListing never matches a non-card target", () => {
  assert.equal(savedSearchMatchesListing(search({ targetType: "pack" }), LISTING), false);
  assert.equal(savedSearchMatchesListing(search({ targetType: "box" }), LISTING), false);
});

test("parseGradeScope splits a price_sales grade scope", () => {
  assert.deepEqual(parseGradeScope("PSA-9"), { company: "PSA", grade: "9" });
  assert.deepEqual(parseGradeScope("CGC-8.5"), { company: "CGC", grade: "8.5" });
  assert.deepEqual(parseGradeScope("raw"), { company: null, grade: null });
  assert.deepEqual(parseGradeScope(null), { company: null, grade: null });
  assert.deepEqual(parseGradeScope("PSA"), { company: null, grade: null });
});

test("savedSearchMatchesSale is forward-only: a sale before the watch never pings", () => {
  // Watch created Dec 24; sale happened Dec 25 — fires.
  assert.equal(savedSearchMatchesSale(search({ notifySold: true }), sale()), true);
  // Same sale, but the watch was set Dec 26 — after the sale. The past never pings.
  assert.equal(savedSearchMatchesSale(search({ notifySold: true, createdAt: "2026-12-26T00:00:00.000Z" }), sale()), false);
  // Grade filter still applies to sales.
  assert.equal(savedSearchMatchesSale(search({ notifySold: true, gradeCompany: "PSA", grade: "8" }), sale()), false);
  // A raw sale matches a condition watch.
  const rawSale = sale({ gradeCompany: null, grade: null, conditionRaw: "Near Mint" });
  assert.equal(savedSearchMatchesSale(search({ notifySold: true, condition: "Near Mint" }), rawSale), true);
  assert.equal(savedSearchMatchesSale(search({ notifySold: true, condition: "Near Mint" }), sale()), false);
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
