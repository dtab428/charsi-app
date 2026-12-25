import test from "node:test";
import assert from "node:assert/strict";
import {
  fetchFanaticsSales,
  fetchGoldinSales,
  fetchHeritageSales,
  junkFlagsForTitle,
  normalizeFanaticsRow,
  normalizeGoldinRow,
  normalizeHeritageRow,
  normalizeGoldinTier,
  normalizeFanaticsTier,
} from "./sales-adapters";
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

/** The CompsAPI Goldin sold row from its own docs (Jordan PSA 10): hammer $67,000, 22% premium, $81,740 all-in, 23 bids, Elite. */
function goldinRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: "goldin",
    title: "1987-88 Fleer #59 Michael Jordan - PSA GEM MT 10",
    price: 67000.0,
    price_paid: 81740.0,
    last_sold: "2026-11-15T04:57:10Z",
    format: "AUCTION",
    bids: 23,
    url: "https://goldin.co/item/1987-fleer-59-michael-jordan-psa-gem-mt-10nijfz",
    authenticity: { basis: "graded", verified: false, grader: "PSA", grade: "10", cert_number: null },
    raw: {
      auction_type: "Elite",
      auction_id: "202607-2413-2730",
      lot_number: 51,
      number_of_bids: 23,
      opening_bid: 5000.0,
      reserve_amount: 0.0,
      buyer_premium: 22.0,
      price_basis: "hammer_excl_bp",
      price_incl_bp: 81740.0,
    },
    ...overrides,
  };
}

/** The CompsAPI Fanatics sold row from its own docs (LeBron PSA 10): buyer paid $9,000, hammer $7,500, 15 bids, Weekly. */
function fanaticsRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: "fanatics",
    title: "2003 Topps Chrome LeBron James ROOKIE #111 PSA 10 GEM MINT",
    price: 9000.0,
    price_paid: 9000.0,
    last_sold: "2026-11-16T04:41:23Z",
    condition: "PSA 10",
    format: "AUCTION",
    bids: 15,
    url: "https://www.fanaticscollect.com/weekly/9bd19044-d88d-11f1-9d6e-0a58a9feac02",
    authenticity: { basis: "graded", verified: true, grader: "PSA", grade: "10", cert_number: "20368562" },
    raw: {
      price_basis: "buyer_paid_total",
      auction_type: "WEEKLY",
      auction_name: "Weekly Sunday Auction #252",
      lot_number: "WA252 Lot: 103076",
      bid_count: 15,
      starting_bid: 5.0,
      final_bid: 7500.0,
      hammer_price: 7500.0,
      price_incl_bp: 9000.0,
      buyer_premium_pct: 20.0,
      guide_value: 11100.0,
    },
    ...overrides,
  };
}

/** A ReefAPI 130point row for a Heritage sale: all-in price, grade from the grading block, no cert published. */
function heritageRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "1999 Pokemon Base Set Charizard-Holo PSA 9",
    sold_price: 3225,
    currency: "USD",
    marketplace: "heritage",
    marketplace_label: "Heritage Auctions",
    sale_type: "auction",
    sold_at: "2026-09-18T00:00:00Z",
    bids: 76,
    url: "https://comics.ha.com/itm/12345",
    grading: { company: "PSA", grade: "9", source: "title" },
    ...overrides,
  };
}

test("Goldin: hammer, premium percent, all-in, bid count, tier", () => {
  const sale = normalizeGoldinRow(goldinRow());
  assert.ok(sale);
  assert.equal(sale.source, "goldin");
  assert.equal(sale.hammerPriceCents, 6_700_000);
  // buyer_premium: 22.0 is a PERCENT, not dollars — $67,000 x 22% = $14,740.
  assert.equal(sale.buyerPremiumCents, 1_474_000);
  assert.equal(sale.allInPriceCents, 8_174_000);
  assert.equal(sale.bidCount, 23);
  assert.equal(sale.tier, "Elite");
  assert.equal(sale.saleType, "AUCTION");
  assert.equal(sale.isGraded, true);
  assert.equal(sale.grader, "PSA");
  assert.equal(sale.grade, "10");
  assert.equal(sale.soldAt, "2026-11-15T04:57:10.000Z");
  assert.equal(sale.itemId, "goldin:202607-2413-2730:51");
});

test("Goldin: a sale without a cert still records, flagged uncerted — never invented", () => {
  const sale = normalizeGoldinRow(goldinRow());
  assert.ok(sale);
  assert.equal(sale.certNumber, null);
  assert.equal(sale.certMissing, true);
});

