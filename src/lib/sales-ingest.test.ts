import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalSaleFromSold,
  charsiInternalSale,
  ingestEbaySalesForCard,
  ingestHouseSalesForCard,
  priceSaleRowForCanonical,
  recordCharsiInternalSale,
  removeCharsiInternalSale,
  sourceItemIdForCanonical,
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

test("priceSaleRowForCanonical: a native eBay sourceUrl is stored with ?nordt=true; an aggregator citation passes through (Dan Dec 25 ~11:52pm)", () => {
  const native = priceSaleRowForCanonical(
    canonical({ itemId: "123456789012", source: "ebay", grade: "9", sourceUrl: "https://www.ebay.com/itm/123456789012" }),
    "pop5-16::normal",
    "PSA-9",
    "pop5-16",
  );
  assert.ok(native);
  assert.equal(native.url, "https://www.ebay.com/itm/123456789012?nordt=true");
  const cited = priceSaleRowForCanonical(
    canonical({ itemId: "ebay:pop5-16:2026-12-01:PSA-9:850000", source: "ebay", grade: "9", sourceUrl: "https://hoshino.com/card/pop5-16/" }),
    "pop5-16::normal",
    "PSA-9",
    "pop5-16",
  );
  assert.ok(cited);
  assert.equal(cited.url, "https://hoshino.com/card/pop5-16/");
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
  assert.match(seen[0]?.sql ?? "", /verified/);
  assert.match(seen[0]?.sql ?? "", /source_item_id/);
  // Bare ON CONFLICT DO NOTHING: either the item_id primary key or
  // the (source, source_item_id) unique index dedupes silently.
  assert.match(seen[0]?.sql ?? "", /ON CONFLICT DO NOTHING/);
  assert.ok((seen[0]?.params as unknown[]).includes(122_000));
});

test("storeCanonicalSales falls back through the 037 → 033 → 025 → legacy columns on an old database", async () => {
  const seen: string[] = [];
  let calls = 0;
  const fakeQuery = async <T>(sql: string): Promise<T[]> => {
    calls += 1;
    seen.push(sql);
    if (calls <= 3) {
      const error = new Error('column "verified" does not exist') as Error & { code: string };
      error.code = "42703";
      throw error;
    }
    return [{ item_id: "goldin:test:1" }] as T[];
  };
  const result = await storeCanonicalSales("fossil-4::normal", "PSA-8", "fossil-4", [canonical()], { query: fakeQuery as never });
  assert.equal(result.stored, 1);
  assert.equal(calls, 4);
  assert.match(seen[0] ?? "", /provenance/);
  assert.match(seen[1] ?? "", /verified/);
  assert.doesNotMatch(seen[1] ?? "", /provenance/);
  assert.match(seen[2] ?? "", /buyer_premium_cents/);
  assert.doesNotMatch(seen[2] ?? "", /verified/);
  assert.doesNotMatch(seen[3] ?? "", /buyer_premium_cents/);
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

test("recordCharsiInternalSale twice for one order stores once — a re-delivered webhook is a no-op", async () => {
  // The fake store mimics ON CONFLICT DO NOTHING on item_id: the
  // second store of the same charsi:<orderId> inserts 0 rows.
  const seen = new Set<string>();
  const store = (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
    const itemId = sales[0]?.itemId ?? "";
    if (seen.has(itemId)) return { stored: 0, dropped: 0, perSource: {} };
    seen.add(itemId);
    return { stored: 1, dropped: 0, perSource: { charsi_internal: 1 } };
  }) as never;
  const input = {
    orderId: "ord_11",
    finalCents: 120_000,
    cardId: "fossil-4",
    printSlug: "normal",
    kind: "graded" as const,
    company: "PSA",
    grade: "8",
    certNumber: "12345678",
    listingType: "fixed" as const,
  };
  assert.equal(await recordCharsiInternalSale(input, { store }), true);
  assert.equal(await recordCharsiInternalSale(input, { store }), false);
  assert.equal(seen.size, 1);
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
      // No live grader pages in tests: the Fanatics cert stays unverified.
      certDeps: { fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }), delayMs: 0 },
      store: (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
        stored.push({ sales });
        return { stored: sales.length, dropped: 0, perSource: {} };
      }) as never,
    },
  );
  assert.deepEqual(counts, { goldin: 1, fanatics: 1, heritage: 1, dropped: 0, newestSoldAt: "2026-12-20T04:00:00.000Z" });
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
  assert.deepEqual(counts, { goldin: 0, fanatics: 0, heritage: 0, dropped: 0, newestSoldAt: null });
});

