import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { announceSale, saleCardLabel, type AnnouncementDeps, type SaleAnnouncement } from "./sales-announcements";
import { buildAnnouncementEmbed, buildSaleAnnouncementEmbed, buildWelcomeMessage, sendChannelMessage } from "./discord";
import type { PublicListing } from "./marketplace";

// Sales announcements (slice 10, spec §15.4): posted only after
// payment confirms (the webhook gates on the unpaid→paid
// transition), seller name only with consent, disabled with no
// channel configured. Discord sends are faked — no test ever hits
// Discord live.

function announcement(overrides: Partial<SaleAnnouncement> = {}): SaleAnnouncement {
  return {
    cardLabel: "Karen's Umbreon PSA 8 · Holo",
    priceCents: 349900,
    sellerId: "111111111111111111",
    sellerName: "Dan",
    listingUrl: "https://charsi-app.vercel.app/listings/00000000-0000-4000-8000-000000000001",
    ...overrides,
  };
}

function deps(overrides: Partial<AnnouncementDeps> = {}): { deps: AnnouncementDeps; sent: { channelId: string }[] } {
  const sent: { channelId: string }[] = [];
  const base: AnnouncementDeps = {
    channels: async () => [{ guildId: "1169678288780804176", channelId: "1584680973507891260" }],
    sellerNameConsented: async () => false,
    reputation: async () => ({
      score: 82,
      band: "Trusted",
      completedSales: 12,
      disputes: 0,
      refunds: 0,
      accountAgeDays: 400,
      rolesCounted: false,
      breakdown: { sales: 40, disputes: 30, accountAge: 10, roles: 2 },
    }),
    send: async (channelId) => {
      sent.push({ channelId });
      return { configured: true, ok: true };
    },
  };
  return { deps: { ...base, ...overrides }, sent };
}

describe("announceSale", () => {
  it("posts to every configured announcements channel", async () => {
    const { deps: d, sent } = deps();
    const result = await announceSale(announcement(), d);
    assert.deepEqual(result.postedTo, ["1169678288780804176"]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.channelId, "1584680973507891260");
  });

  it("posts nothing when no channel is configured — announcements are disabled by default", async () => {
    const { deps: d, sent } = deps({ channels: async () => [] });
    const result = await announceSale(announcement(), d);
    assert.deepEqual(result.postedTo, []);
    assert.equal(result.skipped, "no-channel");
    assert.equal(sent.length, 0);
  });

  it("omits the seller name by default and includes it only with consent", async () => {
    const seen: string[] = [];
    const { deps: d } = deps({
      send: async (_channelId, embeds) => {
        seen.push(embeds[0]?.description ?? "");
        return { configured: true, ok: true };
      },
    });
    await announceSale(announcement(), d);
    assert.doesNotMatch(seen[0] ?? "", /Dan/);
    assert.match(seen[0] ?? "", /Karen's Umbreon PSA 8 · Holo sold for \$3499\.00 on Charsi/);

    const { deps: consented } = deps({
      sellerNameConsented: async () => true,
      send: async (_channelId, embeds) => {
        seen.push(embeds[0]?.description ?? "");
        return { configured: true, ok: true };
      },
    });
    await announceSale(announcement(), consented);
    assert.match(seen[1] ?? "", /sold by Dan/);
  });

  it("shows the seller reputation only alongside a consented name", async () => {
    const fields: unknown[] = [];
    const { deps: d } = deps({
      sellerNameConsented: async () => true,
      send: async (_channelId, embeds) => {
        fields.push(embeds[0]?.fields);
        return { configured: true, ok: true };
      },
    });
    await announceSale(announcement(), d);
    assert.equal((fields[0] as { name: string }[] | undefined)?.[0]?.name, "Seller reputation");
    assert.match((fields[0] as { value: string }[] | undefined)?.[0]?.value ?? "", /Reputation 82 · Trusted/);
  });

  it("never throws — a failed send is reported, not raised", async () => {
    const { deps: d } = deps({
      send: async () => {
        throw new Error("boom");
      },
    });
    const result = await announceSale(announcement(), d);
    assert.deepEqual(result.postedTo, []);
    assert.equal(result.skipped, "send-failed");
  });

  it("reports discord-unconfigured when the bot token is missing", async () => {
    const { deps: d } = deps({ send: async () => ({ configured: false, ok: false }) });
    const result = await announceSale(announcement(), d);
    assert.equal(result.skipped, "discord-unconfigured");
  });
});

describe("buildSaleAnnouncementEmbed", () => {
  it("card + price, no name, without consent", () => {
    const embed = buildSaleAnnouncementEmbed({ cardLabel: "Karen's Umbreon PSA 8", priceCents: 349900, sellerName: null, listingUrl: "https://example.com/l/1" });
    assert.equal(embed.title, "Sold on Charsi");
    assert.match(embed.description ?? "", /\$3499\.00/);
    assert.doesNotMatch(embed.description ?? "", /sold by/);
    assert.equal(embed.fields, undefined);
  });
});

describe("buildAnnouncementEmbed", () => {
  it("title / body / image become one embed, cut to Discord's caps", () => {
    const embed = buildAnnouncementEmbed({ title: "Drop night", body: "Live at 8pm.", imageUrl: "https://example.com/img.png" });
    assert.equal(embed.title, "Drop night");
    assert.equal(embed.description, "Live at 8pm.");
    assert.equal(embed.image?.url, "https://example.com/img.png");
    const long = buildAnnouncementEmbed({ title: "t".repeat(300), body: "b".repeat(5000) });
    assert.equal(long.title?.length, 256);
    assert.equal(long.description?.length, 4096);
  });
});

describe("buildWelcomeMessage", () => {
  it("replaces {member} and {server}, and falls back when nothing is configured", () => {
    assert.equal(
      buildWelcomeMessage({ message: "Hey {member}, welcome to {server}!", memberName: "Dan", serverName: "dan's server 2" }),
      "Hey Dan, welcome to dan's server 2!",
    );
    assert.match(buildWelcomeMessage({ message: null, memberName: "Dan", serverName: "LowPopping" }), /Welcome to LowPopping, Dan!/);
    assert.match(buildWelcomeMessage({ message: "   ", memberName: "Dan", serverName: "LowPopping" }), /Welcome to LowPopping, Dan!/);
  });
});

describe("sendChannelMessage", () => {
  it("is unconfigured without a bot token and rejects bad channel ids", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    assert.deepEqual(await sendChannelMessage("1584680973507891260", []), { configured: false, ok: false });
    process.env.DISCORD_BOT_TOKEN = "fake-token-for-test";
    assert.deepEqual(await sendChannelMessage("not-a-channel", [{ description: "hi" }]), {
      configured: true,
      ok: false,
      error: "Not a Discord channel id.",
    });
    assert.deepEqual(await sendChannelMessage("1584680973507891260", []), { configured: true, ok: false, error: "Nothing to send." });
    delete process.env.DISCORD_BOT_TOKEN;
  });
});

describe("saleCardLabel", () => {
  it("names the card, grade, and print", () => {
    const label = saleCardLabel({
      card: { name: "Karen's Umbreon" } as PublicListing["card"],
      printLabel: "Holo",
      kind: "graded",
      company: "PSA",
      grade: "8",
    });
    assert.equal(label, "Karen's Umbreon PSA 8 · Holo");
    const raw = saleCardLabel({ card: { name: "Espeon" } as PublicListing["card"], printLabel: "Reverse Holo", kind: "raw", company: null, grade: null });
    assert.equal(raw, "Espeon · Reverse Holo");
  });
});
