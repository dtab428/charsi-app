import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  cleanDiscordTitle,
  discordAvatarUrl,
  discordDisplayName,
  discordScrapeConfigured,
  fetchChannelMessages,
  filterNewMessages,
  isSnowflake,
  messageToTradePost,
  newestMessageId,
  picturesOfMessage,
  type DiscordMessage,
} from "./discord-scrape";
import { getCatalog } from "./catalog";
import { parseImportPost } from "./reddit-import";

// Discord channel scrape (slice 7). The fetch is mocked the same way
// discord.test.ts mocks it; no bot token is ever needed. The live
// half of this is scripts/discord-channel-spike.ts, run against the
// test server with the real token.

const GUILD = "1169678288780804176";
const CHANNEL = "123456789012345678";

function message(overrides: Partial<DiscordMessage> = {}): DiscordMessage {
  return {
    id: "120000000000000001",
    content: "WTS Karen's Umbreon PSA 8 $2000",
    author: { id: "111111111111111111", username: "dtab428", global_name: "Dan", avatar: "abcdef" },
    timestamp: "2026-12-22T10:00:00.000+00:00",
    attachments: [],
    embeds: [],
    ...overrides,
  };
}

describe("isSnowflake", () => {
  it("accepts 17–20 digit ids and rejects anything else", () => {
    assert.equal(isSnowflake("123456789012345678"), true);
    assert.equal(isSnowflake("12345678901234567"), true);
    assert.equal(isSnowflake("12345678901234567890"), true);
    assert.equal(isSnowflake("1234567890123456"), false);
    assert.equal(isSnowflake("123456789012345678901"), false);
    assert.equal(isSnowflake("not-an-id"), false);
  });
});

describe("fetchChannelMessages", () => {
  const realFetch = globalThis.fetch;
  let status = 200;
  let payload: unknown = [];
  let calls: string[] = [];

  before(() => {
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return { ok: status >= 200 && status < 300, status, json: async () => payload } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("reports unconfigured without a token and never fetches", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    calls = [];
    assert.equal(discordScrapeConfigured(), false);
    const result = await fetchChannelMessages(CHANNEL);
    assert.deepEqual(result, { configured: false, ok: false, error: "Discord bot is not configured.", messages: [], contentEmpty: false });
    assert.equal(calls.length, 0);
  });

  it("returns messages newest first with the after cursor and limit", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    payload = [message({ id: "120000000000000002" }), message()];
    calls = [];
    const result = await fetchChannelMessages(CHANNEL, { after: "119999999999999999", limit: 5 });
    assert.equal(result.ok, true);
    assert.equal(result.messages.length, 2);
    assert.equal(result.contentEmpty, false);
    assert.match(calls[0] ?? "", /\/channels\/123456789012345678\/messages\?/);
    assert.match(calls[0] ?? "", /after=119999999999999999/);
    assert.match(calls[0] ?? "", /limit=5/);
  });

  it("pages backwards with the before cursor (onboarding backfill)", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    payload = [message({ id: "120000000000000002" }), message()];
    calls = [];
    const result = await fetchChannelMessages(CHANNEL, { before: "120000000000000099", limit: 100 });
    assert.equal(result.ok, true);
    assert.equal(result.messages.length, 2);
    assert.match(calls[0] ?? "", /before=120000000000000099/);
    assert.match(calls[0] ?? "", /limit=100/);
  });

  it("flags all-empty content — the Message Content intent is off", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    payload = [message({ content: "" }), message({ id: "120000000000000002", content: "   " })];
    const result = await fetchChannelMessages(CHANNEL);
    assert.equal(result.ok, true);
    assert.equal(result.contentEmpty, true);
  });

  it("a 403 explains the bot needs View Channel + Read Message History", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 403;
    payload = {};
    const result = await fetchChannelMessages(CHANNEL);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /View Channel/);
  });

  it("a 429 says Discord is rate-limiting reads", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 429;
    payload = {};
    const result = await fetchChannelMessages(CHANNEL);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /rate-limiting/);
  });

  it("a 401 names the stale token and tells Dan to paste a fresh one", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 401;
    payload = { message: "401: Unauthorized", code: 0 };
    const result = await fetchChannelMessages(CHANNEL);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /HTTP 401/);
    assert.match(result.error ?? "", /paste a fresh bot token/);
  });

  it("retries once on a 500, then succeeds", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 500, json: async () => ({ message: "Internal Server Error" }) } as unknown as Response;
      return { ok: true, status: 200, json: async () => [message()] } as unknown as Response;
    }) as unknown as typeof fetch;
    const result = await fetchChannelMessages(CHANNEL, { fetcher });
    assert.equal(result.ok, true);
    assert.equal(result.messages.length, 1);
    assert.equal(calls, 2);
  });

  it("a 500 twice records the status instead of the old generic message", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 500;
    payload = { message: "Internal Server Error" };
    const result = await fetchChannelMessages(CHANNEL);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /HTTP 500/);
  });

  it("rejects a bad channel id without fetching", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    calls = [];
    const result = await fetchChannelMessages("nope");
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });
});

