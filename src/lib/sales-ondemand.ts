import type { QueryResultRow } from "pg";
import { DatabaseUnavailableError, dbQuery, dbTx, isDbNotSetupError } from "./db";
import { FREE_LANE_SOURCES, type FreeLaneSource } from "./free-lane-ebay";
import { getLatestSold, getPriceSales, todayString } from "./price-history";

/**
 * Slice 3a — on-demand sales checks (Dan Dec 25 ~9:45pm): a card page,
 * a search, the Desk, or the Discord bot can ask for a fresh check of
 * one (print, grade) series. Nothing here ever fetches a sale or
 * spends a credit — it only records the ask in `sales_ondemand_queue`
 * (migration 051). The 15-minute sales-poll drains one pending entry
 * per non-SoldComps tick (see drainOnDemandQueue in sales-ingest.ts)
 * through the free lane, aggregators only.
 *
 * The rules, as chosen in the slice plan:
 * - 12-hour cooldown per series, shared with the batch free-lane
 *   refresh: a series fetched within 12h answers "fresh". The
 *   cooldown reads price_history.fetched_at (what the batch already
 *   writes) PLUS the queue row's last_attempt_at (which covers empty
 *   fetches — those cannot write a price_history row, because
 *   median_cents is NOT NULL).
 * - 200-pending queue cap: past it, enqueue answers "queue-full" and
 *   the caller shows stored rows. Never a forced fetch, never an
 *   error page.
 * - No direct eBay fetch anywhere on the user-triggered path, and no
 *   SoldComps credit spent by user traffic. The eBay public-page
 *   lane is batch-only. A drain that stores zero rows for a series
 *   with no stored rows marks the queue row done with gap=true, and
 *   the batch SoldComps slot (12:00 UTC) is the only route that can
 *   still fill it.
 * - Everything degrades: a missing table or an unconfigured database
 *   answers "unavailable" (or null for the claim), never a throw —
 *   stored rows keep showing either way.
 */

/** One series may be fetched at most twice a day — aggregator politeness, not money (the free lane has no quota). */
export const ON_DEMAND_COOLDOWN_HOURS = 12;
/** ~2 days of drain at one entry per 15-minute tick (96 ticks/day). */
export const ON_DEMAND_QUEUE_CAP = 200;

/** Where an on-demand ask can come from. Desk autocomplete rides the same /api/suggest route as site search, so both report "search". */
export type OnDemandSource = "search" | "card-page" | "desk" | "bot";

/**
 * The on-demand fetch sources: the free lane minus "ebay". The eBay
 * public-page lane is batch-only — a user-triggered fetch must never
 * hit ebay.com directly. This is the testable invariant: assert
 * "ebay" is absent here, and that the drain passes exactly these
 * sources through.
 */
export const ON_DEMAND_SOURCES: readonly FreeLaneSource[] = FREE_LANE_SOURCES.filter(
  (source): source is Exclude<FreeLaneSource, "ebay"> => source !== "ebay",
);

/** The on-demand sources, for callers that need a fresh copy of the list. */
export function onDemandSources(): readonly FreeLaneSource[] {
  return ON_DEMAND_SOURCES;
}

export type OnDemandQueueStatus = "pending" | "fetching" | "done" | "failed";

export type OnDemandQueueRow = {
  printKey: string;
  gradeScope: string;
  cardId: string;
  printSlug: string;
  source: OnDemandSource;
  status: OnDemandQueueStatus;
  requestedAt: string;
  lastAttemptAt: string | null;
  attempts: number;
  /** True when the last drain stored zero rows for a series with no stored rows at all — the batch SoldComps slot is the only fill left. */
  gap: boolean;
};

export type EnqueueStatus = "fresh" | "queued" | "queue-full" | "unavailable";

export type OnDemandEnqueueResult = {
  status: EnqueueStatus;
  printKey: string;
  scope: string;
  queuedAt?: string;
};

export type OnDemandEnqueueInput = {
  printKey: string;
  scope: string;
  cardId: string;
  printSlug: string;
  source: OnDemandSource;
};

/**
 * The database seam, in the codebase's usual shape (storeCanonicalSales
 * takes `{ query }` the same way): `query`/`tx` default to the real
 * Neon calls, tests pass a fake pair backed by memory.
 */
export type OnDemandDeps = {
  now?: () => Date;
  query?: typeof dbQuery;
  tx?: typeof dbTx;
  /** The last price_history fetch for the series, or null. Defaults to getLatestSold. */
  getLatestFetchedAt?: (printKey: string, scope: string) => Promise<string | null>;
  /** Stored all-in prices (cents) for the series, newest first. Defaults to getPriceSales. */
  getStoredPrices?: (printKey: string, scope: string) => Promise<number[]>;
};

