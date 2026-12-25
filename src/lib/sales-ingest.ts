import { compInputFromCanonical, compInputFromRow, compSummary, isUsableCompSale, type CompSummary } from "./comp-engine";
import { dbQuery, DatabaseUnavailableError, isDbNotSetupError } from "./db";
import { listAllInBucket, type CollectionEntry } from "./collection-store";
import { getCatalog, toPublic } from "./catalog";
import { favoritePrintKeys, getLatestSold, getPriceSales, gradeScope, type FavoritePrint } from "./price-history";
import { printKey } from "./prints";
import { fetchFanaticsSales, fetchGoldinSales, fetchHeritageSales, type CanonicalSale, type HouseSalesDeps } from "./sales-adapters";
import type { SoldGrade } from "./soldcomps";
import type { PublicCard } from "./types";

/**
 * Sales ingest (slice 18, spec §19.3 + §20): house sales and Charsi's
 * own confirmed sales land in price_sales, the one canonical store
 * for individual sales (migration 025 adds the target fields there).
 *
 * Rules, all of them load-bearing:
 * - Only usable sales are stored: priced, no junk flag, paid, not an
 *   estimate, not a venue-ebay duplicate. A dropped row is a dropped
 *   row — the fetch that produced it already succeeded, so nothing
 *   upstream fails.
 * - Dedupe is by item_id (ON CONFLICT DO NOTHING): the same fetch run
 *   twice never double-counts, and a house lot can never collide with
 *   an eBay item id because house ids are source-prefixed.
 * - Charsi's own sales feed comps ONLY once payment is confirmed
 *   (§20): the Stripe webhook calls recordCharsiInternalSale from
 *   the unpaid → paid gate, never from checkout creation, and a
 *   refund removes the row. No fake, pending, or unpaid sale ever
 *   enters comps.
 * - A missing price_sales table, or a pre-025 database without the
 *   new columns, stores what it can (legacy 012 columns) and returns
 *   0 instead of failing the caller.
 *
 * §25 seam: recordCharsiInternalSale is the single funnel for the
 * `sale.recorded.charsi_internal` event; storeCanonicalSales is the
 * single funnel for house-sale rows landing in price_sales. Slice 22
 * wires notification emission into these two functions — no other
 * place creates these rows.
 */

export type StoredSaleCounts = { stored: number; dropped: number; perSource: Record<string, number> };

/** Pure: the price_sales row for one canonical sale, or null when the sale cannot be stored (no all-in price, no identity, or unusable). */
export function priceSaleRowForCanonical(
  sale: CanonicalSale,
  printKeyValue: string,
  scope: string,
  cardId: string,
): {
  itemId: string;
  printKey: string;
  gradeScope: string;
  cardId: string;
  priceCents: number;
  soldAt: string | null;
  marketplace: string;
  source: string;
  url: string | null;
  title: string;
  buyerPremiumCents: number | null;
  hammerPriceCents: number | null;
  bidCount: number | null;
  certNumber: string | null;
  saleType: string | null;
  conditionRaw: string | null;
} | null {
  if (sale.allInPriceCents == null || sale.allInPriceCents <= 0) return null;
  if (!sale.itemId) return null;
  const input = compInputFromCanonical(sale, scope);
  if (!input || !isUsableCompSale(input)) return null;
  return {
    itemId: sale.itemId,
    printKey: printKeyValue,
    gradeScope: scope,
    cardId,
    priceCents: sale.allInPriceCents,
    soldAt: sale.soldAt,
    marketplace: sale.source === "charsi_internal" ? "charsi" : sale.source,
    source: sale.source,
    url: sale.sourceUrl,
    title: sale.listingTitleRaw,
    buyerPremiumCents: sale.buyerPremiumCents,
    hammerPriceCents: sale.hammerPriceCents,
    bidCount: sale.bidCount,
    certNumber: sale.certNumber,
    saleType: sale.saleType,
    conditionRaw: sale.conditionRaw,
  };
}

type InsertableSaleRow = NonNullable<ReturnType<typeof priceSaleRowForCanonical>>;

