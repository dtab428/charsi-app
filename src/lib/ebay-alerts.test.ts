import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getCatalog, toPublic } from "./catalog";
import { isFreshEbayListing, searchEbayNew } from "./ebay";
import {
  EBAY_ALERT_MAX_FAVORITES_PER_RUN,
  EBAY_ALERT_MAX_PER_USER,
  dedupeEbayChecks,
  filterNewEbayListings,
  selectEbayChecks,
  toAlertListing,
  type EbayCandidate,
  type EbayFavoriteCheck,
} from "./ebay-alerts";
import type { Listing } from "./types";

// Feature 1: eBay new-listing alerts for saved searches. searchEbayNew
// is one Browse search per favorite — sort=newlyListed, no buyingOptions
// filter (auctions + BIN mixed), no grade filter — with the same
// paren-free query and client matchers as the live lanes.
describe("searchEbayNew unconfigured", () => {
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

  it("returns ok:false without calling eBay", async () => {
    const catalog = getCatalog();
    const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
    const out = await searchEbayNew(ray, "holo", new Date("2026-12-03T12:00:00.000Z"));
    assert.deepEqual(out, { ok: false, listings: [] });
  });
});

describe("searchEbayNew", () => {
  const realFetch = globalThis.fetch;
  // Window start: "now" is 2026-12-03T12:00Z, so since is 25h earlier.
  const since = new Date("2026-12-02T11:00:00.000Z");
  const seenUrls: string[] = [];
  let failBrowse = false;

  function item(title: string, itemId: string, createdAt: string | null, price: number): Record<string, unknown> {
    return {
      itemId,
      title,
      itemWebUrl: "https://www.ebay.com/itm/123456789012",
      price: { value: String(price), currency: "USD" },
      ...(createdAt === null ? {} : { itemCreationDate: createdAt }),
      condition: "Used",
      thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
      image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
      itemEndDate: "2026-12-06T18:15:00.000Z",
    };
  }

  before(() => {
    process.env.EBAY_CLIENT_ID = "test-client-id";
    process.env.EBAY_CLIENT_SECRET = "test-client-secret";
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes("/identity/v1/oauth2/token")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "test-token", expires_in: 3600 }) };
      }
      seenUrls.push(url);
      if (failBrowse) return { ok: false, status: 500, json: async () => ({}) };
      const q = new URL(url).searchParams.get("q") ?? "";
      const titles = q.includes("Rayquaza")
        ? [
            item("Rayquaza ex Black Star Promo 039 PSA 8 Holo Rare", "v1|ray-fresh-bare|0", "2026-12-03T11:00:00.000Z", 3000),
            item("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8", "v1|ray-fresh-hash|0", "2026-12-03T10:00:00.000Z", 4300),
            item("Rayquaza ex Black Star Promo 039 PSA 8", "v1|ray-stale|0", "2026-12-02T08:00:00.000Z", 2500),
            item("Rayquaza ex Black Star Promo #039 PSA 8", "v1|ray-no-date|0", null, 2000),
            item("Rayquaza ex Black Star Promo #039 Reverse Holo PSA 8", "v1|ray-wrong-print|0", "2026-12-03T11:30:00.000Z", 3500),
            item("Rayquaza ex Black Star Promo #040 PSA 8", "v1|ray-wrong-number|0", "2026-12-03T11:30:00.000Z", 100),
          ]
        : [
            item("Dark Dragonite EX Team Rocket Returns #15 Reverse Holo PSA 8", "v1|dra-fresh|0", "2026-12-03T09:00:00.000Z", 1925),
            item("Dark Dragonite Team Rocket Returns #15 Holo PSA 8", "v1|dra-wrong-print|0", "2026-12-03T09:30:00.000Z", 1800),
          ];
      return { ok: true, status: 200, json: async () => ({ itemSummaries: titles }) };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("sends a paren-free newlyListed search and keeps only fresh matches", async () => {
    const catalog = getCatalog();
    const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
    const dra = toPublic(catalog, catalog.cards.find((card) => card.id === "ex7-15")!);
    const rayOut = await searchEbayNew(ray, "holo", since);
    const draOut = await searchEbayNew(dra, "reverse-holo", since);
    assert.equal(rayOut.ok, true);
    assert.equal(draOut.ok, true);

    const rayUrl = new URL(seenUrls.find((url) => url.includes("Rayquaza"))!);
    assert.equal(rayUrl.searchParams.get("q"), "Pokemon Rayquaza ex 039 -reverse");
    assert.doesNotMatch(rayUrl.searchParams.get("q")!, /[()]/, "query must not use parens");
    assert.doesNotMatch(rayUrl.searchParams.get("q")!, /\d+\/\d+/, "default number format carries no fraction");
    assert.doesNotMatch(rayUrl.searchParams.get("q")!, /PSA|BGS|CGC/, "favorites carry no grade, so no grade filter");
    assert.equal(rayUrl.searchParams.get("sort"), "newlyListed");
    assert.equal(rayUrl.searchParams.get("category_ids"), "183454");
    assert.equal(rayUrl.searchParams.get("limit"), "200");
    assert.equal(rayUrl.searchParams.has("filter"), false, "no buyingOptions filter: auctions and BIN come back mixed");

    const draUrl = new URL(seenUrls.find((url) => url.includes("Dragonite"))!);
    assert.equal(draUrl.searchParams.get("q"), "Pokemon Dark Dragonite Team Rocket Returns #15 reverse");

    // Bare 039 and #039 survive; stale, dateless, wrong-print and
    // wrong-number rows are dropped.
    assert.deepEqual(
      rayOut.listings.map((listing) => listing.title),
      ["Rayquaza ex Black Star Promo 039 PSA 8 Holo Rare", "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8"],
    );
    assert.deepEqual(
      draOut.listings.map((listing) => listing.title),
      ["Dark Dragonite EX Team Rocket Returns #15 Reverse Holo PSA 8"],
    );
    for (const listing of [...rayOut.listings, ...draOut.listings]) {
      assert.ok(listing.itemId, "alert rows carry the eBay item id for dedupe");
      assert.ok(listing.listedAt, "alert rows carry listedAt");
      assert.equal(isFreshEbayListing(listing, since), true);
    }
    assert.deepEqual(
      rayOut.listings.map((listing) => listing.itemId),
      ["v1|ray-fresh-bare|0", "v1|ray-fresh-hash|0"],
    );
  });

  it("returns ok:false when eBay answers with an error", async () => {
    failBrowse = true;
    try {
      const catalog = getCatalog();
      const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
      const out = await searchEbayNew(ray, "holo", since);
      assert.deepEqual(out, { ok: false, listings: [] });
    } finally {
      failBrowse = false;
    }
  });
});

