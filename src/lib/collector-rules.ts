import type { FavoritePrint } from "./price-history";

/**
 * Collector rules (slice 18B, spec §34.1 — Dan, Dec 24 ~11:19pm).
 *
 * API-first, scraping second, graceful degradation — per source:
 *
 * - eBay is the strictest lane. It bot-walls aggressively: the PSA
 *   scanner earned a ~23h eBay cooldown on Dec 24 from hourly search
 *   hits, so the SoldComps API stays the sanctioned eBay route for
 *   metered searches: 100 free credits/month (verified Dec 25 — the
 *   2,000 figure was never real), 20 credits per search + 1 per sale
 *   returned, a limit=10 search costs at most 30 credits. The daily
 *   schedule is TWO searches — one for the 09:00 chart refresh, one
 *   for the sales-poll's daily SoldComps slot — projecting to
 *   ~1,800/month, 18x the quota, so the SCHEDULE does not hold the
 *   budget; the credit guard in soldcomps-credits.ts does. It
 *   reserves the max cost of each search and refuses once the
 *   month's spend would pass 90 (100 quota − 10 reserve), so in
 *   practice ~3 max-cost searches a month get through and the rest
 *   are blocked and logged. The FREE lane (slice 2,
 *   free-lane-ebay.ts) reads eBay's public sold-search page only as
 *   its LAST resort, once per series fetch at most, after the
 *   aggregators, with the longest delay and backoff — and the
 *   aggregators (CardTrack, PokeDealFinder, Hoshino, TCGParty,
 *   Gempire) first, because they publish the same eBay solds in
 *   structured tables. A wall still means back off, never hammer.
 *   There is no public eBay push feed — the fastest honest cadence
 *   is the 15-minute poll (see the poll section below); nothing here
 *   promises or assumes instant eBay sale detection.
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

/**
 * SoldComps free tier: 100 credits/month (verified Dec 25 — the
 * 2,000 figure this used to say was never real), 20/search + 1/sale.
 */
export const SOLD_COMPS_MONTHLY_CREDITS = 100;
/** Credits held back every month as a reserve — the guard stops spending at 90, never at 100. */
export const SOLD_COMPS_CREDIT_RESERVE = 10;
/** The guard's hard ceiling: quota minus reserve. No search's reserve may push the month's spend past this. */
export const SOLD_COMPS_MONTHLY_SPEND_LIMIT = SOLD_COMPS_MONTHLY_CREDITS - SOLD_COMPS_CREDIT_RESERVE;
/** One limit=10 search costs at most 20 + 10 = 30 credits. */
export const SOLD_COMPS_SEARCH_CREDITS = 30;
/** The day's SoldComps SCHEDULE — two slots, across every cron that uses it. This is a slot count, not a budget: the monthly budget is enforced by the credit guard (soldcomps-credits.ts), which blocks a slot's search once the month's spend would pass 90. */
export const SOLD_COMPS_DAILY_SEARCH_BUDGET = 2;
/** Of the daily budget, the 09:00 chart refresh takes one search … */
export const SOLD_COMPS_REFRESH_PRICES_SHARE = 1;
/** … and the sales-poll's daily SoldComps slot takes the other. */
export const SOLD_COMPS_SALES_POLL_SHARE = 1;
/** eBay solds per collector search — small batches, spaced out. */
export const EBAY_COLLECTOR_LIMIT = 10;
/** eBay series the sales-poll spends its search on — its share of the daily budget (see above). */
export const EBAY_COLLECTOR_PER_RUN = SOLD_COMPS_SALES_POLL_SHARE;
/** Cert pages checked per ingest run — the grader's public page is a
 * scrape, so it is capped and delayed, never bulked. */
export const MAX_CERT_CHECKS_PER_RUN = 5;

/**
 * The 15-minute poll (Dan, Dec 25 ~00:08am — the speed reality
 * check). There is NO public eBay push feed for "a sale just
 * happened": sale detection can only be polling sold-listing
 * searches, plus SoldComps as the sanctioned API route. The
 * fastest honest cadence for eBay sales is therefore the 15-minute
 * poll — nothing in this slice promises or assumes instant eBay
 * sale detection (Discord gateway events ARE instant, but that is
 * Discord pushing its own posts, not eBay pushing sales).
 *
 * The math that caps the poll (do it, don't assume it):
 * - 15 minutes × 96 polls/day. One SoldComps search per poll would
 *   be 96 searches/day × 30 credits = 2,880 credits/day,
 *   ~86,400 a month — 864× the 100-credit tier. Unlimited polls are
 *   not an option.
 * - 100 credits/month ÷ 30 credits/search ≈ 3 searches/month.
 *   The two-searches-a-day schedule projects to 2 × 30 days × 30
 *   credits = 1,800 credits/month — 18× the quota — so the schedule
 *   alone would burn the month in ~2 days. The credit guard
 *   (soldcomps-credits.ts) is what actually holds the budget: it
 *   reserves each search's max cost and refuses once the month's
 *   spend would pass 90 (100 − 10 reserve). In practice ~3
 *   max-cost searches a month get through; the rest are blocked
 *   and logged. The free lane (slice 2) now gives the other 95
 *   ticks a $0 lane, so the poll keeps collecting without SoldComps.
 * - So of the 96 daily polls, exactly ONE spends a SoldComps
 *   search: the 12:00 UTC slot (poll 48). The other daily search
 *   belongs to the 09:00 chart refresh. The other 95 polls spend
 *   nothing on SoldComps — they are the free lane's ticks (slice 2,
 *   free-lane-ebay.ts), fetching eBay solds from public sold pages
 *   + aggregators at $0 (never hammer a walled source; eBay is in a
 *   cooldown until Dec 25, 3:43pm EST from the scanner's hourly
 *   browser hits).
 * Each poll rotates one heat-top series; the SoldComps slot spends
 * its search on the next heat-top series not refreshed today —
 * when the guard still has headroom for it.
 */

