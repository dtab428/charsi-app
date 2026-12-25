import { getCatalog } from "@/lib/catalog";
import { listCollection } from "@/lib/collection-store";
import { matchCollectionEntry, prefillFromCollection } from "@/lib/collection-match";
import { buildCompsSnapshot } from "@/lib/comps-snapshot";
import { buildAlertDMEmbeds, discordConfigured, sendDiscordDM } from "@/lib/discord";
import { discordScrapeConfigured, fetchChannelMessages, messageToTradePost, newestMessageId } from "@/lib/discord-scrape";
import { buildPullRunStats, listEnabledChannels, listImportedMessageIds, markChannelSeen, recordImport, recordPullRun } from "@/lib/discord-scrape-store";
import { wishlistMatchesForDrafts, type DraftedPostListing } from "@/lib/discord-wishlist";
import { listAllInBucket } from "@/lib/collection-store";
import {
  channelSendsDiscord,
  clearDiscordDmFailures,
  DISCORD_DM_MAX_FAILURES,
  favoritesFromEntries,
  getAlertChannels,
  getSentListingIds,
  listEnabledAlertUsers,
  recordDiscordDmFailure,
  recordSentAlerts,
} from "@/lib/favorites-store";
import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { createListing } from "@/lib/marketplace-store";
import { printLabel } from "@/lib/prints";
import { parseImportPost } from "@/lib/reddit-import";
import { appOrigin } from "@/lib/session";

/**
 * Vercel Cron: pull recent messages from opted-in Discord trade/sell
 * channels and turn matched posts into draft listings for their authors.
 * Called by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`.
 *
 * Draft-first, never auto-publish: a scraped post becomes a draft the
 * author reviews on its listing page, exactly like the Reddit import.
 * Dedupe is by Discord message id (discord_imports, unique) — a
 * message is pulled once; edits/deletes of the original never
 * retro-edit the draft. One bad channel never fails the whole pull.
 *
 * Slice 8, on top of the slice-7 pull:
 * - Collection match: when the author owns the matched card, the draft
 *   is pre-filled from their collection entry (grade, company, cert,
 *   printing, slab photos) and the import row records the entry id.
 *   A card the author does not own drafts normally — no block, no
 *   warning, just no pre-fill.
 * - Post attributes (§19.3): raw condition, slab cert, shipping notes
 *   and the open-to-offers flag are read off the post text and stored
 *   on the draft; a failed extraction never blocks the draft.
 * - Comps snapshot (§19.3): the draft carries the median of the
 *   stored confirmed sales for its print + grade, when the store has
 *   any — no new provider calls, no credits.
 * - Origin (§21): every draft here is source=discord, origin=auto.
 * - Wishlist DMs: after the pull, a scraped post matching another
 *   user's wishlist (card + grade when grade-scoped) earns that user
 *   one DM for the run — same sender and dedupe tables as the daily
 *   alerts cron, driven by this pull instead. One DM per user per run
 *   at most; a failed DM is logged, not recorded, and never fails the
 *   pull.
 *
 * Schedule is every 15 minutes via a Vercel Schedule (beta) in
 * vercel.json (`schedules.discord-pull`, UTC): legacy Hobby cron
 * jobs run at most once a day, so the old daily `0 10 * * *` cron
 * entry was removed in the same change. Path schedules send the
 * same `Authorization: Bearer <CRON_SECRET>` header as Cron Jobs,
 * so cronGuard keeps working unchanged.
 * Until CRON_SECRET is set, cronGuard answers 503; until migration
 * 011 is applied, the pull reports no channels and does nothing.
 * Until the Message Content intent is on for the Charsi app in the
 * Discord Developer Portal, messages come back with empty content and
 * nothing drafts — the summary says so (contentEmpty) instead of
 * silently finding nothing.
 */

export const dynamic = "force-dynamic";

