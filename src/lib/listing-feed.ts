import { buildListingFeedEmbed, sendChannelMessage, type DiscordEmbed } from "./discord";
import { listListingsFeedChannels } from "./discord-scrape-store";
import type { PublicListing } from "./marketplace";

/**
 * New-listings feed (Dan, Dec 24 ~11:52pm — the Charsi home server).
 * When a listing is created on the site, the bot posts it to the
 * listings-feed channel of every enabled server that configured one:
 * "New on Charsi: Karen's Umbreon PSA 8 — $X". It is the sales feed's
 * mirror image (src/lib/sales-announcements.ts): same per-server
 * channel config on the discord_servers row (migration 048), same
 * never-throw contract, same default-disabled rule — no configured
 * channel means no post, anywhere.
 *
 * The caller is POST /api/listings, after createListing succeeds.
 * Only status "active" listings are ever fed: drafts (the Discord
 * pull's, or any other draft) never reach a public channel. A failed
 * post is reported, not raised, so a feed outage can never fail a
 * listing creation.
 *
 * Deps are injectable so tests never touch Discord or the DB.
 */

export type ListingFeedAnnouncement = {
  cardLabel: string;
  /** Null = Best Offer (migration 031): a priceless active listing still feeds, with no price. */
  priceCents: number | null;
  /** "Starting bid" for auctions, "Listed at" for fixed listings. */
  isAuction: boolean;
  sellerName: string;
  listingUrl: string;
  /** First photo, when the listing has one — the feed shows the card. */
  photoUrl: string | null;
};

export type ListingFeedDeps = {
  channels: () => Promise<{ guildId: string; channelId: string }[]>;
  send: (channelId: string, embeds: DiscordEmbed[]) => Promise<{ configured: boolean; ok: boolean; error?: string }>;
};

export const defaultListingFeedDeps: ListingFeedDeps = {
  channels: () => listListingsFeedChannels(),
  send: (channelId, embeds) => sendChannelMessage(channelId, embeds),
};

/**
 * Pure: the label for a feed post. Card listings reuse the sales
 * announcement's label (name + grade + print); non-card products
 * (slice 14) have no card, so the title is the label.
 */
export function listingFeedLabel(listing: Pick<PublicListing, "card" | "printLabel" | "kind" | "company" | "grade" | "productType" | "title">): string {
  if (listing.productType !== "card") return listing.title?.trim() ? listing.title.trim() : "A listing";
  const name = listing.card?.name ?? "A card";
  const grade = listing.kind === "graded" && listing.company && listing.grade ? ` ${listing.company} ${listing.grade}` : "";
  const print = listing.printLabel ? ` · ${listing.printLabel}` : "";
  return `${name}${grade}${print}`;
}

export type AnnounceListingResult = {
  /** Servers the listing was posted to. */
  postedTo: string[];
  /** Why nothing was posted, when postedTo is empty. */
  skipped?: "no-channel" | "discord-unconfigured" | "send-failed";
  error?: string;
};

/** Announce one newly created active listing. Never throws. */
export async function announceListing(input: ListingFeedAnnouncement, deps: ListingFeedDeps = defaultListingFeedDeps): Promise<AnnounceListingResult> {
  try {
    const channels = await deps.channels();
    if (channels.length === 0) return { postedTo: [], skipped: "no-channel" };
    const postedTo: string[] = [];
    let lastError: string | undefined;
    let sawUnconfigured = false;
    for (const channel of channels) {
      const embed = buildListingFeedEmbed({
        cardLabel: input.cardLabel,
        priceCents: input.priceCents,
        isAuction: input.isAuction,
        sellerName: input.sellerName,
        listingUrl: input.listingUrl,
        photoUrl: input.photoUrl,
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