describe("cleanDiscordTitle", () => {
  it("strips leading trade shorthand, repeated, with a colon", () => {
    assert.equal(cleanDiscordTitle("WTS Karen's Umbreon PSA 8 $2000"), "Karen's Umbreon PSA 8 $2000");
    assert.equal(cleanDiscordTitle("FS: WTS Tyranitar ex PSA 8 $1500"), "Tyranitar ex PSA 8 $1500");
    assert.equal(cleanDiscordTitle("LF Espeon PSA 8"), "Espeon PSA 8");
    assert.equal(cleanDiscordTitle("ISO Giratina LV.X $600"), "Giratina LV.X $600");
    assert.equal(cleanDiscordTitle("Karen's Umbreon PSA 8"), "Karen's Umbreon PSA 8");
  });
});

describe("picturesOfMessage", () => {
  it("takes image attachments and embed images, Discord CDN only, capped at 6", () => {
    const withPictures = message({
      attachments: [
        { url: "https://cdn.discordapp.com/attachments/1/2/photo.jpg", content_type: "image/jpeg" },
        { url: "https://example.com/not-discord.png", content_type: "image/png" },
        { url: "https://cdn.discordapp.com/attachments/1/2/notes.txt", content_type: "text/plain" },
      ],
      embeds: [
        { image: { url: "https://media.discordapp.net/attachments/1/2/embed.png" } },
        { thumbnail: { url: "https://cdn.discordapp.com/attachments/1/2/thumb.webp" } },
      ],
    });
    assert.deepEqual(picturesOfMessage(withPictures), [
      "https://cdn.discordapp.com/attachments/1/2/photo.jpg",
      "https://media.discordapp.net/attachments/1/2/embed.png",
      "https://cdn.discordapp.com/attachments/1/2/thumb.webp",
    ]);
    const many = message({
      attachments: Array.from({ length: 8 }, (_, i) => ({ url: `https://cdn.discordapp.com/attachments/1/2/p${i}.jpg`, content_type: "image/jpeg" })),
    });
    assert.equal(picturesOfMessage(many).length, 6);
  });
});

describe("discordAvatarUrl and discordDisplayName", () => {
  it("builds the CDN avatar url, or null without a hash", () => {
    assert.equal(discordAvatarUrl({ id: "111", username: "x", avatar: "abcdef" }), "https://cdn.discordapp.com/avatars/111/abcdef.png");
    assert.equal(discordAvatarUrl({ id: "111", username: "x" }), null);
  });

  it("prefers the global name and caps at 40 characters", () => {
    assert.equal(discordDisplayName({ id: "1", username: "dtab428", global_name: "Dan" }), "Dan");
    assert.equal(discordDisplayName({ id: "1", username: "dtab428" }), "dtab428");
    assert.equal(discordDisplayName({ id: "1", username: "dtab428", global_name: "x".repeat(50) }).length, 40);
  });
});

describe("messageToTradePost", () => {
  it("normalizes a message to a TradePost with a Discord permalink", () => {
    const normalized = messageToTradePost(message(), GUILD, CHANNEL);
    assert.equal(normalized.post.id, "120000000000000001");
    assert.equal(normalized.post.title, "Karen's Umbreon PSA 8 $2000");
    assert.equal(normalized.post.author, "Dan");
    assert.equal(normalized.post.permalink, `https://discord.com/channels/${GUILD}/${CHANNEL}/120000000000000001`);
    assert.equal(normalized.post.created, 1797933600);
    assert.equal(normalized.authorId, "111111111111111111");
    assert.equal(normalized.authorAvatar, "https://cdn.discordapp.com/avatars/111111111111111111/abcdef.png");
    assert.equal(normalized.isBot, false);
    assert.equal(normalized.messageUrl, normalized.post.permalink);
  });

  it("flags bot authors so the cron skips them", () => {
    const normalized = messageToTradePost(message({ author: { id: "222", username: "bot", bot: true } }), GUILD, CHANNEL);
    assert.equal(normalized.isBot, true);
  });
});

describe("filterNewMessages and newestMessageId", () => {
  it("drops messages already recorded", () => {
    const seen = new Set(["120000000000000001"]);
    const fresh = filterNewMessages([message(), message({ id: "120000000000000002" })], seen);
    assert.deepEqual(
      fresh.map((item) => item.id),
      ["120000000000000002"],
    );
  });

  it("the newest id is the largest snowflake", () => {
    assert.equal(newestMessageId(["120000000000000001", "120000000000000003", "120000000000000002"]), "120000000000000003");
    assert.equal(newestMessageId([]), null);
    assert.equal(newestMessageId(["not-an-id"]), null);
  });
});

describe("parseImportPost on Discord-style titles", () => {
  const catalog = getCatalog();

  it("matches a Discord post the way it matches a Reddit post", () => {
    const normalized = messageToTradePost(message(), GUILD, CHANNEL);
    const parsed = parseImportPost(catalog, normalized.post);
    assert.equal(parsed.matches.length, 1);
    assert.equal(parsed.matches[0]?.name, "Karen's Umbreon");
    assert.equal(parsed.priceCents, 200000);
  });

  it("a post with no card and no price matches nothing", () => {
    const normalized = messageToTradePost(message({ content: "WTS random stuff, DM me" }), GUILD, CHANNEL);
    const parsed = parseImportPost(catalog, normalized.post);
    assert.equal(parsed.matches.length, 0);
    assert.equal(parsed.priceCents, null);
  });
});
