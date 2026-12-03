import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { refreshFavoritedPrints } from "@/lib/price-history";

/**
 * Daily price refresh, called by Vercel Cron with
 * `Authorization: Bearer <CRON_SECRET>`. Refreshes each distinct
 * favorited print once (one SoldComps search per print per day at most)
 * and reports how many rows were newly fetched. Until CRON_SECRET is
 * set, cronGuard answers 503 with setup instructions.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const summary = await refreshFavoritedPrints();
    return Response.json(summary, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
