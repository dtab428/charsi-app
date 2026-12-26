import { editionOf, finishOf } from "./format";
import { searchCardName } from "./links";
import {
  neonSoldCompsCreditStore,
  soldCompsMonthKey,
  soldCompsSearchActualCost,
  soldCompsSearchCostEstimate,
  type SoldCompsCreditStore,
} from "./soldcomps-credits";
import type { PublicCard } from "./types";

/**
 * SoldComps.io — the eBay sold-listings API behind recent solds and price
 * history. One endpoint, GET /v1/sold, Bearer SOLDCOMPS_API_KEY. Free tier:
 * 100 credits/month (verified Dec 25 — the 2,000 figure this used to say
 * was never real), 20 credits per search + 1 per sale returned. The
 * stats (median, p25, p75) are computed over every matching sale no matter
 * how small `limit` is, so the cron asks for few items — it only stores the
 * stats.
 *
 * Every search passes the monthly credit guard (soldcomps-credits.ts)
 * BEFORE it spends: the guard reserves the search's maximum cost
 * against a persisted monthly counter in Neon and refuses the search
 * once the month's spend would pass 90 (100 quota − 10 reserve). A
 * walled (429/403) or failed call is never billed, so its reserve is
 * refunded in full; a completed search settles to 20 + sales
 * returned. When the counter is unreadable the guard fails closed
 * and no search runs — see soldcomps-credits.ts.
 *
 * All network lives in this one module so tests can stub the global fetch.
 * The key is read from the environment only and is never logged. Without
 * it, fetchSoldComps answers { configured: false } instead of throwing.
 *
 * Raw and graded prices must never mix in one query: the Dec 2 live test
 * on Fossil Dragonite 1st Ed holo gave a raw median of $300 and a PSA 9
 * median of $2,600 for the same card, so a mixed median is meaningless.
 * Raw queries exclude graded/lot sales; graded queries carry the company
 * and grade terms instead.
 */

const SOLD_ENDPOINT = "https://www.soldcomps.io/v1/sold";

/** True when a SoldComps key is set. The key value itself is never exposed. */
export function soldCompsConfigured(): boolean {
  return Boolean(process.env.SOLDCOMPS_API_KEY?.trim());
}

export type SoldGrade = { company: string; grade: string } | null;

function editionTerm(printSlug: string | null | undefined): string | null {
  const edition = editionOf(printSlug);
  if (edition === "first") return '"1st edition"';
  if (edition === "shadowless") return '"shadowless"';
  if (edition === "unlimited") return "unlimited";
  return null;
}

function finishTerm(printSlug: string | null | undefined): string | null {
  const finish = finishOf(printSlug);
  if (finish === "holo") return "holo";
  if (finish === "reverse") return '"reverse holo"';
  if (finish === "normal") return "non-holo";
  return null;
}

/**
 * Pure: one eBay-style keyword query for one print, from catalog data.
 * Raw: name, set, number, edition/finish terms, minus graded and lot
 * sales. Graded: the same base terms plus the quoted "COMPANY GRADE"
 * phrase, and no minus terms — the grade terms are the filter.
 */
export function buildSoldQuery(card: PublicCard, printSlug: string | null, grade: SoldGrade = null): string {
  // searchCardName swaps the catalog's ★ for the words "Gold Star" — a
  // sold-data keyword search has the same problem as the eBay query: no
  // seller writes a literal ★ in a title.
  const parts: string[] = [searchCardName(card), card.setName];
  parts.push(card.printedTotal ? `${card.number}/${card.printedTotal}` : card.number);
  const edition = editionTerm(printSlug);
  if (edition) parts.push(edition);
  const finish = finishTerm(printSlug);
  if (finish) parts.push(finish);
  if (grade) {
    parts.push(`"${grade.company.trim()} ${grade.grade.trim()}"`);
  } else {
    parts.push("-psa", "-cgc", "-bgs", "-lot");
  }
  return parts.filter(Boolean).join(" ");
}

/**
 * Pure: a SoldComps query for one grader at any grade — the base terms
 * plus the quoted company, no minus terms. Used when /lastsold names a
 * grader but no grade. The company term is a title match, so a listing
 * that names two graders could slip in; the grade is labelled "any
 * grade" in the answer so the breadth is honest.
 */
export function buildGraderOnlySoldQuery(card: PublicCard, printSlug: string | null, company: string): string {
  const parts: string[] = [searchCardName(card), card.setName];
  parts.push(card.printedTotal ? `${card.number}/${card.printedTotal}` : card.number);
  const edition = editionTerm(printSlug);
  if (edition) parts.push(edition);
  const finish = finishTerm(printSlug);
  if (finish) parts.push(finish);
  parts.push(`"${company.trim().toUpperCase()}"`);
  return parts.filter(Boolean).join(" ");
}

export type SoldSale = {
  itemId: string | null;
  title: string;
  priceCents: number | null;
  soldAt: string | null;
  url: string | null;
  /** Why the sale is left out of the stats: lot, replica, outlier, ... Empty means counted. */
  flags: string[];
  bestOfferAccepted: boolean;
};

export type SoldCompsResult =
  | { configured: false }
  | {
      configured: true;
      medianCents: number | null;
      p25Cents: number | null;
      p75Cents: number | null;
      /** Clean sales behind the stats (count minus excluded junk). */
      count: number;
      items: SoldSale[];
      /**
       * Slice 18B: true when SoldComps answered 429/403 — eBay (or its
       * upstream) walled the call. Callers back off and resume next
       * run; a walled call is never billed and never fails the run.
       */
      walled?: boolean;
      /**
       * Slice 1 (credit guard, Dec 25): true when the monthly credit
       * guard refused the search — the month's spend would pass 90
       * (100 quota − 10 reserve), or the spend counter was
       * unreadable. No network call was made and nothing was spent.
       * Callers fall back to stored sales and say so.
       */
      blocked?: boolean;
    };

