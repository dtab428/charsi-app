import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { refreshEbaySalesForFavorites, refreshHouseSalesForFavorites } from "@/lib/sales-ingest";

/**
 * Daily sales import (slice 18 + 18B), called by Vercel Cron with
 * `Authorization: Bearer <CRON_SECRET>`. Two legs, one run:
 *
 * - eBay (slice 18B, §34.1): the scheduled SoldComps collector —
 *   one heat-top favorited series per run, stored through the
 *   normalizer/dedupe path into price_sales. One SoldComps search
 *   (the other daily search belongs to the 09:00 chart refresh).
 * - Houses (slice 18): Goldin + Fanatics Collect (CompsAPI) +
 *   Heritage Auctions (ReefAPI 130point) past sales for one favorited
 *   (print, grade) series per run, heat-ordered — the CompsAPI Free
 *   plan is 100 requests/month shared with /popcount, so one series
 *   a day is the budget.
 *
 * A leg that is unconfigured or fails answers zero for that leg,
 * never for the whole run; a walled source backs off and resumes
 * next run. Until CRON_SECRET is set, cronGuard answers 503 with
 * setup instructions.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const [ebay, houses] = await Promise.all([
      refreshEbaySalesForFavorites().catch(() => ({ refreshed: 0, skipped: 0, counts: { stored: 0, dropped: 0, walled: false, configured: false } })),
      refreshHouseSalesForFavorites(),
    ]);
    return Response.json({ ebay, houses }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
