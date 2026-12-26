import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { handleGatewayNaturalLanguage, type GatewayNlDeps, type GatewayNlEvent } from "./discord-gateway-nl";
import { createMemoryListingFlowStore, startListingFlow } from "./discord-listing-flow";

// Natural-language dispatch on the gateway — the wiring between a
// MESSAGE_CREATE dispatch and runNaturalLanguage. The lookups
// themselves are covered by discord-nl.test.ts; this covers the
// addressing gate, the REST fetch fallback, and the reply send. No
// Discord, no Postgres, no live service is ever touched.

const BOT_ID = "999999999999999999";
const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";

function event(overrides: Partial<GatewayNlEvent> = {}): GatewayNlEvent {
  return {
    id: "120000000000000001",
    channel_id: CHANNEL,
    guild_id: GUILD,
    author: { id: "148966559056920577", username: "dtab428" },
    content: `<@${BOT_ID}> what's the pop count on Karen's Umbreon PSA 8?`,
    mentions: [{ id: BOT_ID }],
    attachments: [],
    ...overrides,
  };
}

function harness(overrides: Partial<GatewayNlDeps> = {}) {
  const sent: { channelId: string; content?: string }[] = [];
  const fetched: string[] = [];
  const asked: string[] = [];
  const deps: GatewayNlDeps = {
    fetchMessageFn: (async (channelId: string, messageId: string) => {
      fetched.push(`${channelId}/${messageId}`);
      return {
        configured: true,
        ok: true,
        message: {
          id: messageId,
          content: `<@${BOT_ID}> what's the pop count on Karen's Umbreon PSA 8?`,
          author: { id: "148966559056920577", username: "dtab428" },
          timestamp: "2026-12-25T00:00:00.000Z",
          attachments: [],
        },
      };
    }) as GatewayNlDeps["fetchMessageFn"],
    runNlFn: (async (text: string) => {
      asked.push(text);
      return { intent: "ask", cardQuery: "", question: "pop count", result: { kind: "general", ok: true, text: "Test answer.", toolsUsed: [] } };
    }) as GatewayNlDeps["runNlFn"],
    sendFn: (async (channelId: string, _embeds: unknown, _components: unknown, content?: string) => {
      sent.push({ channelId, content });
      return { configured: true, ok: true };
    }) as GatewayNlDeps["sendFn"],
    flowStore: createMemoryListingFlowStore(),
    ...overrides,
  };
  return { deps, sent, fetched, asked };
}

