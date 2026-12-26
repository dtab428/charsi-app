import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, it } from "node:test";
import { buildAlertDMComponents, buildAlertDMContent, buildAlertDMEmbeds, buildAlertDMLead, buildListingFeedEmbed, createGuildTextChannel, discordConfigured, editChannelMessage, sendChannelMessage, sendDiscordDM, verifyDiscordInteraction, type DiscordEmbed } from "./discord";
import type { AlertListing } from "./email";

// Discord bot transport (slice 1: DM alerts; slice 2: interaction
// verification). The DM sender is tested with a mocked fetch, the same
// way ebay-alerts.test.ts mocks eBay; no bot token is ever needed.

function listing(overrides: Partial<AlertListing> = {}): AlertListing {
  return { cardName: "Karen's Umbreon", printLabel: "Holo", priceCents: 12345, url: "https://www.ebay.com/itm/1", ...overrides };
}

describe("discordConfigured", () => {
  it("is false without a token and true with one", () => {
    delete process.env.DISCORD_BOT_TOKEN;
    assert.equal(discordConfigured(), false);
    process.env.DISCORD_BOT_TOKEN = "x";
    assert.equal(discordConfigured(), true);
    delete process.env.DISCORD_BOT_TOKEN;
  });
});

describe("verifyDiscordInteraction", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const publicKeyHex = spki.subarray(spki.length - 32).toString("hex");
  const timestamp = "1703000000";
  const body = JSON.stringify({ type: 1 });
  const signature = crypto.sign(null, Buffer.from(timestamp + body, "utf8"), privateKey).toString("hex");

  it("accepts a real signature", () => {
    assert.equal(verifyDiscordInteraction(publicKeyHex, signature, timestamp, body), true);
  });

  it("rejects a tampered body", () => {
    assert.equal(verifyDiscordInteraction(publicKeyHex, signature, timestamp, `${body} `), false);
  });

  it("rejects a wrong signature", () => {
    assert.equal(verifyDiscordInteraction(publicKeyHex, "00".repeat(64), timestamp, body), false);
  });

  it("rejects malformed keys", () => {
    assert.equal(verifyDiscordInteraction("zz", signature, timestamp, body), false);
    assert.equal(verifyDiscordInteraction("", signature, timestamp, body), false);
  });
});

