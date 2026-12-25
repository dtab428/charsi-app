import type { CompsSnapshot } from "./marketplace";
import { COMP_WINDOW_DAYS, wildDisagreement } from "./comp-engine";
import { getPriceSales, gradeScope, type PriceSaleRow } from "./price-history";
import { printKey } from "./prints";

/**
 * Comps snapshot (slice 8, spec §19.3): a listing's recent confirmed
 * sales, frozen at ingest. The source is price_sales only — individual
 * confirmed eBay sales stored by the daily refresh / /lastsold. No new
 * provider calls, no SoldComps credits, and never a pending or unpaid
 * sale: internal Charsi sales feed comps only once payment confirms,
 * and that wiring belongs to slice 18 (§20), not this one.
 *
 * Slice 18B (§34.4–§34.5): the snapshot honors the hide-the-estimate
 * rule — when the surviving sales disagree by multiples there is no
 * estimate anywhere, so snapshotFromSales returns null — and the
 * window runs three years back.
 */

export type { CompsSnapshot };

/** Pure: a snapshot from stored sale rows, or null when there are no usable prices — or when the surviving sales disagree by multiples (§34.4: no estimate anywhere when the rule fires). The median is over the rows given — callers pass one grade scope only, never blended across grades (§19.3 comp rules). */
export function snapshotFromSales(rows: PriceSaleRow[], gradeScopeValue: string, asOf = new Date()): CompsSnapshot | null {
  const prices = rows.map((row) => row.priceCents).filter((price) => Number.isFinite(price) && price > 0);
  if (prices.length === 0) return null;
  if (wildDisagreement(prices)) return null;
  const sorted = [...prices].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianCents = sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
  return {
    medianCents,
    lowCents: sorted[0] ?? 0,
    highCents: sorted[sorted.length - 1] ?? 0,
    saleCount: sorted.length,
    gradeScope: gradeScopeValue,
    asOf: asOf.toISOString(),
  };
}

/** The stored-sales snapshot for one print + grade, or null when the store has nothing for it. A missing price_sales table (migration 012 not applied) answers null instead of failing. */
export async function buildCompsSnapshot(input: {
  cardId: string;
  printSlug: string;
  company: string | null;
  grade: string | null;
}): Promise<CompsSnapshot | null> {
  const scope = gradeScope(input.company && input.grade ? { company: input.company, grade: input.grade } : null);
  const key = printKey(input.cardId, input.printSlug);
  const rows = await getPriceSales(key, scope, COMP_WINDOW_DAYS).catch(() => []);
  return snapshotFromSales(rows, scope);
}
