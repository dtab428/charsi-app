import type { CanonicalSale } from "./sales-adapters";
import type { PriceSaleRow } from "./price-history";

/**
 * Comp engine (slice 18, spec §19.3) — the rules every sale source
 * feeds through, pure functions over stored rows so tests never touch
 * a database or a live API.
 *
 * - No blending: a median is keyed strictly by exact card + print
 *   (language/edition live in the print key) + grader + grade. Raw
 *   copies never average with graded slabs — the Fossil Dragonite
 *   lesson (raw $300 vs PSA 9 $2,600) is the reason this is a rule,
 *   not a preference. Callers pass one grade scope only; this module
 *   refuses to mix scopes.
 * - All-in normalization: the comp price is always the all-in total
 *   (hammer + buyer's premium). An auction hammer without a premium
 *   never stands next to an eBay final sale price.
 * - Junk filtering: lots, proxies, mystery packs, damaged outliers,
 *   unpaid and estimated rows are excluded before any math.
 * - Recency + bid-count weighting: 0–30d sales weigh 1.0, 30–90d
 *   weigh 0.6, older weigh 0.25; a multi-bid auction weighs 1.0, a
 *   1-bid open weighs 0.5, a fixed-price sale weighs 0.8. The plain
 *   median is always shown beside the weighted one, so the weighting
 *   never hides what the raw sales say.
 * - Thin markets: fewer than 3 recent (≤90d) sales is thin — low
 *   confidence, stated plainly. 3–4 is medium.
 * - Cert trail: cert_number is indexed (migration 025); the same slab
 *   resold or resubmitted across platforms is one trail, newest first.
 */

export type CompSourceCounts = Partial<Record<string, number>>;

export type CompSummary = {
  /** The grade scope this summary is keyed on — never blended. */
  gradeScope: string;
  /** Plain median of all-in prices over usable sales, cents, or null. */
  medianCents: number | null;
  /**
   * Plain median of usable in-window sales, cents, or null — the
   * listing-header aggregate. Unlike medianCents, never nulled by the
   * §34.4 hide rule: the header shows it WITH the low–high range, so
   * a wide spread reads as a wide market instead of "no market
   * price". Callers that show it must show the range alongside, and
   * must never feed it into a % of market value — the % still hides
   * with the estimate (see market-value.ts dealForPrice).
   */
  medianCentsUnfiltered: number | null;
  /** Recency + bid-count weighted median, cents, or null. */
  weightedMedianCents: number | null;
  lowCents: number | null;
  highCents: number | null;
  /** Usable sales behind the medians (all time in the window given). */
  saleCount: number;
  /** Usable sales in the last 90 days — the thin-market denominator. */
  recentCount: number;
  /**
   * Slice 4 (Dec 25, Cardboard Terminal model): usable sales in the
   * last 30 days — the freshness count the card page shows beside
   * the last-updated date. Counted from the stored rows in the
   * window, never from a feed.
   */
  recent30dCount: number;
  /** Fewer than 3 recent sales. */
  thinMarket: boolean;
  /**
   * Slice 18B (§34.4): true when the surviving sales disagree by
   * multiples — the estimate is HIDDEN (medianCents and
   * weightedMedianCents are null) rather than publishing a median
   * nobody would act on. A missing estimate with a thin-market flag
   * is honest; a median of two sales $1,900 apart is not a price.
   */
  estimateHidden: boolean;
  /** Highest / lowest usable sale, or null when fewer than 2 sales. */
  disagreementRatio: number | null;
  confidence: "high" | "medium" | "low";
  /** Usable sales per source (ebay, goldin, fanatics, heritage, charsi_internal). */
  sources: CompSourceCounts;
  /** Median of the last 30 days vs median of 30–90 days ago, percent, or null when either side is empty. Positive means rising. */
  trendPct: number | null;
  /** Newest usable sale, ISO date/time, or null. */
  newestSoldAt: string | null;
};

/** A sale row this engine can price: all-in cents + scope + date + source + bid count. */
export type CompSaleInput = {
  priceCents: number;
  gradeScope: string;
  soldAt: string | null;
  source: string;
  bidCount: number | null;
  saleType: string | null;
  flags: string[];
  certNumber: string | null;
};

export function compInputFromCanonical(sale: CanonicalSale, gradeScope: string): CompSaleInput | null {
  if (sale.allInPriceCents == null) return null;
  return {
    priceCents: sale.allInPriceCents,
    gradeScope,
    soldAt: sale.soldAt,
    source: sale.source,
    bidCount: sale.bidCount,
    saleType: sale.saleType,
    flags: sale.flags,
    certNumber: sale.certNumber,
  };
}

export function compInputFromRow(row: PriceSaleRow): CompSaleInput | null {
  if (row.priceCents == null || row.priceCents <= 0) return null;
  return {
    priceCents: row.priceCents,
    gradeScope: row.gradeScope,
    soldAt: row.soldAt,
    source: row.source,
    bidCount: row.bidCount ?? null,
    saleType: row.saleType ?? null,
    flags: [],
    certNumber: row.certNumber ?? null,
  };
}