describe("dedupeEbayChecks collapses duplicate check keys", () => {
  it("keeps one entry per user :: card :: print", () => {
    const candidates: EbayFavoriteCheck[] = [
      { userId: "u1", cardId: "ex8-22", printSlug: "reverse-holo", lastCheckedAt: null },
      { userId: "u1", cardId: "ex8-22", printSlug: "reverse-holo", lastCheckedAt: null },
      { userId: "u1", cardId: "ex8-22", printSlug: "holo", lastCheckedAt: null },
      { userId: "u1", cardId: "ex10-111", printSlug: "", lastCheckedAt: null },
      { userId: "u2", cardId: "ex8-22", printSlug: "reverse-holo", lastCheckedAt: null },
    ];
    assert.deepEqual(
      dedupeEbayChecks(candidates).map((entry) => `${entry.userId}:${entry.cardId}:${entry.printSlug}`),
      ["u1:ex8-22:reverse-holo", "u1:ex8-22:holo", "u1:ex10-111:", "u2:ex8-22:reverse-holo"],
    );
  });

  it("leaves an already-deduped pool alone", () => {
    assert.equal(dedupeEbayChecks([]).length, 0);
  });
});

describe("selectEbayChecks cap and rotation", () => {
  function check(userId: string, cardId: string, lastCheckedAt: string | null): EbayFavoriteCheck {
    return { userId, cardId, printSlug: "", lastCheckedAt };
  }

  const candidates = [
    check("u1", "a", null),
    check("u1", "b", "2026-11-01T00:00:00.000Z"),
    check("u1", "c", "2026-12-01T00:00:00.000Z"),
    check("u2", "d", null),
    check("u2", "e", "2026-11-15T00:00:00.000Z"),
    check("u2", "f", "2026-12-02T00:00:00.000Z"),
  ];

  it("picks never-checked first, then stalest, capped per user", () => {
    const picked = selectEbayChecks(candidates, 3, 1);
    assert.deepEqual(
      picked.map((entry) => `${entry.userId}:${entry.cardId}`),
      ["u1:a", "u2:d"],
    );
  });

  it("respects the total cap and lets the next-stalest through with a higher per-user cap", () => {
    const picked = selectEbayChecks(candidates, 4, 2);
    assert.deepEqual(
      picked.map((entry) => `${entry.userId}:${entry.cardId}`),
      ["u1:a", "u2:d", "u1:b", "u2:e"],
    );
  });

  it("picks nothing when the cap is zero", () => {
    assert.deepEqual(selectEbayChecks(candidates, 0, 2), []);
  });

  it("uses the named run caps without exceeding them", () => {
    const picked = selectEbayChecks(candidates, EBAY_ALERT_MAX_FAVORITES_PER_RUN, EBAY_ALERT_MAX_PER_USER);
    assert.ok(picked.length <= EBAY_ALERT_MAX_FAVORITES_PER_RUN);
    const perUser = new Map<string, number>();
    for (const entry of picked) perUser.set(entry.userId, (perUser.get(entry.userId) ?? 0) + 1);
    for (const count of perUser.values()) assert.ok(count <= EBAY_ALERT_MAX_PER_USER);
  });
});

