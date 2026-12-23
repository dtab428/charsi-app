import { buildSaleAnnouncementEmbed, getGuildMemberRoleNames, sendChannelMessage, type DiscordEmbed } from "./discord";
import { listAnnouncementChannels } from "./discord-scrape-store";
import { getSellerReputation, reputationEmbedField, type ReputationScore } from "./reputation";
import { getAnnounceSellerName } from "./user-preferences";
import type { PublicListing } from "./marketplace";

/**
 * Sales announcements (slice 10, spec §15.4). On a Charsi order
 * completing — payment confirmed, never before — the bot posts to
 * the announcements channel of every enabled server that configured
 * one: "Karen's Umbreon PSA 8 sold for $X on Charsi". Seller name
 * only with their consent (user_preferences, default off); the
 * seller's reputation rides along only when the name does.
 *
 * The payment gate lives in the caller: the Stripe webhook calls
 * announceSale only inside the unpaid→paid transition (the same
 * gate slice 8's collection update uses), so a redelivered webhook
 * never announces twice. announceSale itself never throws and never
 * fails the order — a failed post is reported, not raised. Default
 * is disabled: no configured channel means no post, anywhere.
 *
 * Deps are injectable so tests never touch Discord or the DB.
 *
 * Slice 22 seam (spec §25): announceSale is the ONE place a sale
 * announcement is posted, and the Stripe webhook is its only
 * caller (instant, Charsi-native — never a cron). Slice 22 wires
 * notification-row emission into this function only. No
 * notifications table exists yet; nothing here writes one.
 */

export type SaleAnnouncement = {
  cardLabel: string;
  priceCents: number;
  sellerId: string;
  sellerName: string;
  listingUrl: string;
};

export type AnnouncementDeps = {
  channels: () => Promise<{ guildId: string; channelId: string }[]>;
  sellerNameConsented: (sellerId: string) => Promise<boolean>;
  reputation: (sellerId: string, guildId: string) => Promise<ReputationScore>;
  send: (channelId: string, embeds: DiscordEmbed[]) => Promise<{ configured: boolean; ok: boolean; error?: string }>;
};

export const defaultAnnouncementDeps: AnnouncementDeps = {
  channels: () => listAnnouncementChannels(),
  sellerNameConsented: (sellerId) => getAnnounceSellerName(sellerId),
  reputation: async (sellerId, guildId) => getSellerReputation(sellerId, await getGuildMemberRoleNames(guildId, sellerId)),
  send: (channelId, embeds) => sendChannelMessage(channelId, embeds),
};

/** Pure: the card label for an announcement — name, print, and grade when it is a slab. */
export function saleCardLabel(listing: Pick<PublicListing, "card" | "printLabel" | "kind" | "company" | "grade">): string {
  const name = listing.card?.name ?? "A card";
  const grade = listing.kind === "graded" && listing.company && listing.grade ? ` ${listing.company} ${listing.grade}` : "";
  const print = listing.printLabel ? ` · ${listing.printLabel}` : "";
  return `${name}${grade}${print}`;
}

export type AnnounceSaleResult = {
  /** Servers the announcement was posted to. */
  postedTo: string[];
  /** Why nothing was posted, when postedTo is empty. */
  skipped?: "no-channel" | "discord-unconfigured" | "send-failed";
  error?: string;
};

/** Announce one confirmed sale. Never throws. */
export async function announceSale(input: SaleAnnouncement, deps: AnnouncementDeps = defaultAnnouncementDeps): Promise<AnnounceSaleResult> {
  try {
    const channels = await deps.channels();
    if (channels.length === 0) return { postedTo: [], skipped: "no-channel" };
    const consented = await deps.sellerNameConsented(input.sellerId);
    const sellerName = consented ? input.sellerName : null;
    const postedTo: string[] = [];
    let lastError: string | undefined;
    let sawUnconfigured = false;
    for (const channel of channels) {
      const reputation = sellerName ? reputationEmbedField(await deps.reputation(input.sellerId, channel.guildId)) : null;
      const embed = buildSaleAnnouncementEmbed({
        cardLabel: input.cardLabel,
        priceCents: input.priceCents,
        sellerName,
        reputation,
        listingUrl: input.listingUrl,
      });
      const result = await deps.send(channel.channelId, [embed]);
      if (result.ok) {
        postedTo.push(channel.guildId);
      } else {
        if (!result.configured) sawUnconfigured = true;
        lastError = result.error;
      }
    }
    if (postedTo.length > 0) return { postedTo };
    if (sawUnconfigured) return { postedTo, skipped: "discord-unconfigured" };
    return { postedTo, skipped: "send-failed", error: lastError };
  } catch (error) {
    return { postedTo: [], skipped: "send-failed", error: error instanceof Error ? error.message : "announcement failed" };
  }
}