describe("buildAlertDMEmbeds", () => {
  it("returns no embeds for no listings", () => {
    assert.deepEqual(buildAlertDMEmbeds([]), []);
  });

  it("one listing becomes one embed with the card identity, fields, and link", () => {
    const [embed] = buildAlertDMEmbeds([listing()]) as [DiscordEmbed];
    assert.match(embed.title ?? "", /Karen's Umbreon/);
    assert.equal(embed.url, "https://www.ebay.com/itm/1");
    const fields = Object.fromEntries((embed.fields ?? []).map((field) => [field.name, field.value]));
    assert.equal(fields.Price, "$123.45");
  });

  it("a rich listing carries set, number, grade, and thumbnail as fields", () => {
    const [embed] = buildAlertDMEmbeds([
      listing({
        cardName: "Rayquaza ex",
        printLabel: "reverse holo",
        priceCents: 6999,
        setName: "EX Deoxys",
        setNumber: "22",
        gradeLabel: "PSA 8",
        thumbnailUrl: "https://images.example/rayquaza.jpg",
      }),
    ]) as [DiscordEmbed];
    assert.match(embed.title ?? "", /Rayquaza ex — EX Deoxys #22 · reverse holo · PSA 8/);
    const fields = Object.fromEntries((embed.fields ?? []).map((field) => [field.name, field.value]));
    assert.equal(fields.Set, "EX Deoxys");
    assert.equal(fields.Number, "22");
    assert.equal(fields.Grade, "PSA 8");
    assert.equal(fields.Price, "$69.99");
    assert.equal(embed.thumbnail?.url, "https://images.example/rayquaza.jpg");
  });

  it("a listing without a price says so instead of $0.00", () => {
    const [embed] = buildAlertDMEmbeds([listing({ priceCents: 0 })]) as [DiscordEmbed];
    const fields = Object.fromEntries((embed.fields ?? []).map((field) => [field.name, field.value]));
    assert.equal(fields.Price, "price not shown");
  });

  it("long lists cap at ten embeds plus a more-listings embed", () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      listing({ cardName: `Test Card Number ${i} With A Fairly Long Name`, url: `https://www.ebay.com/itm/${i}` }),
    );
    const embeds = buildAlertDMEmbeds(many);
    assert.equal(embeds.length, 11);
    for (const embed of embeds) assert.ok((embed.description?.length ?? 0) <= 4096);
    assert.match(embeds[10]?.title ?? "", /…and 50 more new listings/);
  });

  // Dec 25, ~01:43am: the Shining Mew alert read "ひかるミュウ" — a raw
  // Japanese catalog name. The embed title and button use the English
  // listing title instead.
  it("a Japanese catalog name falls back to the listing's English title", () => {
    const shiny = listing({
      cardName: "ひかるミュウ",
      printLabel: "",
      priceCents: 192992,
      setName: "CoroCoro Comic Promos",
      setNumber: "151",
      gradeLabel: "PSA 8",
      listingTitle: "2001 Pokemon Japanese Promo Shining Mew #151 CoroCoro Comics Holo PSA 8 Graded",
    });
    const [embed] = buildAlertDMEmbeds([shiny]) as [DiscordEmbed];
    assert.doesNotMatch(embed.title ?? "", /ひかるミュウ/);
    assert.match(embed.title ?? "", /2001 Pokemon Japanese Promo Shining Mew #151 CoroCoro Comics Holo PSA 8 Graded — CoroCoro Comic Promos #151 · PSA 8/);
    const [row] = buildAlertDMComponents([shiny]);
    assert.doesNotMatch(row?.components?.[0]?.label ?? "", /ひかるミュウ/);
    assert.match(row?.components?.[0]?.label ?? "", /Shining Mew/);
  });

  it("the DM content talks like a person, and every listing gets a link button", () => {
    assert.equal(buildAlertDMContent([listing()]), "Hey — here's what just showed up for you:");
    assert.equal(buildAlertDMContent([]), "");
    const rows = buildAlertDMComponents([listing(), listing({ cardName: "Charizard", url: "https://www.ebay.com/itm/2" })]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.components?.length, 2);
    assert.equal(rows[0]?.components?.[0]?.label, "View Karen's Umbreon · $123.45");
    assert.equal(rows[0]?.components?.[0]?.style, 5);
    assert.equal(rows[0]?.components?.[0]?.url, "https://www.ebay.com/itm/1");
    // Six listings spill into a second row of five + one.
    const six = Array.from({ length: 6 }, (_, i) => listing({ url: `https://www.ebay.com/itm/${i}` }));
    assert.equal(buildAlertDMComponents(six).length, 2);
    assert.equal(buildAlertDMComponents(six)[0]?.components?.length, 5);
    assert.equal(buildAlertDMComponents(six)[1]?.components?.length, 1);
    assert.deepEqual(buildAlertDMComponents([]), []);
  });

  // Slice 9: the timestamp-photo badge in Discord embeds — "photo
  // included", never "verified", with the honest note in the footer.
  it("marks a listing with an attested timestamp photo and says what it means", () => {
    const [embed] = buildAlertDMEmbeds([listing({ timestampPhotoIncluded: true })]) as [DiscordEmbed];
    assert.match(embed.description ?? "", /Timestamp photo included/);
    assert.doesNotMatch(embed.description ?? "", /verif/i);
    assert.match(embed.footer?.text ?? "", /shows they had the card then, not a guarantee/);
  });

  it("shows no badge and no note for a listing without an attested photo", () => {
    const [embed] = buildAlertDMEmbeds([listing()]) as [DiscordEmbed];
    assert.doesNotMatch(embed.description ?? "", /Timestamp photo/);
    assert.doesNotMatch(embed.footer?.text ?? "", /Timestamp photo/);
  });

  // Slice 12: the Seller badge in Discord embeds — a trust signal,
  // never a guarantee, and never shown for an unbadged seller.
  it("marks a badged seller's listing and shows nothing for an unbadged one", () => {
    const [embed] = buildAlertDMEmbeds([listing({ sellerBadged: true })]) as [DiscordEmbed];
    assert.match(embed.description ?? "", /✓ Seller badge/);
    const [plain] = buildAlertDMEmbeds([listing()]) as [DiscordEmbed];
    assert.doesNotMatch(plain.description ?? "", /Seller badge/);
  });
});

describe("sendDiscordDM", () => {
  const realFetch = globalThis.fetch;
  let openStatus = 200;
  let calls: { url: string; body: string }[] = [];

  before(() => {
    globalThis.fetch = (async (url: string, init?: { body?: string }) => {
      calls.push({ url: String(url), body: init?.body ?? "" });
      if (String(url).endsWith("/users/@me/channels")) {
        if (openStatus !== 200) return { ok: false, status: openStatus, json: async () => ({}) } as unknown as Response;
        return { ok: true, status: 200, json: async () => ({ id: "dm-123" }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ id: "msg-1" }) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("reports unconfigured without a token and never fetches", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    calls = [];
    const result = await sendDiscordDM("123456789", buildAlertDMEmbeds([listing()]));
    assert.deepEqual(result, { configured: false, ok: false });
    assert.equal(calls.length, 0);
  });

  it("opens a DM channel then posts the embeds", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    openStatus = 200;
    calls = [];
    const result = await sendDiscordDM("123456789", buildAlertDMEmbeds([listing()]));
    assert.deepEqual(result, { configured: true, ok: true });
    assert.equal(calls.length, 2);
    assert.match(calls[0]?.url ?? "", /\/users\/@me\/channels$/);
    assert.match(calls[1]?.url ?? "", /\/channels\/dm-123\/messages$/);
    assert.match(calls[1]?.body ?? "", /Karen's Umbreon/);
  });

  it("a 403 opening the DM explains DMs are closed", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    openStatus = 403;
    calls = [];
    const result = await sendDiscordDM("123456789", buildAlertDMEmbeds([listing()]));
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /DM/);
    assert.equal(calls.length, 1);
  });

  it("rejects a bad user id without fetching", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    calls = [];
    const result = await sendDiscordDM("not-an-id", buildAlertDMEmbeds([listing()]));
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });

  it("sends a human lead line as the message content, details underneath", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    openStatus = 200;
    calls = [];
    const result = await sendDiscordDM("123456789", buildAlertDMEmbeds([listing()]), undefined, "hey, this just showed up — Karen's Umbreon · Holo at $123.45");
    assert.deepEqual(result, { configured: true, ok: true });
    assert.equal(calls.length, 2);
    const body = JSON.parse(calls[1]?.body ?? "{}") as { content?: string; embeds?: unknown[] };
    assert.equal(body.content, "hey, this just showed up — Karen's Umbreon · Holo at $123.45");
    assert.equal((body.embeds ?? []).length, 1);
  });
});

describe("buildAlertDMLead", () => {
  it("names the one listing and its price like a person telling you", () => {
    const lead = buildAlertDMLead([listing()]);
    assert.equal(lead, "hey, this just showed up — Karen's Umbreon · Holo at $123.45");
  });

  it("reads Best Offer for a priceless listing", () => {
    const lead = buildAlertDMLead([listing({ priceCents: null })]);
    assert.match(lead, /Best Offer/);
  });

  it("counts several new listings", () => {
    const lead = buildAlertDMLead([listing(), listing(), listing()]);
    assert.equal(lead, "hey, 3 new ones just showed up for your wishlist:");
  });

  it("is empty with no listings", () => {
    assert.equal(buildAlertDMLead([]), "");
  });
});

describe("sendChannelMessage", () => {
  const realFetch = globalThis.fetch;
  let calls: { url: string; body: string }[] = [];
  let status = 200;

  before(() => {
    globalThis.fetch = (async (url: string, init?: { body?: string }) => {
      calls.push({ url: String(url), body: init?.body ?? "" });
      return { ok: status === 200, status, json: async () => ({ id: "msg-1" }) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("reports unconfigured without a token and never fetches", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    calls = [];
    const result = await sendChannelMessage("123456789", [{ title: "Hi" }]);
    assert.deepEqual(result, { configured: false, ok: false });
    assert.equal(calls.length, 0);
  });

  it("posts embeds (and components) to the channel in one call", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    const result = await sendChannelMessage("123456789", [{ title: "Drop live" }], [
      { type: 1, components: [{ type: 2, style: 1, label: "Claim one", custom_id: "claim:abc" }] },
    ]);
    assert.deepEqual(result, { configured: true, ok: true, messageId: "msg-1" });
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.url ?? "", /\/channels\/123456789\/messages$/);
    assert.match(calls[0]?.body ?? "", /Drop live/);
    assert.match(calls[0]?.body ?? "", /claim:abc/);
  });

  it("a 403 explains the bot cannot post there, and a bad channel id never fetches", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 403;
    calls = [];
    const forbidden = await sendChannelMessage("123456789", [{ title: "Drop live" }]);
    assert.equal(forbidden.ok, false);
    assert.match(forbidden.error ?? "", /post in that channel/);
    const badId = await sendChannelMessage("not-a-channel", [{ title: "Drop live" }]);
    assert.equal(badId.ok, false);
    assert.equal(calls.length, 1);
  });

  it("sends plain text alongside embeds when content is given", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    const result = await sendChannelMessage("123456789", [{ title: "Pop count" }], undefined, "Karen's Umbreon PSA 8: 42 graded");
    assert.deepEqual(result, { configured: true, ok: true, messageId: "msg-1" });
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.body ?? "", /Karen's Umbreon PSA 8: 42 graded/);
  });

  it("sends a content-only message with no embeds", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    const result = await sendChannelMessage("123456789", [], undefined, "hello");
    assert.deepEqual(result, { configured: true, ok: true, messageId: "msg-1" });
    assert.match(calls[0]?.body ?? "", /"content":"hello"/);
  });
});