describe("filterNewEbayListings dedupe and freshness", () => {
  // Window start: "now" is 2026-12-03T12:00Z, so since is 25h earlier.
  const since = new Date("2026-12-02T11:00:00.000Z");

  function listing(itemId: string | null, listedAt: string | null, title = "Rayquaza ex Black Star Promo #039 PSA 8"): Listing {
    return {
      title,
      url: "https://www.ebay.com/itm/123456789012",
      image: null,
      price: 30,
      currency: "USD",
      bids: null,
      endsAt: null,
      listedAt,
      shipping: null,
      condition: null,
      itemId,
    };
  }

  function candidate(cardId: string, itemId: string | null, listedAt: string | null): EbayCandidate {
    return { favorite: { cardId, printSlug: "", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true }, listing: listing(itemId, listedAt) };
  }

  it("keeps fresh unsent rows and drops sent, stale, dateless, id-less and duplicate rows", () => {
    const candidates = [
      candidate("np-39", "v1|fresh|0", "2026-12-03T11:00:00.000Z"),
      candidate("np-39", "v1|sent|0", "2026-12-03T11:00:00.000Z"),
      candidate("np-39", "v1|stale|0", "2026-12-02T08:00:00.000Z"),
      candidate("np-39", "v1|no-date|0", null),
      candidate("np-39", null, "2026-12-03T11:00:00.000Z"),
      candidate("np-39", "v1|fresh|0", "2026-12-03T11:00:00.000Z"),
    ];
    const kept = filterNewEbayListings(candidates, new Set(["v1|sent|0"]), since);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.listing.itemId, "v1|fresh|0");
  });

  it("treats the 25h boundary as fresh", () => {
    const kept = filterNewEbayListings([candidate("np-39", "v1|edge|0", "2026-12-02T11:00:00.000Z")], new Set(), since);
    assert.equal(kept.length, 1);
  });
});

