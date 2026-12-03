import { getCatalog } from "@/lib/catalog";
import { listAllInBucket } from "@/lib/collection-store";
import { buildAlertEmail, emailConfigured, sendEmail, type AlertListing } from "@/lib/email";
import {
  MAX_FAVORITES_PER_RUN,
  favoritesFromEntries,
  getSentListingIds,
  listEnabledAlertUsers,
  listRecentActiveListings,
  matchNewListings,
  recordSentAlerts,
} from "@/lib/favorites-store";
import { cronGuard, dbErrorResponse } from "@/lib/market-guard";
import { printLabel } from "@/lib/prints";
import { appOrigin } from "@/lib/session";

/**
 * Vercel Cron: email users about new listings for their favorited cards.
 * Called hourly (or on whatever schedule is configured) with
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * One summary email per user, only for listings created in the last 25
 * hours that the user has not already been emailed about. Bounded: at
 * most 50 users and 200 listings per run. One bad user or email never
 * fails the whole run. Returns { sent, users, skipped, unconfigured }.
 */
export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const users = await listEnabledAlertUsers(50);
    if (!emailConfigured()) {
      return Response.json({ sent: 0, users: users.length, skipped: users.length, unconfigured: true });
    }
    const wishlists = await listAllInBucket("wishlists");
    const byUser = new Map(wishlists.map((entry) => [entry.userId, entry.entries]));
    const cardIds = [...new Set(users.flatMap((user) => favoritesFromEntries(byUser.get(user.userId) ?? []).map((favorite) => favorite.cardId)))].slice(
      0,
      1000,
    );
    const since = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const recent = await listRecentActiveListings(cardIds, since, 200);
    const catalog = getCatalog();
    const origin = appOrigin(request);
    let sent = 0;
    let skipped = 0;
    for (const user of users) {
      try {
        const favorites = favoritesFromEntries(byUser.get(user.userId) ?? []).slice(0, MAX_FAVORITES_PER_RUN);
        if (favorites.length === 0) {
          skipped += 1;
          continue;
        }
        const alreadySent = await getSentListingIds(
          user.userId,
          recent.map((listing) => listing.id),
        );
        const matched = matchNewListings(favorites, recent, alreadySent, since);
        if (matched.length === 0) {
          skipped += 1;
          continue;
        }
        const listings: AlertListing[] = matched.flatMap((favorite) =>
          favorite.listings.map((listing) => ({
            cardName: catalog.cards.find((card) => card.id === listing.cardId)?.name ?? listing.cardId,
            printLabel: printLabel(listing.printSlug),
            priceCents: listing.priceCents,
            url: `${origin}/listings/${listing.id}`,
          })),
        );
        // The cron caller only knows the Discord id, not the user's name,
        // so the greeting falls back to "Hi there".
        const email = buildAlertEmail("", listings);
        const result = await sendEmail({ to: user.email, ...email });
        if (!result.ok) {
          skipped += 1;
          continue;
        }
        await recordSentAlerts(
          user.userId,
          matched.flatMap((favorite) => favorite.listings.map((listing) => listing.id)),
        );
        sent += 1;
      } catch {
        // One bad user must not fail the whole run.
        skipped += 1;
      }
    }
    return Response.json({ sent, users: users.length, skipped, unconfigured: false });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
