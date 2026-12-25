import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { runSocialCollectors } from "@/lib/social-collectors";

export const dynamic = "force-dynamic";

/**
 * 30-minute social collectors (spec §36.5). Reddit (official API when
 * REDDIT_CLIENT_ID/SECRET are set, else the existing public mirror)
 * and eBay (connected accounts only, Browse seller search). X,
 * Instagram and Facebook have no automated collector in Phase 1 —
 * they arrive through the link-fed intake on /claims instead.
 * Runs are logged to social_collector_runs so a failing source is
 * obvious (last error + since-when), never silent.
 *
 * Called every 30 minutes (see vercel.json `schedules.social-collectors`)
 * with `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const adminId = process.env.ADMIN_DISCORD_USER_ID;
    const outcomes = await runSocialCollectors(adminId ? [adminId] : []);
    return Response.json({ ok: true, outcomes }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
