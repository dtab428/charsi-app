import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import {
  buildFakesReply,
  handleFakesChannelMessage,
  identifyFakesPost,
  resetFakesChannelCache,
  type FakesReplyDeps,
  type FakesReplyEvent,
} from "./discord-fakes-reply";
import type { FakeWatchEntryInput } from "./fake-watch";
import type { FakeWatchEntry } from "./fake-watch-store";
import type { DiscordMessage } from "./discord-scrape";

const catalog = getCatalog();
const GUILD = "1169678288780804176";
const FAKES = "170000000000000001";
const OTHER = "170000000000000002";
const ORIGIN = "https://charsi.example";

/** A verdict about the card itself — never in a reply. The "no
 *  checker" disclaimer is the one allowed mention, so it is
 *  stripped before the check: it states the limit, not a verdict. */
const VERDICT_PATTERN = /\b(is|looks?|seems?)\s+(fake|real|genuine|authentic|counterfeit)\b/i;
const DISCLAIMER_PATTERN = /I can't tell whether a card is fake or real[^.]*\./;

function assertNoVerdict(reply: string): void {
  assert.doesNotMatch(reply.replace(DISCLAIMER_PATTERN, ""), VERDICT_PATTERN);
}

const fullMessage: DiscordMessage = {
  id: "130000000000000002",
  content: "Espeon Gold Star PSA 8 $500 https://www.ebay.com/itm/123456789012",
  author: { id: "987654321098765432", username: "dan", global_name: "Dan" },
  timestamp: "2026-12-25T04:00:00.000Z",
  attachments: [],
  embeds: [],
};

function event(overrides: Partial<FakesReplyEvent> = {}): FakesReplyEvent {
  return {
    id: "130000000000000002",
    guild_id: GUILD,
    channel_id: FAKES,
    author: { id: "987654321098765432", username: "dan" },
    content: fullMessage.content,
    ...overrides,
  };
}

function harness(overrides: Partial<FakesReplyDeps> = {}) {
  const listed: string[] = [];
  const fetched: string[] = [];
  const sent: { channelId: string; content?: string }[] = [];
  const logged: FakeWatchEntryInput[] = [];
  const deps: FakesReplyDeps = {
    listChannelsFn: async (guildId) => {
      listed.push(guildId);
      return [
        { id: FAKES, name: "fakes", type: 0 },
        { id: OTHER, name: "general", type: 0 },
      ];
    },
    fetchMessageFn: async (channelId, messageId) => {
      fetched.push(`${channelId}/${messageId}`);
      return { configured: true, ok: true, message: fullMessage };
    },
    sendFn: async (channelId, _embeds, _components, content) => {
      sent.push({ channelId, content });
      return { configured: true, ok: true };
    },
    logEntryFn: async (input) => {
      logged.push(input);
      return { ...input, id: 1, createdAt: "2026-12-25T04:00:00.000Z", updatedAt: "2026-12-25T04:00:00.000Z" } satisfies FakeWatchEntry;
    },
    ...overrides,
  };
  return { deps, listed, fetched, sent, logged };
}

describe("identifyFakesPost — the import planner reads a #fakes post", () => {
  test("a graded Gold Star post identifies the card, grade, and price", () => {
    const identified = identifyFakesPost(catalog, "Espeon Gold Star PSA 8 $500 https://www.ebay.com/itm/123456789012", []);
    assert.equal(identified.kind, "card");
    if (identified.kind !== "card") return;
    assert.match(identified.name, /Espeon/);
    assert.equal(identified.number, "16");
    assert.equal(identified.grade, "PSA 8");
    assert.equal(identified.priceCents, 50000);
  });

  test("a nickname post identifies the card", () => {
    const identified = identifyFakesPost(catalog, "Moonbreon PSA 10 $1200", []);
    assert.equal(identified.kind, "card");
    if (identified.kind !== "card") return;
    assert.match(identified.name, /Umbreon/);
    assert.equal(identified.grade, "PSA 10");
  });

  test("an ambiguous post names its alternatives instead of guessing", () => {
    const identified = identifyFakesPost(catalog, "Charizard Expedition PSA 6 $1200", []);
    assert.equal(identified.kind, "ambiguous");
    if (identified.kind !== "ambiguous") return;
    assert.ok(identified.alternatives.length >= 1);
    assert.ok(identified.alternatives.every((alt) => alt.name.includes("Charizard")));
  });

  test("gibberish identifies nothing", () => {
    assert.deepEqual(identifyFakesPost(catalog, "some random words with no card at all xyzzy", []), { kind: "none" });
  });
});

describe("buildFakesReply — never a fake/real verdict", () => {
  const identified = { kind: "card", name: "Espeon", setName: "POP Series 5", number: "16", grade: "PSA 8", finish: null, priceCents: 50000 } as const;
  const variants = [
    buildFakesReply({ identified, fallbackPriceCents: null, ebayItemId: "123456789012", origin: ORIGIN, logged: true }),
    buildFakesReply({ identified, fallbackPriceCents: null, ebayItemId: null, origin: ORIGIN, logged: false }),
    buildFakesReply({
      identified: { kind: "lot", names: ["Espeon", "Umbreon"], priceCents: 20000 },
      fallbackPriceCents: null,
      ebayItemId: null,
      origin: ORIGIN,
      logged: true,
    }),
    buildFakesReply({
      identified: { kind: "ambiguous", alternatives: [{ name: "Charizard", setName: "Expedition Base Set", number: "6" }] },
      fallbackPriceCents: null,
      ebayItemId: null,
      origin: ORIGIN,
      logged: true,
    }),
    buildFakesReply({ identified: { kind: "none" }, fallbackPriceCents: null, ebayItemId: null, origin: ORIGIN, logged: true }),
    buildFakesReply({ identified: { kind: "none" }, fallbackPriceCents: null, ebayItemId: null, origin: ORIGIN, logged: false }),
  ];
  for (const reply of variants) {
    test(`no verdict in: ${reply.slice(0, 60)}…`, () => {
      assertNoVerdict(reply);
      assert.match(reply, /Fake Watch/);
    });
  }
});

