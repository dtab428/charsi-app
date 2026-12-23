import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { giveawayAcceptsEntries, pickGiveawayWinner, validateGiveawayInput, type Giveaway } from "./giveaways";

describe("validateGiveawayInput", () => {
  it("accepts a giveaway with a listing and a title", () => {
    assert.equal(validateGiveawayInput({ listingId: "listing-1", title: "Win this card" }), null);
    assert.equal(validateGiveawayInput({ listingId: "listing-1", title: "Win this card", endsAt: "2027-01-01" }), null);
  });

  it("rejects a missing prize, a short title, and a past end date", () => {
    assert.match(validateGiveawayInput({ listingId: "", title: "Win this card" }) ?? "", /listing/);
    assert.match(validateGiveawayInput({ listingId: "listing-1", title: "Hi" }) ?? "", /3 and 120/);
    assert.match(validateGiveawayInput({ listingId: "listing-1", title: "Win this card", endsAt: "2020-01-01" }) ?? "", /future/);
  });
});

describe("pickGiveawayWinner", () => {
  it("picks uniformly from the entries with the injected random", () => {
    const entries = ["a", "b", "c"];
    assert.equal(pickGiveawayWinner(entries, () => 0), "a");
    assert.equal(pickGiveawayWinner(entries, () => 0.5), "b");
    assert.equal(pickGiveawayWinner(entries, () => 0.99), "c");
  });

  it("returns null with no entries", () => {
    assert.equal(pickGiveawayWinner([], () => 0.5), null);
  });
});

describe("giveawayAcceptsEntries", () => {
  function giveaway(overrides: Partial<Giveaway> = {}): Giveaway {
    return {
      id: "g1",
      sellerId: "seller-1",
      listingId: "listing-1",
      title: "Win this card",
      endsAt: null,
      status: "open",
      winnerId: null,
      drawnAt: null,
      createdAt: new Date().toISOString(),
      entryCount: 0,
      ...overrides,
    };
  }

  const now = new Date("2026-12-22T12:00:00Z");

  it("accepts entries while open and before the end date", () => {
    assert.equal(giveawayAcceptsEntries(giveaway(), now), true);
    assert.equal(giveawayAcceptsEntries(giveaway({ endsAt: "2026-12-23T00:00:00Z" }), now), true);
  });

  it("stops entries once drawn or past the end date", () => {
    assert.equal(giveawayAcceptsEntries(giveaway({ status: "drawn" }), now), false);
    assert.equal(giveawayAcceptsEntries(giveaway({ endsAt: "2026-12-21T00:00:00Z" }), now), false);
  });
});
