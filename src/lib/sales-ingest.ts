import { certCheckSales, type CertCheckDeps } from "./cert-check";
import { EBAY_COLLECTOR_LIMIT } from "./collector-rules";
import { compInputFromCanonical, compInputFromRow, compSummary, COMP_WINDOW_DAYS, isUsableCompSale, type CompSummary } from "./comp-engine";
import { dbQuery, DatabaseUnavailableError, isDbNotSetupError } from "./db";
import { ebaySoldItemUrl } from "./ebay-links";
import { getCatalog, toPublic } from "./catalog";
import { getPriceSales, gradeScope } from "./price-history";
import { printKey, parsePrintKey } from "./prints";
import { fetchFanaticsSales, fetchGoldinSales, fetchHeritageSales, type CanonicalSale, type HouseSalesDeps } from "./sales-adapters";
import { notifyWatchersForSaleRecord, parseGradeScope } from "./notifications";
import { buildSoldQuery, fetchSoldComps, type SoldGrade, type SoldSale } from "./soldcomps";
import { fetchFreeLaneSeries, type FreeLaneDeps, type FreeLaneResult } from "./free-lane-ebay";
import {
  claimNextOnDemandEntry,
  failOnDemandAttempt,
  getOnDemandLastAttempts,
  getStoredPrices,
  isWithinCooldown,
  markOnDemandFailed,
  ON_DEMAND_SOURCES,
  quartileStats,
  recordOnDemandAttempt,
  soldGradeFromScope,
  type OnDemandDeps,
} from "./sales-ondemand";
import { buildSealedSoldQuery, findSealedProduct, SEALED_GRADE_SCOPE, SEALED_PRINT_SLUG, type SealedProduct } from "./sealed";
import {
  houseKeysConfigured,
  loadBatchQueue,
  newestSoldAtSeen,
  nextDueSeries,
  recordSeriesRefresh,
  seriesKeyFor,
  type QueuedSeries,
} from "./batch-queue";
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
 * - Slice 18B (§34.2–§34.3): rows carry `verified` (officiated) and
 *   `source_item_id` (migration 033). The insert is bare ON CONFLICT
 *   DO NOTHING, so either the item_id primary key or the
 *   (source, source_item_id) unique index dedupes silently — the same
 *   sale arriving from two different APIs/collectors lands as ONE row.
 *   Verified is earned only by the cert check (cert-check.ts); the
 *   funnel defaults it to false and never auto-verifies.
 *
 * §25 seam: recordCharsiInternalSale is the single funnel for the
 * `sale.recorded.charsi_internal` event; storeCanonicalSales is the
 * single funnel for house-sale rows landing in price_sales. Slice 22
 * wires notification emission into these two functions — no other
 * place creates these rows. Concretely: storeCanonicalSales notifies
 * watchers (saved searches + favorites) for every NEWLY inserted row,
 * so a Charsi sale notifies through recordCharsiInternalSale → store
 * and a house sale through the ingest cron → store. The webhook's
 * announceConfirmedSale does NOT also notify watchers — that would
 * double-ping every Charsi sale. Watching IS collecting: every
 * observed sale is already in price_sales by the time the watcher
 * hears about it, deduplicated by item_id, kept forever with its
 * link, date, and time.
 *
 * Slice 18B core contract (§34.1–§34.2): any sale encountered, by any
 * path, gets remembered for that exact card, variant, grade, and
 * condition. The eBay collector (ingestEbaySalesForCard), the house
 * collector (ingestHouseSalesForCard), /lastsold's SoldComps rows
 * (canonicalSaleFromSold is the shared converter), and Charsi's own
 * confirmed sales all funnel through storeCanonicalSales; nothing
 * encountered gets dropped except junk / unusable rows (no price, no
 * id, flagged) and cert-mismatch rows, which are thrown out by rule.
 */

export type StoredSaleCounts = { stored: number; dropped: number; perSource: Record<string, number> };

/** Pure: the marketplace-native id for a canonical sale — the item id with the `<source>:` prefix stripped (house ids are source-prefixed; eBay ids are already bare). This is the source_item_id migration 033 dedupes on. */
export function sourceItemIdForCanonical(sale: CanonicalSale): string {
  const prefix = `${sale.source}:`;
  return sale.itemId.startsWith(prefix) ? sale.itemId.slice(prefix.length) : sale.itemId;
}

