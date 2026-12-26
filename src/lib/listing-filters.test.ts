import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_PAGE_SIZE,
  filterParams,
  hasActiveFilters,
  listingsHref,
  pageMath,
  parseListingParams,
} from "./listing-filters";

test("defaults: page 1, page size 20, no filters", () => {
  assert.deepEqual(parseListingParams({}), { filters: {}, page: 1, pageSize: 20 });
  assert.deepEqual(parseListingParams({ page: "", pageSize: "" }), { filters: {}, page: 1, pageSize: 20 });
});

test("page: valid integers pass, anything else falls back to 1", () => {
  assert.equal(parseListingParams({ page: "3" }).page, 3);
  assert.equal(parseListingParams({ page: "0" }).page, 1);
  assert.equal(parseListingParams({ page: "-2" }).page, 1);
  assert.equal(parseListingParams({ page: "2.5" }).page, 1);
  assert.equal(parseListingParams({ page: "abc" }).page, 1);
  assert.equal(parseListingParams({ page: ["2", "5"] }).page, 2);
});

test("pageSize: only 10/20/50 are accepted", () => {
  assert.equal(parseListingParams({ pageSize: "10" }).pageSize, 10);
  assert.equal(parseListingParams({ pageSize: "20" }).pageSize, 20);
  assert.equal(parseListingParams({ pageSize: "50" }).pageSize, 50);
  assert.equal(parseListingParams({ pageSize: "25" }).pageSize, DEFAULT_PAGE_SIZE);
  assert.equal(parseListingParams({ pageSize: "100" }).pageSize, DEFAULT_PAGE_SIZE);
  assert.equal(parseListingParams({ pageSize: "ten" }).pageSize, DEFAULT_PAGE_SIZE);
});

test("year: four digits inside the catalog range only", () => {
  assert.equal(parseListingParams({ year: "1999" }).filters.year, 1999);
  assert.equal(parseListingParams({ year: "2026" }).filters.year, 2026);
  assert.equal(parseListingParams({ year: "99" }).filters.year, undefined);
  assert.equal(parseListingParams({ year: "199" }).filters.year, undefined);
  assert.equal(parseListingParams({ year: "3000" }).filters.year, undefined);
  assert.equal(parseListingParams({ year: "abcd" }).filters.year, undefined);
});

test("set: lowercase catalog-style ids only", () => {
  assert.equal(parseListingParams({ set: "base1" }).filters.setId, "base1");
  assert.equal(parseListingParams({ set: "sv3pt5" }).filters.setId, "sv3pt5");
  assert.equal(parseListingParams({ set: "Base1" }).filters.setId, "base1");
  assert.equal(parseListingParams({ set: "base 1" }).filters.setId, undefined);
  assert.equal(parseListingParams({ set: "a".repeat(21) }).filters.setId, undefined);
});

test("card and print accept both the page and API param names", () => {
  assert.equal(parseListingParams({ card: "fossil-4" }).filters.cardId, "fossil-4");
  assert.equal(parseListingParams({ cardId: "fossil-4" }).filters.cardId, "fossil-4");
  assert.equal(parseListingParams({ print: "1st-edition-holo" }).filters.printSlug, "1st-edition-holo");
  assert.equal(parseListingParams({ printSlug: "unlimited-holo" }).filters.printSlug, "unlimited-holo");
  assert.equal(parseListingParams({ print: "NOT A SLUG" }).filters.printSlug, undefined);
  assert.equal(parseListingParams({ card: "Fossil 4!" }).filters.cardId, undefined);
});

test("kind, company and grade are validated against what listings carry", () => {
  assert.equal(parseListingParams({ kind: "raw" }).filters.kind, "raw");
  assert.equal(parseListingParams({ kind: "graded" }).filters.kind, "graded");
  assert.equal(parseListingParams({ kind: "all" }).filters.kind, undefined);
  assert.equal(parseListingParams({ company: "PSA" }).filters.company, "PSA");
  assert.equal(parseListingParams({ company: "psa" }).filters.company, "PSA");
  assert.equal(parseListingParams({ company: "XYZ" }).filters.company, undefined);
  assert.equal(parseListingParams({ grade: "10" }).filters.grade, "10");
  assert.equal(parseListingParams({ grade: "9.5" }).filters.grade, "9.5");
  assert.equal(parseListingParams({ grade: "11" }).filters.grade, undefined);
  assert.equal(parseListingParams({ grade: "9.0" }).filters.grade, undefined);
  assert.equal(parseListingParams({ grade: "mint" }).filters.grade, undefined);
});

test("price: dollars become cents, junk is dropped, a backwards range swaps", () => {
  assert.deepEqual(parseListingParams({ min: "12.50", max: "100" }).filters, { minPriceCents: 1250, maxPriceCents: 10000 });
  assert.equal(parseListingParams({ min: "0" }).filters.minPriceCents, undefined);
  assert.equal(parseListingParams({ min: "abc" }).filters.minPriceCents, undefined);
  assert.equal(parseListingParams({ min: "12.345" }).filters.minPriceCents, undefined);
  assert.equal(parseListingParams({ min: "-5" }).filters.minPriceCents, undefined);
  assert.deepEqual(parseListingParams({ min: "100", max: "10" }).filters, { minPriceCents: 1000, maxPriceCents: 10000 });
});

