import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getCatalog } from "./catalog";
import { fetchRedditPost, parseImportPost, parseRedditPostUrl, priceFromText, printSlugFor, cleanImportTitle } from "./reddit-import";
import type { TradePost } from "./reddit";

const catalog = getCatalog();

function post(overrides: Partial<TradePost> = {}): TradePost {
  return {
    id: "abc123",
    title: "[H] Dragonite Fossil 4 holo [W] $300",
    author: "seller1",
    permalink: "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/",
    created: 1_700_000_000,
    pictures: ["https://i.redd.it/photo1.jpg"],
    selftext: "",
    ...overrides,
  };
}

describe("parseRedditPostUrl", () => {
  it("accepts reddit.com, old.reddit.com, and redd.it links", () => {
    assert.equal(parseRedditPostUrl("https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/"), "abc123");
    assert.equal(parseRedditPostUrl("https://old.reddit.com/r/pkmntcgtrades/comments/xyz9/title"), "xyz9");
    assert.equal(parseRedditPostUrl("https://redd.it/abc123"), "abc123");
  });
  it("rejects non-post URLs", () => {
    assert.equal(parseRedditPostUrl("https://www.reddit.com/r/pkmntcgtrades/"), null);
    assert.equal(parseRedditPostUrl("https://example.com/foo"), null);
    assert.equal(parseRedditPostUrl("not a url"), null);
  });
});

describe("priceFromText", () => {
  it("reads the first dollar amount", () => {
    assert.equal(priceFromText("[H] Dragonite [W] $300"), 30_000);
    assert.equal(priceFromText("asking $1,250.50 obo"), 125_050);
  });
  it("returns null without a usable amount", () => {
    assert.equal(priceFromText("trade only, no cash"), null);
    assert.equal(priceFromText("$0.10"), null);
  });
});

describe("printSlugFor", () => {
  it("maps finish and edition to a print slug", () => {
    assert.equal(printSlugFor({ finish: "holo", stampRead: false, modifiers: [] }), "holo");
    assert.equal(printSlugFor({ finish: "reverse", stampRead: false, modifiers: [] }), "reverse-holo");
    assert.equal(printSlugFor({ finish: null, stampRead: true, modifiers: [] }), "reverse-holo");
    assert.equal(printSlugFor({ finish: "holo", stampRead: false, modifiers: ["first"] }), "1st-edition-holo");
    assert.equal(printSlugFor({ finish: null, stampRead: false, modifiers: ["first"] }), "1st-edition");
    assert.equal(printSlugFor({ finish: null, stampRead: false, modifiers: [] }), "normal");
  });
});

describe("cleanImportTitle", () => {
  it("strips brackets, prices, number totals, and payment words", () => {
    assert.equal(cleanImportTitle("[H] Charizard ex 105/165 [W] PayPal $50 obo"), "Charizard ex 105");
    assert.equal(cleanImportTitle("[H] Dragonite Fossil 4 holo [W] $300"), "Dragonite Fossil 4 holo");
  });
});

describe("parseImportPost", () => {
  it("reads the card and price from a trade title", () => {
    const parsed = parseImportPost(catalog, post());
    assert.ok(parsed.matches.length >= 1);
    assert.equal(parsed.matches[0]?.name, "Dragonite");
    assert.equal(parsed.matches[0]?.printSlug, "holo");
    assert.equal(parsed.matches[0]?.kind, "raw");
    assert.equal(parsed.priceCents, 30_000);
  });
  it("reads a graded card from the title", () => {
    const parsed = parseImportPost(catalog, post({ title: "[H] Dragonite Fossil 4 PSA 9 [W] $300" }));
    assert.equal(parsed.matches[0]?.kind, "graded");
    assert.equal(parsed.matches[0]?.company, "PSA");
    assert.equal(parsed.matches[0]?.grade, "9");
  });
  it("refuses a group post and a title with no card", () => {
    const lot = parseImportPost(catalog, post({ title: "[H] Binder lot, hundreds of cards [W] $100" }));
    assert.equal(lot.matches.length, 0);
    assert.match(lot.note, /group of cards/);
    const none = parseImportPost(catalog, post({ title: "[H] Looking for trades [W] PayPal" }));
    assert.equal(none.matches.length, 0);
  });
});

describe("fetchRedditPost", () => {
  it("reads a post from Reddit's public JSON endpoint", async () => {
    const payload = [
      {
        data: {
          children: [
            {
              data: {
                id: "abc123",
                title: "[H] Dragonite 4/62 Fossil holo [W] $300",
                selftext: "",
                author: "seller1",
                permalink: "/r/pkmntcgtrades/comments/abc123/title/",
                created_utc: 1_700_000_000,
                preview: { images: [{ source: { url: "https://preview.redd.it/photo1.jpg?auto=webp" } }] },
              },
            },
          ],
        },
      },
      {},
    ];
    const stub = (async () => ({ ok: true, status: 200, json: async () => payload })) as unknown as typeof fetch;
    const fetched = await fetchRedditPost("abc123", stub);
    assert.equal(fetched.id, "abc123");
    assert.equal(fetched.title, "[H] Dragonite 4/62 Fossil holo [W] $300");
    assert.deepEqual(fetched.pictures, ["https://preview.redd.it/photo1.jpg?auto=webp"]);
  });
});
