import { DatabaseUnavailableError, dbQuery, isDbNotSetupError } from "./db";
import { heatScoreForSeries, isSeedSeries } from "./collector-rules";
import { listAllInBucket, type CollectionEntry } from "./collection-store";
import { favoritePrintKeys, type FavoritePrint } from "./price-history";
import { getCatalog, type IndexedCatalog } from "./catalog";
import { findSealedProduct } from "./sealed";
import { parsePrintKey, printKey } from "./prints";
import { fetchWiisRisers, resolveWiisRisers, type WiisRiser } from "./wiis-trend-spotter";
import { compsApiKeyConfigured, reefApiKeyConfigured } from "./sales-adapters";
import type { SoldGrade } from "./soldcomps";

/**
 * Batch workers on a heat-ranked queue (slice 3c — Dan Dec 25
 * ~6:03pm: eliminate manual scraping, Cardboard Terminal
 * approach). This is the queue the 15-minute sales-poll ticks,
 * the daily SoldComps slot, and the daily house import all draw
 * from — one queue, one fetch function per leg, one funnel
 * (storeCanonicalSales), not one system per trigger.
 *
 * What it replaces: the favorites-only queue (max 200 prints from
 * the "wishlists" bucket, heat-ordered among themselves, no
 * external heat source, no per-series state). The audit verified
 * that shape caps throughput at 1 eBay series/day via SoldComps +
 * 0 house series/day, with the free-lane ticks re-fetching the
 * same heat-top series every 15 minutes because the old
 * "refreshed today" guard reads price_history — which only the
 * SoldComps chart refresh writes, never a free-lane tick.
 *
 * Heat inputs (free, in-hand first — the audit's list):
 *   (a) Charsi's own 30-day sale velocity + median value per
 *       series, computed from price_sales in one aggregate query.
 *   (b) Wishlist counts per card (the live watch signal — saved
 *       searches were deprecated Dec 25 ~02:53am, but their rows
 *       stay readable, so they still count as demand) .
 *   (c) wiis.com "Card Trend Spotter" daily risers as a seed
 *       input (fetched, never hand-entered; a riser the catalog
 *       cannot resolve unambiguously is skipped, never guessed).
 *   (d) Dan's seed set pinned at the top (SEED_HEAT_CARD_IDS /
 *       SEED_HEAT_SET_IDS) until the queue has real velocity data.
 * Era is NOT a sort key: hot vintage + hot modern first by
 * value/heat, exactly as the Dec 25 ~00:01am correction says.
 *
 * Cadence by heat (the cost control — Cardboard Terminal's
 * warning is that cards under $100 are ~80% of collection /
 * storage cost, so the sub-$100 tail is never polled daily):
 *   hot  — median >= $100, or >= 5 sales in 30 days, or >= 5
 *           watches, or an accelerating wiis riser: daily.
 *   warm — median >= $25, or >= 2 sales in 30 days, or >= 2
 *           watches, or a wiis riser, or a seed series: weekly.
 *   cold — any other series with a known median, velocity, or
 *           watch: monthly.
 *   tail — no value, no velocity, no watches, no riser (the
 *           sub-$100 tail): monthly SAMPLED — a deterministic
 *           1-in-4 slice per month, so each tail series is
 *           touched about quarterly, never daily.
 *
 * The watermark (migration 053, `series_refresh_state`): one row
 * per (print, grade) series — when it was last fetched and the
 * newest sale date the fetch covered. A series is due again only
 * after its tier's interval has passed, so a series fetched by
 * the free lane is skipped by the next tick, a series fetched
 * on-demand (the on-demand slice records through the same
 * recordSeriesRefresh) is skipped by the next batch tick, and the
 * SoldComps slot never re-spends on a series the free lane just
 * covered. The watermark is a cooldown + coverage record, NOT a
 * row filter: neither the free lane nor SoldComps accepts a
 * `since` parameter, so a run fetches the newest page and the
 * watermark records how far it covered. Rows are never dropped
 * for being older than the watermark — a late-surfaced older sale
 * is still new to the database, and the (source, source_item_id)
 * dedupe, not the watermark, is what prevents double-counting.
 *
 * The table is read/written best-effort: a pre-053 database has
 * no watermark, so every series reads as never-refreshed (due)
 * until the first fetch records it, and the site keeps working.
 */