/** Pure: true when the last fetch is inside the cooldown window. Null (never fetched) is never within cooldown; exactly 12h is out. */
export function isWithinCooldown(lastFetchedAt: string | null, now: Date = new Date(), hours: number = ON_DEMAND_COOLDOWN_HOURS): boolean {
  if (!lastFetchedAt) return false;
  const last = Date.parse(lastFetchedAt);
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last < hours * 60 * 60 * 1000;
}

/** Pure: the later of two instants (ISO strings), or null when neither is set. ISO strings compare lexicographically. */
export function maxInstant(a: string | null | undefined, b: string | null | undefined): string | null {
  if (a && b) return a >= b ? a : b;
  return a ?? b ?? null;
}

/**
 * Pure: a grade scope back to the SoldGrade the free lane takes —
 * "raw" is ungraded (null), "PSA-8" is { company: "PSA", grade: "8" },
 * and a qualified scope keeps its qualifier ("PSA-9 (OC)" grades
 * "9 (OC)"). The inverse of gradeScope; unparseable scopes are raw.
 */
export function soldGradeFromScope(scope: string): { company: string; grade: string } | null {
  if (scope === "raw") return null;
  const match = /^([A-Z]+)-(.+)$/.exec(scope);
  if (!match?.[1] || !match?.[2]) return null;
  return { company: match[1], grade: match[2] };
}

/** Pure: median + quartiles over all-in prices in cents (linear interpolation). Null when there is no usable price. */
export function quartileStats(values: readonly number[]): { median: number; p25: number; p75: number; count: number } | null {
  const sorted = [...values].filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const quantile = (q: number): number => {
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    const upper = sorted[base + 1] ?? sorted[base]!;
    return sorted[base]! + (upper - sorted[base]!) * rest;
  };
  return { median: quantile(0.5), p25: quantile(0.25), p75: quantile(0.75), count: sorted.length };
}

/**
 * Pure: the suggest route enqueues only an exact single-card match —
 * search results are many cards, so per-result enqueueing would flood
 * the queue. Exactly one card suggestion, and either it is the only
 * suggestion at all or the query names that card exactly. A nickname
 * hit ("moonbreon") is a single suggestion and enqueues; "charizard"
 * (many Charizards) never does.
 */
export function exactSingleCardMatch(
  suggestions: readonly { kind: string; id: string; name: string }[],
  queryName: string,
): { cardId: string } | null {
  const cards = suggestions.filter((suggestion) => suggestion.kind === "card");
  if (cards.length !== 1) return null;
  const card = cards[0]!;
  if (suggestions.length === 1) return { cardId: card.id };
  const squash = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  return squash(queryName) === squash(card.name) ? { cardId: card.id } : null;
}

type QueueDbRow = QueryResultRow & {
  print_key: string;
  grade_scope: string;
  card_id: string;
  print_slug: string;
  source: string;
  status: string;
  requested_at: Date | string;
  last_attempt_at: Date | string | null;
  attempts: number | string;
  gap: boolean;
};

function instantToIso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

function queueRowFromDb(row: QueueDbRow): OnDemandQueueRow {
  return {
    printKey: row.print_key,
    gradeScope: row.grade_scope,
    cardId: row.card_id,
    printSlug: row.print_slug,
    source: (row.source as OnDemandSource) ?? "card-page",
    status: row.status as OnDemandQueueStatus,
    requestedAt: instantToIso(row.requested_at) ?? new Date(0).toISOString(),
    lastAttemptAt: instantToIso(row.last_attempt_at),
    attempts: typeof row.attempts === "string" ? Number.parseInt(row.attempts, 10) : row.attempts,
    gap: row.gap === true,
  };
}

const QUEUE_COLS = "print_key, grade_scope, card_id, print_slug, source, status, requested_at, last_attempt_at, attempts, gap";

async function defaultGetLatestFetchedAt(printKey: string, scope: string): Promise<string | null> {
  const latest = await getLatestSold(printKey, scope).catch(() => null);
  return latest?.fetchedAt ?? null;
}

/** The stored all-in prices for a series, newest first — what the drain's price_history row is computed from. Never throws. */
export async function getStoredPrices(printKey: string, scope: string): Promise<number[]> {
  const rows = await getPriceSales(printKey, scope).catch(() => []);
  return rows.map((row) => row.priceCents).filter((price) => Number.isFinite(price) && price > 0);
}