/**
 * Pure: one SoldComps sale onto the canonical record — the shared
 * converter for every eBay sale the funnel meets, whether it arrives
 * from the scheduled collector, a /lastsold lookup, or (later) manual
 * ingest. An eBay sale carries no cert through SoldComps, so a graded
 * row is certMissing (never invents one) and unverified. Junk-flagged,
 * priceless, or id-less sales return null: they are dropped, never
 * stored. The all-in price IS the SoldComps price (eBay charges no
 * buyer's premium); an accepted best offer lands at the accepted
 * price, never the list price.
 */
export function canonicalSaleFromSold(item: SoldSale, grade: SoldGrade): CanonicalSale | null {
  if (!item.itemId || item.priceCents == null || item.flags.length > 0) return null;
  const isGraded = grade != null;
  return {
    itemId: item.itemId,
    source: "soldcomps",
    saleType: item.bestOfferAccepted ? "best_offer_accepted" : null,
    hammerPriceCents: item.priceCents,
    buyerPremiumCents: null,
    allInPriceCents: item.priceCents,
    isGraded,
    grader: isGraded ? grade.company.trim().toUpperCase() : null,
    grade: isGraded ? grade.grade : null,
    conditionRaw: null,
    certNumber: null,
    certMissing: isGraded,
    bidCount: null,
    soldAt: item.soldAt,
    sourceUrl: item.url,
    listingTitleRaw: item.title,
    flags: [...item.flags],
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
  };
}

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
  /** Slice 18B (§34.3): true only when the cert check passed. */
  verified: boolean;
  /** Slice 18B (§34.2): marketplace-native id for the (source, source_item_id) dedupe. */
  sourceItemId: string;
  /** Slice 18C (§34.7, migration 037): where the sale came from — 'collector' unless the canonical sale says otherwise. */
  provenance: string;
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
    marketplace: sale.source === "charsi_internal" ? "charsi" : sale.source === "soldcomps" ? "ebay" : sale.source,
    source: sale.source,
    url: ebaySoldItemUrl(sale.sourceUrl),
    title: sale.listingTitleRaw,
    buyerPremiumCents: sale.buyerPremiumCents,
    hammerPriceCents: sale.hammerPriceCents,
    bidCount: sale.bidCount,
    certNumber: sale.certNumber,
    saleType: sale.saleType,
    conditionRaw: sale.conditionRaw,
    verified: sale.verified ?? false,
    sourceItemId: sourceItemIdForCanonical(sale),
    provenance: sale.provenance ?? "collector",
  };
}

type InsertableSaleRow = NonNullable<ReturnType<typeof priceSaleRowForCanonical>>;

const EXTENDED_COLS_037 = [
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
  "verified",
  "source_item_id",
  "provenance",
] as const;

const EXTENDED_COLS_033 = [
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
  "verified",
  "source_item_id",
] as const;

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
        case "verified":
          return row.verified;
        case "source_item_id":
          return row.sourceItemId;
        case "provenance":
          return row.provenance;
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
 * Slice 22 watchbird hook: after rows land in price_sales, tell the
 * watchers about the NEWLY inserted ones only. A re-run that hits ON
 * CONFLICT inserts nothing, so it never re-pings — the dedupe that
 * protects the sales database also protects the watchers. Forward-only
 * is enforced inside the matchers (a sale that predates the watch
 * never pings), so a backfilled house sale does not spam watches set
 * after it happened. Fully guarded: a notification failure never
 * fails the store, and tests that call storeCanonicalSales with a
 * mocked query dep never see a throw from here.
 */
async function notifyWatchersForStoredRows(
  rows: InsertableSaleRow[],
  insertedIds: string[],
  printKeyValue: string,
  cardId: string,
): Promise<void> {
  try {
    const fresh = rows.filter((row) => insertedIds.includes(row.itemId));
    if (fresh.length === 0) return;
    const parsed = parsePrintKey(printKeyValue);
    // A sealed sale's name is the product name, not the raw id — the
    // card catalog has no row for a sealed id, so fall through to the
    // sealed catalog before giving up on the id itself.
    const cardName = findSealedProduct(cardId)?.name ?? getCatalog().cards.find((card) => card.id === cardId)?.name ?? cardId;
    for (const row of fresh) {
      const { company, grade } = parseGradeScope(row.gradeScope);
      await notifyWatchersForSaleRecord({
        itemId: row.itemId,
        cardId,
        cardName,
        printSlug: parsed?.slug ?? "",
        gradeCompany: company,
        grade,
        conditionRaw: row.conditionRaw,
        priceCents: row.priceCents,
        soldAt: row.soldAt,
        url: row.url,
        marketplace: row.marketplace,
      }).catch(() => undefined);
    }
  } catch {
    // Watching never breaks storing.
  }
}