export type CadenceTier = "hot" | "warm" | "cold" | "tail";

export type CadenceTierInfo = {
  tier: CadenceTier;
  /** Hours between refreshes of a series on this tier. */
  intervalHours: number;
  label: string;
  note: string;
};

/** Cadence tiers — hot-only cadence IS the cost control (see the module header). */
export const CADENCE_TIERS: Record<CadenceTier, CadenceTierInfo> = {
  hot: {
    tier: "hot",
    intervalHours: 24,
    label: "Hot — daily",
    note: "Median >= $100, or >= 5 sales in 30 days, or >= 5 watches, or an accelerating wiis riser. Daily freshness is bought only for this tier.",
  },
  warm: {
    tier: "warm",
    intervalHours: 24 * 7,
    label: "Warm — weekly",
    note: "Median >= $25, or >= 2 sales in 30 days, or >= 2 watches, or a wiis riser, or a seed series (the seed floor, until velocity data exists).",
  },
  cold: {
    tier: "cold",
    intervalHours: 24 * 30,
    label: "Cold — monthly",
    note: "Any other series with a known median, velocity, or watch. Touched on a monthly pass, never daily.",
  },
  tail: {
    tier: "tail",
    intervalHours: 24 * 30,
    label: "Tail — monthly, sampled",
    note: "No value, no velocity, no watches, no riser — the sub-$100 tail, ~80% of collection/storage cost per Cardboard Terminal. A deterministic 1-in-4 slice per month (~quarterly per series), never daily.",
  },
};

/** Hot at a $100 median — the Cardboard Terminal cost line. */
export const HOT_MIN_MEDIAN_CENTS = 10_000;
/** Warm at a $25 median. */
export const WARM_MIN_MEDIAN_CENTS = 2_500;
/** Hot at 5 sales in 30 days; warm at 2. */
export const HOT_MIN_VELOCITY_30D = 5;
export const WARM_MIN_VELOCITY_30D = 2;
/** Hot at 5 watches; warm at 2. */
export const HOT_MIN_WATCHES = 5;
export const WARM_MIN_WATCHES = 2;
/** The tail's monthly sampled pass: 1 in N tail series due per month. */
export const TAIL_SAMPLE_DENOMINATOR = 4;

export type CadenceInput = {
  medianCents: number | null;
  velocity30d: number;
  watchCount: number;
  wiisRiser: boolean;
  wiisAccelerating: boolean;
  /** Dan's seed set (collector-rules.ts) — the tier floor is warm until velocity data exists. */
  seed: boolean;
};

/** Pure: the cadence tier for a series from its heat inputs. */
export function cadenceTierForSeries(input: CadenceInput): CadenceTier {
  if (
    input.wiisAccelerating ||
    (input.medianCents != null && input.medianCents >= HOT_MIN_MEDIAN_CENTS) ||
    input.velocity30d >= HOT_MIN_VELOCITY_30D ||
    input.watchCount >= HOT_MIN_WATCHES
  ) {
    return "hot";
  }
  if (
    input.wiisRiser ||
    input.seed ||
    (input.medianCents != null && input.medianCents >= WARM_MIN_MEDIAN_CENTS) ||
    input.velocity30d >= WARM_MIN_VELOCITY_30D ||
    input.watchCount >= WARM_MIN_WATCHES
  ) {
    return "warm";
  }
  if (input.medianCents != null || input.velocity30d > 0 || input.watchCount > 0) return "cold";
  return "tail";
}

export type BatchHeatInput = {
  gradeScope: string;
  medianCents: number | null;
  velocity30d: number;
  watchCount: number;
  wiisRiser: boolean;
  wiisAccelerating: boolean;
};

