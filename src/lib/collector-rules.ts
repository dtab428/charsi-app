import type { FavoritePrint } from "./price-history";

/**
 * Collector rules (slice 18B, spec §34.1 — Dan, Dec 24 ~11:19pm).
 *
 * API-first, scraping second, graceful degradation — per source:
 *
 * - eBay is the strictest lane. It bot-walls aggressively: the PSA
 *   scanner earned a ~23h eBay cooldown on Dec 24 from hourly search
 *   hits, so NOTHING hits eBay directly. eBay solds come only through
 *   SoldComps (2,000 free credits/month, 20 credits per search + 1 per
 *   sale returned — a limit=10 search costs at most 30 credits). The
 *   daily budget is TWO searches, split across the two crons that spend
 *   it: one for the 09:00 chart refresh, one for the 13:00 sales-import
 *   eBay leg (~60 credits/day, ~1,800/month, inside the free tier).
 * - Goldin / Fanatics Collect / Heritage publish results pages and
 *   tolerate scheduled fetches; they run in small batches with a delay
 *   between calls, and a wall still means back off, never hammer.
 * - TCGplayer is JS-heavy and protected: no scraping, API only, and
 *   there is no free API lane today — so there is no TCGplayer
 *   collector, not a quiet scraper.
 * - CompsAPI (PSA pops) and ReefAPI (130point) are sanctioned APIs
 *   with their own free quotas (100 and 1,000 credits/month); they
 *   degrade the same way.
 *
 * EVERY collector degrades gracefully on a wall: back off, log it in
 * the run summary, resume next run — never hammer a walled source.
 * A wall is a 429 or 403. A failed call is never billed by SoldComps
 * and never fails the whole run; the house that fails answers zero
 * for that house.
 */

/** SoldComps free tier: 2,000 credits/month, 20/search + 1/sale. */
export const SOLD_COMPS_MONTHLY_CREDITS = 2000;
/** One limit=10 search costs at most 20 + 10 = 30 credits. */
export const SOLD_COMPS_SEARCH_CREDITS = 30;
/** The whole day's SoldComps spend, across every cron that uses it. */
export const SOLD_COMPS_DAILY_SEARCH_BUDGET = 2;
/** Of the daily budget, the 09:00 chart refresh takes one search … */
export const SOLD_COMPS_REFRESH_PRICES_SHARE = 1;
/** … and the 13:00 sales-import eBay leg takes the other. */
export const SOLD_COMPS_SALES_IMPORT_SHARE = 1;
/** eBay solds per collector search — small batches, spaced out. */
export const EBAY_COLLECTOR_LIMIT = 10;
/** eBay series the sales-import leg collects per run — its share of the daily budget (see above). */
export const EBAY_COLLECTOR_PER_RUN = SOLD_COMPS_SALES_IMPORT_SHARE;
/** Cert pages checked per ingest run — the grader's public page is a
 * scrape, so it is capped and delayed, never bulked. */
export const MAX_CERT_CHECKS_PER_RUN = 5;

export type CollectorSource =
  | "soldcomps"
  | "goldin"
  | "fanatics"
  | "heritage"
  | "tcgplayer"
  | "compsapi"
  | "reefapi";

/**
 * How a source may be collected. `lane` is the only sanctioned lane:
 * "api" means a free sanctioned API, "scrape" means public results
 * pages where no free API exists, "none" means do not collect it.
 */
export type SourceTolerance = {
  lane: "api" | "scrape" | "none";
  /** Sales fetched per call — small batches, never a sweep. */
  batchSize: number;
  /** Milliseconds to wait between calls to this source. */
  delayMsBetweenCalls: number;
  /** Base backoff on a wall (429/403); doubled per consecutive wall. */
  backoffMsOnWall: number;
  notes: string;
};

