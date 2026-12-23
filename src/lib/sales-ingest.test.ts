import test from "node:test";
import assert from "node:assert/strict";
import {
  charsiInternalSale,
  ingestHouseSalesForCard,
  priceSaleRowForCanonical,
  recordCharsiInternalSale,
  removeCharsiInternalSale,
  storeCanonicalSales,
} from "./sales-ingest";
import type { CanonicalSale } from "./sales-adapters";
import type { PublicCard } from "./types";

function dragonite(): PublicCard {
  return {
    id: "fossil-4",
    name: "Dragonite",
    supertype: "Pokémon",
    subtypes: ["Stage 2"],
    hp: "100",
    types: ["Colorless"],
    setId: "fossil",
    setName: "Fossil",
    setCode: "FO",
    series: "Base",
    number: "4",
    printedTotal: 62,
    rarity: "Rare Holo",
    artist: "Kagemaru Himeno",
    dex: 149,
    regulation: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    releaseDate: "1999-10-10",
    symbol: "",
    language: "en",
  };
}

function canonical(overrides: Partial<CanonicalSale> = {}): CanonicalSale {
  return {
    itemId: "goldin:test:1",
    source: "goldin",
    saleType: "AUCTION",
    hammerPriceCents: 100_000,
    buyerPremiumCents: 22_000,
    allInPriceCents: 122_000,
    isGraded: true,
    grader: "PSA",
    grade: "8",
    conditionRaw: null,
    certNumber: null,
    certMissing: true,
    bidCount: 12,
    soldAt: "2026-12-20T12:00:00Z",
    sourceUrl: "https://goldin.co/item/1",
    listingTitleRaw: "Dragonite PSA 8",
    flags: [],
    tier: "Elite",
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    ...overrides,
  };
}

test("priceSaleRowForCanonical maps the target fields onto price_sales", () => {
  const row = priceSaleRowForCanonical(canonical(), "fossil-4::normal", "PSA-8", "fossil-4");
  assert.ok(row);
  assert.equal(row.itemId, "goldin:test:1");
  assert.equal(row.priceCents, 122_000);
  assert.equal(row.hammerPriceCents, 100_000);
  assert.equal(row.buyerPremiumCents, 22_000);
  assert.equal(row.bidCount, 12);
  assert.equal(row.certNumber, null);
  assert.equal(row.saleType, "AUCTION");
  assert.equal(row.marketplace, "goldin");
  assert.equal(row.source, "goldin");
  assert.equal(row.title, "Dragonite PSA 8");
});

test("priceSaleRowForCanonical drops unusable rows: no price, junk, unpaid, estimate, venue-ebay", () => {
  assert.equal(priceSaleRowForCanonical(canonical({ allInPriceCents: null }), "k", "PSA-8", "c"), null);
  assert.equal(priceSaleRowForCanonical(canonical({ allInPriceCents: 0 }), "k", "PSA-8", "c"), null);
  assert.equal(priceSaleRowForCanonical(canonical({ flags: ["lot"] }), "k", "PSA-8", "c"), null);
  assert.equal(priceSaleRowForCanonical(canonical({ flags: ["unpaid"] }), "k", "PSA-8", "c"), null);
  assert.equal(priceSaleRowForCanonical(canonical({ flags: ["estimate"] }), "k", "PSA-8", "c"), null);
  assert.equal(priceSaleRowForCanonical(canonical({ flags: ["venue-ebay"] }), "k", "PSA-8", "c"), null);
  assert.equal(priceSaleRowForCanonical(canonical({ itemId: "" }), "k", "PSA-8", "c"), null);
});

test("storeCanonicalSales inserts the extended columns and counts dropped rows", async () => {
  const seen: { sql: string; params: unknown[] }[] = [];
  const fakeQuery = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    seen.push({ sql, params });
    return [{ item_id: "goldin:test:1" }] as T[];
  };
  const result = await storeCanonicalSales("fossil-4::normal", "PSA-8", "fossil-4", [
    canonical(),
    canonical({ itemId: "fanatics:test:2", source: "fanatics", flags: ["unpaid"] }),
  ], { query: fakeQuery as never });
  assert.equal(result.stored, 1);
  assert.equal(result.dropped, 1);
  assert.deepEqual(result.perSource, { goldin: 1 });
  assert.match(seen[0]?.sql ?? "", /buyer_premium_cents/);
  assert.match(seen[0]?.sql ?? "", /ON CONFLICT \(item_id\) DO NOTHING/);
  assert.ok((seen[0]?.params as unknown[]).includes(122_000));
});