/**
 * Pure: the batch heat score — the slice-18B grade-then-value
 * score (heatScoreForSeries), plus velocity (log scale, capped),
 * watches (capped), and a wiis riser / accelerating boost.
 * Era is not a term: a hot modern card outranks a cold vintage
 * one at the same grade when its value/velocity says so.
 */
export function batchHeatScore(input: BatchHeatInput): number {
  const base = heatScoreForSeries(input.gradeScope, { latestMedianCents: input.medianCents, latestDay: null, setId: null });
  const velocity = input.velocity30d > 0 ? Math.min(30, Math.round(10 * Math.log10(1 + input.velocity30d))) : 0;
  const watches = Math.min(20, Math.max(0, input.watchCount) * 2);
  const riser = input.wiisAccelerating ? 15 : input.wiisRiser ? 10 : 0;
  return base + velocity + watches + riser;
}

/** Pure: the grade for a scope — "PSA-8" -> { company: "PSA", grade: "8" }; "raw" / "sealed" -> null. */
export function gradeFromScope(scope: string): SoldGrade {
  if (scope === "raw" || scope === "sealed") return null;
  const dash = scope.indexOf("-");
  if (dash <= 0) return null;
  const company = scope.slice(0, dash).trim();
  const grade = scope.slice(dash + 1).trim();
  if (!company || !grade) return null;
  return { company, grade };
}

/** Pure: the series key — `<printKey>::<gradeScope>`, e.g. `pop5-16::normal::PSA-8`. */
export function seriesKeyFor(printKeyValue: string, scope: string): string {
  return `${printKeyValue}::${scope}`;
}

/** Pure: split a series key back into its print key + grade scope, or null when it is not one. */
export function parseSeriesKey(seriesKey: string): { printKey: string; gradeScope: string } | null {
  const parts = seriesKey.split("::");
  if (parts.length !== 3) return null;
  const [cardId, slug, scope] = parts as [string, string, string];
  if (!cardId || !slug || !scope) return null;
  return { printKey: `${cardId}::${slug}`, gradeScope: scope };
}

/**
 * Pure: is this tail series due in this month's sampled pass?
 * Deterministic (djb2 over series key + YYYY-MM): the same
 * series is due in the same months on every instance, so the
 * tail spreads evenly instead of bunching — ~1 in 4 tail series
 * per month, ~quarterly per series.
 */
export function tailSeriesDueThisPass(seriesKey: string, now: Date): boolean {
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const text = `${seriesKey}::${month}`;
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash % TAIL_SAMPLE_DENOMINATOR === 0;
}

export type SeriesDueInput = {
  seriesKey: string;
  tier: CadenceTier;
  lastRefreshedAt: string | null;
};

/**
 * Pure: is this series due for a refresh now? Never refreshed
 * is always due. Otherwise the tier's interval must have passed
 * since the watermark — and a tail series must also land in this
 * month's sampled slice. A series fetched on-demand is skipped
 * by the next batch tick by this same rule, because the
 * on-demand fetch records the same watermark.
 */
export function seriesDue(input: SeriesDueInput, now: Date): boolean {
  if (!input.lastRefreshedAt) return true;
  const last = Date.parse(input.lastRefreshedAt);
  if (!Number.isFinite(last)) return true;
  const intervalMs = CADENCE_TIERS[input.tier].intervalHours * 60 * 60 * 1000;
  if (now.getTime() - last < intervalMs) return false;
  if (input.tier === "tail") return tailSeriesDueThisPass(input.seriesKey, now);
  return true;
}

/** Pure: the newest soldAt across fetched sales — what a refresh records as the watermark's coverage. Null when no sale carries a date. */
export function newestSoldAtSeen(soldAts: (string | null)[]): string | null {
  let newest: string | null = null;
  for (const soldAt of soldAts) {
    if (!soldAt) continue;
    const parsed = Date.parse(soldAt);
    if (!Number.isFinite(parsed)) continue;
    if (newest == null || parsed > Date.parse(newest)) newest = soldAt;
  }
  return newest;
}