type ChannelSummary = {
  channelId: string;
  guildId: string;
  fetched: number;
  drafted: number;
  skipped: number;
  skippedNoPrice: number;
  failed: number;
  collectionMatched: number;
  error?: string;
  /** The channel fetch threw (Discord did not answer in time) rather than replying with an error. */
  timeout?: boolean;
};

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  if (!discordScrapeConfigured()) {
    return Response.json({ ok: false, unconfigured: true, error: "Discord bot is not configured. Set DISCORD_BOT_TOKEN in Vercel, then redeploy." }, { status: 503 });
  }
  // Per-run stats (spec §15.1, migration 028): the row is recorded
  // on both paths below — success and the outer catch — so a run that
  // fails partway still leaves a row with partial counts + errors.
  // `summary` lives outside the try so the catch can see it.
  const startedAt = Date.now();
  const summary: ChannelSummary[] = [];
  try {
    const catalog = getCatalog();
    const origin = appOrigin(request);
    const channels = await listEnabledChannels();
    let contentEmpty = false;
    const draftedListings: DraftedPostListing[] = [];
    for (const channel of channels) {
      const channelSummary: ChannelSummary = {
        channelId: channel.channelId,
        guildId: channel.guildId,
        fetched: 0,
        drafted: 0,
        skipped: 0,
        skippedNoPrice: 0,
        failed: 0,
        collectionMatched: 0,
      };
      summary.push(channelSummary);
      let fetched;
      try {
        fetched = await fetchChannelMessages(channel.channelId, { after: channel.lastMessageId ?? undefined });
      } catch {
        channelSummary.error = "Discord did not answer in time.";
        channelSummary.timeout = true;
        continue;
      }
      if (!fetched.ok) {
        channelSummary.error = fetched.error ?? "Discord did not return the channel history.";
        continue;
      }
      if (fetched.contentEmpty) contentEmpty = true;
      channelSummary.fetched = fetched.messages.length;
      if (fetched.messages.length === 0) continue;
      const seen = await listImportedMessageIds(channel.channelId);
      // Discord returns newest first; process oldest first so drafts
      // land in post order.
      const ordered = [...fetched.messages].reverse();
      let failures = 0;
      for (const message of ordered) {
        const normalized = messageToTradePost(message, channel.guildId, channel.channelId);
        if (normalized.isBot) continue;
        if (seen.has(message.id)) continue;
        const parsed = parseImportPost(catalog, normalized.post);
        const rawText = message.content.slice(0, 2000);
        if (parsed.matches.length === 0) {
          await recordImport({
            messageId: message.id,
            guildId: channel.guildId,
            channelId: channel.channelId,
            authorId: normalized.authorId,
            authorName: normalized.authorName,
            listingId: null,
            status: "skipped",
            messageText: rawText,
          });
          seen.add(message.id);
          channelSummary.skipped += 1;
          continue;
        }
        const match = parsed.matches[0];
        if (!match) {
          // No card named: recorded as skipped so it is not re-pulled.
          await recordImport({
            messageId: message.id,
            guildId: channel.guildId,
            channelId: channel.channelId,
            authorId: normalized.authorId,
            authorName: normalized.authorName,
            listingId: null,
            status: "skipped",
            messageText: rawText,
          });
          seen.add(message.id);
          channelSummary.skipped += 1;
          continue;
        }
        // Priceless (Dec 22 decision, migration 031): a card match
        // with NO scrapable price drafts as a Best Offer listing with
        // no price — never skipped. The rule keys on the absence of
        // a price, not on wording: OBO, no wording, any wording.
        // The draft below runs with priceCents null; the notes flag
        // it "Awaiting price" and checkout refuses it until the
        // seller sets a price. skippedNoPrice stays in the summary
        // for stats compat and is now always 0.
        try {
          // Collection match (slice 8): the author's own entry wins
          // over the post text for grade, company, cert, printing and
          // photos. Best-effort — a store failure drafts normally.
          const attributes = parsed.attributes;
          let kind = match.kind;
          let company = match.company;
          let grade = match.grade;
          let printSlug = match.printSlug;
          let wear = match.kind === "raw" ? attributes.wear : null;
          let certNumber = attributes.certNumber;
          let photos = normalized.post.pictures.slice(0, 6);
          let collectionEntryId: string | null = null;
          try {
            const entries = await listCollection(normalized.authorId, "collections");
            const entry = matchCollectionEntry(entries, match, attributes.certNumber);
            if (entry) {
              const prefill = prefillFromCollection(entry);
              kind = prefill.kind;
              company = prefill.company;
              grade = prefill.grade;
              if (prefill.printSlug) printSlug = prefill.printSlug;
              wear = prefill.wear;
              certNumber = prefill.certNumber ?? attributes.certNumber;
              photos = [...prefill.photos, ...normalized.post.pictures].filter((url, index, all) => all.indexOf(url) === index).slice(0, 6);
              collectionEntryId = entry.id;
              channelSummary.collectionMatched += 1;
            }
          } catch {
            // No pre-fill; the draft still builds from the post.
          }
          // Comps snapshot (§19.3): stored confirmed sales only, no
          // new provider calls. Null when the store has nothing.
          const compsSnapshot = await buildCompsSnapshot({ cardId: match.cardId, printSlug, company, grade }).catch(() => null);
          const noteParts = [`Draft imported from Discord — review before publishing. ${normalized.messageUrl}`];
          if (parsed.priceCents === null) noteParts.push("Awaiting price — ask the seller.");
          if (collectionEntryId) noteParts.push("Matched to your collection — grade, cert, and slab photos came from your collection entry.");
          if (attributes.shippingNotes) noteParts.push(`Shipping: ${attributes.shippingNotes}`);
          if (attributes.openToOffers) noteParts.push("Open to offers.");
          const listing = await createListing({
            sellerId: normalized.authorId,
            sellerName: normalized.authorName,
            sellerAvatar: normalized.authorAvatar,
            cardId: match.cardId,
            printSlug,
            kind,
            company,
            grade,
            wear,
            quantity: 1,
            priceCents: parsed.priceCents,
            notes: noteParts.join(" ").slice(0, 500),
            photos,
            certNumber,
            status: "draft",
            source: "discord",
            originRef: normalized.messageUrl,
            sourceGuildId: channel.guildId,
            sourceMessageId: message.id,
            origin: "auto",
            compsSnapshot,
          });
          await recordImport({
            messageId: message.id,
            guildId: channel.guildId,
            channelId: channel.channelId,
            authorId: normalized.authorId,
            authorName: normalized.authorName,
            listingId: listing.id,
            status: "draft",
            messageText: rawText,
            collectionEntryId,
          });
          seen.add(message.id);
          channelSummary.drafted += 1;
          draftedListings.push({
            id: listing.id,
            cardId: match.cardId,
            printSlug,
            priceCents: parsed.priceCents,
            sellerName: normalized.authorName,
            // Slice 12: a draft's seller is its post author — the same
            // id the badge lookup reads in the favorites cron.
            sellerId: normalized.authorId,
            company,
            grade,
            createdAt: new Date().toISOString(),
            authorId: normalized.authorId,
          });
        } catch {
          failures += 1;
          channelSummary.failed += 1;
        }
      }
      // Advance the high-water mark only when nothing failed: a failed
      // message is retried on the next run instead of being skipped
      // forever behind the mark.
      if (failures === 0) {
        const newest = newestMessageId(fetched.messages.map((message) => message.id));
        if (newest) await markChannelSeen(channel.channelId, newest);
      }
    }
    const totals = summary.reduce(
      (acc, channel) => ({
        fetched: acc.fetched + channel.fetched,
        drafted: acc.drafted + channel.drafted,
        skipped: acc.skipped + channel.skipped,
        skippedNoPrice: acc.skippedNoPrice + channel.skippedNoPrice,
        failed: acc.failed + channel.failed,
        collectionMatched: acc.collectionMatched + channel.collectionMatched,
      }),
      { fetched: 0, drafted: 0, skipped: 0, skippedNoPrice: 0, failed: 0, collectionMatched: 0 },
    );
    // Wishlist-match DMs (slice 8): one DM per user per run, at most,
    // for drafts matching their wishlist. Same dedupe tables as the
    // daily alerts cron; a failed DM is logged, not recorded, and never
    // fails the pull.
    let wishlistDmSent = 0;
    let wishlistDmFailed = 0;
    if (draftedListings.length > 0 && discordConfigured()) {
      try {
        const users = await listEnabledAlertUsers(50);
        const channelsByUser = await getAlertChannels(users.map((user) => user.userId));
        const wishlists = await listAllInBucket("wishlists");
        const byUser = new Map(wishlists.map((entry) => [entry.userId, entry.entries]));
        const sentIdsByUser = new Map<string, Set<string>>();
        for (const user of users) {
          try {
            sentIdsByUser.set(
              user.userId,
              await getSentListingIds(
                user.userId,
                draftedListings.map((listing) => listing.id),
              ),
            );
          } catch {
            sentIdsByUser.set(user.userId, new Set());
          }
        }
        const since = new Date(Date.now() - 25 * 60 * 60 * 1000);
        const matches = wishlistMatchesForDrafts(
          draftedListings,
          users.map((user) => ({ userId: user.userId, favorites: favoritesFromEntries(byUser.get(user.userId) ?? []) })),
          sentIdsByUser,
          since,
        );
        for (const [userId, listings] of matches) {
          const preference = channelsByUser.get(userId) ?? { channel: "email" as const, dmFailures: 0 };
          if (!channelSendsDiscord(preference.channel) || preference.dmFailures >= DISCORD_DM_MAX_FAILURES) continue;
          const alertListings = listings.map((listing) => ({
            cardName: catalog.cards.find((card) => card.id === listing.cardId)?.name ?? listing.cardId,
            printLabel: printLabel(listing.printSlug),
            priceCents: listing.priceCents,
            url: `${origin}/listings/${listing.id}`,
          }));
          const dm = await sendDiscordDM(userId, buildAlertDMEmbeds(alertListings));
          if (dm.ok) {
            wishlistDmSent += 1;
            await clearDiscordDmFailures(userId);
            await recordSentAlerts(
              userId,
              listings.map((listing) => listing.id),
            ).catch(() => undefined);
          } else {
            wishlistDmFailed += 1;
            await recordDiscordDmFailure(userId);
          }
        }
      } catch {
        // The wishlist DM phase never fails the pull itself.
      }
    }
    // Per-run stats (spec §15.1): one row per run in
    // discord_pull_runs. Best-effort — recordPullRun never throws,
    // so the stats insert can never fail the pull itself.
    await recordPullRun(buildPullRunStats(summary, Date.now() - startedAt));
    return Response.json(
      {
        ok: true,
        channels: summary,
        ...totals,
        wishlistDmSent,
        wishlistDmFailed,
        contentEmpty,
        contentEmptyHint: contentEmpty
          ? "Messages came back with empty content. Turn on the Message Content intent for the Charsi app in the Discord Developer Portal (Bot page) and the next pull will read them."
          : undefined,
      },
      { headers: noStore },
    );
  } catch (error) {
    // A run that fails partway still leaves a row (partial counts +
    // errors) before the error response goes out.
    await recordPullRun(buildPullRunStats(summary, Date.now() - startedAt));
    return dbErrorResponse(error);
  }
}
