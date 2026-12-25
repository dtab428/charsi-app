import { listCollection } from "@/lib/collection-store";
import { discordConfigured, sendDiscordDM } from "@/lib/discord";
import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { buildWishlistDigest, isDigestDue } from "@/lib/wishlist-digest";
import { listDigestEnabledUsers, recordDigestSent } from "@/lib/notifications";
import { appOrigin } from "@/lib/session";

/**
 * Daily wishlist-digest cron (Dan, Dec 25 ~03:34am): an occasional
 * status-update DM from the bot — opt-in (default OFF), weekly at
 * most, human voice. Called by Vercel Cron with
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * This NEVER replaces the watchbird alerts: new listings and sales
 * still ping instantly when they happen; this cron only sends a
 * check-in, only to users who opted in, only when their cadence has
 * fully elapsed since the last digest, and only when their wishlist
 * is non-empty. One bad user never fails the run. Returns
 * { sent, skipped, users }.
 *
 * Until migration 047 is applied, listDigestEnabledUsers reads as
 * nobody opted in, so the cron sends nothing instead of failing.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const origin = appOrigin(request);
    const users = await listDigestEnabledUsers();
    if (!discordConfigured()) {
      return Response.json({ sent: 0, skipped: users.length, users: users.length }, { headers: noStore });
    }
    const now = new Date();
    let sent = 0;
    let skipped = 0;
    for (const user of users) {
      try {
        if (!isDigestDue(user, now)) {
          skipped += 1;
          continue;
        }
        const entries = await listCollection(user.userId, "wishlists");
        const digest = buildWishlistDigest(entries, user.userId, origin);
        if (!digest) {
          skipped += 1;
          continue;
        }
        const result = await sendDiscordDM(user.userId, digest.embeds, digest.components, digest.content);
        if (!result.ok) {
          skipped += 1;
          continue;
        }
        await recordDigestSent(user.userId, now);
        sent += 1;
      } catch {
        skipped += 1;
      }
    }
    return Response.json({ sent, skipped, users: users.length }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
