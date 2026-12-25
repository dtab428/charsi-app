import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  FAKE_WATCH_NAME,
  classifyEbayLink,
  ebayPermalink,
  extractEbayItemId,
  extractPriceCents,
  formatPriceCents,
  isFakeSignalId,
  isFakeWatchAdmin,
  parseFakesChannelMessage,
  validateFakeWatchInput,
} from "./fake-watch";

// Fake Watch — permalink, link forms, #fakes-channel seed parser,
// validation, and the Dan-only gate.

const GUILD = "1169678288780804176";
const CHANNEL = "999999999999999999";

afterEach(() => {
  delete process.env.ADMIN_DISCORD_USER_ID;
});

test("permalink is exactly ebay.com/itm/{id}?noredirect=true (Dan, Dec 25)", () => {
  assert.equal(ebayPermalink("123456789012"), "https://www.ebay.com/itm/123456789012?noredirect=true");
});

test("display name is one constant", () => {
  assert.equal(FAKE_WATCH_NAME, "Fake Watch");
});

test("classifyEbayLink: canonical itm links carry the item id", () => {
  const classified = classifyEbayLink("https://www.ebay.com/itm/123456789012?hash=item1234567890");
  assert.equal(classified.form, "canonical");
  assert.equal(classified.itemId, "123456789012");
});

test("classifyEbayLink: ebay.us shortcuts carry no item id", () => {
  const classified = classifyEbayLink("https://ebay.us/AbC1234");
  assert.equal(classified.form, "shortcut");
  assert.equal(classified.itemId, null);
  assert.equal(classified.sourceUrl, "https://ebay.us/AbC1234");
});

test("classifyEbayLink: non-eBay links are never treated as listings", () => {
  assert.equal(classifyEbayLink("https://example.com/itm/123456789012").form, "other");
  assert.equal(classifyEbayLink("not a url").form, "none");
});

test("extractEbayItemId: canonical link wins, bare number works, Discord snowflakes do not", () => {
  assert.equal(
    extractEbayItemId("fake charizard https://www.ebay.com/itm/123456789012?noredirect=true"),
    "123456789012",
  );
  assert.equal(extractEbayItemId("this one is fake 987654321098"), "987654321098");
  // A 17–19 digit Discord message id is not an eBay item id.
  assert.equal(extractEbayItemId("see message 120000000000000001"), null);
});

test("extractPriceCents: first dollar amount, in cents", () => {
  assert.equal(extractPriceCents("sold for $1,500"), 150000);
  assert.equal(extractPriceCents("one $50"), 5000);
  assert.equal(extractPriceCents("no price here"), null);
});

test("parseFakesChannelMessage: canonical post keeps id, price, screenshot, message text", () => {
  const parsed = parseFakesChannelMessage(
    {
      id: "120000000000000001",
      timestamp: "2026-12-24T10:00:00.000Z",
      author: "dtab428",
      content: "Charizard Base Set PSA 9 fake https://www.ebay.com/itm/123456789012?noredirect=true sold $2,400",
      pictures: ["https://cdn.discordapp.com/attachments/1/shot.png"],
    },
    GUILD,
    CHANNEL,
  );
  assert.equal(parsed.linkForm, "canonical");
  assert.equal(parsed.entry.ebayItemId, "123456789012");
  assert.equal(parsed.entry.priceCents, 240000);
  assert.equal(parsed.entry.source, "discord-fakes-channel");
  assert.equal(parsed.entry.sourceMessageId, "120000000000000001");
  assert.deepEqual(parsed.entry.imageUrls, ["https://cdn.discordapp.com/attachments/1/shot.png"]);
  assert.equal(parsed.entry.notes.includes("Charizard Base Set PSA 9 fake"), true);
});