/**
 * Store normalized house sales for one print + grade scope. Returns
 * how many rows were newly inserted and how many were dropped as
 * unusable; per-source counts cover the stored rows only. The insert
 * is bare ON CONFLICT DO NOTHING, so either the item_id primary key
 * or the (source, source_item_id) unique index dedupes silently. A
 * missing table or pre-037 columns fall back down the chain (037 →
 * 033 → 025 → legacy 012) and return 0 instead of failing the caller.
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
  const attempt = async (cols: readonly string[]): Promise<string[]> => {
    const { placeholders, params } = insertRows(rows, cols);
    const inserted = await query<{ item_id: string }>(
      `INSERT INTO price_sales (${cols.join(", ")}) VALUES ${placeholders} ON CONFLICT DO NOTHING RETURNING item_id`,
      params,
    );
    return inserted.map((row) => row.item_id);
  };
  // perSource counts the rows that were eligible to store, per
  // source; `stored` is the newly inserted total (a re-run that
  // hits ON CONFLICT reports stored 0 with the same perSource).
  for (const row of rows) perSource[row.source] = (perSource[row.source] ?? 0) + 1;
  for (const cols of [EXTENDED_COLS_037, EXTENDED_COLS_033, EXTENDED_COLS, LEGACY_COLS] as const) {
    try {
      const insertedIds = await attempt(cols);
      // Slice 22 (§25): newly inserted rows notify watchers. Only
      // inserts ping — a re-run hitting ON CONFLICT inserts nothing
      // and never re-pings. Best-effort: a notification failure must
      // never fail the store.
      try {
        await notifyWatchersForStoredRows(rows, insertedIds, printKeyValue, cardId);
      } catch {
        // Watchers are best-effort; the sale is already stored.
      }
      return { stored: insertedIds.length, dropped, perSource };
    } catch (error) {
      if (error instanceof DatabaseUnavailableError) return { stored: 0, dropped, perSource };
      if (isDbNotSetupError(error)) continue;
      throw error;
    }
  }
  return { stored: 0, dropped, perSource };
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
  /** The listing URL — kept as the sale's link so watchers can open it. */
  listingUrl?: string;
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
    sourceUrl: input.listingUrl ?? null,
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

/** One house fetch for one card + grade, normalized and stored. `newestSoldAt` is the newest sale date the fetch covered — the batch watermark's coverage, recorded after the run. */
export type HouseIngestCounts = { goldin: number; fanatics: number; heritage: number; dropped: number; newestSoldAt: string | null };

/**
 * Fetch all three houses for one card + grade scope and store the
 * usable rows. Each house failing degrades to zero for that house,
 * never for the whole ingest. Returns per-house stored counts.
 * Slice 18B (§34.3): every fetched sale runs the cert check once,
 * over the combined batch, before anything is stored — a grade
 * mismatch is thrown out, a pass earns verified status, the rest
 * store unverified.
 */
