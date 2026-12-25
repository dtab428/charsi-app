import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { refreshHouseSalesForFavorites } from "@/lib/sales-ingest";

/**
 * Daily house-sales import (slice 18), called by Vercel Cron with
 * `Authorization: Bearer <CRON_SECRET>`. Imports Goldin + Fanatics
 * Collect (CompsAPI) + Heritage Auctions (ReefAPI 130point) past sales
 * for one favorited (print, grade) series per run, stalest first —
 * the CompsAPI Free plan is 100 requests/month shared with /popcount,
 * so one series a day is the budget. A house that is unconfigured or
 * fails answers zero for that house, never for the whole run. Until
 * CRON_SECRET is set, cronGuard answers 503 with setup instructions.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const summary = await refreshHouseSalesForFavorites();
    return Response.json(summary, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