describe("toAlertListing", () => {
  it("converts eBay dollars to cents and passes the item URL through", () => {
    const row: Listing = {
      title: "Dark Dragonite #15 Reverse Holo PSA 8",
      url: "https://www.ebay.com/itm/123456789012",
      image: null,
      price: 19.25,
      currency: "USD",
      bids: 3,
      endsAt: null,
      listedAt: "2026-12-03T09:00:00.000Z",
      shipping: null,
      condition: null,
      itemId: "v1|dra-fresh|0",
    };
    assert.deepEqual(toAlertListing(row, "Dark Dragonite", "Reverse Holo"), {
      cardName: "Dark Dragonite",
      printLabel: "Reverse Holo",
      priceCents: 1925,
      url: "https://www.ebay.com/itm/123456789012",
    });
    assert.equal(toAlertListing({ ...row, price: null }, "Dark Dragonite", "").priceCents, 0);
  });

  it("passes the listing's English title through as the name fallback", () => {
    const row: Listing = {
      title: "2001 Pokemon Japanese Promo Shining Mew #151 CoroCoro Comics Holo PSA 8 Graded",
      url: "https://www.ebay.com/itm/999",
      image: null,
      price: 1929.92,
      currency: "USD",
      bids: 0,
      endsAt: null,
      listedAt: "2026-12-25T06:00:00.000Z",
      shipping: null,
      condition: null,
      itemId: "v1|mew-fresh|0",
    };
    // Dec 25, ~01:43am: the alert read "ひかるミュウ" because the
    // eBay path used the catalog's raw name. The English display name
    // ("Shining Mew") is the cardName; the listing title rides along
    // so the alert can fall back to it.
    const alert = toAlertListing(row, "Shining Mew", "Holo", {
      setName: "CoroCoro Comic Promos",
      setNumber: "151",
      gradeLabel: "PSA 8",
      listingTitle: row.title,
    });
    assert.equal(alert.cardName, "Shining Mew");
    assert.equal(alert.listingTitle, "2001 Pokemon Japanese Promo Shining Mew #151 CoroCoro Comics Holo PSA 8 Graded");
    assert.equal(alert.setName, "CoroCoro Comic Promos");
    assert.equal(alert.setNumber, "151");
    assert.equal(alert.gradeLabel, "PSA 8");
    assert.equal(alert.priceCents, 192992);
  });
});

describe("filterNewEbayListings max price (slice 5)", () => {
  // Window start: "now" is 2026-12-03T12:00Z, so since is 25h earlier.
  const since = new Date("2026-12-02T11:00:00.000Z");

  function listing(itemId: string, price: number | null): Listing {
    return {
      title: "Rayquaza ex Black Star Promo #039 PSA 8",
      url: "https://www.ebay.com/itm/123456789012",
      image: null,
      price,
      currency: "USD",
      bids: null,
      endsAt: null,
      listedAt: "2026-12-03T11:00:00.000Z",
      shipping: null,
      condition: null,
      itemId,
    };
  }

  it("drops rows over the favorite's max price, and unpriced rows when capped", () => {
    const candidates: EbayCandidate[] = [
      { favorite: { cardId: "np-39", printSlug: "", grade: null, maxPriceCents: 3000, notifyNew: true, notifySold: true }, listing: listing("v1|under|0", 30) },
      { favorite: { cardId: "np-39", printSlug: "", grade: null, maxPriceCents: 3000, notifyNew: true, notifySold: true }, listing: listing("v1|over|0", 30.01) },
      { favorite: { cardId: "np-39", printSlug: "", grade: null, maxPriceCents: 3000, notifyNew: true, notifySold: true }, listing: listing("v1|unpriced|0", null) },
      { favorite: { cardId: "np-39", printSlug: "", grade: null, maxPriceCents: null, notifyNew: true, notifySold: true }, listing: listing("v1|uncapped|0", 9999) },
    ];
    const kept = filterNewEbayListings(candidates, new Set(), since);
    assert.deepEqual(
      kept.map((candidate) => candidate.listing.itemId),
      ["v1|under|0", "v1|uncapped|0"],
    );
  });
});