export async function ingestHouseSalesForCard(
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade,
  deps: HouseSalesDeps & { store?: typeof storeCanonicalSales; certDeps?: CertCheckDeps } = {},
): Promise<HouseIngestCounts> {
  const scope = gradeScope(grade);
  const key = printKey(card.id, printSlug ?? "normal");
  const store = deps.store ?? storeCanonicalSales;
  const [goldin, fanatics, heritage] = await Promise.all([
    fetchGoldinSales(card, printSlug, grade, 10, deps).catch(() => ({ configured: false, sales: [] as CanonicalSale[] })),
    fetchFanaticsSales(card, printSlug, grade, 10, deps).catch(() => ({ configured: false, sales: [] as CanonicalSale[] })),
    fetchHeritageSales(card, printSlug, grade, 10, deps).catch(() => ({ configured: false, sales: [] as CanonicalSale[] })),
  ]);
  const allSales = [...goldin.sales, ...fanatics.sales, ...heritage.sales];
  const counts: HouseIngestCounts = { goldin: 0, fanatics: 0, heritage: 0, dropped: 0, newestSoldAt: newestSoldAtSeen(allSales.map((sale) => sale.soldAt)) };
  if (allSales.length === 0) return counts;
  const checked = await certCheckSales(allSales, deps.certDeps).catch(() => ({
    kept: allSales,
    dropped: 0,
    verified: 0,
    uncerted: 0,
    unverified: 0,
  }));
  counts.dropped += checked.dropped;
  const keptBySource = new Map<string, CanonicalSale[]>();
  for (const sale of checked.kept) {
    const list = keptBySource.get(sale.source) ?? [];
    list.push(sale);
    keptBySource.set(sale.source, list);
  }
  for (const house of ["goldin", "fanatics", "heritage"] as const) {
    const sales = keptBySource.get(house) ?? [];
    if (sales.length === 0) continue;
    const stored = await store(key, scope, card.id, sales).catch(() => ({ stored: 0, dropped: sales.length, perSource: {} }));
    counts[house] = stored.stored;
    counts.dropped += stored.dropped;
  }
  return counts;
}

/** One eBay fetch for one card + grade, normalized and stored. `newestSoldAt` is the newest sale date the fetch covered — the batch watermark's coverage, recorded after the run. */
export type EbayIngestCounts = { stored: number; dropped: number; walled: boolean; configured: boolean; newestSoldAt: string | null };

/**
 * The eBay SoldComps collector (slice 18B, spec §34.1): one SoldComps
 * search for one card + grade scope, stored through the normalizer /
 * dedupe path into price_sales — batch + cache, favorites-first. A
 * search costs at most 30 credits (20 + limit=10 sales); the daily
 * budget is two searches shared with the 09:00 chart refresh, so this
 * leg runs at most one series per run. A walled call (429/403) answers
 * walled:true and stores nothing — the run backs off and resumes next
 * time, never hammering eBay. eBay sales carry no cert through
 * SoldComps, so they land uncerted and unverified by nature.
 */
export async function ingestEbaySalesForCard(
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade,
  deps: { fetchSold?: typeof fetchSoldComps; store?: typeof storeCanonicalSales; certDeps?: CertCheckDeps } = {},
): Promise<EbayIngestCounts> {
  const fetchSold = deps.fetchSold ?? fetchSoldComps;
  const result = await fetchSold(buildSoldQuery(card, printSlug, grade), EBAY_COLLECTOR_LIMIT).catch(() => ({ configured: false as const }));
  if (!result.configured) return { stored: 0, dropped: 0, walled: false, configured: false, newestSoldAt: null };
  const sales = result.items
    .map((item) => canonicalSaleFromSold(item, grade))
    .filter((sale): sale is CanonicalSale => sale !== null);
  const checked = await certCheckSales(sales, deps.certDeps).catch(() => ({
    kept: sales,
    dropped: 0,
    verified: 0,
    uncerted: 0,
    unverified: 0,
  }));
  const scope = gradeScope(grade);
  const key = printKey(card.id, printSlug ?? "normal");
  const store = deps.store ?? storeCanonicalSales;
  const stored = await store(key, scope, card.id, checked.kept).catch(() => ({ stored: 0, dropped: checked.kept.length, perSource: {} }));
  return { stored: stored.stored, dropped: stored.dropped + checked.dropped, walled: result.walled ?? false, configured: true, newestSoldAt: newestSoldAtSeen(sales.map((sale) => sale.soldAt)) };
}

/**
 * The sealed twin of ingestEbaySalesForCard: one SoldComps search for
 * a sealed product, through the same normalizer + cert check + dedupe
 * store — one row per sale, keyed to the sealed item, never blended
 * with any card's series. Sealed sales are ungraded, so the cert check
 * passes them through as uncerted (no cert to check) and the scope is
 * always "sealed".
 */
