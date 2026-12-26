import assert from "node:assert/strict";
import { test } from "node:test";
import { favoritePrintKeys, getCharsiInternalSales, gradeScope, gradeScopeLabel, MAX_REFRESH_PER_RUN, saleRowFromSold, sameCardBaseKey, selectPrintsToRefresh, shortDayLabel, sortGradeScopes, todayString, twinSalesKeys } from "./price-history";
import { DatabaseUnavailableError } from "./db";
import type { PriceSaleRow } from "./price-history";
import type { SoldSale } from "./soldcomps";
import type { CollectionEntry } from "./collection-store";

function entry(partial: Partial<CollectionEntry> & { cardId: string }): CollectionEntry {
  return {
    id: partial.id ?? `entry-${partial.cardId}-${partial.printing ?? "none"}`,
    cardId: partial.cardId,
    kind: partial.kind ?? "raw",
    company: partial.company ?? null,
    grade: partial.grade ?? null,
    printing: partial.printing ?? null,
    wear: partial.wear ?? null,
    quantity: 1,
    addedAt: 0,
  };
}

test("today is a UTC date, so a late-night US refresh lands on the right day", () => {
  assert.equal(todayString(new Date("2026-12-02T03:00:00Z")), "2026-12-02");
  assert.equal(todayString(new Date("2026-12-02T23:30:00-05:00")), "2026-12-03");
});

test("chart labels are short month-day strings and pass garbage through", () => {
  assert.equal(shortDayLabel("2026-12-02"), "Dec 2");
  assert.equal(shortDayLabel("2026-01-15"), "Jan 15");
  assert.equal(shortDayLabel("not-a-date"), "not-a-date");
});

test("favorite prints dedupe by print key and default to the normal print", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "fossil-4", printing: "1st-edition-holo" }),
    entry({ cardId: "fossil-4", printing: "1st-edition-holo" }),
    entry({ cardId: "fossil-4" }),
    entry({ cardId: "base1-4", printing: "holofoil" }),
  ]);
  assert.deepEqual(
    prints.map((print) => print.key),
    ["fossil-4::1st-edition-holo", "fossil-4::normal", "base1-4::holofoil"],
  );
  assert.equal(prints[1]?.printSlug, "normal");
  assert.equal(prints[0]?.grade, null);
});

test("a graded favorite carries its company and grade so its query stays graded-only", () => {
  const prints = favoritePrintKeys([entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "9" })]);
  assert.deepEqual(prints[0]?.grade, { company: "PSA", grade: "9" });
});

test("a graded entry with no company or grade falls back to a raw query", () => {
  const prints = favoritePrintKeys([entry({ cardId: "fossil-4", kind: "graded" })]);
  assert.equal(prints[0]?.grade, null);
});

test("grade scopes are raw or COMPANY-grade, and labels read as words", () => {
  assert.equal(gradeScope(null), "raw");
  assert.equal(gradeScope({ company: "PSA", grade: "8" }), "PSA-8");
  assert.equal(gradeScope({ company: "bgs", grade: "9.5" }), "BGS-9.5");
  assert.equal(gradeScope({ company: "PSA", grade: "" }), "raw");
  assert.equal(gradeScope({ company: "", grade: "8" }), "raw");
  assert.equal(gradeScopeLabel("raw"), "Raw");
  assert.equal(gradeScopeLabel("PSA-8"), "PSA 8");
  assert.equal(gradeScopeLabel("BGS-9.5"), "BGS 9.5");
});

test("scope order is Raw first, then company, then grade numerically", () => {
  assert.deepEqual(sortGradeScopes(["PSA-9", "raw", "CGC-8", "PSA-8", "BGS-9.5", "BGS-9"]), ["raw", "BGS-9", "BGS-9.5", "CGC-8", "PSA-8", "PSA-9"]);
});

