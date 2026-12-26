import { getCatalog, toPublic } from "./catalog";
import { COMP_WINDOW_DAYS } from "./comp-engine";
import { orderSeriesByHeat, SOLD_COMPS_REFRESH_PRICES_SHARE, type HeatSignal } from "./collector-rules";
import { listAllInBucket, type CollectionEntry } from "./collection-store";
import { DatabaseUnavailableError, dbOne, dbQuery, isDbNotSetupError } from "./db";
import { ebaySoldItemUrl } from "./ebay-links";
import { finishTwins } from "./facts";
import { finishOf } from "./format";
import { DEFAULT_PAGE_SIZE, pageMath } from "./listing-filters";
import { parsePrintKey, printKey } from "./prints";
import { buildSoldQuery, fetchSoldComps, soldCompsConfigured, type SoldGrade, type SoldSale } from "./soldcomps";
import { buildSealedSoldQuery, findSealedProduct, SEALED_GRADE_SCOPE, SEALED_PRINT_SLUG, type SealedProduct } from "./sealed";
import type { PublicCard } from "./types";

/**
 * Price history: one cached row per print per grade scope per day
 * (db/migrations/002 + 012). The daily cron refreshes favorited prints;
 * the card page reads only this cache and never calls SoldComps live. One
 * fetch per favorited (print, grade) series per day maximum — a row for
 * today short-circuits the fetch.
 *
 * A grade scope is 'raw', or '<COMPANY>-<grade>' (e.g. 'PSA-8'). It is a
 * column, not part of the print key: the key `<cardId>::<slug>` is parsed
 * elsewhere (parsePrintKey), so munging it would break callers. A print
 * favorited raw and graded gets one series per scope. Individual sales
 * live in price_sales (migration 012), deduped by eBay item id, and the
 * chart draws them as dots over the median line.
 *
 * Until migration 012 is applied, reads fall back to the legacy
 * grade-less queries (every row reads as the 'raw' series) and writes
 * are skipped, so the site keeps working between merge and migration.
 */

export type PriceHistoryRow = {
  printKey: string;
  /** YYYY-MM-DD (UTC). */
  day: string;
  medianCents: number;
  p25Cents: number | null;
  p75Cents: number | null;
  saleCount: number;
  source: string;
  fetchedAt: string;
};

const ROW_COLS = [
  'print_key AS "printKey"',
  `to_char(day, 'YYYY-MM-DD') AS day`,
  'median_cents AS "medianCents"',
  'p25_cents AS "p25Cents"',
  'p75_cents AS "p75Cents"',
  'sale_count AS "saleCount"',
  "source",
  `to_char(fetched_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "fetchedAt"`,
].join(", ");

/** Today's date in UTC, YYYY-MM-DD — the `day` a refresh writes. */
export function todayString(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Grade scopes live in grade-scope.ts (pure, no database) so client
 * components can use them without pulling this server module into the
 * browser bundle. Imported for use below and re-exported so every
 * existing importer keeps working.
 */
import { gradeScope, gradeScopeLabel, sortGradeScopes } from "./grade-scope";
export { gradeScope, gradeScopeLabel, sortGradeScopes };

/** Short chart label for a YYYY-MM-DD day: "2026-12-02" -> "Dec 2". */
export function shortDayLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
}

/**
 * Cached history for one print + grade scope, oldest first. Days caps
 * the window (default 3 years, §34.5) and returns the most recent days.
 * An unconfigured database answers [] — the card page shows
 * its empty state instead of a setup notice. Before migration 012 the
 * grade_scope column does not exist: the query falls back to the legacy
 * grade-less read and every row counts as the 'raw' series.
 */
export async function getPriceHistory(key: string, scope: string = "raw", days = COMP_WINDOW_DAYS): Promise<PriceHistoryRow[]> {
  try {
    const limit = Math.max(1, Math.min(COMP_WINDOW_DAYS, Math.floor(days) || COMP_WINDOW_DAYS));
    return await dbQuery<PriceHistoryRow>(
      `SELECT ${ROW_COLS} FROM (
         SELECT * FROM price_history WHERE print_key = $1 AND grade_scope = $2 ORDER BY day DESC LIMIT $3
       ) recent ORDER BY day ASC`,
      [key, scope, limit],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) return getLegacyPriceHistory(key, days);
    throw error;
  }
}