test("parseFakesChannelMessage: shortcut link keeps the URL, item id stays null until resolved", () => {
  const parsed = parseFakesChannelMessage(
    {
      id: "120000000000000002",
      timestamp: "2026-12-23T10:00:00.000Z",
      author: "dtab428",
      content: "gold star espeon fake https://ebay.us/AbC1234",
      pictures: [],
    },
    GUILD,
    CHANNEL,
  );
  assert.equal(parsed.linkForm, "shortcut");
  assert.equal(parsed.entry.ebayItemId, null);
  assert.equal(parsed.entry.sourceUrl, "https://ebay.us/AbC1234");
});

test("parseFakesChannelMessage: bare number is the item id", () => {
  const parsed = parseFakesChannelMessage(
    {
      id: "120000000000000003",
      timestamp: "2026-12-22T10:00:00.000Z",
      author: "dtab428",
      content: "112233445566 fake lugia",
      pictures: [],
    },
    GUILD,
    CHANNEL,
  );
  assert.equal(parsed.linkForm, "bare-number");
  assert.equal(parsed.entry.ebayItemId, "112233445566");
});

test("parseFakesChannelMessage: no reason text means no signals — never invented", () => {
  const parsed = parseFakesChannelMessage(
    {
      id: "120000000000000004",
      timestamp: "2026-12-21T10:00:00.000Z",
      author: "dtab428",
      content: "123456789012",
      pictures: [],
    },
    GUILD,
    CHANNEL,
  );
  assert.deepEqual(parsed.entry.signals, []);
  assert.equal(parsed.entry.cardName, "Card not named in post");
  assert.equal(parsed.entry.listingStatus, "unknown");
});

test("validateFakeWatchInput: accepts a full entry, dedupes signals, normalizes", () => {
  const validated = validateFakeWatchInput({
    ebayItemId: "123456789012",
    cardName: "Charizard Base Set",
    setName: "Base Set",
    claimedGrade: "PSA 9",
    sellerName: "seller123",
    priceCents: 240000,
    spottedAt: "2026-12-24T10:00:00.000Z",
    signals: ["texture", "font", "texture"],
    notes: "Holo is way too dark.",
  });
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.deepEqual(validated.entry.signals, ["texture", "font"]);
    assert.equal(validated.entry.source, "chat");
    assert.equal(validated.entry.listingStatus, "unknown");
  }
});

test("validateFakeWatchInput: an entry needs an item id or a source message", () => {
  const validated = validateFakeWatchInput({ cardName: "Charizard" });
  assert.equal(validated.ok, false);
  const byMessage = validateFakeWatchInput({
    cardName: "Card not named in post",
    source: "discord-fakes-channel",
    sourceMessageId: "120000000000000002",
  });
  assert.equal(byMessage.ok, true);
});

test("validateFakeWatchInput: rejects bad item ids, missing names, unknown signals", () => {
  assert.equal(validateFakeWatchInput({ ebayItemId: "abc", cardName: "Charizard" }).ok, false);
  assert.equal(validateFakeWatchInput({ ebayItemId: "123456789012", cardName: "  " }).ok, false);
  assert.equal(
    validateFakeWatchInput({ ebayItemId: "123456789012", cardName: "Charizard", signals: ["vibes"] }).ok,
    false,
  );
  assert.equal(isFakeSignalId("texture"), true);
  assert.equal(isFakeSignalId("vibes"), false);
});

test("isFakeWatchAdmin: fail closed when the env var is unset", () => {
  assert.equal(isFakeWatchAdmin("148966559056920577"), false);
  assert.equal(isFakeWatchAdmin(null), false);
  process.env.ADMIN_DISCORD_USER_ID = "148966559056920577";
  assert.equal(isFakeWatchAdmin("148966559056920577"), true);
  assert.equal(isFakeWatchAdmin("111111111111111111"), false);
});

test("formatPriceCents renders dollars", () => {
  assert.equal(formatPriceCents(240000), "$2,400.00");
  assert.equal(formatPriceCents(null), null);
});
