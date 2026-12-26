import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { discordGuildConfigured, fetchGuild, fetchGuildChannels, fetchGuildMember, fetchGuildPresence, guildIconUrl, leaveGuild } from "./discord-guild";

// Slice 11 — Discord guild reads (spec §26 A). Fetch is mocked the same
// way discord-scrape.test.ts mocks it; no bot token is ever needed.

const GUILD = "1169678288780804176";

describe("discordGuildConfigured", () => {
  it("is false without a token", () => {
    delete process.env.DISCORD_BOT_TOKEN;
    assert.equal(discordGuildConfigured(), false);
  });
});

describe("fetchGuild", () => {
  const realFetch = globalThis.fetch;
  let payload: unknown = { id: GUILD, name: "dan's server 2", icon: "abc123", owner_id: "111111111111111111" };
  let status = 200;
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
    assert.equal(await fetchGuild(GUILD), null);
    assert.equal(calls.length, 0);
  });

  it("returns the guild with owner id", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    payload = { id: GUILD, name: "dan's server 2", icon: "abc123", owner_id: "111111111111111111" };
    calls = [];
    assert.deepEqual(await fetchGuild(GUILD), { id: GUILD, name: "dan's server 2", icon: "abc123", ownerId: "111111111111111111" });
    assert.equal(calls[0], `https://discord.com/api/v10/guilds/${GUILD}`);
  });

  it("returns null on 404 and on a malformed body", async () => {
    status = 404;
    payload = { message: "Unknown Guild" };
    assert.equal(await fetchGuild(GUILD), null);
    status = 200;
    payload = { id: GUILD };
    assert.equal(await fetchGuild(GUILD), null);
  });
});

describe("fetchGuildChannels", () => {
  const realFetch = globalThis.fetch;
  let payload: unknown = [];

  before(() => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => payload }) as unknown as Response) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("keeps text, forum and announcement channels and drops voice and categories", async () => {
    payload = [
      { id: "1", name: "sell-graded", type: 0 },
      { id: "2", name: "pokemon-chat", type: 15 },
      { id: "3", name: "announcements", type: 5 },
      { id: "4", name: "General", type: 2 },
      { id: "5", name: "BUY-SELL-TRADE", type: 4 },
      { id: "6", name: "no-type" },
    ];
    assert.deepEqual(await fetchGuildChannels(GUILD), [
      { id: "1", name: "sell-graded", type: 0 },
      { id: "2", name: "pokemon-chat", type: 15 },
      { id: "3", name: "announcements", type: 5 },
    ]);
  });
});

describe("fetchGuildMember", () => {
  const realFetch = globalThis.fetch;
  let payload: unknown = { user: { id: "111111111111111111" }, roles: ["999999999999999999", "888888888888888888"] };

  before(() => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => payload }) as unknown as Response) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("returns the member's role ids", async () => {
    assert.deepEqual(await fetchGuildMember(GUILD, "111111111111111111"), {
      userId: "111111111111111111",
      roles: ["999999999999999999", "888888888888888888"],
    });
  });

  it("returns null when the member has no roles array", async () => {
    payload = { user: { id: "111111111111111111" } };
    assert.equal(await fetchGuildMember(GUILD, "111111111111111111"), null);
  });
});

describe("fetchGuildPresence (Dec 25: only a 404 means the bot was kicked)", () => {
  const realFetch = globalThis.fetch;
  let status = 200;
  let throws = false;

  before(() => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    globalThis.fetch = (async () => {
      if (throws) throw new Error("socket hang up");
      return { ok: status >= 200 && status < 300, status, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("is 'in' on 200, 'not-in' on 404, and 'unknown' on 401, 500 and a network failure — never marking on a stale token", async () => {
    status = 200;
    throws = false;
    assert.equal(await fetchGuildPresence(GUILD), "in");
    status = 404;
    assert.equal(await fetchGuildPresence(GUILD), "not-in");
    status = 401;
    assert.equal(await fetchGuildPresence(GUILD), "unknown");
    status = 500;
    assert.equal(await fetchGuildPresence(GUILD), "unknown");
    throws = true;
    assert.equal(await fetchGuildPresence(GUILD), "unknown");
  });
});

describe("leaveGuild (Dec 25: unsubscribe makes the bot leave the guild)", () => {
  const realFetch = globalThis.fetch;
  let status = 204;
  let throws = false;
  let seenMethod = "";
  let seenUrl = "";

  before(() => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    globalThis.fetch = (async (url: string, init?: { method?: string }) => {
      seenUrl = url;
      seenMethod = init?.method ?? "";
      if (throws) throw new Error("socket hang up");
      return { ok: status >= 200 && status < 300, status, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("DELETEs /users/@me/guilds/{id} and returns true on 204, false on 404/401 and on a network failure — never throws", async () => {
    status = 204;
    throws = false;
    assert.equal(await leaveGuild(GUILD), true);
    assert.equal(seenMethod, "DELETE");
    assert.equal(seenUrl, `https://discord.com/api/v10/users/@me/guilds/${GUILD}`);
    status = 404;
    assert.equal(await leaveGuild(GUILD), false);
    status = 401;
    assert.equal(await leaveGuild(GUILD), false);
    throws = true;
    assert.equal(await leaveGuild(GUILD), false);
  });

  it("returns false when no bot token is configured", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    throws = false;
    status = 204;
    assert.equal(await leaveGuild(GUILD), false);
    process.env.DISCORD_BOT_TOKEN = "test-token";
  });
});

describe("guildIconUrl", () => {
  it("builds the CDN URL, gif for animated icons, null without a hash", () => {
    assert.equal(guildIconUrl(GUILD, "abc123"), `https://cdn.discordapp.com/icons/${GUILD}/abc123.png?size=128`);
    assert.equal(guildIconUrl(GUILD, "a_abc123"), `https://cdn.discordapp.com/icons/${GUILD}/a_abc123.gif?size=128`);
    assert.equal(guildIconUrl(GUILD, null), null);
  });
});
