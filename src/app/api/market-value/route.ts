import { NextResponse } from "next/server";
import { compSummaryForPrint } from "@/lib/sales-ingest";

/**
 * Batch comp estimates for % of market value (slice 18C, §34.7).
 * POST { items: [{ printKey, scope }] } — at most 50 items per call —
 * and each answer carries the estimate the % is computed from, or
 * nulls when there is none. The % hides with the estimate: a hidden
 * estimate (thin market / sales disagree) answers medianCents null
 * with estimateHidden true, and callers render nothing.
 *
 * Reads stored rows only — no external calls, no SoldComps credits —
 * so listing rows, the market page, and the eBay lanes can all ask
 * for the same numbers without a new fetch each.
 *
 * medianCentsUnfiltered is the plain median before the §34.4 hide
 * rule — the listing header's aggregate, shown with the range. It
 * must never feed a % of market value; the % hides with the estimate.
 */

const MAX_ITEMS = 50;

export type MarketValueItem = {
  printKey: string;
  scope: string;
  /** Comp estimate, cents — null when hidden or when nothing is stored. */
  medianCents: number | null;
  /** Plain median before the hide rule — the listing header's aggregate. Null when nothing is stored. */
  medianCentsUnfiltered: number | null;
  estimateHidden: boolean;
  thinMarket: boolean;
  saleCount: number;
  lowCents: number | null;
  highCents: number | null;
};

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { items?: unknown } | null;
  const items = Array.isArray(body?.items) ? body.items : [];
  const values: MarketValueItem[] = [];
  for (const item of items.slice(0, MAX_ITEMS)) {
    const record = item as { printKey?: unknown; scope?: unknown } | null;
    const printKey = typeof record?.printKey === "string" ? record.printKey : "";
    const scope = typeof record?.scope === "string" && record.scope ? record.scope : "raw";
    if (!printKey) continue;
    const summary = await compSummaryForPrint(printKey, scope).catch(() => null);
    values.push({
      printKey,
      scope,
      medianCents: summary?.medianCents ?? null,
      medianCentsUnfiltered: summary?.medianCentsUnfiltered ?? null,
      estimateHidden: summary?.estimateHidden ?? false,
      thinMarket: summary?.thinMarket ?? false,
      saleCount: summary?.saleCount ?? 0,
      lowCents: summary?.lowCents ?? null,
      highCents: summary?.highCents ?? null,
    });
  }
  return NextResponse.json({ values });
}
