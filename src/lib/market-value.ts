import { sourceLabel, type CompSummary } from "./comp-engine";
import { money, quoteDate } from "./format";
import type { PriceSaleRow } from "./price-history";

/**
 * % of market value (slice 18C, spec §34.7, Dan Dec 22 ~11:30pm): every
 * live price for a card+grade shows its price as a % of the market
 * value — the comp estimate (median of newest verified sales for the
 * exact card+grade). The % is computed from the comp estimate, never
 * from a raw listing price, and it is always shown beside the market
 * figure it was computed from, so the number is checkable.
 *
 * No % is ever shown when the estimate is hidden (thin market, or the
 * surviving sales disagree by multiples — §34.4 hides the estimate
 * there, the % hides with it). Every helper here returns null in that
 * case; callers render nothing instead of a number.
 */

/** A live price as a whole percent of the comp estimate, or null when either side is missing — the % hides with the estimate. */
export function pctOfMarket(priceCents: number | null | undefined, marketCents: number | null | undefined): number | null {
  if (priceCents == null || marketCents == null) return null;
  if (!Number.isFinite(priceCents) || !Number.isFinite(marketCents)) return null;
  if (priceCents <= 0 || marketCents <= 0) return null;
  return Math.round((priceCents / marketCents) * 100);
}

/**
 * Deal bands (slice 18C, §34.7): under / at / over value, at a glance.
 * Chosen constants — a listing within 5% of the estimate either way
 * reads as at value; further out it is under or over. The band is a
 * label on the % the buyer already sees, never a verdict on its own.
 */
export const DEAL_UNDER_PCT = 95;
export const DEAL_OVER_PCT = 105;

export type DealBand = "under" | "at" | "over";

/** Pure: the band for a % of market — under below 95, at 95–105, over above 105. */
export function dealBand(pct: number | null): DealBand | null {
  if (pct == null || !Number.isFinite(pct)) return null;
  if (pct < DEAL_UNDER_PCT) return "under";
  if (pct > DEAL_OVER_PCT) return "over";
  return "at";
}

/** Pure: the plain band label — "Under value", "At value", "Over value". */
export function dealBandLabel(band: DealBand | null): string | null {
  if (band === "under") return "Under value";
  if (band === "at") return "At value";
  if (band === "over") return "Over value";
  return null;
}

/** The deal for one live price against a comp summary — null when the summary has no estimate (hidden or none), so no % and no band ever render from a hidden estimate. */
export function dealForPrice(
  priceCents: number | null | undefined,
  summary: CompSummary | null,
): { pct: number; band: DealBand; marketCents: number } | null {
  if (!summary || summary.medianCents == null) return null;
  const pct = pctOfMarket(priceCents, summary.medianCents);
  const band = dealBand(pct);
  if (pct == null || band == null) return null;
  return { pct, band, marketCents: summary.medianCents };
}

/** Pure: "80% of market value", or null when there is no estimate to compare against. */
export function pctOfMarketLabel(priceCents: number | null | undefined, marketCents: number | null | undefined): string | null {
  const pct = pctOfMarket(priceCents, marketCents);
  return pct == null ? null : `${pct}% of market value`;
}

/**
 * Pure: the checkable form — "80% of market value · market $1,000".
 * The market figure sits beside the %, so the buyer can verify the
 * math instead of taking the % on trust. Null when hidden.
 */
export function marketValueLine(priceCents: number | null | undefined, marketCents: number | null | undefined): string | null {
  const label = pctOfMarketLabel(priceCents, marketCents);
  if (label == null || marketCents == null) return null;
  return `${label} · market ${money(marketCents / 100, "USD")}`;
}

/**
 * Pure: the deal line for a live price — "Under value · 80% of market
 * value · market $1,000". Null when the estimate is hidden or missing.
 */
export function dealLine(priceCents: number | null | undefined, summary: CompSummary | null): string | null {
  const deal = dealForPrice(priceCents, summary);
  if (!deal) return null;
  const band = dealBandLabel(deal.band);
  const line = marketValueLine(priceCents, deal.marketCents);
  if (!band || !line) return null;
  return `${band} · ${line}`;
}