const EXTENDED_COLS = [
  "item_id",
  "print_key",
  "grade_scope",
  "card_id",
  "price_cents",
  "sold_at",
  "marketplace",
  "source",
  "url",
  "title",
  "buyer_premium_cents",
  "hammer_price_cents",
  "bid_count",
  "cert_number",
  "sale_type",
  "condition_raw",
] as const;

const LEGACY_COLS = ["item_id", "print_key", "grade_scope", "card_id", "price_cents", "sold_at", "marketplace", "source", "url", "title"] as const;

function insertRows(rows: InsertableSaleRow[], cols: readonly string[]): { placeholders: string; params: unknown[] } {
  const placeholders: string[] = [];
  const params: unknown[] = [];
  rows.forEach((row, index) => {
    const base = index * cols.length;
    const values: unknown[] = cols.map((col) => {
      switch (col) {
        case "item_id":
          return row.itemId;
        case "print_key":
          return row.printKey;
        case "grade_scope":
          return row.gradeScope;
        case "card_id":
          return row.cardId;
        case "price_cents":
          return row.priceCents;
        case "sold_at":
          return row.soldAt;
        case "marketplace":
          return row.marketplace;
        case "source":
          return row.source;
        case "url":
          return row.url;
        case "title":
          return row.title;
        case "buyer_premium_cents":
          return row.buyerPremiumCents;
        case "hammer_price_cents":
          return row.hammerPriceCents;
        case "bid_count":
          return row.bidCount;
        case "cert_number":
          return row.certNumber;
        case "sale_type":
          return row.saleType;
        case "condition_raw":
          return row.conditionRaw;
        default:
          return null;
      }
    });
    placeholders.push(`(${values.map((_, offset) => `$${base + offset + 1}`).join(", ")})`);
    params.push(...values);
  });
  return { placeholders: placeholders.join(", "), params };
}

/**
 * Store normalized house sales for one print + grade scope. Returns
 * how many rows were newly inserted and how many were dropped as
 * unusable; per-source counts cover the stored rows only. A missing
 * table or pre-025 columns fall back to the legacy 012-column insert
 * (house detail is dropped, the all-in price still lands).
 */
export async function storeCanonicalSales(
  printKeyValue: string,
  scope: string,
  cardId: string,
  sales: CanonicalSale[],
  deps: { query?: typeof dbQuery } = {},
): Promise<StoredSaleCounts> {
  const rows = sales
    .map((sale) => priceSaleRowForCanonical(sale, printKeyValue, scope, cardId))
    .filter((row): row is InsertableSaleRow => row !== null);
  const dropped = sales.length - rows.length;
  const perSource: Record<string, number> = {};
  if (rows.length === 0) return { stored: 0, dropped, perSource };
  const query = deps.query ?? dbQuery;
  const attempt = async (cols: readonly string[]): Promise<number> => {
    const { placeholders, params } = insertRows(rows, cols);
    const inserted = await query<{ item_id: string }>(
      `INSERT INTO price_sales (${cols.join(", ")}) VALUES ${placeholders} ON CONFLICT (item_id) DO NOTHING RETURNING item_id`,
      params,
    );
    return inserted.length;
  };
  try {
    const stored = await attempt(EXTENDED_COLS);
    // perSource counts the rows that were eligible to store, per
    // source; `stored` is the newly inserted total (a re-run that
    // hits ON CONFLICT reports stored 0 with the same perSource).
    for (const row of rows) perSource[row.source] = (perSource[row.source] ?? 0) + 1;
    return { stored, dropped, perSource };
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return { stored: 0, dropped, perSource };
    if (isDbNotSetupError(error)) {
      try {
        const stored = await attempt(LEGACY_COLS);
        return { stored, dropped, perSource };
      } catch (fallbackError) {
        if (fallbackError instanceof DatabaseUnavailableError) return { stored: 0, dropped, perSource };
        if (isDbNotSetupError(fallbackError)) return { stored: 0, dropped, perSource };
        throw fallbackError;
      }
    }
    throw error;
  }
}