test("storeCanonicalSales falls back to the legacy columns on a pre-025 database", async () => {
  const seen: string[] = [];
  let calls = 0;
  const fakeQuery = async <T>(sql: string): Promise<T[]> => {
    calls += 1;
    seen.push(sql);
    if (calls === 1) {
      const error = new Error('column "buyer_premium_cents" does not exist') as Error & { code: string };
      error.code = "42703";
      throw error;
    }
    return [{ item_id: "goldin:test:1" }] as T[];
  };
  const result = await storeCanonicalSales("fossil-4::normal", "PSA-8", "fossil-4", [canonical()], { query: fakeQuery as never });
  assert.equal(result.stored, 1);
  assert.equal(calls, 2);
  assert.doesNotMatch(seen[1] ?? "", /buyer_premium_cents/);
});

test("storeCanonicalSales with no database stores nothing and returns 0", async () => {
  delete process.env.DATABASE_URL;
  const result = await storeCanonicalSales("fossil-4::normal", "PSA-8", "fossil-4", [canonical()]);
  assert.equal(result.stored, 0);
});

test("charsiInternalSale: a paid order maps to charsi_internal at the order total", () => {
  const sale = charsiInternalSale({
    orderId: "ord_1",
    finalCents: 120_000,
    cardId: "fossil-4",
    printSlug: "normal",
    kind: "graded",
    company: "PSA",
    grade: "8",
    certNumber: "12345678",
    listingType: "fixed",
    soldAt: "2026-12-22T12:00:00Z",
  });
  assert.ok(sale);
  assert.equal(sale.itemId, "charsi:ord_1");
  assert.equal(sale.source, "charsi_internal");
  assert.equal(sale.allInPriceCents, 120_000);
  assert.equal(sale.hammerPriceCents, 120_000);
  assert.equal(sale.buyerPremiumCents, 0);
  assert.equal(sale.isGraded, true);
  assert.equal(sale.certNumber, "12345678");
  assert.equal(sale.certMissing, false);
  assert.equal(sale.paymentConfirmed, true);
  assert.equal(sale.flags.length, 0);
});

test("charsiInternalSale: raw sales record ungraded; a non-card product records nothing", () => {
  const raw = charsiInternalSale({
    orderId: "ord_2",
    finalCents: 50_000,
    cardId: "fossil-4",
    printSlug: "normal",
    kind: "raw",
    company: null,
    grade: null,
    certNumber: null,
    listingType: "auction",
  });
  assert.ok(raw);
  assert.equal(raw.isGraded, false);
  assert.equal(raw.saleType, "AUCTION");
  assert.equal(
    charsiInternalSale({
      orderId: "ord_3",
      finalCents: 50_000,
      cardId: null,
      printSlug: null,
      kind: "other",
      company: null,
      grade: null,
      certNumber: null,
      listingType: "fixed",
    }),
    null,
  );
  assert.equal(
    charsiInternalSale({
      orderId: "ord_4",
      finalCents: 0,
      cardId: "fossil-4",
      printSlug: "normal",
      kind: "raw",
      company: null,
      grade: null,
      certNumber: null,
      listingType: "fixed",
    }),
    null,
  );
});

test("recordCharsiInternalSale stores one row under the right print key and scope", async () => {
  const stored: { key: string; scope: string; cardId: string; sales: CanonicalSale[] }[] = [];
  const ok = await recordCharsiInternalSale(
    {
      orderId: "ord_9",
      finalCents: 120_000,
      cardId: "fossil-4",
      printSlug: "normal",
      kind: "graded",
      company: "PSA",
      grade: "8",
      certNumber: "12345678",
      listingType: "fixed",
    },
    {
      store: (async (key: string, scope: string, cardId: string, sales: CanonicalSale[]) => {
        stored.push({ key, scope, cardId, sales });
        return { stored: 1, dropped: 0, perSource: { charsi_internal: 1 } };
      }) as never,
    },
  );
  assert.equal(ok, true);
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.key, "fossil-4::normal");
  assert.equal(stored[0]?.scope, "PSA-8");
  assert.equal(stored[0]?.sales[0]?.itemId, "charsi:ord_9");
});