/** The honest eBay sale-detection cadence: one poll every 15 minutes. */
export const EBAY_SALES_POLL_INTERVAL_MINUTES = 15;
/** 24h × 60min ÷ 15min — the polls in one day. */
export const EBAY_SALES_POLLS_PER_DAY = 96;
/**
 * The 15-minute ticks that may spend a SoldComps search (poll index
 * in the day, UTC). Exactly one: 12:00 UTC. The other daily search
 * is the 09:00 chart refresh's — the two together are the whole
 * daily budget (SOLD_COMPS_DAILY_SEARCH_BUDGET = 2).
 */
export const SOLD_COMPS_POLL_SLOTS: readonly number[] = [48];

/** Pure: the 15-minute poll index (0–95, UTC) a date falls in. */
export function pollIndexForDate(date: Date): number {
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  return Math.floor(minutes / EBAY_SALES_POLL_INTERVAL_MINUTES) % EBAY_SALES_POLLS_PER_DAY;
}

/** Pure: may this poll tick spend a SoldComps search? Only the slot ticks may. */
export function isSoldCompsPollSlot(pollIndex: number): boolean {
  return SOLD_COMPS_POLL_SLOTS.includes(pollIndex);
}

/** Pure: minutes from `date` until the next SoldComps slot tick (12:00 UTC, or tomorrow's). */
export function minutesUntilNextSoldCompsSlot(date: Date): number {
  const now = date.getUTCHours() * 60 + date.getUTCMinutes();
  const slots = SOLD_COMPS_POLL_SLOTS.map((poll) => poll * EBAY_SALES_POLL_INTERVAL_MINUTES).sort((a, b) => a - b);
  for (const slot of slots) {
    if (slot >= now) return slot - now;
  }
  return slots[0] + 24 * 60 - now;
}

/** Pure: the month's SoldComps credit projection for a daily search rate — 2/day projects to 1,800, which is 18x the 100-credit tier. The projection deliberately EXCEEDS the quota: the schedule alone cannot hold the budget, and the credit guard (soldcomps-credits.ts) is what caps actual spend at 90/month. */
export function soldCompsMonthlyCreditProjection(searchesPerDay: number): number {
  return Math.max(0, Math.floor(searchesPerDay)) * 30 * SOLD_COMPS_SEARCH_CREDITS;
}

/** Pure: searches left in today's budget after `spent` — the hard cap, never negative. */
export function soldCompsSearchesRemaining(searchesSpentToday: number): number {
  return Math.max(0, SOLD_COMPS_DAILY_SEARCH_BUDGET - Math.max(0, Math.floor(searchesSpentToday)));
}

/** Pure: the poll tick's plan — what this 15-minute tick may do. */
export function pollTickPlan(date: Date): {
  pollIndex: number;
  soldCompsSlot: boolean;
  nextSlotInMinutes: number;
  searchesPerDay: number;
  monthlyCreditProjection: number;
} {
  const pollIndex = pollIndexForDate(date);
  return {
    pollIndex,
    soldCompsSlot: isSoldCompsPollSlot(pollIndex),
    nextSlotInMinutes: minutesUntilNextSoldCompsSlot(date),
    searchesPerDay: SOLD_COMPS_DAILY_SEARCH_BUDGET,
    monthlyCreditProjection: soldCompsMonthlyCreditProjection(SOLD_COMPS_DAILY_SEARCH_BUDGET),
  };
}