test("canonicalSaleFromSold: an eBay sale maps onto the canonical record, uncerted and unverified", () => {
  const sale = canonicalSaleFromSold(
    { itemId: "123", title: "Dragonite PSA 8", priceCents: 250_00, soldAt: "2026-12-01T12:00:00Z", url: "https://www.ebay.com/itm/123", flags: [], bestOfferAccepted: false },
    { company: "PSA", grade: "8" },
  );
  assert.ok(sale);
  assert.equal(sale.source, "soldcomps");
  assert.equal(sale.allInPriceCents, 25_000);
  assert.equal(sale.hammerPriceCents, 25_000);
  assert.equal(sale.isGraded, true);
  assert.equal(sale.grader, "PSA");
  assert.equal(sale.grade, "8");
  // SoldComps carries no cert: never invented, flagged missing.
  assert.equal(sale.certNumber, null);
  assert.equal(sale.certMissing, true);
  // An accepted best offer lands at the accepted price, never the list price.
  const offer = canonicalSaleFromSold(
    { itemId: "124", title: "Dragonite PSA 8", priceCents: 240_00, soldAt: null, url: null, flags: [], bestOfferAccepted: true },
    { company: "PSA", grade: "8" },
  );
  assert.equal(offer?.saleType, "best_offer_accepted");
  assert.equal(offer?.allInPriceCents, 24_000);
  // Raw sales carry no grade and no cert-missing flag.
  const raw = canonicalSaleFromSold(
    { itemId: "125", title: "Dragonite", priceCents: 5_000, soldAt: null, url: null, flags: [], bestOfferAccepted: false },
    null,
  );
  assert.equal(raw?.isGraded, false);
  assert.equal(raw?.certMissing, false);
  // Junk, priceless, and id-less sales never reach the funnel.
  assert.equal(
    canonicalSaleFromSold({ itemId: "126", title: "lot", priceCents: 5_000, soldAt: null, url: null, flags: ["lot"], bestOfferAccepted: false }, null),
    null,
  );
  assert.equal(
    canonicalSaleFromSold({ itemId: "127", title: "x", priceCents: null, soldAt: null, url: null, flags: [], bestOfferAccepted: false }, null),
    null,
  );
  assert.equal(
    canonicalSaleFromSold({ itemId: null, title: "x", priceCents: 5_000, soldAt: null, url: null, flags: [], bestOfferAccepted: false }, null),
    null,
  );
});

test("sourceItemIdForCanonical strips the source prefix; eBay ids are already bare", () => {
  assert.equal(sourceItemIdForCanonical(canonical({ itemId: "goldin:test:1" })), "test:1");
  assert.equal(sourceItemIdForCanonical(canonical({ itemId: "fanatics:abc", source: "fanatics" })), "abc");
  assert.equal(sourceItemIdForCanonical(canonical({ itemId: "123", source: "soldcomps" })), "123");
});

test("priceSaleRowForCanonical carries verified + source_item_id and maps soldcomps to the eBay marketplace", () => {
  const row = priceSaleRowForCanonical(canonical({ verified: true }), "fossil-4::normal", "PSA-8", "fossil-4");
  assert.equal(row?.verified, true);
  assert.equal(row?.sourceItemId, "test:1");
  const ebay = priceSaleRowForCanonical(
    canonical({ itemId: "123", source: "soldcomps", certNumber: null, certMissing: true }),
    "fossil-4::normal",
    "PSA-8",
    "fossil-4",
  );
  assert.equal(ebay?.marketplace, "ebay");
  assert.equal(ebay?.source, "soldcomps");
  assert.equal(ebay?.verified, false);
  assert.equal(ebay?.sourceItemId, "123");
  // Verified defaults to false, never auto-verified.
  assert.equal(priceSaleRowForCanonical(canonical(), "fossil-4::normal", "PSA-8", "fossil-4")?.verified, false);
});