export async function ingestEbaySalesForSealed(
  product: SealedProduct,
  deps: { fetchSold?: typeof fetchSoldComps; store?: typeof storeCanonicalSales; certDeps?: CertCheckDeps } = {},
): Promise<EbayIngestCounts> {
  const fetchSold = deps.fetchSold ?? fetchSoldComps;
  const result = await fetchSold(buildSealedSoldQuery(product), EBAY_COLLECTOR_LIMIT).catch(() => ({ configured: false as const }));
  if (!result.configured) return { stored: 0, dropped: 0, walled: false, configured: false, newestSoldAt: null };
  const sales = result.items
    .map((item) => canonicalSaleFromSold(item, null))
    .filter((sale): sale is CanonicalSale => sale !== null);
  const checked = await certCheckSales(sales, deps.certDeps).catch(() => ({
    kept: sales,
    dropped: 0,
    verified: 0,
    uncerted: 0,
    unverified: 0,
  }));
  const key = printKey(product.id, SEALED_PRINT_SLUG);
  const store = deps.store ?? storeCanonicalSales;
  const stored = await store(key, SEALED_GRADE_SCOPE, product.id, checked.kept).catch(() => ({ stored: 0, dropped: checked.kept.length, perSource: {} }));
  return { stored: stored.stored, dropped: stored.dropped + checked.dropped, walled: result.walled ?? false, configured: true, newestSoldAt: newestSoldAtSeen(sales.map((sale) => sale.soldAt)) };
}

/**
 * The batch queue for one refresh run (slice 3c): the global
 * heat-ranked queue from batch-queue.ts, or a prebuilt queue
 * passed by a test / future caller. The live queue is loaded
 * fresh per run — favorites + recorded-sale velocity + watches +
 * wiis risers, heat-ordered, watermarked — never the old
 * favorites-only 200-print cap.
 */
export type BatchQueueRefreshDeps = {
  /** Prebuilt queue — when absent, the live global queue is loaded. */
  queue?: QueuedSeries[];
  /** Override for tests — defaults to the live queue loader. */
  loadQueue?: () => Promise<QueuedSeries[]>;
};

/** The hottest due series that is a card (not sealed) — the free lane and the house legs are card-only. */
function nextDueCardSeries(queue: QueuedSeries[]): QueuedSeries | undefined {
  return queue.find((series) => series.due && !findSealedProduct(series.cardId));
}

/**
 * Stamp the watermark after a series was fetched — best-effort,
 * never fails the tick. This is the write that stops the next
 * tick re-fetching the same series: without it the free-lane
 * ticks re-fetch the heat-top series every 15 minutes, because
 * nothing else records that the fetch happened.
 */
async function stampWatermark(series: QueuedSeries, newestSoldAt: string | null): Promise<void> {
  await recordSeriesRefresh(seriesKeyFor(series.key, series.gradeScope), { tier: series.tier, lastSoldAtSeen: newestSoldAt }).catch(() => undefined);
}

export type HouseRefreshSummary = {
  refreshed: number;
  skipped: number;
  counts: HouseIngestCounts;
  /** Keys-or-cut: "missing" while COMPSAPI_KEY and REEFAPI_KEY are both absent from Vercel — the legs stay off and no queue slot is spent. */
  houseKeys: "configured" | "missing";
  seriesKey: string | null;
};

const EMPTY_HOUSE_COUNTS: HouseIngestCounts = { goldin: 0, fanatics: 0, heritage: 0, dropped: 0, newestSoldAt: null };

/**
 * The daily house-sales import (slice 3c): at most ONE series per
 * run, the hottest DUE series on the global heat-ranked queue —
 * not the old favorites-only rotation. The CompsAPI Free plan is
 * 100 requests/month shared with /popcount (2 requests per uncached
 * pop), so one series a day (2 CompsAPI calls + 1 ReefAPI 130point
 * call at 5 credits from the 1,000-credit free pool) is the budget.
 *
 * Keys-or-cut: with neither COMPSAPI_KEY nor REEFAPI_KEY in
 * Vercel (the live state — checked Dec 26 ~01:12 UTC, names
 * only), the legs stay OFF and the run answers houseKeys
 * "missing" without spending a queue slot or a fetch. The batch
 * work does not block on the keys.
 */
