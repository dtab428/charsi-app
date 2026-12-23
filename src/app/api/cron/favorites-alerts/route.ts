import { getCatalog } from "@/lib/catalog";
import { listAllInBucket } from "@/lib/collection-store";
import { buildAlertDMEmbeds, discordConfigured, sendDiscordDM } from "@/lib/discord";
import { ebayConfigured } from "@/lib/ebay";
import {
  EBAY_ALERT_MAX_FAVORITES_PER_RUN,
  EBAY_ALERT_MAX_PER_USER,
  findNewEbayListings,
  getEbayCheckTimes,
  recordSentEbayAlerts,
  selectEbayChecks,
  type EbayFavoriteCheck,
} from "@/lib/ebay-alerts";
import { buildAlertEmail, emailConfigured, sendEmail, type AlertListing } from "@/lib/email";
import { getTimestampPhotoUrls } from "@/lib/marketplace-store";
import { getSellerBadges } from "@/lib/seller-badge";
import { hasTimestampPhoto } from "@/lib/timestamp-photo";
import {
  MAX_FAVORITES_PER_RUN,
  channelSendsDiscord,
  channelSendsEmail,
  clearDiscordDmFailures,
  DISCORD_DM_MAX_FAILURES,
  favoritesFromEntries,
  getAlertChannels,
  getSentListingIds,
  listEnabledAlertUsers,
  listRecentActiveListings,
  matchNewListings,
  recordDiscordDmFailure,
  recordSentAlerts,
} from "@/lib/favorites-store";
import { cronGuard, dbErrorResponse } from "@/lib/market-guard";
import { printLabel } from "@/lib/prints";
import { appOrigin } from "@/lib/session";
import { finalizeExpiredAuctions, sendReservedReminder } from "@/lib/auction-notify";
import { isAuctionsNotSetupError, listReservedAuctions } from "@/lib/auction-store";
import { sweepStaleReservations } from "@/lib/order-store";

/**
 * Vercel Cron: notify users about new listings for their favorited cards.
 * Called daily (or on whatever schedule is configured) with
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * One summary per user, only for listings created in the last 25
 * hours that the user has not already been told about — Charsi
 * listings and new eBay listings for the same favorites, in the same
 * message. The eBay pass searches at most 10 favorites per run (max 2
 * per user), stalest first, and is best-effort: it never marks
 * favorites seen, so the wishlist blue dot stays Charsi-only.
 *
 * Delivery follows the user's channel choice (user_alerts.channel,
 * migration 010): 'email' sends one ReSend summary email, 'discord'
 * sends one DM from the Charsi bot, 'both' sends both. A DM that fails
 * falls back to email for that run. Sent rows are recorded in the same
 * dedupe tables whichever channel delivered them, so switching channels
 * never re-sends old listings — and a user with no working channel is
 * skipped without recording, so the next run retries them.
 *
 * The auction pass runs first: it closes expired Charsi auctions (the
 * daily sweep backstop for lazy close on read), releases stale
 * soft-reservations on fixed-price listings (design Q1), and sends the
 * +3/+7 day reminders to sellers of reserved auctions. It skips quietly
 * until migration 008 is applied.
 *
 * Bounded: at most 50 users and 200 listings per run. One bad user or
 * send never fails the whole run. Returns
 * { sent, users, skipped, unconfigured, ebayChecked, auctionsClosed, auctionReminders, auctionsSkipped, reservationsReleased, dmSent, dmFailed }.
 */
