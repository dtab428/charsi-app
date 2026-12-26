import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectNaturalIntent, formatNaturalReply, gradeText, naturalLeadLine, runNaturalLanguage, stripBotAddressing, type NaturalResult } from "./discord-nl";
import { createMemoryListingFlowStore } from "./discord-listing-flow";
import type { CardSummary } from "./discord-commands";

// Natural-language bot (Dan, Dec 24 ~11:52pm): "@Charsi what's the
// pop count on Karen's Umbreon PSA 8?" answers in-channel, no slash
// command. Intent detection is pure and covered here; the lookups
// are injected so no test calls a live API.

const BOT_ID = "123456789012345678";

function summary(overrides: Partial<CardSummary> = {}): CardSummary {
  return {
    id: "karens-umbreon",
    name: "Karen's Umbreon",
    setName: "VS",
    number: "1",
    rarity: "Holo",
    image: null,
    url: "/card/karens-umbreon",
    ebayUrl: "https://www.ebay.com/sch/i.html?_nkw=Karen%27s+Umbreon",
    ...overrides,
  };
}

describe("stripBotAddressing", () => {
  it("treats a bot mention anywhere as addressed and strips it", () => {
    const result = stripBotAddressing(`<@${BOT_ID}> what's the pop count on Karen's Umbreon PSA 8?`, BOT_ID, false);
    assert.equal(result.addressed, true);
    assert.equal(result.text, "what's the pop count on Karen's Umbreon PSA 8?");
  });

  it("treats a nickname mention (<@!id>) as addressed", () => {
    const result = stripBotAddressing(`<@!${BOT_ID}> price of charizard`, BOT_ID, false);
    assert.equal(result.addressed, true);
    assert.equal(result.text, "price of charizard");
  });

  it("treats a leading 'charsi' as addressed", () => {
    const result = stripBotAddressing("Charsi, pop count Karen's Umbreon PSA 8", BOT_ID, false);
    assert.equal(result.addressed, true);
    assert.equal(result.text, "pop count Karen's Umbreon PSA 8");
  });

  it("treats every DM as addressed", () => {
    const result = stripBotAddressing("pop count Karen's Umbreon PSA 8", BOT_ID, true);
    assert.equal(result.addressed, true);
    assert.equal(result.text, "pop count Karen's Umbreon PSA 8");
  });

  it("does not answer an unaddressed guild message", () => {
    const result = stripBotAddressing("Karen's Umbreon PSA 8 is so expensive", BOT_ID, false);
    assert.equal(result.addressed, false);
  });

  it("does not treat another user's mention as addressing", () => {
    const result = stripBotAddressing("<@999999999999999999> hello", BOT_ID, false);
    assert.equal(result.addressed, false);
  });
});

