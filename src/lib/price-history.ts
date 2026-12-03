import { getCatalog, toPublic } from "./catalog";
import { listAllInBucket, type CollectionEntry } from "./collection-store";
import { DatabaseUnavailableError, dbOne, dbQuery } from "./db";
import { printKey } from "./prints";
import { buildSoldQuery, fetchSoldComps, soldCompsConfigured, type SoldGrade } from "./soldcomps";
import type { PublicCard } from "./types";

/**
 * Price history: one cached row per print per day (db/migrations/002).
 * The daily cron refreshes favorited prints; the card page reads only
 * this cache and never calls SoldComps live. One fetch per favorited
 * print per day maximum — a row for today short-circuits the fetch.
 *
 * The schema tracks one price per print per day, with no grade column:
 * if the same print is favorited both raw and graded, whichever entry is
 * enumerated first wins that day's row. A grade dimension would need a
 * migration; see the note on favoritePrintKeys.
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

/** Short chart label for a YYYY-MM-DD day: "2026-12-02" -> "Dec 2". */
export function shortDayLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
}

/**
 * Cached history for one print, oldest first. Days caps the window
 * (default 90, the SoldComps look-back) and returns the most recent days.
 * An unconfigured database answers [] — the card page shows its empty
 * state instead of a setup notice.
 */
export async function getPriceHistory(key: string, days = 90): Promise<PriceHistoryRow[]> {
  try {
    const limit = Math.max(1, Math.min(365, Math.floor(days) || 90));
    return await dbQuery<PriceHistoryRow>(
      `SELECT ${ROW_COLS} FROM (
         SELECT * FROM price_history WHERE print_key = $1 ORDER BY day DESC LIMIT $2
       ) recent ORDER BY day ASC`,
      [key, limit],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    throw error;
  }
}

/** The newest cached row for one print, or null. Unconfigured database answers null. */
export async function getLatestSold(key: string): Promise<PriceHistoryRow | null> {
  try {
    return await dbOne<PriceHistoryRow>(`SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 ORDER BY day DESC LIMIT 1`, [key]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return null;
    throw error;
  }
}

/**
 * Refresh one print's row for today. A row for today is returned without
 * fetching. Otherwise, when SoldComps is configured, one search is made
 * and the row is inserted; when it is not configured, or the search finds
 * no usable median, null is returned and nothing is stored, so tomorrow
 * retries. A concurrent refresh that inserts first is read back instead
 * of erroring. Throws DatabaseUnavailableError when DATABASE_URL is unset.
 */
export async function refreshPrintPrice(
  key: string,
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade = null,
): Promise<PriceHistoryRow | null> {
  const today = todayString();
  const existing = await dbOne<PriceHistoryRow>(`SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND day = $2`, [key, today]);
  if (existing) return existing;
  if (!soldCompsConfigured()) return null;
  // Stats cover every matching sale whatever the limit is, so ask for few
  // items: this refresh only stores the stats, and each returned sale
  // costs a credit.
  const result = await fetchSoldComps(buildSoldQuery(card, printSlug, grade), 10);
  if (!result.configured || result.medianCents == null) return null;
  const inserted = await dbOne<PriceHistoryRow>(
    `INSERT INTO price_history (print_key, day, median_cents, p25_cents, p75_cents, sale_count, source)
     VALUES ($1, $2, $3, $4, $5, $6, 'soldcomps')
     ON CONFLICT (print_key, day) DO NOTHING RETURNING ${ROW_COLS}`,
    [key, today, result.medianCents, result.p25Cents, result.p75Cents, result.count],
  );
  if (inserted) return inserted;
  return dbOne<PriceHistoryRow>(`SELECT ${ROW_COLS} FROM price_history WHERE print_key = $1 AND day = $2`, [key, today]);
}

export type FavoritePrint = {
  key: string;
  cardId: string;
  printSlug: string;
  grade: SoldGrade;
};

/**
 * Pure: the distinct prints across wishlist entries, in first-seen order.
 * An entry with no printing defaults to the "normal" print slug. A graded
 * entry carries its company and grade so its query stays graded-only;
 * raw entries carry no grade. One row per print per day means a print
 * favorited both raw and graded keeps whichever entry is seen first.
 */
export function favoritePrintKeys(entries: CollectionEntry[]): FavoritePrint[] {
  const seen = new Map<string, FavoritePrint>();
  for (const entry of entries) {
    const printSlug = entry.printing ?? "normal";
    const key = printKey(entry.cardId, printSlug);
    if (seen.has(key)) continue;
    seen.set(key, {
      key,
      cardId: entry.cardId,
      printSlug,
      grade: entry.kind === "graded" && entry.company && entry.grade ? { company: entry.company, grade: entry.grade } : null,
    });
  }
  return [...seen.values()];
}

export type RefreshSummary = { refreshed: number; skipped: number; unconfigured: boolean };

const MAX_REFRESH_PRINTS = 200;

/**
 * Refresh every distinct favorited print once, bounded at 200 prints so
 * one cron run stays inside the SoldComps free tier. A print already
 * refreshed today, one missing from the catalog, or one whose search
 * finds no median counts as skipped. Throws DatabaseUnavailableError
 * when DATABASE_URL is unset — the cron route turns that into a 503.
 */
export async function refreshFavoritedPrints(): Promise<RefreshSummary> {
  const lists = await listAllInBucket("wishlists");
  const prints = favoritePrintKeys(lists.flatMap((list) => list.entries)).slice(0, MAX_REFRESH_PRINTS);
  const catalog = getCatalog();
  const unconfigured = !soldCompsConfigured();
  const today = todayString();
  let refreshed = 0;
  let skipped = 0;
  for (const favorite of prints) {
    const card = catalog.cards.find((entry) => entry.id === favorite.cardId);
    if (!card) {
      skipped += 1;
      continue;
    }
    const latest = await getLatestSold(favorite.key);
    if (latest && latest.day === today) {
      skipped += 1;
      continue;
    }
    const row = await refreshPrintPrice(favorite.key, toPublic(catalog, card), favorite.printSlug, favorite.grade);
    if (row) refreshed += 1;
    else skipped += 1;
  }
  return { refreshed, skipped, unconfigured };
}