export type CharsiInternalSaleInput = {
  orderId: string;
  finalCents: number;
  cardId: string | null;
  printSlug: string | null;
  kind: "raw" | "graded" | "other";
  company: string | null;
  grade: string | null;
  certNumber: string | null;
  listingType: "fixed" | "auction";
  /** ISO date/time payment confirmed; defaults to now. */
  soldAt?: string;
};

/**
 * Pure: a paid Charsi order + its listing onto the canonical record.
 * Null when there is nothing to record — a non-card product (slice
 * 14) has no card to comp, and a non-positive price is not a sale.
 * The all-in price IS the order total: Charsi charges no buyer's
 * premium, so hammer and all-in are the same figure.
 */
export function charsiInternalSale(input: CharsiInternalSaleInput): CanonicalSale | null {
  if (!input.cardId || input.finalCents == null || input.finalCents <= 0) return null;
  const isGraded = input.kind === "graded" && input.company != null && input.grade != null;
  return {
    itemId: `charsi:${input.orderId}`,
    source: "charsi_internal",
    saleType: input.listingType === "auction" ? "AUCTION" : "FIXED_PRICE",
    hammerPriceCents: input.finalCents,
    buyerPremiumCents: 0,
    allInPriceCents: input.finalCents,
    isGraded,
    grader: isGraded ? input.company!.toUpperCase() : null,
    grade: isGraded ? input.grade : null,
    conditionRaw: null,
    certNumber: isGraded ? input.certNumber : null,
    certMissing: isGraded && input.certNumber == null,
    bidCount: null,
    soldAt: input.soldAt ?? new Date().toISOString(),
    sourceUrl: null,
    listingTitleRaw: "",
    flags: [],
    tier: null,
    venue: null,
    paymentStatus: "Paid",
    paymentConfirmed: true,
    isEstimate: false,
  };
}

/**
 * Record one payment-confirmed Charsi sale as a comp row. Called
 * ONLY from the Stripe webhook's unpaid → paid gate (and the
 * API-confirm path that feeds the same handler) — never from
 * checkout creation, never for an unpaid order. Best-effort: a store
 * failure never fails the webhook. Returns true when a row was newly
 * inserted.
 */
export async function recordCharsiInternalSale(
  input: CharsiInternalSaleInput,
  deps: { store?: typeof storeCanonicalSales } = {},
): Promise<boolean> {
  const sale = charsiInternalSale(input);
  if (!sale) return false;
  const scope = gradeScope(sale.isGraded && sale.grader && sale.grade ? { company: sale.grader, grade: sale.grade } : null);
  const key = printKey(input.cardId as string, input.printSlug ?? "normal");
  const store = deps.store ?? storeCanonicalSales;
  try {
    const result = await store(key, scope, input.cardId as string, [sale]);
    return result.stored > 0;
  } catch {
    return false;
  }
}

/**
 * Remove a Charsi-internal comp row when its order is refunded — a
 * refunded sale is not a sale anymore. Best-effort; a missing table
 * or missing row is a no-op. Returns true when a row was deleted.
 */
