import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  parseBotSort,
  parseGradeAsk,
  resolveCardQuery,
  runCardLookup,
  runListingsLookup,
  sortListingsForBot,
} from "./discord-commands";
import type { Listing } from "./types";

// Discord bot command logic (slice 2: /listings + /card). The resolver
// tests use the real catalog; the eBay test runs unconfigured so no
// network is involved.

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    title: "Karen's Umbreon PSA 8",
    url: "https://www.ebay.com/itm/1",
    image: null,
    price: 100,
    currency: "USD",
    bids: null,
    endsAt: null,
    listedAt: null,
    shipping: null,
    condition: null,
    itemId: "item-1",
    ...overrides,
  };
}

describe("parseGradeAsk", () => {
  it("parses company + grade", () => {
    assert.deepEqual(parseGradeAsk("PSA 8"), { company: "PSA", grade: "8" });
    assert.deepEqual(parseGradeAsk("BGS 9.5"), { company: "BGS", grade: "9.5" });
    assert.deepEqual(parseGradeAsk("PSA8"), { company: "PSA", grade: "8" });
  });

  it("a bare number means PSA", () => {
    assert.deepEqual(parseGradeAsk("8"), { company: "PSA", grade: "8" });
  });

  it("raw stays raw", () => {
    assert.equal(parseGradeAsk("raw"), "raw");
    assert.equal(parseGradeAsk("RAW"), "raw");
  });

  it("empty or unparseable is null", () => {
    assert.equal(parseGradeAsk(""), null);
    assert.equal(parseGradeAsk("banana"), null);
    assert.equal(parseGradeAsk(8), null);
    assert.equal(parseGradeAsk("PSA 8 BGS 9"), null);
  });
});

describe("parseBotSort", () => {
  it("accepts the two sorts and nothing else", () => {
    assert.equal(parseBotSort("newest"), "newest");
    assert.equal(parseBotSort("ending-soonest"), "ending-soonest");
    assert.equal(parseBotSort("banana"), null);
    assert.equal(parseBotSort(undefined), null);
  });
});

describe("sortListingsForBot", () => {
  it("newest first by listed date, dateless last", () => {
    const rows = [
      listing({ itemId: "a", listedAt: "2026-12-21T10:00:00.000Z" }),
      listing({ itemId: "b", listedAt: null }),
      listing({ itemId: "c", listedAt: "2026-12-21T12:00:00.000Z" }),
    ];
    assert.deepEqual(
      sortListingsForBot(rows, "newest").map((row) => row.itemId),
      ["c", "a", "b"],
    );
  });

  it("ending-soonest by end date, dateless last", () => {
    const rows = [
      listing({ itemId: "a", endsAt: "2026-12-22T10:00:00.000Z" }),
      listing({ itemId: "b", endsAt: null }),
      listing({ itemId: "c", endsAt: "2026-12-21T10:00:00.000Z" }),
    ];
    assert.deepEqual(
      sortListingsForBot(rows, "ending-soonest").map((row) => row.itemId),
      ["c", "a", "b"],
    );
  });
});

describe("resolveCardQuery", () => {
  it("matches a full card name", () => {
    const resolved = resolveCardQuery("Karen's Umbreon");
    assert.equal(resolved.status, "matched");
    assert.equal(resolved.card?.id, "ja-VS1-091");
  });

  it("is ambiguous for a bare species with many prints", () => {
    const resolved = resolveCardQuery("Umbreon");
    assert.equal(resolved.status, "ambiguous");
    assert.equal(resolved.card, null);
    assert.equal(resolved.alternatives.length, 3);
  });

  it("carries the finish even when ambiguous", () => {
    const resolved = resolveCardQuery("Rayquaza ex reverse holo");
    assert.equal(resolved.finish, "reverse");
  });

  it("is unmatched for gibberish", () => {
    const resolved = resolveCardQuery("zzzqqqx");
    assert.equal(resolved.status, "unmatched");
    assert.equal(resolved.card, null);
    assert.deepEqual(resolved.alternatives, []);
  });
});

describe("runCardLookup", () => {
  it("returns the card summary for a match", () => {
    const result = runCardLookup("Rayquaza ex 039");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.card.id, "np-39");
      assert.equal(result.card.name, "Rayquaza ex");
      assert.equal(result.card.url, "/card/np-39");
      assert.match(result.card.ebayUrl, /ebay\.com/);
    }
  });

  it("returns unmatched for gibberish", () => {
    const result = runCardLookup("zzzqqqx");
    assert.equal(result.ok, false);
  });
});

describe("runListingsLookup unconfigured", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    globalThis.fetch = (async () => {
      throw new Error("must not fetch when unconfigured");
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("returns configured:false without calling eBay", async () => {
    const result = await runListingsLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, "newest");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.configured, false);
      assert.deepEqual(result.listings, []);
    }
  });
});