/** One watermark row (migration 053, `series_refresh_state`). */
export type SeriesRefreshState = {
  seriesKey: string;
  lastRefreshedAt: string | null;
  lastSoldAtSeen: string | null;
  tier: CadenceTier;
  refreshCount: number;
  updatedAt: string | null;
};

/** One series on the batch queue, with every heat input attached. */
export type QueuedSeries = {
  key: string;
  cardId: string;
  printSlug: string;
  grade: SoldGrade;
  gradeScope: string;
  setId: string | null;
  seed: boolean;
  velocity30d: number;
  medianCents: number | null;
  latestSoldAt: string | null;
  watchCount: number;
  wiisRiser: boolean;
  wiisAccelerating: boolean;
  tier: CadenceTier;
  refreshIntervalHours: number;
  lastRefreshedAt: string | null;
  lastSoldAtSeen: string | null;
  refreshCount: number;
  heat: number;
  due: boolean;
};

/**
 * Pure: heat-ordered queue. Dan's seed set first (ranked by heat
 * among themselves), then the rest by batch heat (grade, then
 * value, then velocity/watches/riser), hottest first; ties go to
 * the stalest series (never refreshed first, then oldest
 * watermark), then first-seen order (Array sort is stable). The
 * same shape as orderSeriesByHeat, extended with the batch heat
 * inputs and the watermark's staleness.
 */
export function orderQueuedSeries(series: QueuedSeries[]): QueuedSeries[] {
  return [...series].sort((a, b) => {
    if (a.seed !== b.seed) return a.seed ? -1 : 1;
    if (b.heat !== a.heat) return b.heat - a.heat;
    const timeA = a.lastRefreshedAt ? Date.parse(a.lastRefreshedAt) : Number.NEGATIVE_INFINITY;
    const timeB = b.lastRefreshedAt ? Date.parse(b.lastRefreshedAt) : Number.NEGATIVE_INFINITY;
    if (timeA !== timeB) return timeA - timeB;
    return 0;
  });
}

/** Pure: the next series a worker should fetch — the hottest due series, or undefined when nothing is due. */
export function nextDueSeries(queue: QueuedSeries[]): QueuedSeries | undefined {
  return queue.find((series) => series.due);
}

/** One series' 30-day velocity + median, from price_sales. */
export type SeriesVelocity = {
  key: string;
  cardId: string;
  printSlug: string;
  gradeScope: string;
  velocity30d: number;
  median30dCents: number | null;
  latestSoldAt: string | null;
};

export type BatchQueueInput = {
  /** Wishlist series (the old favorites-only queue — now one input among several, not the whole queue). */
  favorites: FavoritePrint[];
  /** Series with recorded sales in the last 90 days, with 30-day velocity + median. */
  velocity: SeriesVelocity[];
  /** Demand per card: wishlist entries + readable saved-search rows, by card id. */
  watchCounts: Map<string, number>;
  /** wiis daily risers that resolved to a catalog card. */
  risers: WiisRiser[];
  /** Watermark rows, by series key. */
  states: Map<string, SeriesRefreshState>;
  /** Catalog set id per card id (for the seed-set check on velocity-only series). */
  setIdByCard: Map<string, string>;
  now?: Date;
};

/**
 * Pure: build the global heat-ranked queue from every heat
 * input. Series come from favorites, from recorded sales
 * (velocity), and from wiis risers (a riser with no series yet
 * enters as its card's raw series — the riser is a raw-price
 * signal); a series is one (print, grade) pair, deduped across
 * inputs. Seed series are pinned at the top. The queue is NOT
 * capped at 200 favorited prints anymore — it is every series
 * the inputs know about, heat-ordered; each tick takes only the
 * hottest due one.
 */
