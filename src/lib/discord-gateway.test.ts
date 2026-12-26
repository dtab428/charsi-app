import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import { handleGatewayMessageCreate, type DiscordGatewayDeps, type GatewayMessageCreateEvent } from "./discord-gateway";
import type { DiscordImportRunResult } from "./discord-import-run";
import type { DiscordMessage } from "./discord-scrape";

const catalog = getCatalog();
const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";

const fullMessage: DiscordMessage = {
  id: "130000000000000001",
  content: "WTS Espeon Gold Star $50",
  author: { id: "987654321098765432", username: "seller", global_name: "Seller" },
  timestamp: "2026-12-25T04:00:00.000Z",
  attachments: [],
  embeds: [],
};

function event(overrides: Partial<GatewayMessageCreateEvent> = {}): GatewayMessageCreateEvent {
  return { id: "130000000000000001", guild_id: GUILD, channel_id: CHANNEL, author: { id: "987654321098765432", username: "seller" }, ...overrides };
}

function harness(overrides: Partial<DiscordGatewayDeps> = {}) {
  const imported: Parameters<NonNullable<DiscordGatewayDeps["importPostFn"]>>[0][] = [];
  const bugReports: Parameters<NonNullable<DiscordGatewayDeps["bugReportFn"]>>[0][] = [];
  const deps: DiscordGatewayDeps = {
    fetchMessageFn: async () => ({ configured: true, ok: true, message: fullMessage }),
    isChannelEnabledFn: async () => true,
    importPostFn: async (input) => {
      imported.push(input);
      return {
        outcome: "drafted",
        drafted: 1,
        skipped: 0,
        skippedNoPrice: 0,
        failed: 0,
        reposted: 0,
        collectionMatched: 0,
        draftedListings: [],
      } satisfies DiscordImportRunResult;
    },
    bugReportFn: async (input) => {
      bugReports.push(input);
      return { handled: false, reply: null, ticket: null, dmNotified: false };
    },
    ...overrides,
  };
  return { deps, imported, bugReports };
}

describe("handleGatewayMessageCreate — MESSAGE_CREATE → import, instantly (Dec 24)", () => {
  test("an opted-in channel post is fetched over REST and imported as gateway source", async () => {
    const { deps, imported } = harness();
    const result = await handleGatewayMessageCreate({ catalog, event: event(), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(imported.length, 1);
    assert.equal(imported[0]?.source, "gateway");
    assert.equal(imported[0]?.message.id, "130000000000000001");
    assert.equal(imported[0]?.guildId, GUILD);
    assert.equal(imported[0]?.channelId, CHANNEL);
  });

  test("a bot author's message is ignored before any fetch", async () => {
    let fetched = false;
    const { deps, imported } = harness({
      fetchMessageFn: async () => {
        fetched = true;
        return { configured: true, ok: true, message: fullMessage };
      },
    });
    const result = await handleGatewayMessageCreate(
      { catalog, event: event({ author: { id: "111", username: "bot", bot: true } }), origin: "https://charsi.example" },
      deps,
    );
    assert.equal(result.outcome, "ignored-bot");
    assert.equal(fetched, false);
    assert.equal(imported.length, 0);
  });

  test("a DM (no guild) is ignored", async () => {
    const { deps, imported, bugReports } = harness();
    const result = await handleGatewayMessageCreate({ catalog, event: event({ guild_id: null }), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "ignored-dm");
    assert.equal(imported.length, 0);
    // The DM was still offered to the bug-report intake — it just
    // was not a bug report ("WTS Espeon Gold Star $50").
    assert.equal(bugReports.length, 1);
    assert.equal(bugReports[0]?.text, "WTS Espeon Gold Star $50");
  });

  test("a DM that is a bug report routes to the intake, not the import", async () => {
    const { deps, imported, bugReports } = harness({
      fetchMessageFn: async () => ({
        configured: true,
        ok: true,
        message: { ...fullMessage, content: "I found a bug — the card page jumps" },
      }),
      bugReportFn: async (input) => {
        bugReports.push(input);
        return { handled: true, reply: "What happened?", ticket: null, dmNotified: false };
      },
    });
    const result = await handleGatewayMessageCreate({ catalog, event: event({ guild_id: null }), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "bug-report");
    assert.equal(imported.length, 0);
    assert.equal(bugReports.length, 1);
    assert.equal(bugReports[0]?.text, "I found a bug — the card page jumps");
  });

  test("a DM fetch failure is fetch-failed, never a bug-report", async () => {
    const { deps, imported, bugReports } = harness({
      fetchMessageFn: async () => ({ configured: true, ok: false, error: "Discord did not return that message." }),
    });
    const result = await handleGatewayMessageCreate({ catalog, event: event({ guild_id: null }), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "fetch-failed");
    assert.equal(result.error, "Discord did not return that message.");
    assert.equal(imported.length, 0);
    assert.equal(bugReports.length, 0);
  });

  test("a channel the server never opted in is ignored", async () => {
    const { deps, imported } = harness({ isChannelEnabledFn: async () => false });
    const result = await handleGatewayMessageCreate({ catalog, event: event(), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "ignored-channel");
    assert.equal(imported.length, 0);
  });

  test("a REST fetch failure is fetch-failed, never a draft", async () => {
    const { deps, imported } = harness({
      fetchMessageFn: async () => ({ configured: true, ok: false, error: "Discord did not return that message." }),
    });
    const result = await handleGatewayMessageCreate({ catalog, event: event(), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "fetch-failed");
    assert.equal(result.error, "Discord did not return that message.");
    assert.equal(imported.length, 0);
  });

  test("the import runner's result passes through unchanged", async () => {
    const { deps } = harness({
      importPostFn: async () => ({
        outcome: "skipped",
        drafted: 0,
        skipped: 1,
        skippedNoPrice: 0,
        failed: 0,
        reposted: 0,
        collectionMatched: 0,
        draftedListings: [],
      }),
    });
    const result = await handleGatewayMessageCreate({ catalog, event: event(), origin: "https://charsi.example" }, deps);
    assert.equal(result.outcome, "skipped");
    assert.equal(result.skipped, 1);
  });
});