/** Legacy read for a pre-012 database: no grade_scope column, all rows are 'raw'. */
async function getLegacyPriceHistory(key: string, days = COMP_WINDOW_DAYS): Promise<PriceHistoryRow[]> {
  try {
    const limit = Math.max(1, Math.min(COMP_WINDOW_DAYS, Math.floor(days) || COMP_WINDOW_DAYS));
    return await dbQuery<PriceHistoryRow>(
      `SELECT ${ROW_COLS} FROM (
         SELECT * FROM price_history WHERE print_key = $1 ORDER BY day DESC LIMIT $2
       ) recent ORDER BY day ASC`,
      [key, limit],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** The newest cached row for one print + grade scope, or null. Unconfigured database answers null. */
export async function getLatestSold(key: string, scope: string = "raw"): Promise<PriceHistoryRow | null> {
  try {
    return await dbOne<PriceHistoryRow>(
      `SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND grade_scope = $2 ORDER BY day DESC LIMIT 1`,
      [key, scope],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return null;
    if (isDbNotSetupError(error)) {
      try {
        return await dbOne<PriceHistoryRow>(`SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 ORDER BY day DESC LIMIT 1`, [key]);
      } catch (fallbackError) {
        if (fallbackError instanceof DatabaseUnavailableError) return null;
        if (isDbNotSetupError(fallbackError)) return null;
        throw fallbackError;
      }
    }
    throw error;
  }
}

export type PriceSaleRow = {
  itemId: string;
  printKey: string;
  gradeScope: string;
  cardId: string;
  priceCents: number;
  /** ISO date/time the sale happened, or null when SoldComps gave none. */
  soldAt: string | null;
  marketplace: string;
  source: string;
  url: string | null;
  title: string;
  /** Set by the database on read; absent on a row built for insert. */
  fetchedAt?: string;
  /** All-in buyer premium, cents — migration 025 (slice 18). Null on pre-025 rows and when the house never published one. */
  buyerPremiumCents?: number | null;
  /** Hammer price before any premium, cents — null when the house never published one (Heritage via 130point). */
  hammerPriceCents?: number | null;
  /** Bids on the lot, or null when the source gave none. */
  bidCount?: number | null;
  /** Slab cert number, or null — never invented (Goldin and Heritage rows are always uncerted). */
  certNumber?: string | null;
  /** AUCTION / FIXED_PRICE / best_offer_accepted ..., or null. */
  saleType?: string | null;
  /** Raw condition label (NM/LP/MP/HP/DMG) on ungraded rows, or null. */
  conditionRaw?: string | null;
  /**
   * Slice 18B (§34.3, migration 033): explicit officiated status —
   * true only when the cert check passed. Null on pre-033 rows, which
   * readers treat as unverified.
   */
  verified?: boolean | null;
  /** Slice 18B (migration 033): marketplace-native id (eBay item id). Null on pre-033 rows. */
  sourceItemId?: string | null;
  /**
   * Slice 18C (§34.7, migration 035): where the sale came from —
   * 'collector' for every API/collector row, 'chat-seeded' for rows
   * loaded from Dan's chat history. Null on pre-035 rows, which
   * readers treat as 'collector'.
   */
  provenance?: string | null;
};

export const PRICE_SALE_COLS = [
  'item_id AS "itemId"',
  'print_key AS "printKey"',
  'grade_scope AS "gradeScope"',
  'card_id AS "cardId"',
  'price_cents AS "priceCents"',
  `to_char(sold_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "soldAt"`,
  "marketplace",
  "source",
  "url",
  "title",
  `to_char(fetched_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "fetchedAt"`,
  'buyer_premium_cents AS "buyerPremiumCents"',
  'hammer_price_cents AS "hammerPriceCents"',
  'bid_count AS "bidCount"',
  'cert_number AS "certNumber"',
  'sale_type AS "saleType"',
  'condition_raw AS "conditionRaw"',
  'verified AS "verified"',
  'source_item_id AS "sourceItemId"',
  'provenance AS "provenance"',
].join(", ");

const SALE_COLS = PRICE_SALE_COLS;

/** The 012 column list, for a pre-025 database: the new fields read as null instead of failing the chart. */
export const PRICE_SALE_COLS_LEGACY = [
  'item_id AS "itemId"',
  'print_key AS "printKey"',
  'grade_scope AS "gradeScope"',
  'card_id AS "cardId"',
  'price_cents AS "priceCents"',
  `to_char(sold_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "soldAt"`,
  "marketplace",
  "source",
  "url",
  "title",
  `to_char(fetched_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "fetchedAt"`,
  "NULL AS \"buyerPremiumCents\"",
  "NULL AS \"hammerPriceCents\"",
  "NULL AS \"bidCount\"",
  "NULL AS \"certNumber\"",
  "NULL AS \"saleType\"",
  "NULL AS \"conditionRaw\"",
  "NULL AS \"verified\"",
  "NULL AS \"sourceItemId\"",
  "NULL AS \"provenance\"",
].join(", ");

const SALE_COLS_LEGACY = PRICE_SALE_COLS_LEGACY;

/**
 * Pure: one SoldComps sale mapped onto a price_sales row, or null when
 * the sale cannot be stored — flagged junk (lot, replica, outlier),
 * no price, or no item id to dedupe on. An unparseable sold date is
 * kept as null rather than dropping the sale: the chart skips dateless
 * dots, but the row is still evidence a sale happened at that price.
 */
export function saleRowFromSold(
  item: SoldSale,
  printKeyValue: string,
  scope: string,
  cardId: string,
  marketplace = "ebay",
  source = "soldcomps",
): PriceSaleRow | null {
  if (!item.itemId || item.priceCents == null || item.flags.length > 0) return null;
  const soldAt = item.soldAt && Number.isFinite(Date.parse(item.soldAt)) ? item.soldAt : null;
  return {
    itemId: item.itemId,
    printKey: printKeyValue,
    gradeScope: scope,
    cardId,
    priceCents: item.priceCents,
    soldAt,
    marketplace,
    source,
    url: ebaySoldItemUrl(item.url),
    title: item.title,
    // Slice 18B (migration 033): an eBay sale carries no cert through
    // SoldComps, so it lands unverified with its native item id as the
    // dedupe key — never auto-verified, never inventing a cert.
    verified: false,
    sourceItemId: item.itemId,
  };
}

/**
 * Store fetched sales for one print + grade scope, deduped by item id —
 * a sale already stored (from the cron or from /lastsold) is skipped, so
 * the same fetch run twice never double-counts. Returns how many rows
 * were newly inserted. A missing price_sales table (migration 012 not
 * applied yet) stores nothing and returns 0 instead of failing the
 * caller; the fetch that produced the rows already succeeded. Slice
 * 18B: rows also carry verified + source_item_id (migration 033);
 * on a pre-033 database the insert falls back to the 012 columns.
 */
export async function storeSales(
  printKeyValue: string,
  scope: string,
  cardId: string,
  items: SoldSale[],
  marketplace = "ebay",
  source = "soldcomps",
): Promise<number> {
  const rows = items
    .map((item) => saleRowFromSold(item, printKeyValue, scope, cardId, marketplace, source))
    .filter((row): row is PriceSaleRow => row !== null);
  if (rows.length === 0) return 0;
  const attempt = async (cols: readonly string[]): Promise<number> => {
    const placeholders: string[] = [];
    const params: unknown[] = [];
    rows.forEach((row, index) => {
      const base = index * cols.length;
      placeholders.push(`(${cols.map((_, offset) => `$${base + offset + 1}`).join(", ")})`);
      params.push(
        ...cols.map((col) => {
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
            case "verified":
              return row.verified ?? false;
            case "source_item_id":
              return row.sourceItemId ?? row.itemId;
            default:
              return null;
          }
        }),
      );
    });
    // Bare ON CONFLICT DO NOTHING: either the item_id primary key or
    // the (source, source_item_id) unique index dedupes silently, so
    // the same sale from two collectors still lands as one row.
    const inserted = await dbQuery<{ item_id: string }>(
      `INSERT INTO price_sales (${cols.join(", ")})
       VALUES ${placeholders.join(", ")} ON CONFLICT DO NOTHING RETURNING item_id`,
      params,
    );
    return inserted.length;
  };
  try {
    return await attempt(["item_id", "print_key", "grade_scope", "card_id", "price_cents", "sold_at", "marketplace", "source", "url", "title", "verified", "source_item_id"]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return 0;
    if (isDbNotSetupError(error)) {
      const code = (error as { code?: unknown }).code;
      if (code === "42703") {
        try {
          return await attempt(["item_id", "print_key", "grade_scope", "card_id", "price_cents", "sold_at", "marketplace", "source", "url", "title"]);
        } catch (fallbackError) {
          if (fallbackError instanceof DatabaseUnavailableError) return 0;
          if (isDbNotSetupError(fallbackError)) return 0;
          throw fallbackError;
        }
      }
      return 0;
    }
    throw error;
  }
}

/**
 * Finish-twin fallback keys for a sales lookup (Skyridge Umbreon,
 * Dec 25 2026): the price feed reports a `holofoil` variant for the
 * non-holo catalog card (ecard3-32) with no price and no product URL,
 * while the real holo print is the sibling card ecard3-H30 — whose
 * only feed variant slugs to `normal`, which is also the slug the
 * seed collectors store under. An exact print-key lookup therefore
 * misses even though the sales are stored. When the requested card's
 * own rarity cannot be the print for the requested finish, the print
 * lives on the finish-twin sibling, so the lookup retries there.
 *
 * Never blends distinct prints: the gate is the card's own rarity
 * (a Rare Holo card covers its own holo — Dragonite #9 never falls
 * back to #43), the twin must be the print for that finish (a holo
 * twin for a holo request, a non-holo twin for a reverse request —
 * H-cards have no reverse holo), the grade scope is never relaxed,
 * and the fallback only fires when the exact key has zero rows.
 * A `normal` request never falls back: the card's own print is
 * itself, and the twin's `::normal` rows would be a different print.
 */
export function twinSalesKeys(
  printKeyValue: string,
  cards: ReadonlyArray<{ id: string; set: string; name: string; rarity?: string | null }>,
): string[] {
  const parsed = parsePrintKey(printKeyValue);
  if (!parsed) return [];
  const finish = finishOf(parsed.slug);
  if (finish !== "holo" && finish !== "reverse") return [];
  const card = cards.find((entry) => entry.id === parsed.cardId);
  if (!card) return [];
  const isHoloCard = /holo/i.test(card.rarity ?? "");
  // The card itself is the print for this finish — no fallback.
  if (finish === "holo" && isHoloCard) return [];
  if (finish === "reverse" && !isHoloCard) return [];
  const twins = cards.filter(
    (entry) =>
      entry.id !== card.id &&
      entry.set === card.set &&
      entry.name.toLowerCase() === card.name.toLowerCase() &&
      finishTwins(card.rarity ?? "", entry.rarity ?? "") &&
      (finish === "holo"
        ? /holo/i.test(entry.rarity ?? "") && !/reverse/i.test(entry.rarity ?? "")
        : !/holo/i.test(entry.rarity ?? "")),
  );
  const keys: string[] = [];
  for (const twin of twins) {
    const sameSlug = printKey(twin.id, parsed.slug);
    if (sameSlug !== printKeyValue && !keys.includes(sameSlug)) keys.push(sameSlug);
    // A holo-only twin files its only print under `normal` (its sole
    // feed variant), so a holo request retries there too.
    if (finish === "holo") {
      const base = printKey(twin.id, "normal");
      if (!keys.includes(base)) keys.push(base);
    }
  }
  return keys;
}

/** One price_sales read for one exact print key + grade scope. A missing table (migration 012 not applied yet) answers []. On a pre-025 database the new columns read as null (legacy select) instead of failing the chart until Dan pastes migration 025. */
async function fetchSales(key: string, scope: string, window: number): Promise<PriceSaleRow[]> {
  try {
    return await dbQuery<PriceSaleRow>(
      `SELECT ${SALE_COLS} FROM price_sales
        WHERE print_key = $1 AND grade_scope = $2
          AND (sold_at IS NULL OR sold_at >= now() - ($3 || ' days')::interval)
        ORDER BY sold_at ASC NULLS LAST, fetched_at ASC`,
      [key, scope, String(window)],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) {
      // A 42703 (missing column) means pre-025: retry with the legacy
      // columns. A 42P01 (missing table) means pre-012: no sales yet.
      const code = (error as { code?: unknown }).code;
      if (code === "42703") {
        try {
          return await dbQuery<PriceSaleRow>(
            `SELECT ${SALE_COLS_LEGACY} FROM price_sales
              WHERE print_key = $1 AND grade_scope = $2
                AND (sold_at IS NULL OR sold_at >= now() - ($3 || ' days')::interval)
              ORDER BY sold_at ASC NULLS LAST, fetched_at ASC`,
            [key, scope, String(window)],
          );
        } catch (fallbackError) {
          if (fallbackError instanceof DatabaseUnavailableError) return [];
          if (isDbNotSetupError(fallbackError)) return [];
          throw fallbackError;
        }
      }
      return [];
    }
    throw error;
  }
}

/**
 * Stored individual sales for one print + grade scope, oldest first,
 * within the last `days` days (default 3 years, §34.5). Dateless rows are included —
 * the chart skips them as dots, but callers that count sales may want
 * them. A missing table (migration 012 not applied yet) answers [].
 * On a pre-025 database the new columns read as null (legacy select)
 * instead of failing the chart until Dan pastes migration 025.
 * On an exact miss, retries the finish-twin keys (twinSalesKeys) —
 * the print may live on the sibling card, as Skyridge Umbreon H30
 * does for the 32/144 page's holo finish.
 * Before the twins, a holo-finish request retries the card's own
 * `::normal` print — but only when that is the card's ONLY recorded
 * print key. A holo-only card (Giratina LV.X DP38, Gold Star Espeon
 * pop5-16) files its only print under `normal` while the page asks
 * for the feed's `holo` slug; a card with rows under two slugs has
 * two prints with recorded sales and is never blended.
 */
/**
 * The distinct print keys ever recorded for one card, fail-soft [].
 * price_sales.card_id is NOT NULL (migration 012) with an index on
 * (card_id, grade_scope, sold_at), so this is one indexed read. A
 * missing table/column answers [] instead of failing the page.
 */
async function recordedPrintKeys(cardId: string): Promise<string[]> {
  try {
    const rows = await dbQuery<{ print_key: string }>(
      `SELECT DISTINCT print_key FROM price_sales WHERE card_id = $1`,
      [cardId],
    );
    return rows
      .map((row) => row.print_key)
      .filter((key): key is string => typeof key === "string" && key.length > 0);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Pure decision for the same-card base fallback: given the requested
 * print key and the card's recorded print keys, return the `::normal`
 * key to retry, or null. Only fires for a holo-finish request whose
 * card has exactly one recorded print key, and that key is `::normal`.
 * Reverse-holo requests never fall back (a different print more
 * often), and a card with two recorded slugs never blends prints.
 */
export function sameCardBaseKey(printKeyValue: string, recordedKeys: string[]): string | null {
  const parsed = parsePrintKey(printKeyValue);
  if (!parsed) return null;
  if (finishOf(parsed.slug) !== "holo") return null;
  const base = printKey(parsed.cardId, "normal");
  if (base === printKeyValue) return null;
  if (recordedKeys.length === 1 && recordedKeys[0] === base) return base;
  return null;
}

export async function getPriceSales(key: string, scope: string = "raw", days = COMP_WINDOW_DAYS): Promise<PriceSaleRow[]> {
  const window = Math.max(1, Math.min(COMP_WINDOW_DAYS, Math.floor(days) || COMP_WINDOW_DAYS));
  const rows = await fetchSales(key, scope, window);
  if (rows.length > 0) return rows;
  // Same-card base fallback: a holo-only card files its only print
  // under `::normal` while the page asks for the feed's `::holo`
  // slug. Retry `::normal` only when it is the card's only recorded
  // print key — distinct prints are never blended.
  const parsed = parsePrintKey(key);
  if (parsed && finishOf(parsed.slug) === "holo") {
    const baseKey = sameCardBaseKey(key, await recordedPrintKeys(parsed.cardId));
    if (baseKey) {
      const baseRows = await fetchSales(baseKey, scope, window);
      if (baseRows.length > 0) return baseRows;
    }
  }
  let cards: ReadonlyArray<{ id: string; set: string; name: string; rarity?: string | null }>;
  try {
    cards = getCatalog().cards;
  } catch {
    return [];
  }
  for (const twinKey of twinSalesKeys(key, cards)) {
    const twinRows = await fetchSales(twinKey, scope, window);
    if (twinRows.length > 0) return twinRows;
  }
  return [];
}

/**
 * Slice 18C (§34.7): the previous sale for a card+grade — the newest
 * stored row other than the sale named by `newestItemId`. Slice 22's
 * sale notifications show this row next to a new sale, so a buyer
 * sees the increase vs decrease at a glance. A missing table, a
 * missing database, or a lone sale answers null instead of failing.
 * On a pre-025 database the new columns read as null (legacy select).
 */
export async function getPreviousSale(printKeyValue: string, scope: string, newestItemId: string | null): Promise<PriceSaleRow | null> {
  const where = newestItemId == null ? "" : "AND item_id <> $3";
  const params = newestItemId == null ? [printKeyValue, scope] : [printKeyValue, scope, newestItemId];
  try {
    return await dbOne<PriceSaleRow>(
      `SELECT ${SALE_COLS} FROM price_sales
        WHERE print_key = $1 AND grade_scope = $2 ${where}
        ORDER BY sold_at DESC NULLS LAST, fetched_at DESC LIMIT 1`,
      params,
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return null;
    if (isDbNotSetupError(error)) {
      const code = (error as { code?: unknown }).code;
      if (code === "42703") {
        try {
          return await dbOne<PriceSaleRow>(
            `SELECT ${SALE_COLS_LEGACY} FROM price_sales
              WHERE print_key = $1 AND grade_scope = $2 ${where}
              ORDER BY sold_at DESC NULLS LAST, fetched_at DESC LIMIT 1`,
            params,
          );
        } catch (fallbackError) {
          if (fallbackError instanceof DatabaseUnavailableError) return null;
          if (isDbNotSetupError(fallbackError)) return null;
          throw fallbackError;
        }
      }
      return null;
    }
    throw error;
  }
}

/**
 * Filters for the marketplace Sold view — Charsi's own completed
 * sales. Only the filters that make sense for a finished sale:
 * card / set-year card ids (resolved from the catalog by the
 * caller), print, grade scope (or a company prefix, e.g. "PSA"),
 * price range. Type, sort and guild describe active listings and
 * have no meaning here, so they are not accepted.
 */
export type CharsiInternalSaleFilters = {
  cardId?: string;
  cardIds?: string[];
  printSlug?: string;
  /** Exact grade scope, e.g. "PSA-8" or "raw". */
  gradeScope?: string;
  /** Company prefix when no grade is given, e.g. "PSA" matches PSA-*. */
  gradeCompany?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
};

export type CharsiInternalSalesPage = {
  rows: PriceSaleRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/**
 * Charsi's own completed sales, newest first — the marketplace Sold
 * view reads this, never the orders table. A Charsi sale is a
 * price_sales row with source 'charsi_internal', written by
 * recordCharsiInternalSale from the Stripe webhook's paid gate; a
 * refund deletes it. Dedup is structural (ON CONFLICT DO NOTHING on
 * item_id), so a re-delivered webhook inserts 0 rows and a sale
 * appears exactly once. Fail-soft like the other readers: a missing
 * database or a missing table answers an empty page instead of
 * failing the marketplace.
 */
export async function getCharsiInternalSales(
  filters: CharsiInternalSaleFilters,
  page: number,
  pageSize: number,
  deps: { query?: typeof dbQuery } = {},
): Promise<CharsiInternalSalesPage> {
  const query = deps.query ?? dbQuery;
  const size = Math.max(1, Math.min(50, Math.floor(pageSize) || DEFAULT_PAGE_SIZE));
  const empty: CharsiInternalSalesPage = { rows: [], total: 0, page: 1, pageSize: size, totalPages: 1 };
  const where: string[] = ["source = 'charsi_internal'"];
  const params: unknown[] = [];
  const push = (clause: string, value: unknown) => {
    params.push(value);
    where.push(clause.replace("?", `$${params.length}`));
  };
  if (filters.cardId) push("card_id = ?", filters.cardId);
  if (filters.cardIds) push("card_id = ANY(?)", filters.cardIds);
  // print_key is "<cardId>::<slug>" — the slug is the part after the separator.
  if (filters.printSlug) push("print_key LIKE ?", `%::${filters.printSlug}`);
  if (filters.gradeScope) push("grade_scope = ?", filters.gradeScope);
  else if (filters.gradeCompany) push("grade_scope LIKE ?", `${filters.gradeCompany}-%`);
  if (filters.minPriceCents !== undefined) push("price_cents >= ?", filters.minPriceCents);
  if (filters.maxPriceCents !== undefined) push("price_cents <= ?", filters.maxPriceCents);
  const whereSql = `WHERE ${where.join(" AND ")}`;
  try {
    const countRows = await query<{ total: number }>(`SELECT COUNT(*)::int AS "total" FROM price_sales ${whereSql}`, params);
    const total = countRows[0]?.total ?? 0;
    const math = pageMath(total, page, size);
    const itemParams = [...params, math.pageSize, math.offset];
    const runRows = async (cols: string): Promise<PriceSaleRow[]> =>
      query<PriceSaleRow>(
        `SELECT ${cols} FROM price_sales ${whereSql} ORDER BY sold_at DESC NULLS LAST, fetched_at DESC LIMIT $${itemParams.length - 1} OFFSET $${itemParams.length}`,
        itemParams,
      );
    let rows: PriceSaleRow[];
    try {
      rows = await runRows(SALE_COLS);
    } catch (rowError) {
      // A pre-025 database has no buyer_premium_cents et al — read
      // the legacy columns instead of failing the page.
      if (isDbNotSetupError(rowError) && (rowError as { code?: unknown }).code === "42703") {
        rows = await runRows(SALE_COLS_LEGACY);
      } else {
        throw rowError;
      }
    }
    return { rows, total, page: math.page, pageSize: math.pageSize, totalPages: math.totalPages };
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return empty;
    if (isDbNotSetupError(error)) return empty;
    throw error;
  }
}

/**
 * The grade scopes that have any stored data for one print — from the
 * daily history rows or the individual sales — in chart-selector order.
 * A pre-012 database answers ['raw'] when the print has any history
 * row, [] otherwise; a missing database answers [].
 */
export async function listHistoryGradeScopes(key: string): Promise<string[]> {
  try {
    const rows = await dbQuery<{ scope: string }>(
      `SELECT DISTINCT grade_scope AS scope FROM price_history WHERE print_key = $1
       UNION SELECT DISTINCT grade_scope AS scope FROM price_sales WHERE print_key = $1`,
      [key],
    );
    return sortGradeScopes(rows.map((row) => row.scope).filter(Boolean));
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) {
      try {
        const legacy = await dbOne<{ found: number }>(`SELECT 1 AS found FROM price_history WHERE print_key = $1 LIMIT 1`, [key]);
        return legacy ? ["raw"] : [];
      } catch (fallbackError) {
        if (fallbackError instanceof DatabaseUnavailableError) return [];
        if (isDbNotSetupError(fallbackError)) return [];
        throw fallbackError;
      }
    }
    throw error;
  }
}

/**
 * Refresh one print + grade scope's row for today. A row for today is
 * returned without fetching. Otherwise, when SoldComps is configured,
 * one search is made and the row is inserted; when it is not configured,
 * or the search finds no usable median, null is returned and nothing is
 * stored, so tomorrow retries. The sales the search returned are stored
 * in price_sales either way — they cost no extra credits, and the chart
 * draws them as dots. A concurrent refresh that inserts first is read
 * back instead of erroring. Throws DatabaseUnavailableError when
 * DATABASE_URL is unset. Before migration 012 the insert is skipped
 * (null) so the cron stays green until Dan applies the migration.
 */
export async function refreshPrintPrice(
  key: string,
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade = null,
): Promise<PriceHistoryRow | null> {
  const today = todayString();
  const scope = gradeScope(grade);
  let existing: PriceHistoryRow | null;
  try {
    existing = await dbOne<PriceHistoryRow>(
      `SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND grade_scope = $2 AND day = $3`,
      [key, scope, today],
    );
  } catch (error) {
    // Pre-012 database: no grade_scope column (or no table). Skip the
    // whole refresh — fetching first would burn SoldComps credits for a
    // row that cannot be stored.
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
  if (existing) return existing;
  if (!soldCompsConfigured()) return null;
  // Stats cover every matching sale whatever the limit is, so ask for few
  // items: this refresh only stores the stats, and each returned sale
  // costs a credit. The returned items are still stored as individual
  // sales — up to 10 per refresh, accumulating forward-only into dots.
  const result = await fetchSoldComps(buildSoldQuery(card, printSlug, grade), 10);
  if (!result.configured) return null;
  await storeSales(key, scope, card.id, result.items);
  if (result.medianCents == null) return null;
  try {
    const inserted = await dbOne<PriceHistoryRow>(
      `INSERT INTO price_history (print_key, grade_scope, day, median_cents, p25_cents, p75_cents, sale_count, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'soldcomps')
       ON CONFLICT (print_key, grade_scope, day) DO NOTHING RETURNING ${ROW_COLS}`,
      [key, scope, today, result.medianCents, result.p25Cents, result.p75Cents, result.count],
    );
    if (inserted) return inserted;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
  return dbOne<PriceHistoryRow>(`SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND grade_scope = $2 AND day = $3`, [key, scope, today]);
}

/**
 * The sealed twin of refreshPrintPrice: one SoldComps search for a
 * sealed product per day, same short-circuit when today's row exists,
 * same stats row written under the sealed print key + "sealed" scope.
 * The returned items are stored as individual sales, accumulating
 * forward-only into dots on the sealed page's chart.
 */
export async function refreshSealedPrintPrice(product: SealedProduct): Promise<PriceHistoryRow | null> {
  const key = printKey(product.id, SEALED_PRINT_SLUG);
  const scope = SEALED_GRADE_SCOPE;
  const today = todayString();
  let existing: PriceHistoryRow | null;
  try {
    existing = await dbOne<PriceHistoryRow>(
      `SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND grade_scope = $2 AND day = $3`,
      [key, scope, today],
    );
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
  if (existing) return existing;
  if (!soldCompsConfigured()) return null;
  const result = await fetchSoldComps(buildSealedSoldQuery(product), 10);
  if (!result.configured) return null;
  await storeSales(key, scope, product.id, result.items);
  if (result.medianCents == null) return null;
  try {
    const inserted = await dbOne<PriceHistoryRow>(
      `INSERT INTO price_history (print_key, grade_scope, day, median_cents, p25_cents, p75_cents, sale_count, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'soldcomps')
       ON CONFLICT (print_key, grade_scope, day) DO NOTHING RETURNING ${ROW_COLS}`,
      [key, scope, today, result.medianCents, result.p25Cents, result.p75Cents, result.count],
    );
    if (inserted) return inserted;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
  return dbOne<PriceHistoryRow>(`SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND grade_scope = $2 AND day = $3`, [key, scope, today]);
}

export type FavoritePrint = {
  key: string;
  cardId: string;
  printSlug: string;
  grade: SoldGrade;
  /** 'raw' or '<COMPANY>-<grade>' — the series this favorite refreshes. */
  gradeScope: string;
};

/**
 * Pure: the distinct (print, grade scope) pairs across wishlist entries,
 * in first-seen order. An entry with no printing defaults to the "normal"
 * print slug. A graded entry carries its company and grade so its query
 * stays graded-only; raw entries carry no grade. The same print
 * favorited raw and graded is TWO series now — one per scope — where
 * before it was one row that kept whichever entry was seen first.
 */
export function favoritePrintKeys(entries: CollectionEntry[]): FavoritePrint[] {
  const seen = new Map<string, FavoritePrint>();
  for (const entry of entries) {
    // A sealed wishlist entry is one series: print "sealed", scope
    // "sealed" — never "raw" (a sealed box is not a raw card) and
    // never graded. Forcing both here keeps the chart refresh, the
    // sales-poll, and the sales list on the same series even if an
    // entry was saved without its printing.
    const sealed = findSealedProduct(entry.cardId);
    const printSlug = sealed ? SEALED_PRINT_SLUG : entry.printing ?? "normal";
    const key = printKey(entry.cardId, printSlug);
    const grade = sealed ? null : entry.kind === "graded" && entry.company && entry.grade ? { company: entry.company, grade: entry.grade } : null;
    const scope = sealed ? SEALED_GRADE_SCOPE : gradeScope(grade);
    const dedupeKey = `${key}::${scope}`;
    if (seen.has(dedupeKey)) continue;
    seen.set(dedupeKey, { key, cardId: entry.cardId, printSlug, grade, gradeScope: scope });
  }
  return [...seen.values()];
}

export type RefreshSummary = { refreshed: number; skipped: number; unconfigured: boolean };

/** Outer safety bound on how many favorited prints one run enumerates. */
const MAX_REFRESH_PRINTS = 200;

/**
 * SoldComps free tier is 2,000 credits/month and one refresh search costs
 * up to 30 credits (20 + 10 sales at limit=10). A daily run can therefore
 * afford about two searches a day (~60 credits/day, ~1,800/month) — not
 * two hundred. This cap is the budget: each run refreshes at most this
 * many (print, grade) series, heat-ordered, so charts stay daily-fresh
 * while the favorite set is small and degrade gracefully (each series
 * refreshed roughly every N/2 days for N series) instead of blowing the
 * month's credits. A series whose search persistently finds no median
 * keeps no row and is retried daily, so it can occupy a slot; it still
 * cannot exceed this budget, and it self-heals when matching sales
 * appear. A print favorited raw and graded counts as two series here.
 *
 * Slice 18B budget split (spec §34.1): the two daily searches are
 * shared — ONE belongs to this 09:00 chart refresh, the other to the
 * sales-poll's daily 12:00 UTC SoldComps slot. Both work the same
 * heat-ordered queue and skip series already refreshed today, so the
 * hottest unrefreshed series gets the morning slot and the
 * next-hottest the noon one.
 */
export const MAX_REFRESH_PER_RUN = SOLD_COMPS_REFRESH_PRICES_SHARE;

/**
 * Pure: which series this run should refresh. Series already refreshed
 * today are never picked; the rest are ordered by the heat queue
 * (hottest first — grade, then value, with the seed set ahead of the
 * rest — with staleness as the tiebreak) and capped, so a new
 * favorite gets data on the next run and the monthly credit budget
 * holds at any size. The staleness map is keyed by series
 * (`<printKey>::<gradeScope>`) so raw and graded series of one print
 * rotate independently. Ties keep first-seen order (Array sort is
 * stable). Without heat signals the order falls back to stalest-first,
 * the pre-18B behavior.
 */
export function selectPrintsToRefresh(
  prints: FavoritePrint[],
  latestDayByKey: Map<string, string | null>,
  today: string,
  maxPerRun: number,
  signals?: Map<string, HeatSignal>,
): FavoritePrint[] {
  const seriesKey = (print: FavoritePrint): string => `${print.key}::${print.gradeScope}`;
  const stale = prints.filter((print) => latestDayByKey.get(seriesKey(print)) !== today);
  if (signals) {
    const withSignals = stale.map((print) => ({
      ...print,
      signal: signals.get(seriesKey(print)) ?? {
        latestMedianCents: null,
        latestDay: latestDayByKey.get(seriesKey(print)) ?? null,
        latestFetchedAt: null,
        setId: null,
      },
    }));
    return orderSeriesByHeat(withSignals).slice(0, Math.max(0, Math.floor(maxPerRun) || 0));
  }
  stale.sort((a, b) => {
    const dayA = latestDayByKey.get(seriesKey(a)) ?? "";
    const dayB = latestDayByKey.get(seriesKey(b)) ?? "";
    return dayA < dayB ? -1 : dayA > dayB ? 1 : 0;
  });
  return stale.slice(0, Math.max(0, Math.floor(maxPerRun) || 0));
}

/**
 * Refresh the due favorited (print, grade) series, at most
 * MAX_REFRESH_PER_RUN per run. A series already refreshed today, one
 * missing from the catalog, or one whose search finds no median counts
 * as skipped. Throws DatabaseUnavailableError when DATABASE_URL is unset
 * — the cron route turns that into a 503.
 */
export async function refreshFavoritedPrints(): Promise<RefreshSummary> {
  const lists = await listAllInBucket("wishlists");
  const prints = favoritePrintKeys(lists.flatMap((list) => list.entries)).slice(0, MAX_REFRESH_PRINTS);
  const catalog = getCatalog();
  const unconfigured = !soldCompsConfigured();
  const today = todayString();
  // Keyed by print key + grade scope: raw and PSA 8 of the same print
  // are separate series with separate staleness.
  const seriesKey = (favorite: FavoritePrint): string => `${favorite.key}::${favorite.gradeScope}`;
  const latestDayByKey = new Map<string, string | null>();
  const signals = new Map<string, HeatSignal>();
  for (const favorite of prints) {
    const latest = await getLatestSold(favorite.key, favorite.gradeScope);
    latestDayByKey.set(seriesKey(favorite), latest ? latest.day : null);
    const sealed = findSealedProduct(favorite.cardId);
    const card = sealed ? null : catalog.cards.find((entry) => entry.id === favorite.cardId);
    signals.set(seriesKey(favorite), {
      latestMedianCents: latest ? latest.medianCents : null,
      latestDay: latest ? latest.day : null,
      latestFetchedAt: latest ? latest.fetchedAt : null,
      setId: sealed ? sealed.setId : card ? card.set : null,
    });
  }
  const due = selectPrintsToRefresh(prints, latestDayByKey, today, MAX_REFRESH_PER_RUN, signals);
  const dueKeys = new Set(due.map(seriesKey));
  let refreshed = 0;
  let skipped = 0;
  for (const favorite of prints) {
    if (!dueKeys.has(seriesKey(favorite))) {
      skipped += 1;
      continue;
    }
    const sealed = findSealedProduct(favorite.cardId);
    if (sealed) {
      const row = await refreshSealedPrintPrice(sealed);
      if (row) refreshed += 1;
      else skipped += 1;
      continue;
    }
    const card = catalog.cards.find((entry) => entry.id === favorite.cardId);
    if (!card) {
      skipped += 1;
      continue;
    }
    const row = await refreshPrintPrice(favorite.key, toPublic(catalog, card), favorite.printSlug, favorite.grade);
    if (row) refreshed += 1;
    else skipped += 1;
  }
  return { refreshed, skipped, unconfigured };
}