describe("detectNaturalIntent", () => {
  it("routes pop count questions to popcount with card, grade, and grader", () => {
    const parsed = detectNaturalIntent("what's the pop count on Karen's Umbreon PSA 8?");
    assert.equal(parsed.intent, "popcount");
    assert.match(parsed.cardQuery, /karen's umbreon/);
    assert.deepEqual(parsed.grade, { company: "PSA", grade: "8" });
    assert.equal(parsed.grader, "PSA");
  });

  it("routes 'how many PSA 10s' to popcount", () => {
    assert.equal(detectNaturalIntent("how many PSA 10s of Charizard are graded?").intent, "popcount");
  });

  it("does not treat a bare 'pop' as a population question", () => {
    assert.notEqual(detectNaturalIntent("is pop art charizard a real card?").intent, "popcount");
  });

  it("routes cert numbers to cert", () => {
    assert.equal(detectNaturalIntent("cert 12345678").intent, "cert");
  });

  it("routes last-sold questions to lastsold", () => {
    const parsed = detectNaturalIntent("what did Karen's Umbreon PSA 8 last sell for?");
    assert.equal(parsed.intent, "lastsold");
    assert.deepEqual(parsed.grade, { company: "PSA", grade: "8" });
  });

  it("routes worth questions to price", () => {
    const parsed = detectNaturalIntent("what's Karen's Umbreon PSA 8 worth?");
    assert.equal(parsed.intent, "price");
    assert.deepEqual(parsed.grade, { company: "PSA", grade: "8" });
  });

  it("routes 'who is selling' to listings", () => {
    assert.equal(detectNaturalIntent("who's selling Karen's Umbreon?").intent, "listings");
  });

  it("routes 'show me the card' to card", () => {
    assert.equal(detectNaturalIntent("show me the card Karen's Umbreon").intent, "card");
  });

  it("routes 'I want to make a listing' to sell", () => {
    const parsed = detectNaturalIntent("I want to make a listing");
    assert.equal(parsed.intent, "sell");
    assert.equal(parsed.howTo, false);
  });

  it("routes 'how do I sell this' to sell with howTo", () => {
    const parsed = detectNaturalIntent("how do I sell this?");
    assert.equal(parsed.intent, "sell");
    assert.equal(parsed.howTo, true);
  });

  it("falls through to ask for anything else", () => {
    assert.equal(detectNaturalIntent("is Karen's Umbreon a good buy right now?").intent, "ask");
  });
});

describe("runNaturalLanguage", () => {
  it("calls the popcount lookup with the resolved card, grade, and grader", async () => {
    let seen: unknown[] = [];
    const result = await runNaturalLanguage("pop count Karen's Umbreon PSA 8", "user-1", {
      popcount: async (query, grade, grader) => {
        seen = [query, grade, grader];
        return { ok: true, card: summary(), grader: "PSA", grade: { company: "PSA", grade: "8" }, finish: null, report: null, configured: true };
      },
    });
    assert.equal(result.intent, "popcount");
    assert.match(String(seen[0]), /karen's umbreon/);
    assert.deepEqual(seen[1], { company: "PSA", grade: "8" });
    assert.equal(seen[2], "PSA");
  });

  it("calls the price lookup for a worth question", async () => {
    let called = false;
    const result = await runNaturalLanguage("what's Karen's Umbreon worth?", "user-1", {
      price: async () => {
        called = true;
        return { ok: false, reason: "unmatched", alternatives: [], finish: null };
      },
    });
    assert.equal(result.intent, "price");
    assert.equal(called, true);
  });

  it("falls back to the general AI for a general question", async () => {
    let asked = "";
    const result = await runNaturalLanguage("is Karen's Umbreon a good buy?", "user-1", {
      ask: async (question) => {
        asked = question;
        return { kind: "general", ok: true, text: "It's a solid buy at the recent median.", toolsUsed: ["get_price_estimate"] };
      },
    });
    assert.equal(result.intent, "ask");
    assert.match(asked, /good buy/);
    if (result.intent === "ask" && "kind" in result.result && result.result.ok) {
      assert.equal(result.result.text, "It's a solid buy at the recent median.");
    } else {
      assert.fail("expected a general-AI result");
    }
  });

  it("starts a listing walkthrough on a sell request and continues it", async () => {
    const flowStore = createMemoryListingFlowStore();
    const seller = {
      userId: "user-1",
      sellerName: "Vexius",
      sellerAvatar: null,
      channelId: "1584680973507891260",
      guildId: "1169678288780804176",
      messageId: "msg-1",
    };
    const started = await runNaturalLanguage("I want to make a listing", "user-1", {}, { seller, flowStore });
    assert.equal(started.intent, "flow");
    assert.match(started.reply, /Which card/);
    assert.ok(flowStore.get("user-1"));

    const next = await runNaturalLanguage("Karen's Umbreon", "user-1", {}, { seller, flowStore });
    assert.equal(next.intent, "flow");
    assert.match(next.reply, /graded or raw/);
  });

  it("answers 'how do I sell' with the link and still starts the walkthrough", async () => {
    const flowStore = createMemoryListingFlowStore();
    const seller = {
      userId: "user-1",
      sellerName: "Vexius",
      sellerAvatar: null,
      channelId: "1584680973507891260",
      guildId: "1169678288780804176",
      messageId: "msg-1",
    };
    const result = await runNaturalLanguage("how do I sell this?", "user-1", {}, { seller, flowStore });
    assert.equal(result.intent, "flow");
    assert.match(result.reply, /listings\/new/);
    assert.match(result.reply, /Which card/);
  });
});

describe("formatNaturalReply", () => {
  it("formats a popcount answer as a human sentence over the embeds", () => {
    const nl: NaturalResult = {
      intent: "popcount",
      cardQuery: "karen's umbreon psa 8",
      result: { ok: true, card: summary(), grader: "PSA", grade: { company: "PSA", grade: "8" }, finish: null, report: null, configured: true },
    };
    const reply = formatNaturalReply(nl, "https://charsi-app.vercel.app");
    assert.match(reply.content ?? "", /hey yeah — here's the pop count for Karen's Umbreon PSA 8:/);
    assert.ok((reply.embeds ?? []).length >= 1);
  });

  it("formats an unmatched card as a plain 'couldn't find' message", () => {
    const nl: NaturalResult = {
      intent: "price",
      cardQuery: "not a real card",
      result: { ok: false, reason: "unmatched", alternatives: [], finish: null },
    };
    const reply = formatNaturalReply(nl, "https://charsi-app.vercel.app");
    assert.match(reply.content ?? "", /couldn't find a card matching/);
  });

  it("answers a cert question with the PSA-key message, never an LLM call", () => {
    const reply = formatNaturalReply({ intent: "cert", cardQuery: "12345678" }, "https://charsi-app.vercel.app");
    assert.match(reply.content ?? "", /Cert lookups need the PSA key/);
  });

  it("formats a listing-walkthrough turn as plain text", () => {
    const reply = formatNaturalReply({ intent: "flow", reply: "Which card are you selling?" }, "https://charsi-app.vercel.app");
    assert.equal(reply.content, "Which card are you selling?");
    assert.equal(reply.embeds, undefined);
  });

  it("formats a general-AI answer as plain text", () => {
    const nl: NaturalResult = {
      intent: "ask",
      cardQuery: "karen's umbreon",
      question: "is Karen's Umbreon a good buy?",
      result: { kind: "general", ok: true, text: "It's a solid buy at the recent median.", toolsUsed: ["get_price_estimate"] },
    };
    const reply = formatNaturalReply(nl, "https://charsi-app.vercel.app");
    assert.equal(reply.content, "It's a solid buy at the recent median.");
  });

  it("formats a general-AI missing-key failure plainly", () => {
    const nl: NaturalResult = {
      intent: "ask",
      cardQuery: "karen's umbreon",
      question: "is Karen's Umbreon a good buy?",
      result: { kind: "general", ok: false, reason: "missing-key" },
    };
    const reply = formatNaturalReply(nl, "https://charsi-app.vercel.app");
    assert.match(reply.content ?? "", /Gemini key isn't set/);
  });
});

describe("naturalLeadLine — human voice over the facts (Dan, Dec 25 ~01:30am)", () => {
  it("leads each lookup with a short human sentence, facts underneath", () => {
    assert.equal(naturalLeadLine("popcount", "Karen's Umbreon", "PSA 8"), "hey yeah — here's the pop count for Karen's Umbreon PSA 8:");
    assert.equal(naturalLeadLine("price", "Karen's Umbreon", "PSA 8"), "hey yeah — here's what Karen's Umbreon PSA 8 is going for:");
    assert.equal(naturalLeadLine("lastsold", "Karen's Umbreon"), "yeah, here's what Karen's Umbreon has been selling for:");
    assert.equal(naturalLeadLine("listings", "Karen's Umbreon"), "yeah, here's what's listed for Karen's Umbreon right now:");
    assert.equal(naturalLeadLine("card", "Karen's Umbreon"), "here's Karen's Umbreon:");
  });

  it("gradeText renders a grade, raw, or nothing", () => {
    assert.equal(gradeText({ company: "PSA", grade: "8" }), "PSA 8");
    assert.equal(gradeText("raw"), "raw");
    assert.equal(gradeText(null), "");
  });
});

describe("watch-listing intent (Dec 25 ~11:03pm — watch one eBay auction)", () => {
  const LINK = "https://www.ebay.com/itm/117581193435";
  const canned = {
    ok: true as const,
    watch: {
      id: "watch-1",
      userId: "148966559056920577",
      ebayItemId: "117581193435",
      listingUrl: LINK,
      title: "Rayquaza C LV.X DP47 Promo 2009 Pokemon Card PSA 8",
      imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg",
      listedAt: "2026-12-25T20:00:00.000Z",
      endsAt: "2026-12-27T03:00:00.000Z",
      currentPriceCents: 199900,
      currency: "USD",
      bidCount: 2,
      cardId: "dpp-DP47",
      cardName: "Rayquaza C LV.X",
      printSlug: "holo",
      gradeCompany: "PSA",
      grade: "8",
      maxBidCents: 50000,
      status: "active" as const,
      lastCheckedAt: null,
      lastError: null,
      consecutiveFailures: 0,
      notified1h: false,
      notified15m: false,
      notified5m: false,
      notifiedPassedMax: false,
      notifiedEnded: false,
      createdAt: "2026-12-25T23:00:00.000Z",
      updatedAt: "2026-12-25T23:00:00.000Z",
      closedAt: null,
    },
    already: false,
    listing: {
      itemId: "117581193435",
      title: "Rayquaza C LV.X DP47 Promo 2009 Pokemon Card PSA 8",
      imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg",
      listedAt: "2026-12-25T20:00:00.000Z",
      endsAt: "2026-12-27T03:00:00.000Z",
      currentPriceCents: 199900,
      currency: "USD",
      bidCount: 2,
      isAuction: true,
      cardId: "dpp-DP47",
      cardName: "Rayquaza C LV.X",
      printSlug: "holo",
      gradeCompany: "PSA",
      grade: "8",
      note: null,
    },
    cardWatch: { added: true, already: false, label: "Rayquaza C LV.X · PSA 8" },
    note: null,
  };

  it("detects link + watch verb + max as a watch-listing intent", () => {
    const parsed = detectNaturalIntent(`watch this ${LINK}, I want to win it, my max is $500`);
    assert.equal(parsed.intent, "watch-listing");
    assert.equal(parsed.listingWatch?.itemId, "117581193435");
    assert.equal(parsed.listingWatch?.maxBidCents, 50000);
  });

  it("a bare link with no watch language is not a watch intent", () => {
    const parsed = detectNaturalIntent(`check out this one ${LINK}`);
    assert.notEqual(parsed.intent, "watch-listing");
  });

  it("runs the watch with the injected dep and formats the extracted details", async () => {
    const seen: { userId: string; link: string; maxBidCents: number | null }[] = [];
    const nl = await runNaturalLanguage(
      `watch this ${LINK}, I want to win it, my max is $500`,
      "148966559056920577",
      {
        watchListing: async (userId, input) => {
          seen.push({ userId, ...input });
          return canned;
        },
      },
    );
    assert.equal(nl.intent, "watch-listing");
    assert.deepEqual(seen, [{ userId: "148966559056920577", link: LINK, maxBidCents: 50000 }]);
    const reply = formatNaturalReply(nl, "https://charsi-app.vercel.app");
    assert.match(reply.content ?? "", /Watching this listing/);
    assert.match(reply.content ?? "", /Rayquaza C LV\.X/);
    assert.match(reply.content ?? "", /Your max: \$500/);
    assert.match(reply.content ?? "", /2 bids/);
  });

  it("a bad max answers with the specific reason, never a watch", async () => {
    const nl = await runNaturalLanguage(`watch this ${LINK}, my max is $abc`, "148966559056920577", {
      watchListing: async () => canned,
    });
    assert.equal(nl.intent, "flow");
    if (nl.intent !== "flow") return;
    assert.match(nl.reply, /doesn't look like a price/);
  });

  it("with no known user it says so instead of watching anonymously", async () => {
    const nl = await runNaturalLanguage(`watch this ${LINK}, my max is $500`, null, {
      watchListing: async () => canned,
    });
    assert.equal(nl.intent, "flow");
    if (nl.intent !== "flow") return;
    assert.match(nl.reply, /can't tell who you are/);
  });
});