export async function removeCharsiInternalSale(orderId: string): Promise<boolean> {
  try {
    const deleted = await dbQuery<{ item_id: string }>(`DELETE FROM price_sales WHERE item_id = $1 RETURNING item_id`, [`charsi:${orderId}`]);
    return deleted.length > 0;
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return false;
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** One house fetch for one card + grade, normalized and stored. */
export type HouseIngestCounts = { goldin: number; fanatics: number; heritage: number; dropped: number };

/**
 * Fetch all three houses for one card + grade scope and store the
 * usable rows. Each house failing degrades to zero for that house,
 * never for the whole ingest. Returns per-house stored counts.
 */
export async function ingestHouseSalesForCard(
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade,
  deps: HouseSalesDeps & { store?: typeof storeCanonicalSales } = {},
): Promise<HouseIngestCounts> {
  const scope = gradeScope(grade);
  const key = printKey(card.id, printSlug ?? "normal");
  const store = deps.store ?? storeCanonicalSales;
  const counts: HouseIngestCounts = { goldin: 0, fanatics: 0, heritage: 0, dropped: 0 };
  const [goldin, fanatics, heritage] = await Promise.all([
    fetchGoldinSales(card, printSlug, grade, 10, deps).catch(() => ({ configured: false, sales: [] as CanonicalSale[] })),
    fetchFanaticsSales(card, printSlug, grade, 10, deps).catch(() => ({ configured: false, sales: [] as CanonicalSale[] })),
    fetchHeritageSales(card, printSlug, grade, 10, deps).catch(() => ({ configured: false, sales: [] as CanonicalSale[] })),
  ]);
  for (const [house, result] of [
    ["goldin", goldin],
    ["fanatics", fanatics],
    ["heritage", heritage],
  ] as const) {
    if (result.sales.length === 0) continue;
    const stored = await store(key, scope, card.id, result.sales).catch(() => ({ stored: 0, dropped: result.sales.length, perSource: {} }));
    counts[house] = stored.stored;
    counts.dropped += stored.dropped;
  }
  return counts;
}

/** Outer safety bound on how many favorited prints one run enumerates. */
const MAX_INGEST_PRINTS = 200;

/**
 * The daily house-sales import: at most ONE favorited (print, grade)
 * series per run, stalest first — the CompsAPI Free plan is 100
 * requests/month shared with /popcount (2 requests per uncached pop),
 * so one series a day (2 CompsAPI calls + 1 ReefAPI 130point call at
 * 5 credits from the 1,000-credit free pool) is the budget. A series
 * whose houses find nothing is still refreshed tomorrow — it can
 * occupy a slot, but it cannot exceed this budget, and it self-heals
 * when house sales appear.
 */
export async function refreshHouseSalesForFavorites(deps: HouseSalesDeps & { store?: typeof storeCanonicalSales } = {}): Promise<{ refreshed: number; skipped: number; counts: HouseIngestCounts }> {
  const lists = await listAllInBucket("wishlists");
  const entries: CollectionEntry[] = lists.flatMap((list) => list.entries);
  const catalog = getCatalog();
  // Reuse the price-history favorite enumeration (print + grade scope
  // pairs, first-seen order) so house sales cover exactly the series
  // the price chart already tracks.
  const prints: FavoritePrint[] = favoritePrintKeys(entries).slice(0, MAX_INGEST_PRINTS);
  if (prints.length === 0) return { refreshed: 0, skipped: 0, counts: { goldin: 0, fanatics: 0, heritage: 0, dropped: 0 } };
  // Stalest first: the series whose price_history row is oldest (or
  // missing) goes first, mirroring refreshFavoritedPrints.
  const latestByKey = new Map<string, string | null>();
  for (const print of prints) {
    const latest = await getLatestSold(print.key, print.gradeScope).catch(() => null);
    latestByKey.set(`${print.key}::${print.gradeScope}`, latest ? latest.day : null);
  }
  const sorted = [...prints].sort((a, b) => {
    const dayA = latestByKey.get(`${a.key}::${a.gradeScope}`) ?? "";
    const dayB = latestByKey.get(`${b.key}::${b.gradeScope}`) ?? "";
    return dayA < dayB ? -1 : dayA > dayB ? 1 : 0;
  });
  const target = sorted[0];
  if (!target) return { refreshed: 0, skipped: 0, counts: { goldin: 0, fanatics: 0, heritage: 0, dropped: 0 } };
  const card = catalog.cards.find((entry) => entry.id === target.cardId);
  if (!card) return { refreshed: 0, skipped: prints.length, counts: { goldin: 0, fanatics: 0, heritage: 0, dropped: 0 } };
  const counts = await ingestHouseSalesForCard(toPublic(catalog, card), target.printSlug, target.grade, deps);
  return { refreshed: 1, skipped: prints.length - 1, counts };
}

/** The comp summary for one print + grade scope, from stored rows only — the same rows the chart draws. */
export async function compSummaryForPrint(printKeyValue: string, scope: string, days = 365, asOf = new Date()): Promise<CompSummary | null> {
  const rows = await getPriceSales(printKeyValue, scope, days).catch(() => []);
  const inputs = rows.map((row) => compInputFromRow(row)).filter((input): input is NonNullable<typeof input> => input !== null);
  const summary = compSummary(inputs, scope, asOf, days);
  return summary.saleCount === 0 ? null : summary;
}