export async function refreshHouseSalesForFavorites(
  deps: HouseSalesDeps & { store?: typeof storeCanonicalSales; certDeps?: CertCheckDeps } & BatchQueueRefreshDeps & {
    houseKeysConfigured?: () => boolean;
  } = {},
): Promise<HouseRefreshSummary> {
  const keysConfigured = (deps.houseKeysConfigured ?? houseKeysConfigured)();
  const queue = deps.queue ?? (await (deps.loadQueue ?? loadBatchQueue)());
  if (!keysConfigured) {
    return { refreshed: 0, skipped: queue.length, counts: EMPTY_HOUSE_COUNTS, houseKeys: "missing", seriesKey: null };
  }
  const target = nextDueCardSeries(queue);
  if (!target) return { refreshed: 0, skipped: queue.length, counts: EMPTY_HOUSE_COUNTS, houseKeys: "configured", seriesKey: null };
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === target.cardId);
  if (!card) return { refreshed: 0, skipped: queue.length, counts: EMPTY_HOUSE_COUNTS, houseKeys: "configured", seriesKey: null };
  const counts = await ingestHouseSalesForCard(toPublic(catalog, card), target.printSlug, target.grade, deps);
  await stampWatermark(target, counts.newestSoldAt);
  return { refreshed: 1, skipped: queue.length - 1, counts, houseKeys: "configured", seriesKey: seriesKeyFor(target.key, target.gradeScope) };
}

/** One free-lane fetch for one card + grade, normalized and stored. */
export type FreeLaneIngestCounts = EbayIngestCounts & { perSource?: FreeLaneResult["perSource"] };

/**
 * The free-lane eBay collector (slice 2, spec §34.1): one
 * fetchFreeLaneSeries call for one card + grade scope — public sold
 * pages + free aggregators, $0, no quota — stored through the same
 * normalizer / cert check / dedupe path the SoldComps leg uses.
 * Provenance is 'collector' (the adapter sets it explicitly). A
 * walled run stores nothing and reports walled:true; the next run
 * resumes, never hammering. This is the SHARED ingest the on-demand
 * slice will call too — it takes the same (card, print, grade) and
 * funnels through storeCanonicalSales, nothing else.
 */
export async function ingestFreeLaneSalesForCard(
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade,
  deps: { fetchFreeLane?: typeof fetchFreeLaneSeries; store?: typeof storeCanonicalSales; certDeps?: CertCheckDeps; freeLaneDeps?: FreeLaneDeps } = {},
): Promise<FreeLaneIngestCounts> {
  const fetchFreeLane = deps.fetchFreeLane ?? fetchFreeLaneSeries;
  const result = await fetchFreeLane(card, printSlug, grade, deps.freeLaneDeps).catch(() => ({ sales: [], perSource: [], walled: false }) as FreeLaneResult);
  const checked = await certCheckSales(result.sales, deps.certDeps).catch(() => ({
    kept: result.sales,
    dropped: 0,
    verified: 0,
    uncerted: 0,
    unverified: 0,
  }));
  const scope = gradeScope(grade);
  const key = printKey(card.id, printSlug ?? "normal");
  const store = deps.store ?? storeCanonicalSales;
  const stored = await store(key, scope, card.id, checked.kept).catch(() => ({ stored: 0, dropped: checked.kept.length, perSource: {} }));
  return { stored: stored.stored, dropped: stored.dropped + checked.dropped, walled: result.walled, configured: true, perSource: result.perSource, newestSoldAt: newestSoldAtSeen(result.sales.map((sale) => sale.soldAt)) };
}

export type EbayRefreshSummary = {
  refreshed: number;
  skipped: number;
  counts: EbayIngestCounts;
  seriesKey: string | null;
};

/**
 * The eBay-sales import, driven by the 15-minute sales-poll's
 * daily SoldComps slot (slice 3c): at most ONE series per slot
 * run, the hottest DUE series on the global heat-ranked queue.
 * SoldComps is 2,000 credits/month (20/search + 1/sale), so one
 * search/day at ~30 credits (~900/month) sits inside the free
 * tier — no budget probe (slice 1's 100-credit guard was built
 * on a conflated quota and reverted by PR #153). The free lane
 * may already have covered the series (the watermark is shared,
 * so a series the free lane fetched today is never the slot's
 * target). A walled run stores nothing and reports walled:true;
 * the next run resumes, never hammering eBay.
 */