export type CollectorSource =
  | "soldcomps"
  | "goldin"
  | "fanatics"
  | "heritage"
  | "tcgplayer"
  | "compsapi"
  | "reefapi"
  | "cardtrack"
  | "pokedealfinder"
  | "hoshino"
  | "tcgparty"
  | "gempire"
  | "tcgx"
  | "psa-apr"
  | "ebay";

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
  cardtrack: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): public per-card recent-sales table (title, grade, venue, date, cert, price). No key, no quota.",
  },
  pokedealfinder: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): public per-card recent-sales table (date, variant, format, market, price). USD rows only — GBP rows are dropped, never converted.",
  },
  hoshino: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): public per-card recent-sales table (sold, venue, region, grade, price). The $ figure is the price when a cell carries two currencies.",
  },
  tcgparty: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): eBay sold history per card. Generic row parser — a row it cannot read is dropped, never guessed.",
  },
  gempire: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): public sold-history table (date, type, price). Best Offer rows land at the accepted price; Unpaid/Relisted rows are dropped.",
  },
  tcgx: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): 'Last Sold' list (Best Accepted Offer at the accepted price). No per-row venue — rows are dropped rather than misattributed; page needs a site-internal numeric id, so no URL builder.",
  },
  "psa-apr": {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 2_000,
    backoffMsOnWall: 60_000,
    notes: "Free lane (slice 2): PSA CardFacts Auction Prices Realized (date, price, grade, lot #, house, cert). eBay lot # is the native item id; cert published. Page needs a site-internal numeric id, so no URL builder.",
  },
  ebay: {
    lane: "scrape",
    batchSize: 10,
    delayMsBetweenCalls: 5_000,
    backoffMsOnWall: 300_000,
    notes: "Free lane (slice 2), STRICTEST: eBay's public sold-search page, last resort only, once per series fetch at most, after the aggregators. A wall backs off 5 minutes and the run moves on.",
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
  /** Catalog set id (e.g. "ecard1") — whole-set seeds match on it. Null when unknown. */
  setId: string | null;
};

/**
 * Dan's seed set (Dec 25 ~00:01am): the cards the queue starts with,
 * ranked by value/heat among themselves, ahead of everything else.
 * Resolved against the catalog (data/catalog/pokemon.json):
 * - Gold Star Rayquaza (ex8-107), Espeon Gold Star (pop5-16),
 *   Lugia SL7 (col1-SL7)
 * - The scanner's 8: Rayquaza Deoxys #22 reverse holo (ex8-22),
 *   Tyranitar ex #111 (ex10-111), Dragonite Expedition holo
 *   (ecard1-9), Giratina LV.X DP38 (dpp-DP38), Rayquaza C LV.X
 *   DP47 (dpp-DP47), Karen's Umbreon (ja-VS1-091, Japanese VS),
 *   Umbreon ex #112 (ex10-112), Espeon #4/113 reverse holo
 *   (ex11-4, Delta Species)
 */
export const SEED_HEAT_CARD_IDS: ReadonlySet<string> = new Set([
  "ex8-107",
  "pop5-16",
  "col1-SL7",
  "ex8-22",
  "ex10-111",
  "ecard1-9",
  "dpp-DP38",
  "dpp-DP47",
  "ja-VS1-091",
  "ex10-112",
  "ex11-4",
]);

/**
 * Whole-set seeds from the same list: every Expedition Base Set holo
 * (ecard1) and the rest of the Unseen Forces set (ex10, including
 * Umbreon Unseen Forces) start at the top with the named cards.
 */
export const SEED_HEAT_SET_IDS: ReadonlySet<string> = new Set(["ecard1", "ex10"]);

/** Pure: is this series in Dan's seed set — by card, or by set? */
export function isSeedSeries(cardId: string, signal: HeatSignal): boolean {
  if (SEED_HEAT_CARD_IDS.has(cardId)) return true;
  if (signal.setId != null && SEED_HEAT_SET_IDS.has(signal.setId)) return true;
  return false;
}

/**
 * Pure: the heat score for one series — value/heat ranking (Dan,
 * Dec 25 ~00:01am). Grade dominates (a PSA 10 outranks a raw copy at
 * any price), value breaks grade ties (log scale, so a $10,000 card
 * outranks a $100 one without a $100,000 card swamping everything).
 * Era is NOT a sort key: vintage PSA 8s and 9s rank at the top
 * because they ARE the highest-value cards, not because they are
 * old — that corrects the Dec 24 ~11:19pm vintage-first note and
 * the Dec 25 ~00:00 vintage-before-modern refinement. Ties fall to
 * staleness in the sort below; the seed set ranks ahead of the
 * score entirely (isSeedSeries).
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
  return grade + value;
}

export type HeatSeries = FavoritePrint & { signal: HeatSignal };

/**
 * Pure: heat-ordered queue for a run. Dan's seed set first (ranked
 * by value/heat among themselves), then the rest by heat score
 * (grade, then value), hottest first; ties go to the stalest series
 * (never refreshed first, then oldest day), then first-seen order
 * (Array sort is stable). A hot card refreshed yesterday does not
 * hog the slot — the callers skip series refreshed today before
 * this sort runs.
 */
export function orderSeriesByHeat(series: HeatSeries[]): HeatSeries[] {
  return [...series].sort((a, b) => {
    const seedA = isSeedSeries(a.cardId, a.signal) ? 0 : 1;
    const seedB = isSeedSeries(b.cardId, b.signal) ? 0 : 1;
    if (seedA !== seedB) return seedA - seedB;
    const heat = heatScoreForSeries(b.gradeScope, b.signal) - heatScoreForSeries(a.gradeScope, a.signal);
    if (heat !== 0) return heat;
    const dayA = a.signal.latestDay ?? "";
    const dayB = b.signal.latestDay ?? "";
    if (dayA !== dayB) return dayA < dayB ? -1 : 1;
    return 0;
  });
}