export function buildBatchQueue(input: BatchQueueInput): QueuedSeries[] {
  const now = input.now ?? new Date();
  type PartialSeries = {
    key: string;
    cardId: string;
    printSlug: string;
    grade: SoldGrade;
    gradeScope: string;
    setId: string | null;
    velocity30d: number;
    medianCents: number | null;
    latestSoldAt: string | null;
    watchCount: number;
    wiisRiser: boolean;
    wiisAccelerating: boolean;
  };
  const byKey = new Map<string, PartialSeries>();
  const upsert = (partial: PartialSeries): PartialSeries => {
    const key = seriesKeyFor(partial.key, partial.gradeScope);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, partial);
      return partial;
    }
    existing.velocity30d = Math.max(existing.velocity30d, partial.velocity30d);
    if (existing.medianCents == null) existing.medianCents = partial.medianCents;
    if (existing.latestSoldAt == null) existing.latestSoldAt = partial.latestSoldAt;
    existing.watchCount = Math.max(existing.watchCount, partial.watchCount);
    existing.wiisRiser = existing.wiisRiser || partial.wiisRiser;
    existing.wiisAccelerating = existing.wiisAccelerating || partial.wiisAccelerating;
    return existing;
  };
  const setIdFor = (cardId: string): string | null => input.setIdByCard.get(cardId) ?? null;
  for (const favorite of input.favorites) {
    upsert({
      key: favorite.key,
      cardId: favorite.cardId,
      printSlug: favorite.printSlug,
      grade: favorite.grade,
      gradeScope: favorite.gradeScope,
      setId: setIdFor(favorite.cardId),
      velocity30d: 0,
      medianCents: null,
      latestSoldAt: null,
      watchCount: input.watchCounts.get(favorite.cardId) ?? 0,
      wiisRiser: false,
      wiisAccelerating: false,
    });
  }
  for (const row of input.velocity) {
    const parsed = parsePrintKey(row.key);
    upsert({
      key: row.key,
      cardId: row.cardId,
      printSlug: parsed?.slug ?? row.printSlug,
      grade: gradeFromScope(row.gradeScope),
      gradeScope: row.gradeScope,
      setId: setIdFor(row.cardId),
      velocity30d: row.velocity30d,
      medianCents: row.median30dCents,
      latestSoldAt: row.latestSoldAt,
      watchCount: input.watchCounts.get(row.cardId) ?? 0,
      wiisRiser: false,
      wiisAccelerating: false,
    });
  }
  for (const riser of input.risers) {
    if (!riser.cardId) continue;
    const existing = [...byKey.values()].filter((series) => series.cardId === riser.cardId);
    if (existing.length === 0) {
      // A rising card with no series yet enters as its raw series:
      // the riser is a raw-price signal, so raw is the matching
      // series — never a guessed grade.
      upsert({
        key: printKey(riser.cardId, "normal"),
        cardId: riser.cardId,
        printSlug: "normal",
        grade: null,
        gradeScope: "raw",
        setId: setIdFor(riser.cardId),
        velocity30d: 0,
        medianCents: riser.rawPriceCents,
        latestSoldAt: null,
        watchCount: input.watchCounts.get(riser.cardId) ?? 0,
        wiisRiser: true,
        wiisAccelerating: riser.accelerating,
      });
    } else {
      for (const series of existing) {
        series.wiisRiser = true;
        series.wiisAccelerating = series.wiisAccelerating || riser.accelerating;
      }
    }
  }
  const queued: QueuedSeries[] = [];
  for (const partial of byKey.values()) {
    const seriesKey = seriesKeyFor(partial.key, partial.gradeScope);
    const state = input.states.get(seriesKey);
    const seed = isSeedSeries(partial.cardId, {
      latestMedianCents: partial.medianCents,
      latestDay: null,
      setId: partial.setId,
    });
    const tier = cadenceTierForSeries({
      medianCents: partial.medianCents,
      velocity30d: partial.velocity30d,
      watchCount: partial.watchCount,
      wiisRiser: partial.wiisRiser,
      wiisAccelerating: partial.wiisAccelerating,
      seed,
    });
    const lastRefreshedAt = state?.lastRefreshedAt ?? null;
    queued.push({
      ...partial,
      seed,
      tier,
      refreshIntervalHours: CADENCE_TIERS[tier].intervalHours,
      lastRefreshedAt,
      lastSoldAtSeen: state?.lastSoldAtSeen ?? null,
      refreshCount: state?.refreshCount ?? 0,
      heat: batchHeatScore({
        gradeScope: partial.gradeScope,
        medianCents: partial.medianCents,
        velocity30d: partial.velocity30d,
        watchCount: partial.watchCount,
        wiisRiser: partial.wiisRiser,
        wiisAccelerating: partial.wiisAccelerating,
      }),
      due: seriesDue({ seriesKey, tier, lastRefreshedAt }, now),
    });
  }
  return orderQueuedSeries(queued);
}