function isDegraded(error: unknown): boolean {
  return error instanceof DatabaseUnavailableError || isDbNotSetupError(error);
}

/**
 * Record one ask. Fresh (fetched within 12h) answers "fresh" without
 * touching the queue; a full queue answers "queue-full"; anything the
 * database cannot do answers "unavailable". Never throws — the caller
 * still shows stored rows either way.
 */
export async function enqueueOnDemandSales(input: OnDemandEnqueueInput, deps: OnDemandDeps = {}): Promise<OnDemandEnqueueResult> {
  const now = deps.now?.() ?? new Date();
  const query = deps.query ?? dbQuery;
  const getLatestFetchedAt = deps.getLatestFetchedAt ?? defaultGetLatestFetchedAt;
  const base = { printKey: input.printKey, scope: input.scope };
  try {
    const [latestFetchedAt, existingRows] = await Promise.all([
      getLatestFetchedAt(input.printKey, input.scope),
      query<QueueDbRow>(
        `SELECT ${QUEUE_COLS} FROM sales_ondemand_queue WHERE print_key = $1 AND grade_scope = $2`,
        [input.printKey, input.scope],
      ),
    ]);
    const existing = existingRows[0] ? queueRowFromDb(existingRows[0]) : null;
    const lastFetched = maxInstant(latestFetchedAt, existing?.lastAttemptAt ?? null);
    if (isWithinCooldown(lastFetched, now)) return { status: "fresh", ...base };
    const pending = await query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM sales_ondemand_queue WHERE status = 'pending'`);
    if (Number.parseInt(pending[0]?.count ?? "0", 10) >= ON_DEMAND_QUEUE_CAP) {
      return { status: "queue-full", ...base };
    }
    await query(
      `INSERT INTO sales_ondemand_queue (print_key, grade_scope, card_id, print_slug, source, status, requested_at, gap)
       VALUES ($1, $2, $3, $4, $5, 'pending', $6, false)
       ON CONFLICT (print_key, grade_scope) DO UPDATE SET
         requested_at = EXCLUDED.requested_at,
         source = EXCLUDED.source,
         card_id = EXCLUDED.card_id,
         print_slug = EXCLUDED.print_slug,
         gap = false,
         attempts = CASE WHEN sales_ondemand_queue.status IN ('done', 'failed') THEN 0 ELSE sales_ondemand_queue.attempts END,
         status = CASE WHEN sales_ondemand_queue.status = 'fetching' THEN 'fetching' ELSE 'pending' END`,
      [input.printKey, input.scope, input.cardId, input.printSlug, input.source, now.toISOString()],
    );
    return { status: "queued", ...base, queuedAt: now.toISOString() };
  } catch (error) {
    if (!isDegraded(error)) {
      console.error("[sales-ondemand] enqueue degraded", {
        key: input.printKey,
        scope: input.scope,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { status: "unavailable", ...base };
  }
}

/**
 * Claim the oldest pending entry (at most 3 attempts) for one drain,
 * flipping it to "fetching" inside one transaction — SKIP LOCKED so
 * two concurrent ticks never claim the same row. Null when the queue
 * is empty or the table is missing/unconfigured.
 */
export async function claimNextOnDemandEntry(deps: OnDemandDeps = {}): Promise<OnDemandQueueRow | null> {
  const runTx = deps.tx ?? dbTx;
  try {
    return await runTx(async (query) => {
      const rows = await query<QueueDbRow>(
        `SELECT ${QUEUE_COLS} FROM sales_ondemand_queue WHERE status = 'pending' AND attempts < 3 ORDER BY requested_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const row = rows[0] ? queueRowFromDb(rows[0]) : null;
      if (!row) return null;
      await query(`UPDATE sales_ondemand_queue SET status = 'fetching' WHERE print_key = $1 AND grade_scope = $2`, [
        row.printKey,
        row.gradeScope,
      ]);
      return { ...row, status: "fetching" as const };
    });
  } catch (error) {
    if (!isDegraded(error)) {
      console.error("[sales-ondemand] claim degraded", { error: error instanceof Error ? error.message : String(error) });
    }
    return null;
  }
}

export type OnDemandAttemptOutcome = {
  /** Rows the drain stored this attempt. */
  stored: number;
  /** Median / quartiles over the series' stored rows now, or null when there are no stored rows. */
  medianCents: number | null;
  p25Cents: number | null;
  p75Cents: number | null;
  saleCount: number;
};