test("a full filter set parses together", () => {
  const parsed = parseListingParams({
    card: "fossil-4",
    year: "1999",
    set: "base3",
    print: "1st-edition-holo",
    kind: "graded",
    company: "PSA",
    grade: "9",
    min: "200",
    max: "500",
    page: "2",
    pageSize: "10",
  });
  assert.deepEqual(parsed, {
    filters: {
      cardId: "fossil-4",
      printSlug: "1st-edition-holo",
      year: 1999,
      setId: "base3",
      kind: "graded",
      company: "PSA",
      grade: "9",
      minPriceCents: 20000,
      maxPriceCents: 50000,
    },
    page: 2,
    pageSize: 10,
  });
});

test("pageMath: total pages, clamping, offsets", () => {
  assert.deepEqual(pageMath(0, 1, 20), { total: 0, page: 1, pageSize: 20, totalPages: 1, offset: 0 });
  assert.deepEqual(pageMath(45, 1, 20), { total: 45, page: 1, pageSize: 20, totalPages: 3, offset: 0 });
  assert.deepEqual(pageMath(45, 3, 20), { total: 45, page: 3, pageSize: 20, totalPages: 3, offset: 40 });
  assert.deepEqual(pageMath(45, 9, 20), { total: 45, page: 3, pageSize: 20, totalPages: 3, offset: 40 });
  assert.deepEqual(pageMath(45, 0, 20), { total: 45, page: 1, pageSize: 20, totalPages: 3, offset: 0 });
  assert.deepEqual(pageMath(100, 3, 10), { total: 100, page: 3, pageSize: 10, totalPages: 10, offset: 20 });
  assert.deepEqual(pageMath(20, 1, 20), { total: 20, page: 1, pageSize: 20, totalPages: 1, offset: 0 });
});

test("hasActiveFilters and filterParams round-trip through listingsHref", () => {
  assert.equal(hasActiveFilters({}), false);
  assert.equal(hasActiveFilters({ year: 1999 }), true);
  assert.deepEqual(filterParams({ year: 1999, kind: "graded", minPriceCents: 1250 }), { year: "1999", kind: "graded", min: "12.50" });
  assert.deepEqual(filterParams({ maxPriceCents: 120000 }), { max: "1200" });
  assert.equal(listingsHref({}, 1, 20), "/listings");
  assert.equal(listingsHref({ year: 1999, setId: "base3" }, 1, 20), "/listings?year=1999&set=base3");
  assert.equal(listingsHref({ year: 1999 }, 2, 20), "/listings?year=1999&page=2");
  assert.equal(listingsHref({}, 1, 50), "/listings?pageSize=50");
  assert.equal(listingsHref({ cardId: "fossil-4", printSlug: "1st-edition-holo" }, 3, 10), "/listings?card=fossil-4&print=1st-edition-holo&page=3&pageSize=10");
});

test("type and sort: auctions only and ending-soonest parse and round-trip", () => {
  assert.deepEqual(parseListingParams({ type: "auction", sort: "ending" }).filters, { listingType: "auction", sort: "endingSoonest" });
  assert.deepEqual(parseListingParams({ type: "fixed", sort: "newest" }).filters, { listingType: "fixed", sort: "newest" });
  assert.deepEqual(parseListingParams({ type: "bogus", sort: "bogus" }).filters, {});
  assert.deepEqual(filterParams({ listingType: "auction", sort: "endingSoonest" }), { type: "auction", sort: "ending" });
  assert.equal(listingsHref({ listingType: "auction", sort: "endingSoonest" }, 1, 20), "/listings?type=auction&sort=ending");
});

test("type and sort count as active filters", () => {
  assert.equal(hasActiveFilters({ listingType: "auction" }), true);
  assert.equal(hasActiveFilters({ sort: "endingSoonest" }), true);
});

test("guild: a 17–20 digit Discord server id parses, anything else is dropped", () => {
  assert.equal(parseListingParams({ guild: "1169678288780804176" }).filters.guildId, "1169678288780804176");
  assert.equal(parseListingParams({ guild: "12345678901234567" }).filters.guildId, "12345678901234567");
  assert.equal(parseListingParams({ guild: "123" }).filters.guildId, undefined);
  assert.equal(parseListingParams({ guild: "not-a-server" }).filters.guildId, undefined);
  assert.equal(parseListingParams({ guild: "1169678288780804176 " }).filters.guildId, "1169678288780804176");
  assert.deepEqual(filterParams({ guildId: "1169678288780804176" }), { guild: "1169678288780804176" });
  assert.equal(listingsHref({ guildId: "1169678288780804176" }, 1, 20), "/listings?guild=1169678288780804176");
  assert.equal(hasActiveFilters({ guildId: "1169678288780804176" }), true);
});

test("sold: only sold=1 turns on the sold view, anything else is dropped", () => {
  assert.equal(parseListingParams({ sold: "1" }).filters.sold, true);
  assert.equal(parseListingParams({ sold: "0" }).filters.sold, undefined);
  assert.equal(parseListingParams({ sold: "banana" }).filters.sold, undefined);
  assert.equal(parseListingParams({ sold: "" }).filters.sold, undefined);
  assert.equal(parseListingParams({ sold: " 1 " }).filters.sold, true);
  assert.deepEqual(filterParams({ sold: true }), { sold: "1" });
  assert.equal(listingsHref({ sold: true }, 1, 20), "/listings?sold=1");
  assert.equal(listingsHref({ sold: true, setId: "base1" }, 2, 20), "/listings?set=base1&sold=1&page=2");
  assert.equal(hasActiveFilters({ sold: true }), true);
  // Sold combines with the narrowing filters it keeps.
  assert.deepEqual(parseListingParams({ sold: "1", set: "base1", grade: "8", company: "PSA" }).filters, {
    sold: true,
    setId: "base1",
    company: "PSA",
    grade: "8",
  });
});
