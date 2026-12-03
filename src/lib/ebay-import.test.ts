import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getCatalog } from "./catalog";
import {
  cleanEbayTitle,
  companyFromEbay,
  fetchEbayItem,
  parseEbayItem,
  parseEbayItemUrl,
  wearFromEbayCondition,
  type EbayItem,
} from "./ebay-import";

const catalog = getCatalog();

function item(overrides: Partial<EbayItem> = {}): EbayItem {
  return {
    legacyItemId: "800991024997",
    title: "Dragonite Fossil 4/62 Holo Pokemon Card - Buy It Now Free Shipping",
    seller: "seller1",
    price: { value: "300.00", currency: "USD" },
    currentBidPrice: null,
    bidCount: null,
    imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg",
    additionalImageUrls: ["https://i.ebayimg.com/images/g/def/s-l1600.jpg"],
    condition: "Used",
    description: null,
    aspects: {},
    buyingOptions: ["FIXED_PRICE"],
    itemWebUrl: "https://www.ebay.com/itm/800991024997",
    itemEndDate: null,
    itemCreationDate: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("parseEbayItemUrl", () => {
  it("accepts itm links with and without a slug, and country domains", () => {
    assert.equal(parseEbayItemUrl("https://www.ebay.com/itm/800991024997"), "800991024997");
    assert.equal(parseEbayItemUrl("https://www.ebay.com/itm/Dragonite-Fossil-4-Holo/800991024997"), "800991024997");
    assert.equal(parseEbayItemUrl("https://www.ebay.co.uk/itm/800991024997?hash=item123"), "800991024997");
    assert.equal(parseEbayItemUrl("https://www.ebay.de/itm/Card/123456789012"), "123456789012");
    assert.equal(parseEbayItemUrl("https://www.ebay.com.au/itm/123456789012"), "123456789012");
    assert.equal(parseEbayItemUrl("ebay.com/itm/800991024997"), "800991024997");
  });
  it("rejects search, cart, checkout, and non-eBay URLs", () => {
    assert.equal(parseEbayItemUrl("https://www.ebay.com/sch/i.html?_nkw=dragonite"), null);
    assert.equal(parseEbayItemUrl("https://www.ebay.com/itm/"), null);
    assert.equal(parseEbayItemUrl("https://cart.ebay.com/"), null);
    assert.equal(parseEbayItemUrl("https://www.ebay.com/checkout"), null);
    assert.equal(parseEbayItemUrl("https://example.com/itm/800991024997"), null);
    assert.equal(parseEbayItemUrl("not a url"), null);
  });
});

describe("cleanEbayTitle", () => {
  it("strips prices, number totals, and marketplace filler", () => {
    assert.equal(cleanEbayTitle("Dragonite Fossil 4/62 Holo Pokemon Card Buy It Now $300 Free Shipping"), "Dragonite Fossil 4 Holo");
    assert.equal(cleanEbayTitle("Dragonite Fossil 4 Holo - Top Rated Plus - $1,250.50 or Best Offer"), "Dragonite Fossil 4 Holo");
  });
});

describe("wearFromEbayCondition", () => {
  it("maps eBay condition values to wear codes", () => {
    assert.equal(wearFromEbayCondition("Near Mint or Better"), "NM");
    assert.equal(wearFromEbayCondition("Mint"), "NM");
    assert.equal(wearFromEbayCondition("Lightly Played (Excellent)"), "LP");
    assert.equal(wearFromEbayCondition("Moderately Played (Very Good)"), "MP");
    assert.equal(wearFromEbayCondition("Heavily Played (Poor)"), "HP");
    assert.equal(wearFromEbayCondition("Used"), null);
    assert.equal(wearFromEbayCondition(null), null);
  });
});

describe("companyFromEbay", () => {
  it("normalizes grader names, including Beckett", () => {
    assert.equal(companyFromEbay("PSA"), "PSA");
    assert.equal(companyFromEbay("Beckett"), "BGS");
    assert.equal(companyFromEbay("BGS"), "BGS");
    assert.equal(companyFromEbay("CGC"), "CGC");
    assert.equal(companyFromEbay("Some Other Grader"), null);
    assert.equal(companyFromEbay(null), null);
  });
});

describe("parseEbayItem", () => {
  it("reads the card and BIN price from a listing", () => {
    const parsed = parseEbayItem(catalog, item());
    assert.ok(parsed.matches.length >= 1);
    assert.equal(parsed.matches[0]?.name, "Dragonite");
    assert.equal(parsed.matches[0]?.printSlug, "holo");
    assert.equal(parsed.matches[0]?.kind, "raw");
    assert.equal(parsed.priceCents, 30_000);
    assert.equal(parsed.isAuction, false);
    assert.deepEqual(parsed.photos, ["https://i.ebayimg.com/images/g/abc/s-l1600.jpg", "https://i.ebayimg.com/images/g/def/s-l1600.jpg"]);
  });
  it("reads grade, company, cert, and wear from the item specifics", () => {
    const parsed = parseEbayItem(
      catalog,
      item({
        aspects: {
          graded: "Yes",
          "grading company": "PSA",
          grade: "9",
          "certification number": "12345678",
          "card condition": "Near Mint or Better",
        },
      }),
    );
    assert.equal(parsed.matches[0]?.kind, "graded");
    assert.equal(parsed.matches[0]?.company, "PSA");
    assert.equal(parsed.matches[0]?.grade, "9");
    assert.equal(parsed.certNumber, "12345678");
    assert.equal(parsed.wear, "NM");
  });
  it("trusts a 'Graded: No' specific over a graded title", () => {
    const parsed = parseEbayItem(
      catalog,
      item({
        title: "Dragonite Fossil 4 Holo PSA 9 Pokemon Card",
        aspects: { graded: "No", "card condition": "Lightly Played (Excellent)" },
      }),
    );
    assert.equal(parsed.matches[0]?.kind, "raw");
    assert.equal(parsed.matches[0]?.company, null);
    assert.equal(parsed.wear, "LP");
  });
  it("prefills an auction with the current bid and flags it", () => {
    const parsed = parseEbayItem(
      catalog,
      item({
        price: null,
        currentBidPrice: { value: "280.00", currency: "USD" },
        bidCount: 7,
        buyingOptions: ["AUCTION"],
        itemEndDate: "2026-12-20T00:00:00.000Z",
      }),
    );
    assert.equal(parsed.isAuction, true);
    assert.equal(parsed.priceCents, 28_000);
    assert.equal(parsed.bidCount, 7);
    assert.equal(parsed.endsAt, "2026-12-20T00:00:00.000Z");
    assert.match(parsed.note, /auction/i);
  });
  it("reads no price from a non-USD listing", () => {
    const parsed = parseEbayItem(catalog, item({ price: { value: "250.00", currency: "EUR" } }));
    assert.equal(parsed.currency, "EUR");
    assert.equal(parsed.priceCents, null);
    assert.match(parsed.note, /EUR/);
  });
  it("refuses a group listing", () => {
    const parsed = parseEbayItem(catalog, item({ title: "Pokemon card lot binder collection - 100 cards" }));
    assert.equal(parsed.matches.length, 0);
    assert.match(parsed.note, /group of cards/);
  });
});

describe("fetchEbayItem", () => {
  const realFetch = globalThis.fetch;
  let itemPayload: Record<string, unknown>;
  let itemStatus = 200;

  before(() => {
    process.env.EBAY_CLIENT_ID = "test-client-id";
    process.env.EBAY_CLIENT_SECRET = "test-client-secret";
    globalThis.fetch = (async (url: string) => {
      if (typeof url === "string" && url.includes("/identity/v1/oauth2/token")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "test-token", expires_in: 3600 }) };
      }
      return { ok: itemStatus >= 200 && itemStatus < 300, status: itemStatus, json: async () => itemPayload };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("reads a listing through getItemByLegacyId", async () => {
    itemStatus = 200;
    itemPayload = {
      itemId: "v1|800991024997|0",
      title: "Dragonite Fossil 4/62 Holo Pokemon Card",
      seller: { username: "seller1", feedbackScore: 100 },
      price: { value: "300.00", currency: "USD" },
      image: { imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg" },
      additionalImages: [{ imageUrl: "https://i.ebayimg.com/images/g/def/s-l1600.jpg" }],
      condition: "Used",
      localizedAspects: [
        { type: "STRING", name: "Graded", value: "No" },
        { type: "STRING", name: "Card Condition", value: "Near Mint or Better" },
      ],
      buyingOptions: ["FIXED_PRICE"],
      itemWebUrl: "https://www.ebay.com/itm/800991024997",
      itemCreationDate: "2026-12-01T00:00:00.000Z",
    };
    const fetched = await fetchEbayItem("800991024997");
    assert.equal(fetched.legacyItemId, "800991024997");
    assert.equal(fetched.title, "Dragonite Fossil 4/62 Holo Pokemon Card");
    assert.equal(fetched.seller, "seller1");
    assert.deepEqual(fetched.aspects, { graded: "No", "card condition": "Near Mint or Better" });
    assert.deepEqual([fetched.imageUrl, ...fetched.additionalImageUrls], [
      "https://i.ebayimg.com/images/g/abc/s-l1600.jpg",
      "https://i.ebayimg.com/images/g/def/s-l1600.jpg",
    ]);
  });

  it("reads the description when asked, for ownership verification", async () => {
    itemStatus = 200;
    itemPayload = {
      itemId: "v1|800991024997|0",
      title: "Dragonite Fossil 4/62 Holo Pokemon Card",
      seller: { username: "seller1" },
      price: { value: "300.00", currency: "USD" },
      image: { imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg" },
      condition: "Used",
      localizedAspects: [],
      buyingOptions: ["FIXED_PRICE"],
      itemWebUrl: "https://www.ebay.com/itm/800991024997",
      description: "<p>Near mint. CHARSI-K7M2QX</p>",
    };
    const fetched = await fetchEbayItem("800991024997", fetch, { withDescription: true });
    assert.equal(fetched.description, "<p>Near mint. CHARSI-K7M2QX</p>");
  });

  it("reports an ended listing clearly on a 404", async () => {
    itemStatus = 404;
    itemPayload = {};
    await assert.rejects(() => fetchEbayItem("800991024997"), /ended or was removed/);
    itemStatus = 200;
  });

  it("fails without an application key", async () => {
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    await assert.rejects(() => fetchEbayItem("800991024997"), /application key/);
    process.env.EBAY_CLIENT_ID = "test-client-id";
    process.env.EBAY_CLIENT_SECRET = "test-client-secret";
  });
});