/** The watermark rows, by series key. A missing table (pre-053) reads as no watermark — every series due. */
export async function getSeriesRefreshStates(
  query: typeof dbQuery = dbQuery,
): Promise<Map<string, SeriesRefreshState>> {
  const states = new Map<string, SeriesRefreshState>();
  try {
    const rows = await query<{
      series_key: string;
      last_refreshed_at: string | Date | null;
      last_sold_at_seen: string | Date | null;
      tier: string | null;
      refresh_count: number | string | null;
      updated_at: string | Date | null;
    }>(
      `SELECT series_key, last_refreshed_at, last_sold_at_seen, tier, refresh_count, updated_at FROM series_refresh_state`,
    );
    for (const row of rows) {
      const tier = row.tier === "hot" || row.tier === "warm" || row.tier === "cold" || row.tier === "tail" ? row.tier : "cold";
      states.set(row.series_key, {
        seriesKey: row.series_key,
        lastRefreshedAt: row.last_refreshed_at ? new Date(row.last_refreshed_at).toISOString() : null,
        lastSoldAtSeen: row.last_sold_at_seen ? new Date(row.last_sold_at_seen).toISOString() : null,
        tier,
        refreshCount: typeof row.refresh_count === "number" ? row.refresh_count : Number.parseInt(String(row.refresh_count ?? "0"), 10) || 0,
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      });
    }
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return states;
    if (isDbNotSetupError(error)) return states;
    throw error;
  }
  return states;
}

/**
 * Record a refresh of one series — the shared write for the batch
 * workers AND the on-demand slice: whichever trigger fetched the
 * series stamps the watermark, so the next batch tick skips it
 * until its tier's interval passes. The newest sale date the
 * fetch covered advances the coverage (never backwards — a fetch
 * that surfaces only older sales does not rewind it). A missing
 * table (pre-053) is a silent no-op: the next tick simply treats
 * the series as never-refreshed again until the migration lands.
 */