test("the same print favorited raw and graded is two series, not one", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "fossil-4", printing: "1st-edition-holo" }),
    entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "9" }),
  ]);
  assert.equal(prints.length, 2);
  assert.deepEqual(
    prints.map((print) => print.gradeScope),
    ["raw", "PSA-9"],
  );
  assert.equal(prints[1]?.grade?.company, "PSA");
});

test("two graded favorites of one print at different grades are two series", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "8" }),
    entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "9" }),
    entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "9" }),
  ]);
  assert.deepEqual(
    prints.map((print) => print.gradeScope),
    ["PSA-8", "PSA-9"],
  );
});

test("refresh selection skips prints refreshed today and caps at one (the other daily search belongs to the sales-poll slot), heat-ordered", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "a", printing: "holo" }),
    entry({ cardId: "b", printing: "holo" }),
    entry({ cardId: "c", printing: "holo" }),
    entry({ cardId: "d", printing: "holo" }),
  ]);
  const latest = new Map<string, string | null>([
    ["a::holo::raw", "2026-12-01"],
    ["b::holo::raw", null],
    ["c::holo::raw", "2026-12-03"],
    ["d::holo::raw", "2026-11-28"],
  ]);
  assert.deepEqual(
    selectPrintsToRefresh(prints, latest, "2026-12-03", MAX_REFRESH_PER_RUN).map((print) => print.key),
    ["b::holo"],
  );
});

test("refresh selection with heat signals puts the hottest series first, not the stalest", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "cheap-raw", printing: "holo" }),
    entry({ cardId: "vintage-psa9", printing: "holo", kind: "graded", company: "PSA", grade: "9" }),
  ]);
  const latest = new Map<string, string | null>([
    ["cheap-raw::holo::raw", "2026-11-28"],
    ["vintage-psa9::holo::PSA-9", "2026-12-02"],
  ]);
  const signals = new Map([
    ["cheap-raw::holo::raw", { latestMedianCents: 5_000, latestDay: "2026-11-28", latestFetchedAt: null, setId: "sv3pt5" }],
    ["vintage-psa9::holo::PSA-9", { latestMedianCents: 250_000, latestDay: "2026-12-02", latestFetchedAt: null, setId: "ex8" }],
  ]);
  // The PSA 9 is fresher but far hotter (grade + value) — heat wins over staleness.
  assert.deepEqual(
    selectPrintsToRefresh(prints, latest, "2026-12-03", 2, signals).map((print) => print.key),
    ["vintage-psa9::holo", "cheap-raw::holo"],
  );
});

test("refresh selection returns nothing when every print is fresh today", () => {
  const prints = favoritePrintKeys([entry({ cardId: "a" }), entry({ cardId: "b" })]);
  const latest = new Map<string, string | null>([
    ["a::normal::raw", "2026-12-03"],
    ["b::normal::raw", "2026-12-03"],
  ]);
  assert.deepEqual(selectPrintsToRefresh(prints, latest, "2026-12-03", MAX_REFRESH_PER_RUN), []);
});

test("refresh selection keeps first-seen order among equally stale prints and honors a zero cap", () => {
  const prints = favoritePrintKeys([entry({ cardId: "a" }), entry({ cardId: "b" }), entry({ cardId: "c" })]);
  const latest = new Map<string, string | null>();
  assert.deepEqual(
    selectPrintsToRefresh(prints, latest, "2026-12-03", 2).map((print) => print.key),
    ["a::normal", "b::normal"],
  );
  assert.deepEqual(selectPrintsToRefresh(prints, latest, "2026-12-03", 0), []);
});

test("raw and graded series of one print rotate independently", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "a", printing: "holo" }),
    entry({ cardId: "a", printing: "holo", kind: "graded", company: "PSA", grade: "8" }),
  ]);
  const latest = new Map<string, string | null>([
    ["a::holo::raw", "2026-12-03"],
    ["a::holo::PSA-8", "2026-12-01"],
  ]);
  assert.deepEqual(
    selectPrintsToRefresh(prints, latest, "2026-12-03", MAX_REFRESH_PER_RUN).map((print) => print.gradeScope),
    ["PSA-8"],
  );
});