test("recordCharsiInternalSale never throws: a failing store answers false", async () => {
  const ok = await recordCharsiInternalSale(
    {
      orderId: "ord_10",
      finalCents: 120_000,
      cardId: "fossil-4",
      printSlug: "normal",
      kind: "raw",
      company: null,
      grade: null,
      certNumber: null,
      listingType: "fixed",
    },
    { store: (async () => { throw new Error("db down"); }) as never },
  );
  assert.equal(ok, false);
});

test("removeCharsiInternalSale with no database is a no-op false", async () => {
  delete process.env.DATABASE_URL;
  assert.equal(await removeCharsiInternalSale("ord_1"), false);
});

test("ingestHouseSalesForCard fetches all three houses and stores the usable rows", async () => {
  const stored: { sales: CanonicalSale[] }[] = [];
  const goldinRaw = {
    source: "goldin",
    title: "Dragonite PSA 8",
    price: 100,
    price_paid: 122,
    last_sold: "2026-12-20T04:00:00Z",
    format: "AUCTION",
    bids: 12,
    url: "https://goldin.co/item/dragonite-psa-8",
    authenticity: { basis: "graded", verified: false, grader: "PSA", grade: "8", cert_number: null },
    raw: { auction_type: "Elite", auction_id: "a1", lot_number: 7, buyer_premium: 22.0, price_incl_bp: 122 },
  };
  const fanaticsRaw = {
    source: "fanatics",
    title: "Dragonite PSA 8",
    price: 120,
    price_paid: 120,
    last_sold: "2026-12-19T04:00:00Z",
    format: "AUCTION",
    bids: 9,
    url: "https://www.fanaticscollect.com/weekly/dragonite-psa-8",
    authenticity: { basis: "graded", verified: true, grader: "PSA", grade: "8", cert_number: "20368562" },
    raw: { auction_type: "WEEKLY", bid_count: 9, hammer_price: 100, price_incl_bp: 120, buyer_premium_pct: 20.0 },
  };
  const heritageRaw = {
    title: "Dragonite PSA 8",
    sold_price: 115,
    currency: "USD",
    marketplace: "heritage",
    sale_type: "auction",
    sold_at: "2026-12-18T00:00:00Z",
    bids: 30,
    url: "https://comics.ha.com/itm/dragonite-psa-8",
    grading: { company: "PSA", grade: "8", source: "title" },
  };
  const counts = await ingestHouseSalesForCard(
    dragonite(),
    null,
    { company: "PSA", grade: "8" },
    {
      fetchCompsApi: async (source) => (source === "goldin" ? { items: [goldinRaw] } : { items: [fanaticsRaw] }),
      fetchReefApi: async () => ({ ok: true, data: { items: [heritageRaw] } }),
      store: (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
        stored.push({ sales });
        return { stored: sales.length, dropped: 0, perSource: {} };
      }) as never,
    },
  );
  assert.deepEqual(counts, { goldin: 1, fanatics: 1, heritage: 1, dropped: 0 });
  assert.equal(stored.length, 3);
  assert.equal(stored[0]?.sales[0]?.allInPriceCents, 12_200);
  assert.equal(stored[1]?.sales[0]?.certNumber, "20368562");
  assert.equal(stored[2]?.sales[0]?.allInPriceCents, 11_500);
});

test("ingestHouseSalesForCard degrades per house: one failing house never fails the ingest", async () => {
  const counts = await ingestHouseSalesForCard(
    dragonite(),
    null,
    null,
    {
      fetchCompsApi: async (source) => {
        if (source === "goldin") throw new Error("goldin down");
        return { items: [] };
      },
      fetchReefApi: async () => null,
      store: (async () => ({ stored: 0, dropped: 0, perSource: {} })) as never,
    },
  );
  assert.deepEqual(counts, { goldin: 0, fanatics: 0, heritage: 0, dropped: 0 });
});
