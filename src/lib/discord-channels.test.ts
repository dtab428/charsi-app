import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { looksLikeTradingChannel } from "./discord-channels";

// Onboarding default (Dan Dec 25): trading-looking channels are
// pre-checked on the join checklist; chat channels are not.

describe("looksLikeTradingChannel", () => {
  it("pre-checks plain trading names", () => {
    for (const name of [
      "buy-sell-trade",
      "trading-post",
      "marketplace",
      "wts-charizard",
      "wtb",
      "wtt",
      "for-sale",
      "sales",
      "shop",
      "auctions",
      "lf-espeon",
      "deals",
      "buy-and-sell",
      "pokemon-trading",
      "FS-FT",
      "listings",
    ]) {
      assert.equal(looksLikeTradingChannel(name), true, name);
    }
  });

  it("leaves chat and housekeeping channels unchecked", () => {
    for (const name of [
      "general",
      "chat",
      "off-topic",
      "announcements",
      "rules",
      "memes",
      "introductions",
      "media",
      "help",
      "bot-commands",
      "price-check",
      "general-chat",
      "lounge",
    ]) {
      assert.equal(looksLikeTradingChannel(name), false, name);
    }
  });

  it("never pre-checks dead-history channels, even with a trading word", () => {
    for (const name of ["sold-listings", "sold", "archive-sales", "old-trades", "closed-market"]) {
      assert.equal(looksLikeTradingChannel(name), false, name);
    }
  });

  it("is case-insensitive and handles separators", () => {
    assert.equal(looksLikeTradingChannel("Buy_Sell_Trade"), true);
    assert.equal(looksLikeTradingChannel("WTS"), true);
    assert.equal(looksLikeTradingChannel(""), false);
  });

  it("does not match trading words buried inside another word", () => {
    // Token equality, not substring: "wholesale" is not "sale".
    assert.equal(looksLikeTradingChannel("wholesale"), false);
    assert.equal(looksLikeTradingChannel("trademark"), false);
  });
});
