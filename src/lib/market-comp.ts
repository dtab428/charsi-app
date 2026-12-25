/**
 * The listing header's recorded-sales comp (Dec 25): the market price
 * on a listing page comes from Charsi's own recorded sales for that
 * exact print + grade — never from the feed's market field, which
 * says "no market price" on cards with recorded sales below.
 *
 * This module is client-safe on purpose (no price-history import —
 * that pulls pg into the browser bundle): the header fetches the
 * batch comp endpoint, the same one the market page and eBay lanes
 * already use.
 */

/** The header's comp for one print + grade scope. */
export type ListingMarketComp = {
  /** Plain median before the §34.4 hide rule — the header aggregate. */
  aggregateCents: number | null;
  lowCents: number | null;
  highCents: number | null;
  saleCount: number;
  /** True when the surviving sales disagree by multiples (§34.4). */
  estimateHidden: boolean;
};

/**
 * The header comp fetch, extracted so tests can drive it with a
 * mocked fetch: the POST body carries exactly the print + grade
 * scope, and any failure (non-OK, network error, malformed payload)
 * answers null — the header shows the honest no-market state, never
 * an error.
 */
export async function fetchListingMarketComp(printKeyValue: string, scope: string): Promise<ListingMarketComp | null> {
  try {
    const response = await fetch("/api/market-value", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: [{ printKey: printKeyValue, scope }] }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      values?: { medianCentsUnfiltered?: number | null; lowCents?: number | null; highCents?: number | null; saleCount?: number; estimateHidden?: boolean }[];
    } | null;
    const value = payload?.values?.[0];
    if (!value) return null;
    return {
      aggregateCents: value.medianCentsUnfiltered ?? null,
      lowCents: value.lowCents ?? null,
      highCents: value.highCents ?? null,
      saleCount: value.saleCount ?? 0,
      estimateHidden: value.estimateHidden ?? false,
    };
  } catch {
    return null;
  }
}