/** Pure: a row is usable in comps — priced, and carrying no exclusion flag. Unpaid / estimate / venue-ebay / junk rows never price anything. */
export function isUsableCompSale(input: CompSaleInput): boolean {
  if (!Number.isFinite(input.priceCents) || input.priceCents <= 0) return false;
  return input.flags.length === 0;
}

/** Pure: median of a sorted price list, cents, or null when empty. */
export function medianCentsOf(prices: number[]): number | null {
  const sorted = [...prices].filter((price) => Number.isFinite(price) && price > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

/** Pure: recency weight for a sale date — 0–30d high, 30–90d medium, older low. A dateless sale weighs like an old one: it is evidence, not recent evidence. */
export function recencyWeight(soldAt: string | null, asOf = new Date()): number {
  if (!soldAt) return 0.25;
  const parsed = Date.parse(soldAt);
  if (!Number.isFinite(parsed)) return 0.25;
  const days = (asOf.getTime() - parsed) / 86_400_000;
  if (days <= 30) return 1;
  if (days <= 90) return 0.6;
  return 0.25;
}

/** Pure: bid-count weight — a multi-bid auction is a market, a 1-bid open is barely one. Fixed-price sales sit between the two. */
export function bidWeight(input: CompSaleInput): number {
  if (input.bidCount != null) return input.bidCount >= 2 ? 1 : 0.5;
  const type = (input.saleType ?? "").toLowerCase();
  if (type.includes("auction")) return 0.8;
  return 0.8;
}

function weightedMedian(pairs: { price: number; weight: number }[]): number | null {
  const sorted = [...pairs].filter((pair) => Number.isFinite(pair.price) && pair.price > 0 && pair.weight > 0).sort((a, b) => a.price - b.price);
  if (sorted.length === 0) return null;
  const total = sorted.reduce((sum, pair) => sum + pair.weight, 0);
  let running = 0;
  for (const pair of sorted) {
    running += pair.weight;
    if (running >= total / 2) return pair.price;
  }
  return sorted[sorted.length - 1]?.price ?? null;
}

const DAY_MS = 86_400_000;

/** Slice 18B (§34.4): the comp window runs three years back, matching the chart window (§34.5). */
export const COMP_WINDOW_DAYS = 1095;

/**
 * Slice 18B (§34.4): surviving sales disagree by multiples when the
 * highest is at least this many times the lowest. At that spread the
 * sales are not one market — a median of them is not a price.
 */
export const WILD_DISAGREEMENT_RATIO = 3;

/** Pure: do these prices disagree by multiples? Needs at least 2 prices; a lone sale cannot disagree with itself. */
export function wildDisagreement(prices: number[]): boolean {
  const clean = [...prices].filter((price) => Number.isFinite(price) && price > 0).sort((a, b) => a - b);
  if (clean.length < 2) return false;
  const low = clean[0] ?? 0;
  const high = clean[clean.length - 1] ?? 0;
  if (low <= 0) return false;
  return high / low >= WILD_DISAGREEMENT_RATIO;
}

/** Pure: highest / lowest, or null when fewer than 2 prices. */
export function disagreementRatio(prices: number[]): number | null {
  const clean = [...prices].filter((price) => Number.isFinite(price) && price > 0).sort((a, b) => a - b);
  if (clean.length < 2) return null;
  const low = clean[0] ?? 0;
  if (low <= 0) return null;
  return Math.round(((clean[clean.length - 1] ?? 0) / low) * 10) / 10;
}

/**
 * Pure: the comp summary for one exact grade scope — never blended
 * across scopes. `inputs` may carry several scopes (a chart loads
 * them all); only `gradeScope` is counted. Sales older than `days`
 * (default 3 years) are ignored entirely; the recent window is 90 days
 * (thin-market denominator) and the fresh window is 30 days (the
 * card page's 30-day sale count). When the surviving sales disagree
 * by multiples, the estimate is hidden (both medians null,
 * estimateHidden true) — the sale count, low/high, and thin-market
 * flag still report, so the absence is explainable, not silent.
 */
export function compSummary(inputs: CompSaleInput[], gradeScope: string, asOf = new Date(), days = COMP_WINDOW_DAYS): CompSummary {
  const windowStart = asOf.getTime() - days * DAY_MS;
  const recentStart = asOf.getTime() - 90 * DAY_MS;
  const freshStart = asOf.getTime() - 30 * DAY_MS;
  const usable = inputs.filter((input) => input.gradeScope === gradeScope && isUsableCompSale(input)).filter((input) => {
    if (!input.soldAt) return true;
    const parsed = Date.parse(input.soldAt);
    return !Number.isFinite(parsed) || parsed >= windowStart;
  });
  const prices = usable.map((input) => input.priceCents);
  const recent = usable.filter((input) => {
    if (!input.soldAt) return false;
    const parsed = Date.parse(input.soldAt);
    return Number.isFinite(parsed) && parsed >= recentStart;
  });
  const fresh = usable.filter((input) => {
    if (!input.soldAt) return false;
    const parsed = Date.parse(input.soldAt);
    return Number.isFinite(parsed) && parsed >= freshStart;
  });
  const older = usable.filter((input) => {
    if (!input.soldAt) return false;
    const parsed = Date.parse(input.soldAt);
    return Number.isFinite(parsed) && parsed < freshStart && parsed >= recentStart;
  });
  const freshMedian = medianCentsOf(fresh.map((input) => input.priceCents));
  const olderMedian = medianCentsOf(older.map((input) => input.priceCents));
  const trendPct = freshMedian != null && olderMedian != null && olderMedian > 0 ? Math.round(((freshMedian - olderMedian) / olderMedian) * 1000) / 10 : null;
  const sources: CompSourceCounts = {};
  for (const input of usable) sources[input.source] = (sources[input.source] ?? 0) + 1;
  const newest = usable
    .map((input) => input.soldAt)
    .filter((date): date is string => date != null && Number.isFinite(Date.parse(date)))
    .sort()
    .pop();
  const recentCount = recent.length;
  const recent30dCount = fresh.length;
  const confidence: CompSummary["confidence"] = recentCount >= 5 ? "high" : recentCount >= 3 ? "medium" : "low";
  const sortedPrices = [...prices].sort((a, b) => a - b);
  const estimateHidden = wildDisagreement(prices);
  // The plain median, computed once: the estimate (medianCents) is
  // nulled when the rule fires, but the header aggregate
  // (medianCentsUnfiltered) keeps it — shown with the range, never
  // as a lone estimate.
  const plainMedian = medianCentsOf(prices);
  return {
    gradeScope,
    medianCents: estimateHidden ? null : plainMedian,
    medianCentsUnfiltered: plainMedian,
    weightedMedianCents: estimateHidden
      ? null
      : weightedMedian(usable.map((input) => ({ price: input.priceCents, weight: recencyWeight(input.soldAt, asOf) * bidWeight(input) }))),
    lowCents: sortedPrices[0] ?? null,
    highCents: sortedPrices[sortedPrices.length - 1] ?? null,
    saleCount: usable.length,
    recentCount,
    recent30dCount,
    thinMarket: recentCount < 3,
    estimateHidden,
    disagreementRatio: disagreementRatio(prices),
    confidence,
    sources,
    trendPct,
    newestSoldAt: newest ?? null,
  };
}

/**
 * Pure: the cert trail for one slab — every usable sale carrying
 * that cert number, newest first. A cert that appears twice is a
 * repeat sale or a resubmission; the trail is the evidence, never a
 * verdict about which sale is "the" price.
 */
export function certTrail(inputs: CompSaleInput[], certNumber: string): CompSaleInput[] {
  const wanted = certNumber.trim();
  if (!wanted) return [];
  return inputs
    .filter((input) => input.certNumber != null && input.certNumber.trim() === wanted && isUsableCompSale(input))
    .sort((a, b) => {
      const timeA = a.soldAt ? Date.parse(a.soldAt) : Number.NEGATIVE_INFINITY;
      const timeB = b.soldAt ? Date.parse(b.soldAt) : Number.NEGATIVE_INFINITY;
      return timeB - timeA;
    });
}

/**
 * Pure: one digestible line for the sales view — recent sales, median
 * by grade, and trend at a glance (the Alt / PriceCharting bar, §31).
 * Empty when there is nothing to summarize; the thin-market flag is
 * part of the line, never hidden.
 */
export function compSummaryLine(summary: CompSummary): string | null {
  if (summary.saleCount === 0 || summary.medianCents == null) return null;
  const dollars = (cents: number): string => {
    try {
      return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents >= 20000 ? 0 : 2 }).format(cents / 100);
    } catch {
      return `$${(cents / 100).toFixed(2)}`;
    }
  };
  const sourceBits = Object.entries(summary.sources)
    .map(([source, count]) => ({ source, count: count ?? 0 }))
    .sort((a, b) => b.count - a.count)
    .map(({ source, count }) => `${sourceLabel(source)} ${count}`);
  const trend = summary.trendPct == null ? null : summary.trendPct >= 0 ? `▲ ${summary.trendPct}%` : `▼ ${Math.abs(summary.trendPct)}%`;
  const parts = [`Median ${dollars(summary.medianCents)}`, `${summary.saleCount} sale${summary.saleCount === 1 ? "" : "s"} (${sourceBits.join(", ")})`];
  if (trend) parts.push(`${trend} last 30 days`);
  if (summary.thinMarket) parts.push("Thin market — few recent sales");
  return parts.join(" · ");
}

/** Pure: the display name for a comp source. `charsi_internal` reads as Charsi, never as a house. */
export function sourceLabel(source: string): string {
  if (source === "charsi_internal" || source === "charsi") return "Charsi";
  if (source === "soldcomps") return "eBay";
  if (source === "ebay") return "eBay";
  if (source === "goldin") return "Goldin";
  if (source === "fanatics") return "Fanatics";
  if (source === "heritage") return "Heritage";
  if (source === "alt") return "Alt";
  return source;
}