function soldSale(partial: Partial<SoldSale>): SoldSale {
  // Explicit undefined checks, not ?? — the tests pass null on purpose
  // (no price, no item id) and ?? would swallow those nulls.
  return {
    itemId: partial.itemId !== undefined ? partial.itemId : "123",
    title: partial.title !== undefined ? partial.title : "Fossil Dragonite 1st Edition Holo",
    priceCents: partial.priceCents !== undefined ? partial.priceCents : 25000,
    soldAt: partial.soldAt !== undefined ? partial.soldAt : "2026-12-01T12:00:00Z",
    url: partial.url !== undefined ? partial.url : "https://www.ebay.com/itm/123",
    flags: partial.flags !== undefined ? partial.flags : [],
    bestOfferAccepted: partial.bestOfferAccepted !== undefined ? partial.bestOfferAccepted : false,
  };
}

test("sale rows keep clean sales and drop junk, priceless, and id-less ones", () => {
  const row = saleRowFromSold(soldSale({}), "fossil-4::1st-edition-holo", "raw", "fossil-4");
  assert.equal(row?.itemId, "123");
  assert.equal(row?.priceCents, 25000);
  assert.equal(row?.soldAt, "2026-12-01T12:00:00Z");
  assert.equal(row?.gradeScope, "raw");
  assert.equal(saleRowFromSold(soldSale({ flags: ["lot"] }), "fossil-4::1st-edition-holo", "raw", "fossil-4"), null);
  assert.equal(saleRowFromSold(soldSale({ priceCents: null }), "fossil-4::1st-edition-holo", "raw", "fossil-4"), null);
  assert.equal(saleRowFromSold(soldSale({ itemId: null }), "fossil-4::1st-edition-holo", "raw", "fossil-4"), null);
});

test("an unparseable sold date keeps the sale but drops the date", () => {
  const row = saleRowFromSold(soldSale({ soldAt: "yesterday-ish" }), "fossil-4::1st-edition-holo", "PSA-8", "fossil-4");
  assert.equal(row?.soldAt, null);
  assert.equal(row?.gradeScope, "PSA-8");
});

const SKYRIDGE_CATALOG = [
  { id: "ecard3-32", set: "ecard3", name: "Umbreon", rarity: "Rare" },
  { id: "ecard3-H30", set: "ecard3", name: "Umbreon", rarity: "Rare Holo" },
];

test("twin sales keys: a holo request on the non-holo card retries the holo twin, same slug then its normal print", () => {
  assert.deepEqual(twinSalesKeys("ecard3-32::holo", SKYRIDGE_CATALOG), ["ecard3-H30::holo", "ecard3-H30::normal"]);
});

test("twin sales keys: the holo card itself covers its own holo — no fallback, never blended", () => {
  assert.deepEqual(twinSalesKeys("ecard3-H30::holo", SKYRIDGE_CATALOG), []);
});

test("twin sales keys: a normal request never falls back — the card's own print is itself", () => {
  assert.deepEqual(twinSalesKeys("ecard3-32::normal", SKYRIDGE_CATALOG), []);
  assert.deepEqual(twinSalesKeys("ecard3-H30::normal", SKYRIDGE_CATALOG), []);
});

test("twin sales keys: a reverse request on the holo card retries the non-holo twin; on the main card it stays put", () => {
  assert.deepEqual(twinSalesKeys("ecard3-H30::reverse-holo", SKYRIDGE_CATALOG), ["ecard3-32::reverse-holo"]);
  assert.deepEqual(twinSalesKeys("ecard3-32::reverse-holo", SKYRIDGE_CATALOG), []);
});