describe("editChannelMessage", () => {
  const realFetch = globalThis.fetch;
  let calls: { url: string; method?: string; body: string }[] = [];
  let status = 200;

  before(() => {
    globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ?? "" });
      return { ok: status === 200, status, json: async () => ({ id: "msg-1" }) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("reports unconfigured without a token and never fetches", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    calls = [];
    const result = await editChannelMessage("123456789", "987654321098765432", [], undefined, "hello");
    assert.deepEqual(result, { configured: false, ok: false });
    assert.equal(calls.length, 0);
  });

  it("PATCHes the same message with the new content and keeps its id", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    const result = await editChannelMessage("123456789", "987654321098765432", [], undefined, "Watching this listing.");
    assert.deepEqual(result, { configured: true, ok: true, messageId: "987654321098765432" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, "PATCH");
    assert.match(calls[0]?.url ?? "", /\/channels\/123456789\/messages\/987654321098765432$/);
    assert.match(calls[0]?.body ?? "", /Watching this listing/);
  });

  it("a 404 means the message is gone, and a bad id never fetches", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 404;
    calls = [];
    const gone = await editChannelMessage("123456789", "987654321098765432", [], undefined, "hello");
    assert.equal(gone.ok, false);
    const badId = await editChannelMessage("123456789", "not-a-message", [], undefined, "hello");
    assert.equal(badId.ok, false);
    assert.equal(calls.length, 1);
  });

  it("refuses an empty edit", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    const result = await editChannelMessage("123456789", "987654321098765432", []);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });
});