export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const origin = appOrigin(request);
    // Auction pass (feature 3, design Q7/Q8): close expired auctions and
    // nudge sellers of reserved ones (+3/+7 days). Runs even when email
    // is unconfigured — the close still lands, the emails just don't.
    // A missing migration 008 skips this pass instead of failing the
    // favorites run.
    let auctionsClosed = 0;
    let auctionReminders = 0;
    let auctionsSkipped = false;
    let reservationsReleased = 0;
    try {
      // The reservation sweep needs only migration 009, so it runs even
      // when the auction pass below skips for a missing 008.
      reservationsReleased = await sweepStaleReservations();
      auctionsClosed = await finalizeExpiredAuctions(origin);
      const reserved = await listReservedAuctions();
      for (const listing of reserved) {
        if (await sendReservedReminder(listing, origin)) auctionReminders += 1;
      }
    } catch (error) {
      if (!isAuctionsNotSetupError(error)) throw error;
      auctionsSkipped = true;
    }
    const users = await listEnabledAlertUsers(50);
    // Delivery needs at least one channel: email (ReSend) or Discord DMs
    // (bot token). With neither configured the scan is pointless, so the
    // run stops here the same way it used to for email alone.
    if (!emailConfigured() && !discordConfigured()) {
      return Response.json({
        sent: 0,
        users: users.length,
        skipped: users.length,
        unconfigured: true,
        ebayChecked: 0,
        auctionsClosed,
        auctionReminders,
        auctionsSkipped,
        reservationsReleased,
        dmSent: 0,
        dmFailed: 0,
      });
    }
    const channels = await getAlertChannels(users.map((user) => user.userId));
    const wishlists = await listAllInBucket("wishlists");
    const byUser = new Map(wishlists.map((entry) => [entry.userId, entry.entries]));
    const favoritesByUser = new Map(users.map((user) => [user.userId, favoritesFromEntries(byUser.get(user.userId) ?? []).slice(0, MAX_FAVORITES_PER_RUN)]));
    const cardIds = [...new Set(users.flatMap((user) => (favoritesByUser.get(user.userId) ?? []).map((favorite) => favorite.cardId)))].slice(0, 1000);
    const since = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const recent = await listRecentActiveListings(cardIds, since, 200);
    // Slice 9: attested timestamp photos for this run's listings, one
    // batched read. Best-effort — an empty map pre-migration 016, so
    // the embeds simply show no badge until Dan applies it.
    const timestampPhotos = await getTimestampPhotoUrls(recent.map((listing) => listing.id));
    // Slice 12: live Seller badges for this run's sellers, one batched
    // read. Best-effort — an empty map pre-migration 020, so the
    // embeds simply show no badge until Dan applies it.
    const sellerBadges = await getSellerBadges(recent.map((listing) => listing.sellerId));
    const catalog = getCatalog();
    // eBay pass setup: pick the stalest favorites across all alert
    // users. A missing ebay_favorite_checks table (migration 006 not
    // applied yet) skips the eBay pass for this run instead of failing
    // the Charsi alerts.
    let ebayCheckKeys = new Set<string>();
    try {
      if (ebayConfigured()) {
        const allFavorites = users.flatMap((user) =>
          (favoritesByUser.get(user.userId) ?? []).map((favorite) => ({ userId: user.userId, ...favorite })),
        );
        const checkTimes = await getEbayCheckTimes(users.map((user) => user.userId));
        const candidates: EbayFavoriteCheck[] = allFavorites.map((favorite) => ({
          ...favorite,
          lastCheckedAt: checkTimes.get(`${favorite.userId}::${favorite.cardId}::${favorite.printSlug}`) ?? null,
        }));
        const toCheck = selectEbayChecks(candidates, EBAY_ALERT_MAX_FAVORITES_PER_RUN, EBAY_ALERT_MAX_PER_USER);
        ebayCheckKeys = new Set(toCheck.map((entry) => `${entry.userId}::${entry.cardId}::${entry.printSlug}`));
      }
    } catch {
      ebayCheckKeys = new Set();
    }
    let sent = 0;
    let skipped = 0;
    let ebayChecked = 0;
    let dmSent = 0;
    let dmFailed = 0;
    for (const user of users) {
      try {
        const favorites = favoritesByUser.get(user.userId) ?? [];
        if (favorites.length === 0) {
          skipped += 1;
          continue;
        }
        const alreadySent = await getSentListingIds(
          user.userId,
          recent.map((listing) => listing.id),
        );
        const matched = matchNewListings(favorites, recent, alreadySent, since);
        const listings: AlertListing[] = matched.flatMap((favorite) =>
          favorite.listings.map((listing) => ({
            cardName: catalog.cards.find((card) => card.id === listing.cardId)?.name ?? listing.cardId,
            printLabel: printLabel(listing.printSlug),
            priceCents: listing.priceCents,
            url: `${origin}/listings/${listing.id}`,
            // Slice 9: the Discord DM embed carries the timestamp-photo
            // badge for published Discord listings with an attested
            // photo. The email builder ignores this field.
            timestampPhotoIncluded: hasTimestampPhoto({ timestampPhotoUrl: timestampPhotos.get(listing.id) ?? null }),
            // Slice 12: the Discord DM embed carries the Seller badge
            // for listings whose seller holds a live badge. The email
            // builder ignores this field.
            sellerBadged: sellerBadges.has(listing.sellerId),
          })),
        );
        // eBay pass for this user: only the favorites this run selected,
        // folded into the same email. A failed eBay scan still sends
        // whatever the Charsi pass found.
        let ebaySentRows: { ebayItemId: string; cardId: string; printSlug: string }[] = [];
        try {
          const ebayFavorites = favorites.filter((favorite) => ebayCheckKeys.has(`${user.userId}::${favorite.cardId}::${favorite.printSlug}`));
          if (ebayFavorites.length > 0) {
            const ebay = await findNewEbayListings(user.userId, ebayFavorites, catalog, since);
            ebayChecked += ebay.checked;
            listings.push(...ebay.alertListings);
            ebaySentRows = ebay.sentRows;
          }
        } catch {
          // eBay is best-effort; the Charsi listings still go out.
        }
        if (listings.length === 0) {
          skipped += 1;
          continue;
        }
        // Delivery follows the user's channel choice. A DM that fails
        // falls back to email for this run; a user with no working
        // channel is skipped without recording, so the next run retries
        // them. One summary per user per run, whichever channel sends it.
        const preference = channels.get(user.userId) ?? { channel: "email" as const, dmFailures: 0 };
        // A Discord-only user has no email on file (migration 014) —
        // email delivery needs an address, so it is not a working
        // channel for them; the DM branch below still reaches them.
        const wantEmail = channelSendsEmail(preference.channel) && emailConfigured() && user.email != null;
        const wantDm =
          channelSendsDiscord(preference.channel) && discordConfigured() && preference.dmFailures < DISCORD_DM_MAX_FAILURES;
        if (!wantEmail && !wantDm) {
          skipped += 1;
          continue;
        }
        let delivered = false;
        if (wantDm) {
          const dm = await sendDiscordDM(user.userId, buildAlertDMEmbeds(listings));
          if (dm.ok) {
            delivered = true;
            dmSent += 1;
            await clearDiscordDmFailures(user.userId);
          } else {
            dmFailed += 1;
            await recordDiscordDmFailure(user.userId);
          }
        }
        if (wantEmail && user.email) {
          // The cron caller only knows the Discord id, not the user's name,
          // so the greeting falls back to "Hi there".
          const email = buildAlertEmail("", listings);
          const result = await sendEmail({ to: user.email, ...email });
          if (result.ok) delivered = true;
        }
        if (!delivered) {
          skipped += 1;
          continue;
        }
        await recordSentAlerts(
          user.userId,
          matched.flatMap((favorite) => favorite.listings.map((listing) => listing.id)),
        );
        await recordSentEbayAlerts(user.userId, ebaySentRows);
        sent += 1;
      } catch {
        // One bad user must not fail the whole run.
        skipped += 1;
      }
    }
    return Response.json({ sent, users: users.length, skipped, unconfigured: false, ebayChecked, auctionsClosed, auctionReminders, auctionsSkipped, reservationsReleased, dmSent, dmFailed });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