export const SOURCE_TOLERANCE: Record<CollectorSource, SourceTolerance> = {
  soldcomps: {
    lane: "api",
    batchSize: EBAY_COLLECTOR_LIMIT,
    delayMsBetweenCalls: 0,
    backoffMsOnWall: 60_000,
    notes: "eBay solds only through SoldComps — never hit eBay directly; eBay bot-walls aggressively (Dec 24 ~23h cooldown from hourly search hits).",
  },
  goldin: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 30_000,
    notes: "Public results pages; no free API. Small batches with delays.",
  },
  fanatics: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 30_000,
    notes: "Public results pages (CompsAPI carries Fanatics data on the same 100 req/month free pool as /popcount).",
  },
  heritage: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 30_000,
    notes: "Public realized-price pages via ReefAPI 130point (1,000 free credits/month).",
  },
  tcgplayer: {
    lane: "none",
    batchSize: 0,
    delayMsBetweenCalls: 0,
    backoffMsOnWall: 0,
    notes: "JS-heavy and protected — no scraping, no free API lane today, so no collector.",
  },
  compsapi: {
    lane: "api",
    batchSize: 1,
    delayMsBetweenCalls: 0,
    backoffMsOnWall: 60_000,
    notes: "PSA pops via /v1/lookup + /v1/population; free plan 100 requests/month, 10/minute.",
  },
  reefapi: {
    lane: "api",
    batchSize: 1,
    delayMsBetweenCalls: 0,
    backoffMsOnWall: 60_000,
    notes: "130point past sales; 1,000 free credits/month, 5 credits per call.",
  },
};

/** Pure: a wall is a 429 or 403 — back off, log it, resume next run. */
export function isWalledStatus(status: number): boolean {
  return status === 429 || status === 403;
}

/** Pure: backoff for a source after N consecutive walls — exponential, capped at 10 minutes. */
export function backoffMsFor(source: CollectorSource, consecutiveWalls: number): number {
  const base = SOURCE_TOLERANCE[source].backoffMsOnWall;
  if (base <= 0) return 0;
  const walls = Math.max(1, Math.floor(consecutiveWalls) || 1);
  return Math.min(600_000, base * 2 ** (walls - 1));
}

/** Awaitable delay between collector calls. */
export function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Heat signal for one favorited (print, grade) series: what the
 * heat-ordered queue ranks on.
 */
export type HeatSignal = {
  /** Latest stored median, cents — the value signal. Null when unknown. */
  latestMedianCents: number | null;
  /** Latest stored price_history day (YYYY-MM-DD) — the staleness tiebreak. Null when never refreshed. */
  latestDay: string | null;
  /** Card release date (YYYY-MM-DD) — the vintage signal. Null when unknown. */
  releaseDate: string | null;
};

/**
 * Pure: the heat score for one series. Hottest first means vintage
 * PSA 8s and 9s and the most expensive cards at the top, working down
 * to lower-value cards — not alphabetical, not random, not stalest.
 * Grade dominates (a PSA 10 outranks a raw copy at any price), value
 * breaks grade ties (log scale, so a $10,000 card outranks a $100 one
 * without a $100,000 card swamping everything), vintage lifts WotC-era
 * cards. Ties fall to staleness in the sort below.
 */
export function heatScoreForSeries(gradeScope: string, signal: HeatSignal): number {
  let grade = 10;
  if (gradeScope !== "raw") {
    const dash = gradeScope.indexOf("-");
    const numeric = dash > 0 ? Number.parseFloat(gradeScope.slice(dash + 1)) : Number.NaN;
    grade = Number.isFinite(numeric) ? 50 + Math.min(10, numeric) * 5 : 60;
  }
  const median = signal.latestMedianCents;
  const value = median != null && median > 0 ? Math.min(70, Math.round(10 * Math.log10(median))) : 0;
  const year = signal.releaseDate ? Number.parseInt(signal.releaseDate.slice(0, 4), 10) : Number.NaN;
  const vintage = Number.isFinite(year) ? (year <= 2003 ? 25 : year <= 2010 ? 10 : 0) : 0;
  return grade + value + vintage;
}

export type HeatSeries = FavoritePrint & { signal: HeatSignal };

/**
 * Pure: heat-ordered queue for a run. Hottest series first; ties go to
 * the stalest series (never refreshed first, then oldest day), then
 * first-seen order (Array sort is stable). A hot card refreshed
 * yesterday does not hog the slot — the callers skip series refreshed
 * today before this sort runs.
 */
export function orderSeriesByHeat(series: HeatSeries[]): HeatSeries[] {
  return [...series].sort((a, b) => {
    const heat = heatScoreForSeries(b.gradeScope, b.signal) - heatScoreForSeries(a.gradeScope, a.signal);
    if (heat !== 0) return heat;
    const dayA = a.signal.latestDay ?? "";
    const dayB = b.signal.latestDay ?? "";
    if (dayA !== dayB) return dayA < dayB ? -1 : 1;
    return 0;
  });
}
