import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { pollTickPlan } from "@/lib/collector-rules";
import { refreshEbaySalesForFavorites } from "@/lib/sales-ingest";

/**
 * 15-minute eBay sales poll (slice 18B, spec §34.1 — Dan, Dec 25
 * ~00:08am). There is no public eBay push feed, so the fastest
 * honest cadence for eBay sale detection is this poll: one heat-top
 * series per tick, small batches, graceful backoff on walls.
 *
 * SoldComps budget (enforced in src/lib/collector-rules.ts): a
 * search costs up to ~30 credits against a 2,000/month free tier,
 * so one search per poll would be ~86,400 credits/month. Only ONE
 * tick a day spends a SoldComps search — the 12:00 UTC slot (poll
 * 48); the other daily search belongs to the 09:00 chart refresh.
 * The other 95 ticks spend nothing on eBay: they are the free
 * lane's ticks, and until a free-lane eBay sold adapter exists they
 * fetch no eBay solds at all. Never hammer a walled source — eBay
 * is in a cooldown until Dec 25, 3:43pm EST from the scanner's
 * hourly browser hits. Nothing here promises instant eBay sale
 * detection; Discord gateway events are instant, eBay sales are
 * not.
 *
 * Called every 15 minutes (see vercel.json `schedules.sales-poll`,
 * mirroring discord-pull) with `Authorization: Bearer <CRON_SECRET>`.
 * Until CRON_SECRET is set, cronGuard answers 503 with setup
 * instructions.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  const plan = pollTickPlan(new Date());
  try {
    if (!plan.soldCompsSlot) {
      return Response.json(
        {
          ok: true,
          poll: plan,
          ebay: null,
          note: "Not a SoldComps slot tick: this poll spends no SoldComps credits and fetches no eBay solds. The free-lane eBay sold adapter is not built yet; eBay sales refresh on the daily 12:00 UTC SoldComps slot.",
        },
        { headers: noStore },
      );
    }
    const ebay = await refreshEbaySalesForFavorites().catch(() => ({
      refreshed: 0,
      skipped: 0,
      counts: { stored: 0, dropped: 0, walled: false, configured: false },
    }));
    return Response.json({ ok: true, poll: plan, ebay }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