export async function refreshEbaySalesForFavorites(
  deps: { fetchSold?: typeof fetchSoldComps; store?: typeof storeCanonicalSales; certDeps?: CertCheckDeps } & BatchQueueRefreshDeps = {},
): Promise<EbayRefreshSummary> {
  const empty: EbayIngestCounts = { stored: 0, dropped: 0, walled: false, configured: true, newestSoldAt: null };
  const queue = deps.queue ?? (await (deps.loadQueue ?? loadBatchQueue)());
  const target = nextDueSeries(queue);
  if (!target) return { refreshed: 0, skipped: queue.length, counts: empty, seriesKey: null };
  const catalog = getCatalog();
  // A sealed favorite refreshes through the sealed collector — same
  // SoldComps budget slot, same heat order, keyed to the product.
  const sealed = findSealedProduct(target.cardId);
  if (sealed) {
    const counts = await ingestEbaySalesForSealed(sealed, deps);
    await stampWatermark(target, counts.newestSoldAt);
    return { refreshed: 1, skipped: queue.length - 1, counts, seriesKey: seriesKeyFor(target.key, target.gradeScope) };
  }
  const card = catalog.cards.find((entry) => entry.id === target.cardId);
  if (!card) return { refreshed: 0, skipped: queue.length, counts: empty, seriesKey: null };
  const counts = await ingestEbaySalesForCard(toPublic(catalog, card), target.printSlug, target.grade, deps);
  await stampWatermark(target, counts.newestSoldAt);
  return { refreshed: 1, skipped: queue.length - 1, counts, seriesKey: seriesKeyFor(target.key, target.gradeScope) };
}

/**
 * The free-lane eBay-sales import, driven by the 15-minute
 * sales-poll's 95 non-SoldComps ticks (slice 3c): at most ONE
 * series per tick, the hottest DUE series on the global
 * heat-ranked queue. $0 per tick, no quota: this is what makes
 * continuous every-card coverage arithmetically possible.
 *
 * The watermark is what makes this a queue instead of a loop:
 * the old "refreshed today" guard read price_history, which the
 * free lane never writes, so the same heat-top series was
 * re-fetched every 15 minutes. Now each tick stamps the
 * watermark, and the series is not due again until its cadence
 * tier's interval passes (hot daily, warm weekly, cold/tail
 * monthly). A sealed series is left to the SoldComps slot (the
 * free lane is card-only) WITHOUT consuming the tick's pick — a
 * sealed heat-top series used to block every free-lane tick. A
 * walled run stores nothing and reports walled:true; the next
 * tick resumes.
 *
 * Slice 3a shares the on-demand 12h cooldown with this worker: a
 * series fetched on-demand (the queue row's last attempt) is
 * skipped by the next batch tick even across midnight, where the
 * day-granularity latestDay check alone would miss a 23:00
 * on-demand fetch at 01:00. The one-series-per-tick budget is
 * unchanged.
 */
export async function refreshFreeLaneSalesForFavorites(
  deps: {
    fetchFreeLane?: typeof fetchFreeLaneSeries;
    store?: typeof storeCanonicalSales;
    certDeps?: CertCheckDeps;
    freeLaneDeps?: FreeLaneDeps;
    /** Test seam: last on-demand attempt per "key::scope", instead of reading the queue table. */
    onDemandAttempts?: (keys: string[]) => Promise<Map<string, string | null>>;
    /** Test seam: "now" for the 12h cooldown. */
    now?: () => Date;
  } & BatchQueueRefreshDeps = {},
): Promise<EbayRefreshSummary> {
  const empty: EbayIngestCounts = { stored: 0, dropped: 0, walled: false, configured: true, newestSoldAt: null };
  const queue = deps.queue ?? (await (deps.loadQueue ?? loadBatchQueue)());
  const dueCards = queue.filter((series) => series.due && !findSealedProduct(series.cardId));
  if (dueCards.length === 0) return { refreshed: 0, skipped: queue.length, counts: empty, seriesKey: null };
  // Shared 12h cooldown (slice 3a): drop any due series fetched
  // on-demand within the last 12 hours — the queue row's last
  // attempt — before taking the heat-top pick, so the batch tick
  // never re-spends a tick the on-demand drain just covered.
  const attempts = await (deps.onDemandAttempts ?? getOnDemandLastAttempts)(
    dueCards.map((series) => `${series.key}::${series.gradeScope}`),
  ).catch(() => new Map<string, string | null>());
  const now = deps.now?.() ?? new Date();
  const target = dueCards.find((series) => !isWithinCooldown(attempts.get(`${series.key}::${series.gradeScope}`) ?? null, now));
  if (!target) return { refreshed: 0, skipped: queue.length, counts: empty, seriesKey: null };
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === target.cardId);
  if (!card) return { refreshed: 0, skipped: queue.length, counts: empty, seriesKey: null };
  const counts = await ingestFreeLaneSalesForCard(toPublic(catalog, card), target.printSlug, target.grade, deps);
  await stampWatermark(target, counts.newestSoldAt);
  return { refreshed: 1, skipped: queue.length - 1, counts, seriesKey: seriesKeyFor(target.key, target.gradeScope) };
}