test("Goldin: Weekly / Thematic / Fixed_Price tiers normalize; unknown tier is null", () => {
  assert.equal(normalizeGoldinTier("Weekly"), "Weekly");
  assert.equal(normalizeGoldinTier("Thematic"), "Thematic");
  assert.equal(normalizeGoldinTier("Fixed_Price"), "Fixed_Price");
  assert.equal(normalizeGoldinTier("Elite"), "Elite");
  assert.equal(normalizeGoldinTier("SomethingElse"), null);
  assert.equal(normalizeGoldinTier(null), null);
});

test("Goldin: all-in known but premium unknown still records with a null premium", () => {
  // No hammer figure at all (price null) and no premium percent: the
  // gap fallback cannot run either, so the premium stays null rather
  // than guessed — while the all-in price still records.
  const row = goldinRow({ price: null });
  const raw = row.raw as Record<string, unknown>;
  delete raw.buyer_premium;
  delete raw.price_incl_bp;
  const sale = normalizeGoldinRow(row);
  assert.ok(sale);
  assert.equal(sale.hammerPriceCents, null);
  assert.equal(sale.allInPriceCents, 8_174_000);
  assert.equal(sale.buyerPremiumCents, null);
});

test("Goldin: no usable price, or no identity to dedupe on, is null", () => {
  const noPrice = goldinRow({ price: null, price_paid: null });
  delete (noPrice.raw as Record<string, unknown>).price_incl_bp;
  assert.equal(normalizeGoldinRow(noPrice), null);
  const row = goldinRow();
  const raw = row.raw as Record<string, unknown>;
  delete raw.auction_id;
  delete raw.lot_number;
  delete (row as Record<string, unknown>).item_id;
  delete (row as Record<string, unknown>).url;
  assert.equal(normalizeGoldinRow(row), null);
  assert.equal(normalizeGoldinRow(null), null);
  assert.equal(normalizeGoldinRow("not an object"), null);
});

test("Fanatics: saleType, payment status, cert, all-in, hammer, tier", () => {
  const sale = normalizeFanaticsRow(fanaticsRow());
  assert.ok(sale);
  assert.equal(sale.source, "fanatics");
  assert.equal(sale.saleType, "AUCTION");
  assert.equal(sale.tier, "Weekly");
  assert.equal(sale.paymentConfirmed, null);
  assert.equal(sale.certNumber, "20368562");
  assert.equal(sale.certMissing, false);
  assert.equal(sale.allInPriceCents, 900_000);
  assert.equal(sale.hammerPriceCents, 750_000);
  assert.equal(sale.buyerPremiumCents, 150_000);
  assert.equal(sale.bidCount, 15);
  assert.equal(sale.isGraded, true);
  assert.equal(sale.grader, "PSA");
  assert.equal(sale.grade, "10");
});

test("Fanatics: PREMIER / MONTHLY tiers normalize", () => {
  assert.equal(normalizeFanaticsTier("PREMIER"), "Premier");
  assert.equal(normalizeFanaticsTier("MONTHLY"), "Monthly");
  assert.equal(normalizeFanaticsTier("WEEKLY"), "Weekly");
});

test("Fanatics: unpaid rows are flagged, never comps", () => {
  const sale = normalizeFanaticsRow(fanaticsRow({ payment_confirmed: false }));
  assert.ok(sale);
  assert.equal(sale.paymentConfirmed, false);
  assert.ok(sale.flags.includes("unpaid"));
});

test("Fanatics: estimated Premier prices are flagged, never comps", () => {
  const sale = normalizeFanaticsRow(fanaticsRow({ price_is_estimate: true }));
  assert.ok(sale);
  assert.equal(sale.isEstimate, true);
  assert.ok(sale.flags.includes("estimate"));
});

test("Fanatics: a venue=ebay row is flagged — the eBay side already holds that sale", () => {
  const sale = normalizeFanaticsRow(fanaticsRow({ venue: "ebay" }));
  assert.ok(sale);
  assert.equal(sale.venue, "ebay");
  assert.ok(sale.flags.includes("venue-ebay"));
});

test("Fanatics: a graded sale without a cert is flagged certMissing", () => {
  const row = fanaticsRow();
  (row.authenticity as Record<string, unknown>).cert_number = null;
  const sale = normalizeFanaticsRow(row);
  assert.ok(sale);
  assert.equal(sale.certNumber, null);
  assert.equal(sale.certMissing, true);
});

test("Heritage: all-in price, grade, bid count, sale type — hammer and premium stay null, never guessed", () => {
  const sale = normalizeHeritageRow(heritageRow());
  assert.ok(sale);
  assert.equal(sale.source, "heritage");
  assert.equal(sale.allInPriceCents, 322_500);
  assert.equal(sale.hammerPriceCents, null);
  assert.equal(sale.buyerPremiumCents, null);
  assert.equal(sale.isGraded, true);
  assert.equal(sale.grader, "PSA");
  assert.equal(sale.grade, "9");
  assert.equal(sale.bidCount, 76);
  assert.equal(sale.saleType, "auction");
  assert.equal(sale.certNumber, null);
  assert.equal(sale.certMissing, true);
  assert.equal(sale.soldAt, "2026-09-18T00:00:00.000Z");
});

