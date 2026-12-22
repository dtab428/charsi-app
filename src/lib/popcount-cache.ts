import { DatabaseUnavailableError, dbOne, dbQuery, isDbNotSetupError } from "./db";
import type { PopGrader } from "./popcount";

/**
 * Popcount cache: one row per Charsi card + grader (db/migrations/013).
 * CompsAPI's terms put no time limit on keeping what was retrieved, so
 * a row is refreshed monthly — pops move slowly, and the free quotas
 * (CompsAPI 100 requests/month, ReefAPI 1,000 never-expiring credits)
 * make a live fetch per ask unaffordable at any volume. A repeat ask
 * inside the TTL costs zero provider calls.
 *
 * The command works before migration 013 is applied: a missing table
 * (42P01) or column (42703) is a cache miss, and a missing DATABASE_URL
 * is a cache miss — never an error. A failed store is best-effort and
 * never fails an answer.
 */

export const POPCOUNT_CACHE_TTL_DAYS = 30;

const POPCOUNT_CACHE_TTL_MS = POPCOUNT_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;

export type PopCacheRow = {
  cardId: string;
  grader: PopGrader;
  /** CompsAPI PSA spec id, or the ReefAPI card id. */
  specId: string | null;
  totalGraded: number;
  /** Share at PSA 10, percent — PSA only, null for other graders. */
  gemRate: number | null;
  /** Grade label ("8", "9.5", "10", "BL") -> total copies for this grader. */
  grades: Record<string, number>;
  source: "compsapi" | "reefapi";
  sourceUrl: string | null;
  fetchedAt: string;
};

const ROW_COLS = [
  'card_id AS "cardId"',
  'grader AS "grader"',
  'spec_id AS "specId"',
  'total_graded AS "totalGraded"',
  'gem_rate AS "gemRate"',
  "grades",
  "source",
  'source_url AS "sourceUrl"',
  `to_char(fetched_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "fetchedAt"`,
].join(", ");

type PopCacheDbRow = Omit<PopCacheRow, "grades" | "gemRate"> & { grades: Record<string, number> | string; gemRate: string | number | null };

function toRow(dbRow: PopCacheDbRow): PopCacheRow | null {
  const grades = typeof dbRow.grades === "string" ? (JSON.parse(dbRow.grades) as Record<string, number>) : dbRow.grades;
  if (!grades || typeof grades !== "object") return null;
  const gemRate = typeof dbRow.gemRate === "string" ? Number(dbRow.gemRate) : dbRow.gemRate;
  return {
    cardId: dbRow.cardId,
    grader: dbRow.grader as PopGrader,
    specId: dbRow.specId,
    totalGraded: dbRow.totalGraded,
    gemRate: typeof gemRate === "number" && Number.isFinite(gemRate) ? gemRate : null,
    grades,
    source: dbRow.source as "compsapi" | "reefapi",
    sourceUrl: dbRow.sourceUrl,
    fetchedAt: dbRow.fetchedAt,
  };
}

/** Pure: a cached row is fresh when fetched inside the TTL. */
export function isCacheFresh(row: PopCacheRow, now = new Date()): boolean {
  const fetchedMs = Date.parse(row.fetchedAt);
  if (!Number.isFinite(fetchedMs)) return false;
  return now.getTime() - fetchedMs < POPCOUNT_CACHE_TTL_MS;
}

/** The cached row for one card + grader, or null. Missing DB / missing migration answers null. */
export async function getCachedPop(cardId: string, grader: PopGrader): Promise<PopCacheRow | null> {
  try {
    const row = await dbOne<PopCacheDbRow>(`SELECT ${ROW_COLS} FROM popcount_cache WHERE card_id = $1 AND grader = $2`, [cardId, grader]);
    return row ? toRow(row) : null;
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return null;
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Store one row, replacing any older row for the card + grader. Returns
 * false when the store could not happen (no DB, migration not applied,
 * or any other failure) — the caller treats that as "uncached", never
 * as an error. Grades are stored as JSONB.
 */
export async function storeCachedPop(row: Omit<PopCacheRow, "fetchedAt">): Promise<boolean> {
  try {
    await dbQuery(
      `INSERT INTO popcount_cache (card_id, grader, spec_id, total_graded, gem_rate, grades, source, source_url, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, now())
       ON CONFLICT (card_id, grader) DO UPDATE SET
         spec_id = EXCLUDED.spec_id,
         total_graded = EXCLUDED.total_graded,
         gem_rate = EXCLUDED.gem_rate,
         grades = EXCLUDED.grades,
         source = EXCLUDED.source,
         source_url = EXCLUDED.source_url,
         fetched_at = now()`,
      [row.cardId, row.grader, row.specId, row.totalGraded, row.gemRate, JSON.stringify(row.grades), row.source, row.sourceUrl],
    );
    return true;
  } catch (error) {
    console.error("[popcount] cache store failed", { card: row.cardId, grader: row.grader, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}