test("twin sales keys: Dragonite's Rare Holo #9 covers its own holo — no fallback to #43", () => {
  const catalog = [
    { id: "ex8-43", set: "ex8", name: "Dragonite", rarity: "Rare" },
    { id: "ex8-9", set: "ex8", name: "Dragonite", rarity: "Rare Holo" },
  ];
  assert.deepEqual(twinSalesKeys("ex8-9::holo", catalog), []);
  assert.deepEqual(twinSalesKeys("ex8-43::normal", catalog), []);
});

test("twin sales keys: unknown card, no twin in the catalog, and garbage keys give no candidates", () => {
  assert.deepEqual(twinSalesKeys("ecard3-99::holo", SKYRIDGE_CATALOG), []);
  assert.deepEqual(twinSalesKeys("ecard3-32::holo", [SKYRIDGE_CATALOG[0]]), []);
  assert.deepEqual(twinSalesKeys("not-a-print-key", SKYRIDGE_CATALOG), []);
});

test("same-card base fallback: a holo request retries ::normal only when it is the card's only recorded print", () => {
  assert.equal(sameCardBaseKey("dpp-DP38::holo", ["dpp-DP38::normal"]), "dpp-DP38::normal");
  assert.equal(sameCardBaseKey("pop5-16::holo", ["pop5-16::normal"]), "pop5-16::normal");
  assert.equal(sameCardBaseKey("dpp-DP38::1st-edition-holo", ["dpp-DP38::normal"]), "dpp-DP38::normal");
  assert.equal(sameCardBaseKey("dpp-DP38::holo", ["dpp-DP38::normal", "dpp-DP38::reverse-holo"]), null);
  assert.equal(sameCardBaseKey("dpp-DP38::holo", []), null);
  assert.equal(sameCardBaseKey("dpp-DP38::holo", ["dpp-DP38::holo"]), null);
  assert.equal(sameCardBaseKey("ex11-4::holo", ["ex11-4::reverse-holo"]), null);
  assert.equal(sameCardBaseKey("dpp-DP38::reverse-holo", ["dpp-DP38::normal"]), null);
  assert.equal(sameCardBaseKey("dpp-DP38::normal", ["dpp-DP38::normal"]), null);
  assert.equal(sameCardBaseKey("not-a-print-key", ["dpp-DP38::normal"]), null);
});

function charsiRow(overrides: Partial<PriceSaleRow> = {}): PriceSaleRow {
  return {
    itemId: "charsi:ord_1",
    printKey: "pop5-16::normal",
    gradeScope: "PSA-8",
    cardId: "pop5-16",
    priceCents: 189100,
    soldAt: "2026-12-20T12:00:00Z",
    marketplace: "charsi",
    source: "charsi_internal",
    url: "https://charsi-app.vercel.app/listings/listing_1",
    title: "",
    ...overrides,
  };
}

/** Fake dbQuery that answers a count then the rows, recording every call. */
function fakeCharsiQuery(rows: PriceSaleRow[], total: number) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const query = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    seen.push({ sql, params });
    if (/SELECT COUNT/i.test(sql)) return [{ total }] as T[];
    return rows as T[];
  };
  return { query: query as never, seen };
}

test("getCharsiInternalSales reads only charsi_internal rows, newest first, with a count", async () => {
  const rows = [charsiRow({ itemId: "charsi:ord_2", soldAt: "2026-12-21T12:00:00Z" }), charsiRow()];
  const { query, seen } = fakeCharsiQuery(rows, 2);
  const page = await getCharsiInternalSales({}, 1, 20, { query });
  assert.equal(page.total, 2);
  assert.equal(page.page, 1);
  assert.equal(page.totalPages, 1);
  assert.deepEqual(page.rows, rows);
  assert.match(seen[0]?.sql ?? "", /FROM price_sales/);
  assert.match(seen[0]?.sql ?? "", /source = 'charsi_internal'/);
  assert.match(seen[1]?.sql ?? "", /ORDER BY sold_at DESC NULLS LAST/);
  // No orders join, ever — price_sales has no buyer column to leak.
  assert.doesNotMatch(seen.map((call) => call.sql).join(" "), /orders|users/);
});

