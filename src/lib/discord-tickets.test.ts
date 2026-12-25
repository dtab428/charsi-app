import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SLASH_COMMANDS,
  buildAskBody,
  buildTicketButton,
  decodeTicketButtonId,
  encodeTicketButtonId,
  ticketButtonIsYours,
} from "./discord-interactions";
import { postWelcomeMessage } from "./discord-scrape-store";
import type { BotAskResult, BotCardDetail, CardSummary } from "./discord-commands";

// Slice 10: /ticket + the "Open a ticket" button on /ask replies the
// bot could not answer. The button only ever opens a ticket for the
// person who asked; the bot never closes a ticket or drafts a reply.

const CALLER = "111111111111111111";
const OTHER = "222222222222222222";

function cardSummary(): CardSummary {
  return {
    id: "ja-VS1-091",
    name: "Karen's Umbreon",
    setName: "Pokémon VS",
    number: "091",
    rarity: "Rare Holo",
    image: "https://images.pokemon.com/umbreon.png",
    url: "/card/ja-VS1-091",
    ebayUrl: "https://www.ebay.com/sch/183454/i.html?_nkw=umbreon",
  };
}

function cardDetail(): Extract<BotCardDetail, { ok: true }> {
  return {
    ok: true,
    card: cardSummary(),
    finish: null,
    prints: [],
    requestedPrint: null,
    market: { configured: false, count: 0, min: null, max: null, searchUrl: "" },
    sold: null,
  };
}

function answeredAsk(): Extract<BotAskResult, { ok: true }> {
  return {
    ok: true,
    question: "how much?",
    card: cardSummary(),
    detail: cardDetail(),
    answer: "About $150.",
  };
}

describe("ticket button id", () => {
  it("round-trips caller + question", () => {
    const id = encodeTicketButtonId(CALLER, "my order never arrived");
    assert.ok(id);
    assert.deepEqual(decodeTicketButtonId(id), { callerId: CALLER, question: "my order never arrived" });
  });

  it("rejects bad ids and empty questions", () => {
    assert.equal(decodeTicketButtonId(""), null);
    assert.equal(decodeTicketButtonId("t:abc:hello"), null);
    assert.equal(decodeTicketButtonId("t:111111111111111111:"), null);
    assert.equal(decodeTicketButtonId("x:111111111111111111:hello"), null);
    assert.equal(decodeTicketButtonId("t:111111111111111111:%zz"), null);
  });

  it("a question too long for Discord's 100-character custom_id gets no button", () => {
    assert.equal(encodeTicketButtonId(CALLER, "x".repeat(200)), null);
    assert.equal(buildTicketButton("x".repeat(200), CALLER), undefined);
  });

  it("the button belongs only to the caller", () => {
    const decoded = decodeTicketButtonId(encodeTicketButtonId(CALLER, "help") as string);
    assert.ok(decoded);
    assert.equal(ticketButtonIsYours(decoded, CALLER), true);
    assert.equal(ticketButtonIsYours(decoded, OTHER), false);
    assert.equal(ticketButtonIsYours(decoded, null), false);
  });

  it("no button without a caller to bind it to", () => {
    assert.equal(buildTicketButton("help", null), undefined);
  });
});

describe("/ticket command", () => {
  it("is registered with a required message and an optional listing", () => {
    const ticket = SLASH_COMMANDS.find((command) => command.name === "ticket");
    assert.ok(ticket);
    assert.equal(ticket.options.find((option) => option.name === "message")?.required, true);
    assert.equal(ticket.options.find((option) => option.name === "listing")?.required, false);
  });

  it("offers the optional order pre-fill and the five funnel categories", () => {
    const ticket = SLASH_COMMANDS.find((command) => command.name === "ticket");
    assert.ok(ticket);
    assert.equal(ticket.options.find((option) => option.name === "order")?.required, false);
    const category = ticket.options.find((option) => option.name === "category");
    assert.equal(category?.required, false);
    assert.deepEqual(
      (category?.choices ?? []).map((choice) => choice.value),
      ["not_received", "taking_too_long", "not_as_described", "damaged", "wrong_item"],
    );
  });
});

describe("buildAskBody ticket button", () => {
  const origin = "https://charsi-app.vercel.app";

  it("an unanswered /ask carries an Open a ticket button for the caller", () => {
    const body = buildAskBody({ ok: false, reason: "failed" }, origin, "my order never arrived", CALLER);
    const labels = (body.components ?? []).flatMap((row) => row.components?.map((button) => button.label) ?? []);
    assert.ok(labels.includes("Open a ticket"));
  });

  it("an answered /ask carries no ticket button", () => {
    const body = buildAskBody(answeredAsk(), origin, "how much?", CALLER);
    const labels = (body.components ?? []).flatMap((row) => row.components?.map((button) => button.label) ?? []);
    assert.ok(!labels.includes("Open a ticket"));
  });

  it("no ticket button without a caller to bind it to", () => {
    const body = buildAskBody({ ok: false, reason: "failed" }, origin, "my order never arrived", null);
    assert.equal(body.components, undefined);
  });
});

describe("postWelcomeMessage", () => {
  const config = (overrides: Record<string, unknown> = {}) => ({
    guildId: "1169678288780804176",
    name: "dan's server 2",
    announcementsChannelId: null,
    listingsFeedChannelId: null,
    welcomeChannelId: "1584680973507891260",
    welcomeMessage: "Hey {member}, welcome to {server}!",
    welcomeEnabled: true,
    ...overrides,
  });

  it("posts the configured welcome to the welcome channel", async () => {
    const sent: { channelId: string; text: string }[] = [];
    const result = await postWelcomeMessage("1169678288780804176", "Dan", {
      config: async () => config(),
      send: async (channelId, text) => {
        sent.push({ channelId, text });
        return { configured: true, ok: true };
      },
    });
    assert.deepEqual(result, { posted: true });
    assert.equal(sent[0]?.text, "Hey Dan, welcome to dan's server 2!");
  });

  it("stays silent when the welcome is off, unconfigured, or the server is unknown", async () => {
    const sent: unknown[] = [];
    const send = async () => {
      sent.push(true);
      return { configured: true, ok: true };
    };
    assert.deepEqual(
      await postWelcomeMessage("1169678288780804176", "Dan", { config: async () => config({ welcomeEnabled: false }), send }),
      { posted: false, reason: "welcome-off" },
    );
    assert.deepEqual(
      await postWelcomeMessage("1169678288780804176", "Dan", { config: async () => config({ welcomeChannelId: null }), send }),
      { posted: false, reason: "no-welcome-channel" },
    );
    assert.deepEqual(await postWelcomeMessage("1169678288780804176", "Dan", { config: async () => null, send }), {
      posted: false,
      reason: "unknown-server",
    });
    assert.equal(sent.length, 0);
  });
});
