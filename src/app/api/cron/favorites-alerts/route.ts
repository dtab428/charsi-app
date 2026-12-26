import { getCatalog, toPublic } from "@/lib/catalog";
import { listAllInBucket } from "@/lib/collection-store";
import { buildAlertDMComponents, buildAlertDMContent, buildAlertDMEmbeds, discordConfigured, sendDiscordDM } from "@/lib/discord";
import { ebayConfigured } from "@/lib/ebay";
import {
  EBAY_ALERT_MAX_FAVORITES_PER_RUN,
  EBAY_ALERT_MAX_PER_USER,
  dedupeEbayChecks,
  findNewEbayListings,
  getEbayCheckTimes,
  recordSentEbayAlerts,
  selectEbayChecks,
  type EbayFavoriteCheck,
} from "@/lib/ebay-alerts";
import { buildAlertEmail, emailConfigured, sendEmail, type AlertListing } from "@/lib/email";
import { getListingPhotoUrls, getTimestampPhotoUrls } from "@/lib/marketplace-store";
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
import { emitNotification } from "@/lib/notifications";
import { printLabel } from "@/lib/prints";
import { appOrigin } from "@/lib/session";
import { finalizeExpiredAuctions, sendReservedReminder } from "@/lib/auction-notify";
import { isAuctionsNotSetupError, listReservedAuctions } from "@/lib/auction-store";
import { sweepStaleReservations } from "@/lib/order-store";
import { pollEbayListingWatches } from "@/lib/ebay-listing-watch";
import { defaultListingWatchStore } from "@/lib/ebay-listing-watch-store";

