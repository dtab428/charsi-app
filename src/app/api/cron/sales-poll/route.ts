import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { pollTickPlan } from "@/lib/collector-rules";
import { drainOnDemandQueue, refreshEbaySalesForFavorites, refreshFreeLaneSalesForFavorites } from "@/lib/sales-ingest";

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
 *
 * The other 95 ticks are the FREE lane's ticks (slice 2,
 * src/lib/free-lane-ebay.ts): they fetch real eBay solds from
 * public sold-listing pages and free aggregator pages (CardTrack,
 * PokeDealFinder, Hoshino, TCGParty, Gempire, eBay's own sold
 * page last) — $0, no quota — through the same heat-ordered
 * favorites queue and the same storeCanonicalSales funnel. Never
 * hammer a walled source — eBay is in a cooldown until Dec 25,
 * 3:43pm EST from the scanner's hourly browser hits. Nothing here
 * promises instant eBay sale detection; Discord gateway events
 * are instant, eBay sales are not.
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
      // Slice 3a: drain ONE pending on-demand entry first — a card
      // page, search, Desk, or bot ask for a fresh check. Only when
      // the queue is empty does the tick run the favorites free-lane
      // refresh. The 12:00 UTC SoldComps slot below is untouched:
      // on-demand never spends SoldComps.
      const drained = await drainOnDemandQueue().catch(() => null);
      if (drained?.drained === 1) {
        return Response.json(
          {
            ok: true,
            poll: plan,
            onDemand: drained,
            freeLane: true,
            note: "On-demand tick: drained one queued series through the free lane (aggregators only, no SoldComps credits).",
          },
          { headers: noStore },
        );
      }
      const freeLane = await refreshFreeLaneSalesForFavorites().catch(() => ({
        refreshed: 0,
        skipped: 0,
        counts: { stored: 0, dropped: 0, walled: false, configured: true },
      }));
      return Response.json(
        {
          ok: true,
          poll: plan,
          ebay: freeLane,
          freeLane: true,
          note: "Free-lane tick: this poll spends no SoldComps credits and fetches eBay solds from public sold pages + free aggregators (CardTrack, PokeDealFinder, Hoshino, TCGParty, Gempire, eBay sold page last).",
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