describe("createGuildTextChannel", () => {
  const realFetch = globalThis.fetch;
  let calls: { url: string; body: string }[] = [];
  let status = 200;

  before(() => {
    globalThis.fetch = (async (url: string, init?: { body?: string }) => {
      calls.push({ url: String(url), body: init?.body ?? "" });
      return {
        ok: status === 200,
        status,
        json: async () => (status === 200 ? { id: "987654321", name: "sales" } : { message: "Missing Access" }),
      } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("creates a text channel in the guild and returns its id", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    const result = await createGuildTextChannel("111222333", "sales", "What sold on Charsi");
    assert.deepEqual(result, { configured: true, ok: true, channelId: "987654321" });
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.url ?? "", /\/guilds\/111222333\/channels$/);
    assert.match(calls[0]?.body ?? "", /"name":"sales"/);
    assert.match(calls[0]?.body ?? "", /"type":0/);
  });

  it("reports unconfigured without a token and never fetches", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    calls = [];
    const result = await createGuildTextChannel("111222333", "sales");
    assert.deepEqual(result, { configured: false, ok: false });
    assert.equal(calls.length, 0);
  });

  it("a 403 explains the bot needs Manage Channels", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 403;
    calls = [];
    const result = await createGuildTextChannel("111222333", "sales");
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /Manage Channels/);
  });
});