test("getCharsiInternalSales: an empty table is an empty page, not an error", async () => {
  const { query } = fakeCharsiQuery([], 0);
  const page = await getCharsiInternalSales({}, 1, 20, { query });
  assert.deepEqual(page, { rows: [], total: 0, page: 1, pageSize: 20, totalPages: 1 });
});

test("getCharsiInternalSales: no database or missing table answers an empty page, never throws", async () => {
  const noDb = async <T>(): Promise<T[]> => {
    throw new DatabaseUnavailableError();
  };
  assert.deepEqual((await getCharsiInternalSales({}, 1, 20, { query: noDb as never })).total, 0);
  const noTable = async <T>(): Promise<T[]> => {
    const error = new Error('relation "price_sales" does not exist') as Error & { code: string };
    error.code = "42P01";
    throw error;
  };
  assert.deepEqual((await getCharsiInternalSales({}, 1, 20, { query: noTable as never })).total, 0);
});

test("getCharsiInternalSales: grade scope, company prefix, print and price narrow the read", async () => {
  const { query, seen } = fakeCharsiQuery([], 0);
  await getCharsiInternalSales({ gradeScope: "PSA-8", printSlug: "reverse-holo", minPriceCents: 10000, maxPriceCents: 500000 }, 1, 20, { query });
  const sql = seen[0]?.sql ?? "";
  assert.match(sql, /print_key LIKE \$1/);
  assert.match(sql, /grade_scope = \$2/);
  assert.match(sql, /price_cents >= \$3/);
  assert.match(sql, /price_cents <= \$4/);
  assert.deepEqual(seen[0]?.params, ["%::reverse-holo", "PSA-8", 10000, 500000]);
  const companyOnly = fakeCharsiQuery([], 0);
  await getCharsiInternalSales({ gradeCompany: "PSA" }, 1, 20, { query: companyOnly.query });
  assert.match(companyOnly.seen[0]?.sql ?? "", /grade_scope LIKE \$1/);
  assert.deepEqual(companyOnly.seen[0]?.params, ["PSA-%"]);
});

test("getCharsiInternalSales: card ids narrow by ANY, and the page clamps to the last page", async () => {
  const { query, seen } = fakeCharsiQuery([charsiRow()], 45);
  const page = await getCharsiInternalSales({ cardIds: ["pop5-16", "pop5-17"] }, 99, 20, { query });
  assert.equal(page.page, 3);
  assert.equal(page.totalPages, 3);
  assert.match(seen[0]?.sql ?? "", /card_id = ANY\(\$1\)/);
  assert.deepEqual(seen[0]?.params, [["pop5-16", "pop5-17"]]);
  // The rows query for the clamped page asks for the last page's offset.
  assert.deepEqual(seen[1]?.params.slice(-2), [20, 40]);
});

test("getCharsiInternalSales: a pre-025 database falls back to the legacy columns", async () => {
  const seen: string[] = [];
  let calls = 0;
  const query = async <T>(sql: string): Promise<T[]> => {
    calls += 1;
    seen.push(sql);
    if (/SELECT COUNT/i.test(sql)) return [{ total: 1 }] as T[];
    if (calls === 2) {
      const error = new Error('column "buyer_premium_cents" does not exist') as Error & { code: string };
      error.code = "42703";
      throw error;
    }
    return [charsiRow()] as T[];
  };
  const page = await getCharsiInternalSales({}, 1, 20, { query: query as never });
  assert.equal(page.rows.length, 1);
  assert.equal(calls, 3);
  assert.match(seen[1] ?? "", /buyer_premium_cents/);
  assert.doesNotMatch(seen[2] ?? "", /buyer_premium_cents/);
});