test("priceSaleRowForCanonical carries provenance, defaulting to collector (migration 037)", () => {
  assert.equal(priceSaleRowForCanonical(canonical(), "fossil-4::normal", "PSA-8", "fossil-4")?.provenance, "collector");
  assert.equal(
    priceSaleRowForCanonical(canonical({ provenance: "chat-seeded" }), "fossil-4::normal", "PSA-8", "fossil-4")?.provenance,
    "chat-seeded",
  );
});

test("storeCanonicalSales writes provenance in the 037 column set", async () => {
  const stored: CanonicalSale[][] = [];
  const counts = await ingestEbaySalesForCard(dragonite(), null, { company: "PSA", grade: "8" }, {
    fetchSold: (async () => ({
      configured: true as const,
      medianCents: 25_000,
      p25Cents: 24_000,
      p75Cents: 26_000,
      count: 1,
      items: [
        { itemId: "123", title: "Dragonite PSA 8", priceCents: 25_000, soldAt: "2026-12-01T12:00:00Z", url: "https://www.ebay.com/itm/123", flags: [], bestOfferAccepted: false },
      ],
      walled: false,
    })) as never,
    store: (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
      stored.push(sales);
      return { stored: sales.length, dropped: 0, perSource: { soldcomps: sales.length } };
    }) as never,
  });
  assert.deepEqual(counts, { stored: 1, dropped: 0, walled: false, configured: true, newestSoldAt: "2026-12-01T12:00:00Z" });
  assert.equal(stored[0]?.[0]?.source, "soldcomps");
  assert.equal(stored[0]?.[0]?.allInPriceCents, 25_000);

  const walled = await ingestEbaySalesForCard(dragonite(), null, { company: "PSA", grade: "8" }, {
    fetchSold: (async () => ({ configured: true as const, medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [], walled: true })) as never,
    store: (async () => { throw new Error("must not store on a wall"); }) as never,
  });
  assert.deepEqual(walled, { stored: 0, dropped: 0, walled: true, configured: true, newestSoldAt: null });

  const unconfigured = await ingestEbaySalesForCard(dragonite(), null, { company: "PSA", grade: "8" }, {
    fetchSold: (async () => ({ configured: false as const })) as never,
  });
  assert.deepEqual(unconfigured, { stored: 0, dropped: 0, walled: false, configured: false, newestSoldAt: null });
});

test("ingestHouseSalesForCard throws out a cert mismatch and keeps the rest", async () => {
  const stored: CanonicalSale[][] = [];
  const fanaticsRaw = {
    source: "fanatics",
    title: "Dragonite PSA 9",
    price: 200,
    price_paid: 200,
    last_sold: "2026-12-19T04:00:00Z",
    format: "AUCTION",
    bids: 9,
    url: "https://www.fanaticscollect.com/weekly/dragonite-psa-9",
    authenticity: { basis: "graded", verified: true, grader: "PSA", grade: "9", cert_number: "20368562" },
    raw: { auction_type: "WEEKLY", bid_count: 9, hammer_price: 180, price_incl_bp: 200, buyer_premium_pct: 11.1 },
  };
  const counts = await ingestHouseSalesForCard(dragonite(), null, { company: "PSA", grade: "9" }, {
    fetchCompsApi: async (source) => (source === "fanatics" ? { items: [fanaticsRaw] } : { items: [] }),
    fetchReefApi: async () => null,
    // The grader's record says PSA 8 for this cert — the PSA 9 title is a mismatch, thrown out.
    certDeps: {
      fetchPage: async () => ({ ok: true, status: 200, text: async () => '<html>{"grade": "8"}</html>' }),
      delayMs: 0,
    },
    store: (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
      stored.push(sales);
      return { stored: sales.length, dropped: 0, perSource: {} };
    }) as never,
  });
  assert.deepEqual(counts, { goldin: 0, fanatics: 0, heritage: 0, dropped: 1, newestSoldAt: "2026-12-19T04:00:00.000Z" });
  assert.equal(stored.length, 0);
});