/**
 * Vercel Cron: notify users about new listings for their favorited cards.
 * Runs every 15 minutes (vercel.json `schedules`, slice 22 — the fast
 * lane for eBay; Charsi listings and Discord posts alert instantly at
 * publish time, eBay is polled because it has no push feed). Called
 * with `Authorization: Bearer <CRON_SECRET>`.
 *
 * One summary per user, only for listings created in the last 25
 * hours that the user has not already been told about — Charsi
 * listings and new eBay listings for the same favorites, in the same
 * message. The eBay pass searches at most 20 checks per run (max 10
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
 * Slice 22: the Charsi pass is FORWARD-ONLY — a listing created before
 * the favorite was added never alerts (the instant hook at publish
 * covers new listings; this cron is its backstop). Saved searches are
 * gone (Dec 25, ~02:53am — the wishlist is the only watch), so the
 * eBay pass checks favorites only, and only favorites with "notify me
 * on new listings" on. Condition is NOT enforced on eBay in v1 (a
 * favorite carries no condition). Every successful summary also lands
 * one row in the notification feed (the bell), so the feed stays the
 * source of truth.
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
    // Listing-watch pass: one light Browse API check per active
    // eBay listing watch (at most 10 a run, ending-soonest first),
    // DM before it ends, when the bid passes the watcher's max, and
    // the result when it ends. Best-effort — a missing migration 054
    // skips quietly, one bad watch never fails the favorites run,
    // and an eBay wall stops the pass instead of hammering. Runs even
    // when no delivery channel is configured, so ended watches still
    // close on time.
    let watchChecked = 0;
    let watchAlerted = 0;
    let watchClosed = 0;
    let watchSkipped = false;
    try {
      const polled = await pollEbayListingWatches({
        store: defaultListingWatchStore,
        notify: (input) => emitNotification(input, origin),
      });
      watchChecked = polled.checked;
      watchAlerted = polled.alerted;
      watchClosed = polled.closed;
      watchSkipped = polled.error != null;
    } catch {
      watchSkipped = true;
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
        watchChecked,
        watchAlerted,
        watchClosed,
        watchSkipped,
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
    // Rich alert content (Dec 25, ~01:28am): the listing's own photo
    // is the thumbnail; the catalog art is the fallback when a listing
    // has no photo. Best-effort — an empty map just means catalog art.
    const listingPhotos = await getListingPhotoUrls(recent.map((listing) => listing.id));
    const catalog = getCatalog();
    // eBay pass setup: pick the stalest favorites across all alert
    // users. A missing ebay_favorite_checks table (migration 006 not
    // applied yet) skips the eBay pass for this run instead of failing
    // the Charsi alerts.
    let ebayCheckKeys = new Set<string>();
    try {
      if (ebayConfigured()) {
        // Only favorites with "notify me on new listings" on enter
        // the candidate pool — a quiet copy is never eBay-checked.
        const allFavorites = users.flatMap((user) =>
          (favoritesByUser.get(user.userId) ?? [])
            .filter((favorite) => favorite.notifyNew)
            .map((favorite) => ({ userId: user.userId, ...favorite })),
        );
        const checkTimes = await getEbayCheckTimes(users.map((user) => user.userId));
        const candidates: EbayFavoriteCheck[] = allFavorites.map((favorite) => ({
          ...favorite,
          lastCheckedAt: checkTimes.get(`${favorite.userId}::${favorite.cardId}::${favorite.printSlug}`) ?? null,
        }));
        const toCheck = selectEbayChecks(dedupeEbayChecks(candidates), EBAY_ALERT_MAX_FAVORITES_PER_RUN, EBAY_ALERT_MAX_PER_USER);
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
        // Slice 22, FORWARD-ONLY: a listing created before the
        // favorite was added is the past — drop it from this run's
        // matches. (The wishlist blue-dot "new" state is untouched;
        // this clamp applies to alerts only.) The key formula matches
        // favoritesFromEntries exactly.
        const addedAtByKey = new Map<string, number>();
        for (const entry of byUser.get(user.userId) ?? []) {
          const gradeKey = entry.kind === "graded" && entry.company && entry.grade ? `${entry.company.toUpperCase()}${entry.grade}` : "";
          const key = `${entry.cardId}::${entry.printing ?? ""}::${gradeKey}::${typeof entry.maxPriceCents === "number" ? entry.maxPriceCents : ""}`;
          if (!addedAtByKey.has(key) || entry.addedAt < addedAtByKey.get(key)!) addedAtByKey.set(key, entry.addedAt);
        }
        const matchedForward = matched
          .map((favorite) => {
            const key = `${favorite.cardId}::${favorite.printSlug}::${favorite.grade ? `${favorite.grade.company}${favorite.grade.grade}` : ""}::${favorite.maxPriceCents ?? ""}`;
            const addedAt = addedAtByKey.get(key);
            if (addedAt == null) return favorite;
            return { ...favorite, listings: favorite.listings.filter((listing) => Date.parse(listing.createdAt) >= addedAt) };
          })
          .filter((favorite) => favorite.listings.length > 0);
        const listings: AlertListing[] = matchedForward.flatMap((favorite) =>
          favorite.listings.map((listing) => {
            // Rich identity (Dec 25, ~01:28am): set + number from the
            // catalog, the copy's grade ("PSA 8", or "Raw"), and the
            // listing's own photo first with the catalog art behind it.
            // A card the catalog does not know is marked unresolved —
            // the alert says so instead of guessing a set or number.
            const raw = catalog.cards.find((card) => card.id === listing.cardId);
            const pub = raw ? toPublic(catalog, raw) : null;
            return {
              // English display name (Dec 25, ~01:43am): toPublic
              // returns the catalog alias ("Shining Mew") for Japanese
              // cards — never the raw native name ("ひかるミュウ").
              cardName: pub?.name ?? listing.cardId,
              printLabel: printLabel(listing.printSlug),
              priceCents: listing.priceCents,
              url: `${origin}/listings/${listing.id}`,
              setName: pub?.setName,
              setNumber: pub?.number,
              gradeLabel: listing.company && listing.grade ? `${listing.company} ${listing.grade}` : "Raw",
              thumbnailUrl: listingPhotos.get(listing.id) ?? pub?.small ?? undefined,
              unresolved: raw ? undefined : true,
              // Slice 9: the Discord DM embed carries the timestamp-photo
              // badge for published Discord listings with an attested
              // photo. The email builder ignores this field.
              timestampPhotoIncluded: hasTimestampPhoto({ timestampPhotoUrl: timestampPhotos.get(listing.id) ?? null }),
              // Slice 12: the Discord DM embed carries the Seller badge
              // for listings whose seller holds a live badge. The email
              // builder ignores this field.
              sellerBadged: sellerBadges.has(listing.sellerId),
            };
          }),
        );
        // eBay pass for this user: only the favorites this run selected,
        // folded into the same email. A failed eBay scan still sends
        // whatever the Charsi pass found.
        let ebaySentRows: { ebayItemId: string; cardId: string; printSlug: string }[] = [];
        try {
          const ebayFavorites = favorites.filter(
            (favorite) => favorite.notifyNew && ebayCheckKeys.has(`${user.userId}::${favorite.cardId}::${favorite.printSlug}`),
          );
          if (ebayFavorites.length > 0) {
            const ebay = await findNewEbayListings(user.userId, ebayFavorites, catalog, since);
            ebayChecked += ebay.checked;
            listings.push(...ebay.alertListings);
            ebaySentRows = ebay.sentRows;
          }
        } catch {
          // eBay is best-effort; the Charsi listings still go out.
        }
        // Two favorites on the same card can surface the same eBay
        // listing — dedupe by URL before delivery.
        const seenUrls = new Set<string>();
        const uniqueListings = listings.filter((listing) => {
          if (seenUrls.has(listing.url)) return false;
          seenUrls.add(listing.url);
          return true;
        });
        if (uniqueListings.length === 0) {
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
          // Human intro above the embeds (Dec 25, ~01:30am) + one link
          // button per listing, so every listing is a big tap target.
          const dm = await sendDiscordDM(
            user.userId,
            buildAlertDMEmbeds(uniqueListings),
            buildAlertDMComponents(uniqueListings),
            buildAlertDMContent(uniqueListings),
          );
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
          const email = buildAlertEmail("", uniqueListings);
          const result = await sendEmail({ to: user.email, ...email });
          if (result.ok) delivered = true;
        }
        if (!delivered) {
          skipped += 1;
          continue;
        }
        await recordSentAlerts(
          user.userId,
          matchedForward.flatMap((favorite) => favorite.listings.map((listing) => listing.id)),
        );
        await recordSentEbayAlerts(user.userId, ebaySentRows);
        // Slice 22: the summary lands in the feed too (one row per
        // user per day), so the bell shows what the DM/email already
        // said. Best-effort.
        const firstNames = uniqueListings.slice(0, 3).map((listing) => listing.cardName);
        await emitNotification(
          {
            userId: user.userId,
            type: "favorite_listing",
            title: `${uniqueListings.length} new listing${uniqueListings.length === 1 ? "" : "s"} for your wishlist`,
            body: firstNames.join(", ") + (uniqueListings.length > 3 ? `, and ${uniqueListings.length - 3} more.` : "."),
            link: "/notifications",
            // Rich bell row (Dec 25, ~01:28am): the first listing's
            // thumbnail, so the bell shows the card, not just its name.
            thumbnailUrl: uniqueListings[0]?.thumbnailUrl ?? null,
            refType: "favorites_alert",
            refId: `${user.userId}::${new Date().toISOString().slice(0, 10)}`,
          },
          origin,
        ).catch(() => undefined);
        sent += 1;
      } catch {
        // One bad user must not fail the whole run.
        skipped += 1;
      }
    }
    return Response.json({ sent, users: users.length, skipped, unconfigured: false, ebayChecked, auctionsClosed, auctionReminders, auctionsSkipped, reservationsReleased, dmSent, dmFailed, watchChecked, watchAlerted, watchClosed, watchSkipped });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