describe("handleFakesChannelMessage — a #fakes post gets logged and answered", () => {
  test("an identifiable post in #fakes is logged and replied to", async () => {
    resetFakesChannelCache();
    const { deps, sent, logged } = harness();
    const result = await handleFakesChannelMessage({ catalog, event: event(), botUserId: null, origin: ORIGIN }, deps);
    assert.equal(result.outcome, "replied");
    assert.equal(logged.length, 1);
    assert.match(logged[0]?.cardName ?? "", /Espeon/);
    assert.equal(logged[0]?.claimedGrade, "PSA 8");
    assert.equal(logged[0]?.source, "discord-fakes-channel");
    assert.equal(logged[0]?.sourceMessageId, "130000000000000002");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.channelId, FAKES);
    const reply = sent[0]?.content ?? "";
    assert.match(reply, /Espeon/);
    assert.match(reply, /PSA 8/);
    assert.match(reply, /\$500\.00/);
    assert.match(reply, /123456789012/);
    assert.match(reply, /charsi\.example\/fake-watch/);
    assertNoVerdict(reply);
  });

  test("an unidentifiable post is still logged and answered plainly", async () => {
    resetFakesChannelCache();
    const { deps, sent, logged } = harness();
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ content: "some random words with no card at all xyzzy" }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(logged.length, 1);
    assert.match(logged[0]?.notes ?? "", /some random words/);
    assert.match(sent[0]?.content ?? "", /couldn't work out which card/);
    assertNoVerdict(sent[0]?.content ?? "");
  });

  test("an ambiguous post is answered with its possibilities", async () => {
    resetFakesChannelCache();
    const { deps, sent } = harness();
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ content: "Charizard Expedition PSA 6 $1200" }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.match(sent[0]?.content ?? "", /could be/);
    assert.match(sent[0]?.content ?? "", /Charizard/);
    assertNoVerdict(sent[0]?.content ?? "");
  });

  test("a post outside #fakes is ignored without a fetch, send, or log", async () => {
    resetFakesChannelCache();
    const { deps, fetched, sent, logged } = harness();
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ channel_id: OTHER }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "ignored-not-fakes");
    assert.equal(fetched.length, 0);
    assert.equal(sent.length, 0);
    assert.equal(logged.length, 0);
  });

  test("a bot author's message is ignored before any channel lookup", async () => {
    resetFakesChannelCache();
    const { deps, listed, sent, logged } = harness();
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ author: { id: "111", username: "bot", bot: true } }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "ignored-bot");
    assert.equal(listed.length, 0);
    assert.equal(sent.length, 0);
    assert.equal(logged.length, 0);
  });

  test("the bot's own reply never answers itself", async () => {
    resetFakesChannelCache();
    const { deps, sent } = harness();
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ author: { id: "999", username: "charsi" } }), botUserId: "999", origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "ignored-bot");
    assert.equal(sent.length, 0);
  });

  test("a DM (no guild) is ignored", async () => {
    resetFakesChannelCache();
    const { deps, sent, logged } = harness();
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ guild_id: null }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "ignored-no-guild");
    assert.equal(sent.length, 0);
    assert.equal(logged.length, 0);
  });

  test("a failed save still replies, saying so honestly", async () => {
    resetFakesChannelCache();
    const { deps, sent } = harness({ logEntryFn: async () => null });
    const result = await handleFakesChannelMessage({ catalog, event: event(), botUserId: null, origin: ORIGIN }, deps);
    assert.equal(result.outcome, "log-failed");
    assert.match(sent[0]?.content ?? "", /couldn't save it to Fake Watch/);
  });

  test("a failed send is reply-failed", async () => {
    resetFakesChannelCache();
    const { deps, sent } = harness({ sendFn: async () => ({ configured: true, ok: false, error: "Discord did not answer in time." }) });
    const result = await handleFakesChannelMessage({ catalog, event: event(), botUserId: null, origin: ORIGIN }, deps);
    assert.equal(result.outcome, "reply-failed");
    assert.equal(result.error, "Discord did not answer in time.");
    assert.equal(sent.length, 0);
  });

  test("an empty dispatch with a failed REST fetch is fetch-failed", async () => {
    resetFakesChannelCache();
    const { deps, sent, logged } = harness({
      fetchMessageFn: async () => ({ configured: true, ok: false, error: "Discord did not return that message." }),
    });
    const result = await handleFakesChannelMessage(
      { catalog, event: event({ content: undefined }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(result.outcome, "fetch-failed");
    assert.equal(result.error, "Discord did not return that message.");
    assert.equal(sent.length, 0);
    assert.equal(logged.length, 0);
  });

  test("the guild channel list is cached — two posts, one lookup", async () => {
    resetFakesChannelCache();
    const { deps, listed, sent } = harness();
    await handleFakesChannelMessage({ catalog, event: event(), botUserId: null, origin: ORIGIN }, deps);
    await handleFakesChannelMessage(
      { catalog, event: event({ id: "130000000000000003" }), botUserId: null, origin: ORIGIN },
      deps,
    );
    assert.equal(listed.length, 1);
    assert.equal(sent.length, 2);
  });
});