/** One drained on-demand entry: 0 when the queue is empty, 1 when an entry was claimed (even when it failed). */
export type OnDemandDrainResult = {
  drained: 0 | 1;
  /** Rows the drain stored, when it ran a fetch. */
  stored?: number;
  /** True when the drain stored nothing and the series has no stored rows — the batch SoldComps slot is the only fill left. */
  gap?: boolean;
  failed?: boolean;
  reason?: "unknown-card" | "sealed" | "error";
};

/**
 * The on-demand drain (slice 3a): claim one pending queue entry and
 * fetch it through the free lane, aggregators only
 * (ON_DEMAND_SOURCES — the eBay public-page lane is batch-only).
 * Never throws: an empty queue drains 0, a missing card or a sealed
 * product fails the row without a fetch call, and a throwing fetch
 * burns one of the row's three attempts. The 12:00 UTC SoldComps
 * slot is untouched — this never spends SoldComps.
 */
export async function drainOnDemandQueue(
  deps: {
    fetchFreeLane?: typeof fetchFreeLaneSeries;
    store?: typeof storeCanonicalSales;
    certDeps?: CertCheckDeps;
    freeLaneDeps?: FreeLaneDeps;
    /** Test seam: catalog, instead of reading the files. */
    getCatalogFn?: typeof getCatalog;
    /** On-demand queue/database seams (query, tx, now, stored-price reads). */
    onDemand?: OnDemandDeps;
  } = {},
): Promise<OnDemandDrainResult> {
  const onDemand = deps.onDemand ?? {};
  const entry = await claimNextOnDemandEntry(onDemand);
  if (!entry) return { drained: 0 };
  const catalog = (deps.getCatalogFn ?? getCatalog)();
  // A sealed id is a known product, not an unknown card — report it
  // as sealed so the row fails for the right reason.
  const sealed = findSealedProduct(entry.cardId);
  const card = sealed ? null : catalog.cards.find((candidate) => candidate.id === entry.cardId);
  if (!card) {
    await markOnDemandFailed(entry, onDemand);
    return { drained: 1, failed: true, reason: sealed ? "sealed" : "unknown-card" };
  }
  try {
    const counts = await ingestFreeLaneSalesForCard(toPublic(catalog, card), entry.printSlug, soldGradeFromScope(entry.gradeScope), {
      fetchFreeLane: deps.fetchFreeLane,
      store: deps.store,
      certDeps: deps.certDeps,
      freeLaneDeps: { ...(deps.freeLaneDeps ?? {}), sources: ON_DEMAND_SOURCES },
    });
    const prices = await (onDemand.getStoredPrices ?? getStoredPrices)(entry.printKey, entry.gradeScope).catch(() => []);
    const stats = quartileStats(prices);
    await recordOnDemandAttempt(
      entry,
      {
        stored: counts.stored,
        medianCents: stats?.median ?? null,
        p25Cents: stats?.p25 ?? null,
        p75Cents: stats?.p75 ?? null,
        saleCount: stats?.count ?? 0,
      },
      onDemand,
    );
    return { drained: 1, stored: counts.stored, gap: counts.stored === 0 && (stats?.count ?? 0) === 0 };
  } catch {
    await failOnDemandAttempt(entry, onDemand).catch(() => undefined);
    return { drained: 1, failed: true, reason: "error" };
  }
}

/** The comp summary for one print + grade scope, from stored rows only — the same rows the chart draws. The window runs three years back (§34.5). */
export async function compSummaryForPrint(printKeyValue: string, scope: string, days = COMP_WINDOW_DAYS, asOf = new Date()): Promise<CompSummary | null> {
  const rows = await getPriceSales(printKeyValue, scope, days).catch(() => []);
  const inputs = rows.map((row) => compInputFromRow(row)).filter((input): input is NonNullable<typeof input> => input !== null);
  const summary = compSummary(inputs, scope, asOf, days);
  return summary.saleCount === 0 ? null : summary;
}
