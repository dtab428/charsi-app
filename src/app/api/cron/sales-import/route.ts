import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { refreshHouseSalesForFavorites } from "@/lib/sales-ingest";

/**
 * Daily house sales import (slice 18 + 18B), called by Vercel Cron with
 * `Authorization: Bearer <CRON_SECRET>`. Houses only since slice 18B's
 * sales-poll owns eBay: Goldin + Fanatics Collect (CompsAPI) +
 * Heritage Auctions (ReefAPI 130point) past sales for one favorited
 * (print, grade) series per run, heat-ordered — the CompsAPI Free
 * plan is 100 requests/month shared with /popcount, so one series
 * a day is the budget.
 *
 * The eBay leg moved to /api/cron/sales-poll (15-minute ticks, one
 * SoldComps search a day on the 12:00 UTC slot) — the two daily
 * SoldComps searches are the 09:00 chart refresh's and the poll's,
 * so this route spends none. A leg that is unconfigured or fails
 * answers zero for that leg, never for the whole run; a walled
 * source backs off and resumes next run. Until CRON_SECRET is set,
 * cronGuard answers 503 with setup instructions.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const houses = await refreshHouseSalesForFavorites();
    return Response.json({ houses }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