/** Pure: the sale-type word for a stored row — auction, Buy It Now, best offer, or a plain sale when the source never said. */
export function saleTypeLabel(saleType: string | null | undefined): string {
  const type = (saleType ?? "").toLowerCase();
  if (type.includes("auction")) return "auction";
  if (type.includes("best_offer")) return "best offer";
  if (type.includes("fixed")) return "Buy It Now";
  return "sale";
}

/**
 * Pure: one scannable sales-list row — "eBay auction — $1,422.26 —
 * Dec 6, 2026". Source + sale type + price + date, the Alt /
 * PriceCharting digestibility benchmark (§34.7): one row per sale,
 * consumable at a glance, charts alongside the list, never instead
 * of it. A dateless sale says so instead of inventing a date.
 *
 * The parts form exists so the view can color the price alone (Dan
 * Dec 25 ~8:09pm — sale prices in light green, the rest of the row
 * untouched). saleRowLabel is the same three parts joined; the two
 * can never disagree about what a row says.
 */
export function saleRowParts(row: PriceSaleRow): { lead: string; price: string; date: string } {
  return {
    lead: `${sourceLabel(row.source)} ${saleTypeLabel(row.saleType)}`,
    price: money(row.priceCents / 100, "USD"),
    date: quoteDate(row.soldAt) ?? "date unknown",
  };
}

export function saleRowLabel(row: PriceSaleRow): string {
  const parts = saleRowParts(row);
  return `${parts.lead} — ${parts.price} — ${parts.date}`;
}

/**
 * Pure: the provenance tag for a stored row — null for ordinary
 * collector rows, a plain origin note otherwise ("from Dan's
 * records" for chat-seeded sales, migration 035). The tag says where
 * a sale came from; it never changes the price.
 */
export function provenanceLabel(provenance: string | null | undefined): string | null {
  if (!provenance || provenance === "collector") return null;
  if (provenance === "chat-seeded") return "from Dan's records";
  return `from ${provenance}`;
}

/**
 * Pure: the previous sale for a card+grade (slice 22's notification
 * line, built here so slice 22 only has to call it): the newest
 * stored row other than the newest sale itself. Rows may arrive in
 * any order; dateless rows sort last, and the fetched order breaks
 * ties. Null when there is no earlier sale.
 */
export function previousSaleRow(rows: PriceSaleRow[], newestItemId: string | null): PriceSaleRow | null {
  const timeOf = (row: PriceSaleRow): number => {
    if (row.soldAt) {
      const parsed = Date.parse(row.soldAt);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Number.NEGATIVE_INFINITY;
  };
  const sorted = [...rows]
    .filter((row) => newestItemId == null || row.itemId !== newestItemId)
    .sort((a, b) => {
      const time = timeOf(b) - timeOf(a);
      if (time !== 0) return time;
      const fetchedA = a.fetchedAt ? Date.parse(a.fetchedAt) : Number.NEGATIVE_INFINITY;
      const fetchedB = b.fetchedAt ? Date.parse(b.fetchedAt) : Number.NEGATIVE_INFINITY;
      return fetchedB - fetchedA;
    });
  return sorted[0] ?? null;
}

export type DealItem = {
  id: string;
  /** Live price, cents, or null for a priceless listing — it has no deal to rank. */
  priceCents: number | null;
  /** Comp estimate, cents, or null when hidden — no % and no rank. */
  marketCents: number | null;
};

/**
 * Pure: the deal finder order (§34.7) — live listings ranked best
 * deal first (lowest % of market), priceless and estimate-less rows
 * last, in their original order. Each item keeps its % and band so
 * the caller renders the same numbers it sorted on.
 */
export function rankDeals<T extends DealItem>(items: T[]): (T & { pct: number | null; band: DealBand | null })[] {
  const ranked: { item: T; pct: number | null; band: DealBand | null; index: number }[] = items.map((item, index) => {
    const pct = pctOfMarket(item.priceCents, item.marketCents);
    return { item, pct, band: dealBand(pct), index };
  });
  ranked.sort((a, b) => {
    if (a.pct == null && b.pct == null) return a.index - b.index;
    if (a.pct == null) return 1;
    if (b.pct == null) return -1;
    if (a.pct !== b.pct) return a.pct - b.pct;
    return a.index - b.index;
  });
  return ranked.map(({ item, pct, band }) => ({ ...item, pct, band }));
}