describe("handleGatewayNaturalLanguage", () => {
  test("a bot mention with dispatch content is answered in-channel, no REST fetch", async () => {
    const { deps, sent, fetched } = harness();
    const result = await handleGatewayNaturalLanguage({ event: event(), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" }, deps);
    assert.equal(result.outcome, "replied");
    assert.equal(fetched.length, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.channelId, CHANNEL);
    assert.match(sent[0]?.content ?? "", /Test answer/);
  });

  test("a DM is addressed even without a mention", async () => {
    const { deps, sent } = harness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ guild_id: null, content: "pop count Karen's Umbreon PSA 8", mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(sent.length, 1);
  });

  test("a plain-typed popcount question with no mention is answered right away (Dan, Dec 25 ~01:47am)", async () => {
    const { deps, sent, asked } = harness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ content: "what's the pop count PSA 8 Karen's Umbreon", mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(asked.length, 1);
    assert.equal(asked[0], "what's the pop count PSA 8 Karen's Umbreon");
    assert.equal(sent.length, 1);
  });

  test("a plain-typed price question with no mention is answered too", async () => {
    const { deps, sent, asked } = harness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ content: "what's Karen's Umbreon worth?", mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(asked[0], "what's Karen's Umbreon worth?");
    assert.equal(sent.length, 1);
  });

  test("an unaddressed message in an active listing walkthrough is the user's answer, not chatter", async () => {
    const { deps, sent, asked } = harness();
    const started = startListingFlow(
      { userId: "148966559056920577", sellerName: "dtab428", sellerAvatar: null, channelId: CHANNEL, guildId: GUILD, messageId: "120000000000000000" },
      null,
    );
    deps.flowStore?.set("148966559056920577", started.state);
    const result = await handleGatewayNaturalLanguage(
      { event: event({ content: "Karen's Umbreon", mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(asked[0], "Karen's Umbreon");
    assert.equal(sent.length, 1);
  });

  test("an unaddressed guild message is ignored and never answered", async () => {
    const { deps, sent, fetched } = harness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ content: "Karen's Umbreon is so expensive", mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "ignored-not-addressed");
    assert.equal(sent.length, 0);
    assert.equal(fetched.length, 0);
  });

  test("a mention without dispatch content fetches the message over REST", async () => {
    const { deps, sent, fetched } = harness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ content: undefined }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(fetched.length, 1);
    assert.equal(sent.length, 1);
  });

  test("a failed REST fetch is reported, not answered", async () => {
    const { deps, sent } = harness({
      fetchMessageFn: (async () => ({ configured: true, ok: false, error: "Discord did not return that message." })) as GatewayNlDeps["fetchMessageFn"],
    });
    const result = await handleGatewayNaturalLanguage(
      { event: event({ content: undefined }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "fetch-failed");
    assert.equal(sent.length, 0);
  });

  test("the bot's own message is never answered", async () => {
    const { deps, sent } = harness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ author: { id: BOT_ID, username: "Charsi", bot: true } }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "ignored-bot");
    assert.equal(sent.length, 0);
  });

  test("a RangeError from the lookup gets the short fallback reply", async () => {
    const { deps, sent } = harness({
      runNlFn: (async () => {
        throw new RangeError("too many lines");
      }) as GatewayNlDeps["runNlFn"],
    });
    const result = await handleGatewayNaturalLanguage({ event: event(), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" }, deps);
    assert.equal(result.outcome, "replied");
    assert.equal(sent.length, 1);
    assert.match(sent[0]?.content ?? "", /one question/);
  });
});

describe("listing-watch progress → edit (Dec 25 ~11:06pm — show the pull, then what it found)", () => {
  const LINK = "https://www.ebay.com/itm/117581193435";
  const WATCH_TEXT = `watch this ${LINK}, I want to win it, my max is $500`;

  function watchHarness() {
    const sent: { channelId: string; content?: string; messageId?: string }[] = [];
    const edited: { channelId: string; messageId: string; content?: string }[] = [];
    const canned = {
      intent: "watch-listing" as const,
      link: LINK,
      maxBidCents: 50000,
      result: {
        ok: true as const,
        watch: null,
        notAuction: true as const,
        listing: {
          itemId: "117581193435",
          title: "Rayquaza C LV.X DP47 Promo 2009 Pokemon Card PSA 8",
          imageUrl: null,
          listedAt: "2026-12-25T20:00:00.000Z",
          endsAt: "2026-12-27T03:00:00.000Z",
          currentPriceCents: 199900,
          currency: "USD",
          bidCount: 2,
          isAuction: false,
          cardId: "dpp-DP47",
          cardName: "Rayquaza C LV.X",
          printSlug: "holo",
          gradeCompany: "PSA",
          grade: "8",
          note: null,
        },
        cardWatch: null,
        note: "That's a Buy It Now listing, so there's no ending to watch — I added the card to your wishlist instead.",
      },
    };
    const deps: GatewayNlDeps = {
      fetchMessageFn: (async () => ({ configured: true, ok: false, error: "no fetch" })) as GatewayNlDeps["fetchMessageFn"],
      runNlFn: (async () => canned) as GatewayNlDeps["runNlFn"],
      sendFn: (async (channelId: string, _embeds: unknown, _components: unknown, content?: string) => {
        const messageId = `sent-${sent.length + 1}`;
        sent.push({ channelId, content, messageId });
        return { configured: true, ok: true, messageId };
      }) as GatewayNlDeps["sendFn"],
      editFn: (async (channelId: string, messageId: string, _embeds: unknown, _components: unknown, content?: string) => {
        edited.push({ channelId, messageId, content });
        return { configured: true, ok: true, messageId };
      }) as GatewayNlDeps["editFn"],
      flowStore: createMemoryListingFlowStore(),
    };
    return { deps, sent, edited };
  }

  test("a watch message posts 'Pulling…' first, then edits that same message to the result", async () => {
    const { deps, sent, edited } = watchHarness();
    const result = await handleGatewayNaturalLanguage(
      { event: event({ guild_id: null, content: WATCH_TEXT, mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(sent.length, 1);
    assert.match(sent[0]?.content ?? "", /Pulling that listing from eBay/);
    assert.equal(edited.length, 1);
    assert.equal(edited[0]?.messageId, sent[0]?.messageId);
    assert.match(edited[0]?.content ?? "", /Buy It Now/);
  });

  test("when the edit fails the reply still goes out as a fresh message", async () => {
    const { deps, sent, edited } = watchHarness();
    deps.editFn = (async (channelId: string, messageId: string) => {
      edited.push({ channelId, messageId });
      return { configured: true, ok: false, error: "gone" };
    }) as GatewayNlDeps["editFn"];
    const result = await handleGatewayNaturalLanguage(
      { event: event({ guild_id: null, content: WATCH_TEXT, mentions: [] }), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" },
      deps,
    );
    assert.equal(result.outcome, "replied");
    assert.equal(edited.length, 1);
    assert.equal(sent.length, 2);
    assert.match(sent[1]?.content ?? "", /Buy It Now/);
  });

  test("a plain lookup posts no progress message", async () => {
    const { deps, sent } = harness();
    const result = await handleGatewayNaturalLanguage({ event: event(), botUserId: BOT_ID, origin: "https://charsi-app.vercel.app" }, deps);
    assert.equal(result.outcome, "replied");
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0]?.content ?? "", /Pulling that listing/);
  });
});
