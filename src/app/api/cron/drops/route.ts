import {
  activateDrop,
  announceDropLive,
  closeSoldOutDrop,
  listDueDrops,
  listUnannouncedLiveDrops,
  listUnannouncedSoldOutDrops,
  listUnpublishedDueDrops,
  releaseExpiredClaims,
} from "@/lib/drops";
import { discordConfigured } from "@/lib/discord";
import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { appOrigin } from "@/lib/session";

/**
 * Vercel Cron: the live-drop sweep (slice 13, spec §16.3). Called by
 * Vercel Cron with `Authorization: Bearer <CRON_SECRET>`.
 *
 * - Due drops go live (flip drop_live_at) and get their one
 *   announcement in the drop's channel.
 * - Live drops whose announcement never posted (or failed) are
 *   retried — the announcement slot makes re-posting impossible.
 * - Sold-out drops whose sold-out announcement never posted are
 *   retried the same way.
 * - Lapsed claim holds release, freeing their units.
 *
 * Schedule is daily (12:00 UTC in vercel.json): Vercel Hobby cron
 * jobs run at most once a day, and a more frequent expression fails
 * the deployment. The drop is still claimable the moment its time
 * passes — the claim path and the listing read activate lazily
 * (activateDrop), so the cron is the announcement sweep, not the
 * go-live gate. Until CRON_SECRET is set, cronGuard answers 503;
 * until migration 021 is applied, every list is empty and the sweep
 * reports nothing to do. A failed announcement never fails the run.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const origin = appOrigin(request);
    const announced = discordConfigured();
    let activated = 0;
    let liveAnnounced = 0;
    let liveAnnounceFailed = 0;
    let soldOutAnnounced = 0;
    let soldOutAnnounceFailed = 0;
    let expiredReleased = 0;
    let unpublishedDue = 0;

    // Drops whose start time passed but whose listing is still a
    // draft never go live — the seller has to publish first. Count
    // them so the run says so instead of silently skipping them.
    const unpublished = await listUnpublishedDueDrops();
    unpublishedDue = unpublished.length;
    const due = await listDueDrops();
    for (const drop of due) {
      if (await activateDrop(drop.id)) activated += 1;
    }
    if (announced) {
      const unannounced = await listUnannouncedLiveDrops();
      for (const drop of unannounced) {
        if (await announceDropLive(drop.id, origin)) liveAnnounced += 1;
        else liveAnnounceFailed += 1;
      }
      const soldOut = await listUnannouncedSoldOutDrops();
      for (const drop of soldOut) {
        if (await closeSoldOutDrop(drop.id, origin)) soldOutAnnounced += 1;
        else soldOutAnnounceFailed += 1;
      }
    }
    expiredReleased = await releaseExpiredClaims();
    return Response.json(
      {
        ok: true,
        activated,
        liveAnnounced,
        liveAnnounceFailed,
        soldOutAnnounced,
        soldOutAnnounceFailed,
        expiredReleased,
        unpublishedDue,
        announced,
        announcedHint: announced
          ? undefined
          : "Discord bot is not configured. Set DISCORD_BOT_TOKEN in Vercel, then redeploy, or drops go live with no announcement.",
      },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