/**
 * Close out a drained entry: done, attempt recorded, gap set when the
 * fetch stored nothing and the series has no stored rows at all. When
 * a median exists, today's price_history row is upserted too
 * (source 'free-lane') so the batch's `latestDay == today` skip sees
 * the on-demand fetch — the shared 12h cooldown at day granularity.
 * An empty fetch writes no price_history row (median_cents is NOT
 * NULL), so the 12h cooldown for it holds via last_attempt_at alone.
 * Never throws.
 */
export async function recordOnDemandAttempt(entry: OnDemandQueueRow, outcome: OnDemandAttemptOutcome, deps: OnDemandDeps = {}): Promise<void> {
  const query = deps.query ?? dbQuery;
  const storedPrices = deps.getStoredPrices ?? getStoredPrices;
  try {
    const gap = outcome.stored === 0 && (await storedPrices(entry.printKey, entry.gradeScope)).length === 0;
    await query(
      `UPDATE sales_ondemand_queue SET status = 'done', last_attempt_at = now(), attempts = attempts + 1, gap = $3 WHERE print_key = $1 AND grade_scope = $2`,
      [entry.printKey, entry.gradeScope, gap],
    );
    if (outcome.medianCents != null) {
      await query(
        `INSERT INTO price_history (print_key, grade_scope, day, median_cents, p25_cents, p75_cents, sale_count, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'free-lane')
         ON CONFLICT (print_key, grade_scope, day) DO NOTHING`,
        [entry.printKey, entry.gradeScope, todayString(), outcome.medianCents, outcome.p25Cents, outcome.p75Cents, outcome.saleCount],
      );
    }
  } catch (error) {
    if (!isDegraded(error)) {
      console.error("[sales-ondemand] record degraded", {
        key: entry.printKey,
        scope: entry.gradeScope,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * A drain attempt that threw: one more attempt counted, back to
 * pending — unless that was the third strike, which fails the row for
 * good. Never throws.
 */
export async function failOnDemandAttempt(entry: OnDemandQueueRow, deps: OnDemandDeps = {}): Promise<void> {
  const query = deps.query ?? dbQuery;
  try {
    await query(
      `UPDATE sales_ondemand_queue SET attempts = attempts + 1, last_attempt_at = now(), status = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'pending' END WHERE print_key = $1 AND grade_scope = $2`,
      [entry.printKey, entry.gradeScope],
    );
  } catch {
    // Best-effort: the row stays "fetching" and a later enqueue re-queues it.
  }
}

/**
 * A queue row that can never drain (unknown card, sealed product):
 * failed at once, no fetch call. Never throws.
 */
export async function markOnDemandFailed(entry: OnDemandQueueRow, deps: OnDemandDeps = {}): Promise<void> {
  const query = deps.query ?? dbQuery;
  try {
    await query(
      `UPDATE sales_ondemand_queue SET status = 'failed', last_attempt_at = now(), attempts = attempts + 1 WHERE print_key = $1 AND grade_scope = $2`,
      [entry.printKey, entry.gradeScope],
    );
  } catch {
    // Best-effort.
  }
}

/**
 * The last attempt instant per series, keyed "printKey::scope" — the
 * batch free-lane refresh reads this alongside price_history so a
 * series fetched on-demand is skipped by the next batch tick even
 * across midnight. Missing table / unconfigured database answers an
 * empty map; never throws.
 */
export async function getOnDemandLastAttempts(seriesKeys: string[], deps: OnDemandDeps = {}): Promise<Map<string, string | null>> {
  const query = deps.query ?? dbQuery;
  const out = new Map<string, string | null>();
  const parsed = seriesKeys
    .map((key) => {
      const sep = key.lastIndexOf("::");
      if (sep <= 0) return null;
      return { printKey: key.slice(0, sep), scope: key.slice(sep + 2) };
    })
    .filter((entry): entry is { printKey: string; scope: string } => entry !== null);
  if (parsed.length === 0) return out;
  try {
    const placeholders = parsed.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(", ");
    const params = parsed.flatMap((entry) => [entry.printKey, entry.scope]);
    const rows = await query<QueueDbRow>(
      `SELECT print_key, grade_scope, last_attempt_at FROM sales_ondemand_queue WHERE (print_key, grade_scope) IN (${placeholders}) AND last_attempt_at IS NOT NULL`,
      params,
    );
    for (const row of rows) {
      out.set(`${row.print_key}::${row.grade_scope}`, instantToIso(row.last_attempt_at));
    }
    return out;
  } catch (error) {
    if (!isDegraded(error)) {
      console.error("[sales-ondemand] last-attempts degraded", { error: error instanceof Error ? error.message : String(error) });
    }
    return out;
  }
}