export async function recordSeriesRefresh(
  seriesKey: string,
  input: { tier: CadenceTier; lastSoldAtSeen?: string | null; at?: Date },
  query: typeof dbQuery = dbQuery,
): Promise<void> {
  const at = (input.at ?? new Date()).toISOString();
  // The coverage date advances only forward, in JS — Postgres'
  // GREATEST returns NULL when any argument is NULL, so the
  // comparison lives here, not in the SQL.
  let lastSoldAtSeen: string | null = input.lastSoldAtSeen ?? null;
  try {
    const existing = await query<{ last_sold_at_seen: string | Date | null }>(
      `SELECT last_sold_at_seen FROM series_refresh_state WHERE series_key = $1`,
      [seriesKey],
    );
    const previous = existing[0]?.last_sold_at_seen ? new Date(existing[0].last_sold_at_seen).toISOString() : null;
    if (previous && lastSoldAtSeen && Date.parse(lastSoldAtSeen) <= Date.parse(previous)) lastSoldAtSeen = previous;
    if (!lastSoldAtSeen) lastSoldAtSeen = previous;
    await query(
      `INSERT INTO series_refresh_state (series_key, last_refreshed_at, last_sold_at_seen, tier, refresh_count, updated_at)
       VALUES ($1, $2, $3, $4, 1, $2)
       ON CONFLICT (series_key) DO UPDATE SET
         last_refreshed_at = EXCLUDED.last_refreshed_at,
         last_sold_at_seen = EXCLUDED.last_sold_at_seen,
         tier = EXCLUDED.tier,
         refresh_count = series_refresh_state.refresh_count + 1,
         updated_at = EXCLUDED.updated_at`,
      [seriesKey, at, lastSoldAtSeen, input.tier],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return;
    if (isDbNotSetupError(error)) return;
    throw error;
  }
}

/** Charsi's own 30-day velocity + median per series, in one aggregate query over price_sales. A missing table reads as no velocity. */
export async function loadSeriesVelocity(
  query: typeof dbQuery = dbQuery,
): Promise<SeriesVelocity[]> {
  try {
    const rows = await query<{
      print_key: string;
      grade_scope: string;
      card_id: string;
      velocity_30d: string | number | null;
      median_30d_cents: string | number | null;
      latest_sold_at: string | Date | null;
    }>(
      `SELECT print_key, grade_scope, card_id,
              COUNT(*) FILTER (WHERE sold_at >= now() - interval '30 days') AS velocity_30d,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY price_cents) FILTER (WHERE sold_at >= now() - interval '30 days') AS median_30d_cents,
              MAX(sold_at) AS latest_sold_at
         FROM price_sales
        WHERE sold_at >= now() - interval '90 days'
        GROUP BY print_key, grade_scope, card_id
        ORDER BY velocity_30d DESC
        LIMIT 1000`,
    );
    return rows.map((row) => {
      const parsed = parsePrintKey(row.print_key);
      return {
        key: row.print_key,
        cardId: row.card_id,
        printSlug: parsed?.slug ?? "normal",
        gradeScope: row.grade_scope,
        velocity30d: typeof row.velocity_30d === "number" ? row.velocity_30d : Number.parseInt(String(row.velocity_30d ?? "0"), 10) || 0,
        median30dCents:
          row.median_30d_cents == null ? null : Math.round(typeof row.median_30d_cents === "number" ? row.median_30d_cents : Number.parseFloat(String(row.median_30d_cents)) || 0),
        latestSoldAt: row.latest_sold_at ? new Date(row.latest_sold_at).toISOString() : null,
      };
    });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Demand per card: wishlist entries (the live watch signal) plus
 * readable saved-search rows (deprecated Dec 25 ~02:53am for
 * alerts, but the rows stay readable and still say someone cares
 * about the card). A missing table reads as no demand.
 */
export async function loadWatchCounts(
  entries: CollectionEntry[],
  query: typeof dbQuery = dbQuery,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.cardId, (counts.get(entry.cardId) ?? 0) + 1);
  try {
    const rows = await query<{ card_id: string | null; n: string | number | null }>(
      `SELECT card_id, COUNT(*) AS n FROM saved_searches WHERE card_id IS NOT NULL GROUP BY card_id`,
    );
    for (const row of rows) {
      if (!row.card_id) continue;
      const n = typeof row.n === "number" ? row.n : Number.parseInt(String(row.n ?? "0"), 10) || 0;
      counts.set(row.card_id, (counts.get(row.card_id) ?? 0) + n);
    }
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return counts;
    if (isDbNotSetupError(error)) return counts;
    throw error;
  }
  return counts;
}

export type BatchQueueDeps = {
  query?: typeof dbQuery;
  /** Override for tests — defaults to the live wishlists bucket. */
  listWishlists?: () => Promise<{ userId: string; entries: CollectionEntry[] }[]>;
  /** Override for tests — defaults to the live wiis fetch (cached 6h). */
  fetchRisers?: (now: Date) => Promise<WiisRiser[]>;
  /** Override for tests — defaults to the live catalog. */
  catalog?: IndexedCatalog;
  now?: Date;
};

/**
 * Load every heat input for one queue build. The wishlists load
 * keeps the old failure behavior (a database outage fails the
 * tick, it does not silently refresh nothing); the secondary
 * inputs degrade to empty when their tables are missing, so a
 * pre-053 / pre-velocity database still queues its favorites.
 */
export async function loadBatchQueueInputs(deps: BatchQueueDeps = {}): Promise<BatchQueueInput> {
  const now = deps.now ?? new Date();
  const query = deps.query ?? dbQuery;
  const lists = await (deps.listWishlists ?? (() => listAllInBucket("wishlists")))();
  const entries: CollectionEntry[] = lists.flatMap((list) => list.entries);
  const catalog = deps.catalog ?? getCatalog();
  const favorites = favoritePrintKeys(entries);
  const [velocity, watchCounts, states, riserResult] = await Promise.all([
    loadSeriesVelocity(query),
    loadWatchCounts(entries, query),
    getSeriesRefreshStates(query),
    (async (): Promise<WiisRiser[]> => {
      try {
        const fetched = deps.fetchRisers ? await deps.fetchRisers(now) : (await fetchWiisRisers(now)).risers;
        const setNameById = new Map<string, string>();
        for (const set of catalog.sets.values()) setNameById.set(set.id, set.alias ?? set.name);
        return resolveWiisRisers(fetched, catalog.cards, setNameById).filter((riser) => riser.cardId != null);
      } catch {
        return [];
      }
    })(),
  ]);
  const setIdByCard = new Map<string, string>();
  for (const card of catalog.cards) setIdByCard.set(card.id, card.set);
  return { favorites, velocity, watchCounts, risers: riserResult, states, setIdByCard, now };
}

/**
 * Load + build the queue in one call — what the poll ticks, the
 * SoldComps slot, and the house import call. Sealed series stay
 * in the queue (their set resolves through the sealed catalog);
 * the free-lane leg skips them, the SoldComps leg fetches them.
 */
export async function loadBatchQueue(deps: BatchQueueDeps = {}): Promise<QueuedSeries[]> {
  const input = await loadBatchQueueInputs(deps);
  // Sealed favorites resolve their set through the sealed catalog,
  // not the card catalog — patch the set ids in after the load.
  for (const favorite of input.favorites) {
    const sealed = findSealedProduct(favorite.cardId);
    if (sealed) input.setIdByCard.set(favorite.cardId, sealed.setId);
  }
  return buildBatchQueue(input);
}

/**
 * SoldComps budget — no probe, by design. SoldComps.io is
 * 2,000 credits/month (20/search + 1/sale), NOT 100 — the audit
 * conflated it with CompsAPI's 100 requests/month, slice 1 (PR
 * #148) built a credit guard on that wrong figure, and the guard
 * (soldcomps-credits.ts + migration 052) was REVERTED by PR #153.
 * The daily slot spends one search/day at ~30 credits (limit=10:
 * 20 + 10) — about 900/month, inside the 2,000 free tier — so
 * there is no guard table to read and nothing to enforce. A
 * probe built against the reverted 100-credit ceiling would
 * refuse the slot after ~3 searches a month. If a real guard is
 * ever wanted, it must be built against the 2,000-credit quota.
 */

/**
 * The house legs, keys-or-cut (slice 3c): Goldin + Fanatics via
 * CompsAPI and Heritage via ReefAPI stay wired but OFF unless
 * their keys exist in Vercel. Vercel env check Dec 26 ~01:12 UTC
 * (names only, 46 vars): COMPSAPI_KEY absent, REEFAPI_KEY
 * absent, SOLDCOMPS_API_KEY present. The keys themselves live in
 * Muse's secure connector store (CompsAPI free plan 40/100 used,
 * ReefAPI live-verified Dec 25 ~23:11 UTC) but raw values are
 * never exposed to Muse — the store returns only surrogates
 * swapped in on approved requests. Until Dan supplies both keys
 * via the Secure Vault capture flow from the provider dashboards,
 * the house import answers "keys missing" and spends no queue
 * slot; the batch work does not block on them.
 */
export function houseKeysConfigured(): boolean {
  return compsApiKeyConfigured() || reefApiKeyConfigured();
}
