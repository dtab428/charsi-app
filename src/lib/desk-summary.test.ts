import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { marketHasLiveListings, quoteSourceLine } from "./desk-summary";
import type { ListingLane } from "./types";

function lane(status: ListingLane["status"]): ListingLane {
  return { status, listings: [], searchUrl: "https://www.ebay.com/sch/183454/i.html", notice: null };
}

describe("quoteSourceLine", () => {
  it("names the source that actually answered", () => {
    assert.equal(quoteSourceLine("scrydex"), "Raw and graded quotes from Scrydex.");
    assert.equal(quoteSourceLine("tcgdex"), "TCGplayer market prices and Cardmarket sale averages, with the date they were last refreshed.");
    assert.equal(quoteSourceLine("pokemon-tcg"), "TCGplayer and Cardmarket quotes, with the date they were last refreshed.");
  });

  it("says a lowest listing exists for the tcgplayer fallback, never 'no quote'", () => {
    // Karen's Umbreon (PR #14): the /api/prices source is "tcgplayer"
    // with a $2,000 lowest listing and no market price. The desk called
    // that "No quote came back" because the source was unmapped.
    assert.equal(quoteSourceLine("tcgplayer"), "TCGplayer lowest listings where no market price came back.");
    assert.doesNotMatch(quoteSourceLine("tcgplayer"), /No quote came back/);
  });

  it("keeps the no-quote line for an unknown or absent source", () => {
    assert.equal(quoteSourceLine(undefined), "No quote came back. The market links still open.");
    assert.equal(quoteSourceLine("none"), "No quote came back. The market links still open.");
    assert.equal(quoteSourceLine("something-else"), "No quote came back. The market links still open.");
  });
});

describe("marketHasLiveListings", () => {
  it("is false with no results or no live lane", () => {
    assert.equal(marketHasLiveListings(undefined), false);
    assert.equal(marketHasLiveListings([]), false);
    assert.equal(
      marketHasLiveListings([{ auctions: lane("empty"), buyNow: lane("empty") }]),
      false,
    );
    assert.equal(
      marketHasLiveListings([{ auctions: lane("error"), buyNow: lane("unconfigured") }]),
      false,
    );
  });

  it("is true when any lane on any card is live", () => {
    assert.equal(
      marketHasLiveListings([
        { auctions: lane("empty"), buyNow: lane("empty") },
        { auctions: lane("live"), buyNow: lane("empty") },
      ]),
      true,
    );
    assert.equal(
      marketHasLiveListings([{ auctions: lane("empty"), buyNow: lane("live") }]),
      true,
    );
  });
});
