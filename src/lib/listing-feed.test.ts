import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { announceListing, listingFeedLabel, type ListingFeedAnnouncement } from "./listing-feed";
import type { PublicListing } from "./marketplace";

// New-listings feed (Dan, Dec 24 ~11:52pm): the sales feed's mirror
// image — a created listing posts to every enabled server's
// listings-feed channel, and only active listings ever reach a
// public channel. Deps are injectable so no test touches Discord.

function listing(overrides: Partial<PublicListing> = {}): PublicListing {
  return {
    id: "listing-1",
    sellerId: "user-1",
    sellerName: "Vexius",
    sellerAvatar: null,
    cardId: "karens-umbreon",
    printSlug: "holo",
    kind: "graded",
    company: "PSA",
    grade: "8",
    wear: null,
    quantity: 1,
    priceCents: 50000,
    currency: "USD",
    notes: "",
    status: "active",
    listingType: "fixed",
    endsAt: null,
    startingBidCents: null,
    currentBidCents: null,
    currentBidderId: null,
    photos: ["https://example.com/photo.jpg"],
    certNumber: null,
    source: "charsi",
    originRef: null,
    origin: "manual",
    productType: "card",
    title: null,
    productDetails: null,
    card: { id: "karens-umbreon", name: "Karen's Umbreon", setName: "VS", number: "1", rarity: "Holo" } as PublicListing["card"],
    printLabel: "Holo",
    ...overrides,
  } as PublicListing;
}

function announcement(overrides: Partial<ListingFeedAnnouncement> = {}): ListingFeedAnnouncement {
  return {
    cardLabel: "Karen's Umbreon PSA 8 · Holo",
    priceCents: 50000,
    isAuction: false,
    sellerName: "Vexius",
    listingUrl: "https://charsi-app.vercel.app/listings/listing-1",
    photoUrl: "https://example.com/photo.jpg",
    ...overrides,
  };
}

describe("listingFeedLabel", () => {
  it("names a graded card with company, grade, and print", () => {
    assert.equal(listingFeedLabel(listing()), "Karen's Umbreon PSA 8 · Holo");
  });

  it("names a raw card without a grade", () => {
    assert.equal(listingFeedLabel(listing({ kind: "raw", company: null, grade: null })), "Karen's Umbreon · Holo");
  });

  it("uses the title for a non-card product", () => {
    assert.equal(listingFeedLabel(listing({ productType: "physical_item", title: "Sealed booster box" })), "Sealed booster box");
  });

  it("falls back to 'A listing' for a title-less product", () => {
    assert.equal(listingFeedLabel(listing({ productType: "physical_item", title: null })), "A listing");
  });
});

describe("announceListing", () => {
  it("skips when no server configured a feed channel", async () => {
    const result = await announceListing(announcement(), { channels: async () => [], send: async () => ({ configured: true, ok: true }) });
    assert.deepEqual(result, { postedTo: [], skipped: "no-channel" });
  });

  it("posts to every configured channel and reports them", async () => {
    const sent: string[] = [];
    const result = await announceListing(announcement(), {
      channels: async () => [
        { guildId: "111", channelId: "222" },
        { guildId: "333", channelId: "444" },
      ],
      send: async (channelId) => {
        sent.push(channelId);
        return { configured: true, ok: true };
      },
    });
    assert.deepEqual(result, { postedTo: ["111", "333"] });
    assert.deepEqual(sent, ["222", "444"]);
  });

  it("reports discord-unconfigured when the bot token is missing", async () => {
    const result = await announceListing(announcement(), {
      channels: async () => [{ guildId: "111", channelId: "222" }],
      send: async () => ({ configured: false, ok: false }),
    });
    assert.equal(result.skipped, "discord-unconfigured");
  });

  it("never throws when the channel lookup fails", async () => {
    const result = await announceListing(announcement(), {
      channels: async () => {
        throw new Error("db down");
      },
      send: async () => ({ configured: true, ok: true }),
    });
    assert.equal(result.skipped, "send-failed");
    assert.deepEqual(result.postedTo, []);
  });

  it("shows the starting bid for auctions", async () => {
    let embed: { description?: string } | undefined;
    await announceListing(announcement({ isAuction: true, priceCents: 100 }), {
      channels: async () => [{ guildId: "111", channelId: "222" }],
      send: async (_channelId, embeds) => {
        embed = embeds[0];
        return { configured: true, ok: true };
      },
    });
    assert.match(embed?.description ?? "", /Starting bid \$1\.00/);
  });
});