test("Heritage: a non-heritage marketplace row is not a Heritage sale", () => {
  assert.equal(normalizeHeritageRow(heritageRow({ marketplace: "ebay" })), null);
  assert.equal(normalizeHeritageRow(heritageRow({ marketplace: "goldin" })), null);
});

test("Heritage: non-USD rows without a converted price are dropped, never FX-guessed", () => {
  assert.equal(normalizeHeritageRow(heritageRow({ currency: "CAD", sold_price: 4000 })), null);
  const converted = normalizeHeritageRow(heritageRow({ currency: "CAD", sold_price: 4000, price_converted: 2900 }));
  assert.ok(converted);
  assert.equal(converted.allInPriceCents, 290_000);
});

test("Heritage: grade falls back to a strict GRADER N shape in the title", () => {
  const row = heritageRow();
  delete (row as Record<string, unknown>).grading;
  const sale = normalizeHeritageRow(row);
  assert.ok(sale);
  assert.equal(sale.grader, "PSA");
  assert.equal(sale.grade, "9");
});

test("junk filter: lots, proxies, mystery packs, damaged outliers are flagged", () => {
  assert.ok(junkFlagsForTitle("Charizard lot of 2 - PSA 9 151 SIR & PSA 2 1999 Base Set").includes("lot"));
  assert.ok(junkFlagsForTitle("Pikachu proxy card custom").includes("proxy"));
  assert.ok(junkFlagsForTitle("Mystery pack 10 cards").includes("mystery-pack"));
  assert.ok(junkFlagsForTitle("Charizard damaged heavily played").includes("damaged"));
  assert.ok(junkFlagsForTitle("Sealed booster box 36 packs").includes("sealed"));
  assert.deepEqual(junkFlagsForTitle("1999 Pokemon Base Set Charizard-Holo PSA 9"), []);
  assert.deepEqual(junkFlagsForTitle("Karen's Umbreon PSA 8"), []);
});

test("fetchGoldinSales normalizes CompsAPI rows and never throws unconfigured", async () => {
  const noPrice = goldinRow({ price: null, price_paid: null });
  delete (noPrice.raw as Record<string, unknown>).price_incl_bp;
  const payload = { items: [goldinRow(), noPrice] };
  const result = await fetchGoldinSales(dragonite(), null, null, 10, {
    fetchCompsApi: async (source, query) => {
      assert.equal(source, "goldin");
      assert.match(query, /Dragonite/);
      return payload;
    },
  });
  assert.equal(result.configured, true);
  assert.equal(result.sales.length, 1);
  assert.equal(result.sales[0]?.allInPriceCents, 8_174_000);

  const nullPayload = await fetchGoldinSales(dragonite(), null, null, 10, {
    fetchCompsApi: async () => null,
  });
  assert.equal(nullPayload.configured, true);
  assert.deepEqual(nullPayload.sales, []);

  delete process.env.COMPSAPI_KEY;
  const noKey = await fetchGoldinSales(dragonite(), null, null, 10);
  assert.equal(noKey.configured, false);
  assert.deepEqual(noKey.sales, []);
});

test("fetchFanaticsSales asks source=fanatics", async () => {
  const result = await fetchFanaticsSales(dragonite(), null, { company: "PSA", grade: "9" }, 10, {
    fetchCompsApi: async (source, query) => {
      assert.equal(source, "fanatics");
      assert.match(query, /"PSA 9"/);
      return { items: [fanaticsRow()] };
    },
  });
  assert.equal(result.sales.length, 1);
  assert.equal(result.sales[0]?.certNumber, "20368562");
});

test("fetchHeritageSales posts to 130point with marketplace heritage and USD", async () => {
  let seen: Record<string, unknown> = {};
  const result = await fetchHeritageSales(dragonite(), null, { company: "PSA", grade: "9" }, 10, {
    fetchReefApi: async (action, payload) => {
      seen = { action, ...payload };
      return { ok: true, data: { items: [heritageRow()] } };
    },
  });
  assert.equal(seen.action, "130point/v1/search");
  assert.equal(seen.marketplace, "heritage");
  assert.equal(seen.currency, "USD");
  assert.equal(seen.grader, "PSA");
  assert.equal(seen.grade, "9");
  assert.equal(result.configured, true);
  assert.equal(result.sales.length, 1);
  assert.equal(result.sales[0]?.source, "heritage");

  delete process.env.REEFAPI_KEY;
  const noKey = await fetchHeritageSales(dragonite(), null, null, 10);
  assert.equal(noKey.configured, false);
  assert.deepEqual(noKey.sales, []);
});
