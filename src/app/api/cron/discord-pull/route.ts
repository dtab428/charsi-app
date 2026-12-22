import { getCatalog } from "@/lib/catalog";
import { discordScrapeConfigured, fetchChannelMessages, messageToTradePost, newestMessageId } from "@/lib/discord-scrape";
import { listEnabledChannels, listImportedMessageIds, markChannelSeen, recordImport } from "@/lib/discord-scrape-store";
import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { createListing } from "@/lib/marketplace-store";
import { parseImportPost } from "@/lib/reddit-import";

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
 * Schedule is daily (10:00 UTC in vercel.json): Vercel Hobby cron jobs
 * run at most once a day, and a more frequent expression fails the
 * deployment. Hourly needs Pro (or the newer Schedules beta) — flip
 * the schedule to `0 * * * *` when the project moves to Pro.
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
  error?: string;
};

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  if (!discordScrapeConfigured()) {
    return Response.json({ ok: false, unconfigured: true, error: "Discord bot is not configured. Set DISCORD_BOT_TOKEN in Vercel, then redeploy." }, { status: 503 });
  }
  try {
    const catalog = getCatalog();
    const channels = await listEnabledChannels();
    const summary: ChannelSummary[] = [];
    let contentEmpty = false;
    for (const channel of channels) {
      const channelSummary: ChannelSummary = {
        channelId: channel.channelId,
        guildId: channel.guildId,
        fetched: 0,
        drafted: 0,
        skipped: 0,
        skippedNoPrice: 0,
        failed: 0,
      };
      summary.push(channelSummary);
      let fetched;
      try {
        fetched = await fetchChannelMessages(channel.channelId, { after: channel.lastMessageId ?? undefined });
      } catch {
        channelSummary.error = "Discord did not answer in time.";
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
            listingId: null,
            status: "skipped",
            messageText: rawText,
          });
          seen.add(message.id);
          channelSummary.skipped += 1;
          continue;
        }
        const match = parsed.matches[0];
        if (!match || parsed.priceCents === null) {
          // A card with no price cannot become a draft (a draft needs
          // an ask). Recorded as skipped so it is not re-pulled; the
          // author can still list the card from the site.
          await recordImport({
            messageId: message.id,
            guildId: channel.guildId,
            channelId: channel.channelId,
            authorId: normalized.authorId,
            listingId: null,
            status: "skipped",
            messageText: rawText,
          });
          seen.add(message.id);
          channelSummary.skippedNoPrice += 1;
          continue;
        }
        try {
          const listing = await createListing({
            sellerId: normalized.authorId,
            sellerName: normalized.authorName,
            sellerAvatar: normalized.authorAvatar,
            cardId: match.cardId,
            printSlug: match.printSlug,
            kind: match.kind,
            company: match.company,
            grade: match.grade,
            wear: null,
            quantity: 1,
            priceCents: parsed.priceCents,
            notes: `Draft imported from Discord — review before publishing. ${normalized.messageUrl}`,
            photos: normalized.post.pictures.slice(0, 6),
            certNumber: null,
            status: "draft",
            source: "discord",
            originRef: normalized.messageUrl,
            sourceGuildId: channel.guildId,
            sourceMessageId: message.id,
          });
          await recordImport({
            messageId: message.id,
            guildId: channel.guildId,
            channelId: channel.channelId,
            authorId: normalized.authorId,
            listingId: listing.id,
            status: "draft",
            messageText: rawText,
          });
          seen.add(message.id);
          channelSummary.drafted += 1;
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
      }),
      { fetched: 0, drafted: 0, skipped: 0, skippedNoPrice: 0, failed: 0 },
    );
    return Response.json(
      {
        ok: true,
        channels: summary,
        ...totals,
        contentEmpty,
        contentEmptyHint: contentEmpty
          ? "Messages came back with empty content. Turn on the Message Content intent for the Charsi app in the Discord Developer Portal (Bot page) and the next pull will read them."
          : undefined,
      },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