describe("buildListingFeedEmbed", () => {
  it("names the card, price, seller, and link", () => {
    const embed = buildListingFeedEmbed({
      cardLabel: "Karen's Umbreon PSA 8 · Holo",
      priceCents: 50000,
      isAuction: false,
      sellerName: "Vexius",
      listingUrl: "https://charsi-app.vercel.app/listings/listing-1",
      photoUrl: "https://example.com/photo.jpg",
    });
    assert.equal(embed.title, "New on Charsi");
    assert.match(embed.description ?? "", /Karen's Umbreon PSA 8 · Holo/);
    assert.match(embed.description ?? "", /Listed at \$500\.00/);
    assert.match(embed.description ?? "", /by Vexius/);
    assert.equal(embed.url, "https://charsi-app.vercel.app/listings/listing-1");
    assert.equal(embed.image?.url, "https://example.com/photo.jpg");
    assert.equal(embed.color, 0xd4a574);
  });

  it("shows the starting bid for auctions", () => {
    const embed = buildListingFeedEmbed({
      cardLabel: "Charizard PSA 6",
      priceCents: 100,
      isAuction: true,
      sellerName: "Vexius",
      listingUrl: "https://charsi-app.vercel.app/listings/listing-2",
      photoUrl: null,
    });
    assert.match(embed.description ?? "", /Starting bid \$1\.00/);
    assert.equal(embed.image, undefined);
  });

  it("shows Best Offer for a priceless (NULL-price) listing", () => {
    const embed = buildListingFeedEmbed({
      cardLabel: "Karen's Umbreon PSA 8 · Holo",
      priceCents: null,
      isAuction: false,
      sellerName: "Vexius",
      listingUrl: "https://charsi-app.vercel.app/listings/listing-3",
      photoUrl: null,
    });
    assert.match(embed.description ?? "", /Best Offer/);
  });
});

// fetchDiscordHandle rides its own import line, right above its tests
// (Dec 25): the shared discord import at the top of this file is
// touched by nearly every Discord PR, so adding the name inline there
// conflict-merges with main. Imports hoist, so this still binds.
import { fetchDiscordHandle } from "./discord";

describe("fetchDiscordHandle", () => {
  const realFetch = globalThis.fetch;
  let userPayload: unknown = { username: "dtab428", global_name: "Vexius" };

  before(() => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).endsWith("/users/148966559056920577")) {
        return { ok: true, status: 200, json: async () => userPayload } as unknown as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("returns the raw username, not the display name", async () => {
    process.env.DISCORD_BOT_TOKEN = "Bot test-token";
    userPayload = { username: "dtab428", global_name: "Vexius" };
    assert.equal(await fetchDiscordHandle("148966559056920577"), "dtab428");
  });

  it("returns null without a token, for a bad id, and for a bad username", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    assert.equal(await fetchDiscordHandle("148966559056920577"), null);
    process.env.DISCORD_BOT_TOKEN = "Bot test-token";
    assert.equal(await fetchDiscordHandle("not-an-id"), null);
    userPayload = { username: "has space", global_name: "Vexius" };
    assert.equal(await fetchDiscordHandle("148966559056920577"), null);
    userPayload = { global_name: "Vexius" };
    assert.equal(await fetchDiscordHandle("148966559056920577"), null);
  });
});
