import { getCatalog } from "@/lib/catalog";
import { processPendingBackfills } from "@/lib/discord-backfill";
import { discordScrapeConfigured, fetchChannelMessages, newestMessageId } from "@/lib/discord-scrape";
import { buildPullRunStats, finishPullRun, listEnabledChannels, listImportedMessageIds, markChannelSeen, startPullRun } from "@/lib/discord-scrape-store";
import { importDiscordPost, sendWishlistDMsForDrafts } from "@/lib/discord-import-run";
import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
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
 * Dec 24: the pull is the BACKSTOP now, not the import path. The
 * gateway worker sees a post the instant it's posted (MESSAGE_CREATE)
 * and drafts it immediately; this pull only catches what the gateway
 * missed — bot downtime, messages posted before the bot joined,
 * edits. Both paths run the same shared runner
 * (`@/lib/discord-import-run`: plan → enrich → one draft per
 * card-price pair, lots as one listing, no-price as Best Offer), so a
 * post drafts the same way however it arrives.
 *
 * Per message, the runner (slice 8, kept from the old inline code):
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
  // Per-run stats (spec §15.1, migration 028): the row is opened
  // BEFORE any work and finished at the end (or in the catch) — a run
  // that dies mid-flight still leaves a visible row saying it never
  // finished, instead of vanishing silently. Dec 25: a tesseract
  // worker crash killed the function before the old end-of-run insert,
  // so the pull looked "paused" for hours with no trace in Neon.
  // `summary` lives outside the try so the catch can see it.
  const startedAt = Date.now();
  const summary: ChannelSummary[] = [];
  const runId = await startPullRun();
  try {
    const catalog = getCatalog();
    const origin = appOrigin(request);
    const channels = await listEnabledChannels();
    let contentEmpty = false;
    const draftedListings: Awaited<ReturnType<typeof importDiscordPost>>["draftedListings"] = [];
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
        const result = await importDiscordPost(
          {
            catalog,
            message,
            guildId: channel.guildId,
            channelId: channel.channelId,
            origin,
            source: "pull",
            seenIds: seen,
          },
        );
        channelSummary.drafted += result.drafted;
        channelSummary.skipped += result.skipped;
        channelSummary.skippedNoPrice += result.skippedNoPrice;
        channelSummary.failed += result.failed;
        channelSummary.collectionMatched += result.collectionMatched;
        failures += result.failed;
        draftedListings.push(...result.draftedListings);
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
    const { sent: wishlistDmSent, failed: wishlistDmFailed } = await sendWishlistDMsForDrafts({ catalog, origin, draftedListings });
    // Onboarding backfills (Dan Dec 25): one bounded chunk per
    // pending run, at most 2 runs per pull. A backfill never fails
    // the pull — its own failures are results on its row — and it
    // never sends wishlist DMs (old posts, not new listings).
    const backfills = await processPendingBackfills({ catalog, origin });
    // Per-run stats (spec §15.1): finish the row opened at the start
    // with the run's final counts. Best-effort — finishPullRun never
    // throws, so the stats write can never fail the pull itself.
    await finishPullRun(runId, buildPullRunStats(summary, Date.now() - startedAt));
    return Response.json(
      {
        ok: true,
        channels: summary,
        ...totals,
        wishlistDmSent,
        wishlistDmFailed,
        backfills,
        contentEmpty,
        contentEmptyHint: contentEmpty
          ? "Messages came back with empty content. Turn on the Message Content intent for the Charsi app in the Discord Developer Portal (Bot page) and the next pull will read them."
          : undefined,
      },
      { headers: noStore },
    );
  } catch (error) {
    // A run that fails partway still leaves a finished row (partial
    // counts + errors) before the error response goes out.
    await finishPullRun(runId, buildPullRunStats(summary, Date.now() - startedAt));
    return dbErrorResponse(error);
  }
}