type ParsedStats = Omit<Extract<SoldCompsResult, { configured: true }>, "configured">;

function asCents(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/**
 * Pure: parse a GET /v1/sold response. Stats live under `stats`
 * (median, p25, p75 in dollars, excluded junk count); a flat
 * { median, p25, p75, count, items } shape is accepted too. Junk sales
 * stay in `items` with their flags so a reader can eyeball them, but the
 * stored stats already exclude them.
 */
export function parseSoldCompsResponse(payload: unknown): ParsedStats {
  const empty: ParsedStats = { medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [] };
  if (!payload || typeof payload !== "object") return empty;
  const root = payload as Record<string, unknown>;
  const stats = root.stats && typeof root.stats === "object" ? (root.stats as Record<string, unknown>) : root;
  const excluded = typeof stats.excluded === "number" && Number.isFinite(stats.excluded) ? Math.max(0, Math.floor(stats.excluded)) : 0;
  const rawCount = typeof root.count === "number" && Number.isFinite(root.count) ? Math.max(0, Math.floor(root.count)) : 0;
  const itemsRaw = Array.isArray(root.items) ? root.items : [];
  const items: SoldSale[] = itemsRaw.map((entry) => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const price = item.sold_price && typeof item.sold_price === "object" ? (item.sold_price as Record<string, unknown>).value : item.price;
    const flags = Array.isArray(item.flags) ? item.flags.filter((flag): flag is string => typeof flag === "string") : [];
    return {
      itemId: asString(item.item_id),
      title: asString(item.title) ?? "",
      priceCents: asCents(price),
      soldAt: asString(item.sold_at),
      url: asString(item.url),
      flags,
      bestOfferAccepted: item.best_offer_accepted === true,
    };
  });
  return {
    medianCents: asCents(stats.median),
    p25Cents: asCents(stats.p25),
    p75Cents: asCents(stats.p75),
    count: Math.max(0, rawCount - excluded) || items.filter((item) => item.flags.length === 0).length,
    items,
  };
}

export type FetchSoldCompsDeps = {
  /**
   * Override for tests — defaults to the Neon-backed monthly counter.
   * Production must never pass a permissive store here: the default
   * is the guard, and the guard fails closed when unreadable.
   */
  creditStore?: SoldCompsCreditStore;
};

/**
 * One search against SoldComps. Returns { configured: false } when the key
 * is unset — never throws for a missing key. A failed call (bad key, quota,
 * eBay upstream, network) also never throws: it answers with empty stats
 * so one bad print cannot fail a whole cron run. Failed calls are not
 * billed by SoldComps.
 *
 * The monthly credit guard runs first (see the module header): the
 * search's maximum cost is reserved against the persisted monthly
 * counter before any network call, and the reserve settles to the
 * actual cost (20 + sales returned) afterwards — a walled or failed
 * call refunds in full. When the guard refuses, the answer is
 * { configured: true, blocked: true } with empty stats and NO network
 * call; the refusal is logged so a blocked cron slot is visible in
 * the runtime logs instead of looking like "no sales found".
 */
export async function fetchSoldComps(query: string, limit = 50, deps: FetchSoldCompsDeps = {}): Promise<SoldCompsResult> {
  const key = process.env.SOLDCOMPS_API_KEY?.trim();
  if (!key) return { configured: false };
  const empty: Extract<SoldCompsResult, { configured: true }> = { configured: true, medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [], walled: false };
  const estimatedCost = soldCompsSearchCostEstimate(limit);
  const month = soldCompsMonthKey();
  const store = deps.creditStore ?? neonSoldCompsCreditStore;
  const reservation = await store.reserve(month, estimatedCost);
  if (!reservation.ok) {
    console.error(
      `[soldcomps] credit guard BLOCKED a search (${reservation.reason}; month ${month}, spent ${reservation.spent ?? "unknown"} of 90 allowed): no SoldComps credits were spent. ` +
        (reservation.reason === "over-limit"
          ? "The monthly budget is used up — the next search runs after the month rolls over, or the counter is corrected in Neon (see soldcomps-credits.ts)."
          : "The spend counter is unreadable — apply db/migrations/052_soldcomps_credit_guard.sql in Neon, or check DATABASE_URL."),
    );
    return { ...empty, blocked: true };
  }
  let actualCost = 0;
  try {
    const url = new URL(SOLD_ENDPOINT);
    url.searchParams.set("q", query);
    url.searchParams.set("limit", String(Math.max(1, Math.min(200, Math.floor(limit) || 50))));
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15000),
    });
    // A 429/403 is a wall, not an error to retry in a loop: the caller
    // backs off and resumes next run. Failed calls are not billed.
    if (!response.ok) return { ...empty, walled: response.status === 429 || response.status === 403 };
    const payload = (await response.json()) as unknown;
    const parsed = parseSoldCompsResponse(payload);
    actualCost = soldCompsSearchActualCost(parsed.items.length);
    return { configured: true, ...parsed, walled: false };
  } catch {
    return empty;
  } finally {
    // Settle the reserve down to the actual cost; a walled/failed call
    // (actualCost 0) refunds the whole reserve — it was never billed.
    const refund = estimatedCost - actualCost;
    if (refund > 0) await store.release(month, refund);
  }
}
