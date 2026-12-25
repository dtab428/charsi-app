import assert from "node:assert/strict";
import { after, before, describe, it, test } from "node:test";
import { getCatalog, toPublic } from "./catalog";
import { marketFor, searchQuery } from "./ebay";
import { ebaySearchUrl } from "./links";
import { listingMatchesNumber } from "./listing-match";

// Rayquaza ex 039 PSA 8 showed an empty live lane while Dark Dragonite
// showed three listings. eBay's own site returns 0 results for the old
// query — the (39/40, #39) group forces a strict search with no
// partial-match fallback, and sellers write #039 and never 39/40.
// The fixed query is the links.ts shape: "Pokemon Rayquaza ex 039 -reverse
// PSA 8", which returns live results.
describe("marketFor live lanes", () => {
  const realFetch = globalThis.fetch;
  const queries: string[] = [];

  function item(title: string, price: number, bids?: number): Record<string, unknown> {
    return {
      itemId: `v1|${Math.random().toString(36).slice(2)}|0`,
      title,
      itemWebUrl: "https://www.ebay.com/itm/123456789012",
      price: { value: String(price), currency: "USD" },
      ...(bids === undefined ? {} : { currentBidPrice: { value: String(price), currency: "USD" }, bidCount: bids }),
      condition: "Used",
      thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
      image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
      itemCreationDate: "2026-11-20T00:00:00.000Z",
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
      const q = new URL(url).searchParams.get("q") ?? "";
      queries.push(q);
      const titles = q.includes("Rayquaza")
        ? [
            item("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8", 4300, 3),
            item("Rayquaza EX 2006 POKEMON Black Star Promo 039 HOLO PSA 8 POP 642 #39", 3550),
            item("Rayquaza ex Black Star Promo 039 PSA 8 Holo Rare", 3000),
            item("Rayquaza ex Black Star Promo #39 PSA 8.5", 5000),
            item("Rayquaza ex Black Star Promo #39 CGC 8", 2500),
          ]
        : [
            item("Dark Dragonite EX Team Rocket Returns #15 Reverse Holo PSA 8", 1925, 17),
            item("Dark Dragonite 15/109 Team Rocket Returns Reverse Holo PSA 8", 1700, 10),
            item("Dark Dragonite Team Rocket Returns Reverse Holo PSA 8", 1800),
          ];
      return { ok: true, status: 200, json: async () => ({ itemSummaries: titles }) };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("sends a paren-free query for Rayquaza ex 039 and keeps its PSA 8 listings", async () => {
    const catalog = getCatalog();
    const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
    const dra = toPublic(catalog, catalog.cards.find((card) => card.id === "ex7-15")!);
    const out = await marketFor([
      { card: ray, printing: "holo", grade: { company: "PSA", grade: "8" } },
      { card: dra, printing: "reverse-holo", grade: { company: "PSA", grade: "8" } },
    ]);
    assert.equal(out.configured, true);
    assert.equal(queries.filter((q) => q.includes("Rayquaza")).length, 2);
    for (const q of queries) {
      assert.doesNotMatch(q, /[()]/, `query must not use parens: ${q}`);
      assert.doesNotMatch(q, /\d+\/\d+/, `default-format query carries no fraction: ${q}`);
    }
    assert.equal(queries.find((q) => q.includes("Rayquaza")), "Pokemon Rayquaza ex 039 -reverse PSA 8");
    assert.equal(queries.find((q) => q.includes("Dragonite")), "Pokemon Dark Dragonite Team Rocket Returns #15 reverse PSA 8");

    // The lane's own search links keep their kind: a live auction lane
    // stays auction-scoped (only an empty auction lane's row is
    // re-pointed at Buy It Now — see the feed tests).
    const rayResult2 = out.results.find((entry) => entry.id === "np-39")!;
    assert.equal(new URL(rayResult2.auctions.searchUrl).searchParams.get("LH_Auction"), "1");
    assert.equal(new URL(rayResult2.auctions.searchUrl).searchParams.get("_nkw"), "Pokemon Rayquaza ex 039 holo PSA 8");
    assert.equal(new URL(rayResult2.buyNow.searchUrl).searchParams.get("LH_BIN"), "1");
    assert.equal(new URL(rayResult2.buyNow.searchUrl).searchParams.get("_nkw"), "Pokemon Rayquaza ex 039 holo PSA 8");

    const rayResult = out.results.find((entry) => entry.id === "np-39")!;
    assert.equal(rayResult.auctions.status, "live");
    assert.deepEqual(
      rayResult.auctions.listings.map((listing) => listing.title),
      [
        "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8",
        "Rayquaza EX 2006 POKEMON Black Star Promo 039 HOLO PSA 8 POP 642 #39",
        "Rayquaza ex Black Star Promo 039 PSA 8 Holo Rare",
      ],
    );
    assert.equal(rayResult.buyNow.status, "live");

    const draResult = out.results.find((entry) => entry.id === "ex7-15")!;
    assert.equal(draResult.auctions.status, "live");
    assert.deepEqual(
      draResult.auctions.listings.map((listing) => listing.title),
      [
        "Dark Dragonite EX Team Rocket Returns #15 Reverse Holo PSA 8",
        "Dark Dragonite 15/109 Team Rocket Returns Reverse Holo PSA 8",
      ],
    );
  });
});

describe("listingMatchesNumber bare numbers", () => {
  it("keeps a bare zero-padded number and still rejects other numbers", () => {
    assert.equal(listingMatchesNumber("Rayquaza ex Black Star Promo 039 PSA 8 Holo Rare", "39", 40), true);
    assert.equal(listingMatchesNumber("Rayquaza ex Black Star Promo PSA 8", "39", 40), false);
    assert.equal(listingMatchesNumber("Rayquaza ex 1039 PSA 8", "39", 40), false);
    assert.equal(listingMatchesNumber("Rayquaza ex 390 PSA 8", "39", 40), false);
    assert.equal(listingMatchesNumber("Dark Dragonite 015 PSA 8 Reverse Holo", "15", 109), true);
  });
});

// The gold-star Rayquaza (Deoxys 107/107) used to search with the ★ glyph
// in the query — "Pokemon Rayquaza ★ Deoxys 107/107 holo" — and almost no
// seller puts a literal ★ in a title. The query now says the words, and
// the matcher treats ★, "gold star", "goldstar", "gold-star", and "star"
// as the same marker.
describe("marketFor gold-star cards", () => {
  const realFetch = globalThis.fetch;
  let query = "";

  function row(title: string, price: number): Record<string, unknown> {
    return {
      itemId: `v1|${title.length}|0`,
      title,
      itemWebUrl: "https://www.ebay.com/itm/123456789012",
      price: { value: String(price), currency: "USD" },
      condition: "Used",
      thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
      image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
      itemCreationDate: "2026-11-20T00:00:00.000Z",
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
      query = new URL(url).searchParams.get("q") ?? "";
      return {
        ok: true,
        status: 200,
        json: async () => ({
          itemSummaries: [
            row("2005 Pokemon EX Deoxys Rayquaza Gold Star 107/107 PSA 8", 4500),
            row("2005 Pokemon EX Deoxys Rayquaza ★ 107/107 PSA 8", 4800),
            row("2005 Pokemon EX Deoxys Rayquaza 107/107 PSA 8", 4200),
            row("2005 Pokemon EX Deoxys Rayquaza 22/107 PSA 8", 300),
          ],
        }),
      };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("queries with gold-star words, never ★, and keeps every star form", async () => {
    const catalog = getCatalog();
    const star = toPublic(catalog, catalog.cards.find((card) => card.id === "ex8-107")!);
    const out = await marketFor([{ card: star, printing: "holo", grade: { company: "PSA", grade: "8" } }]);
    assert.equal(query, "Pokemon Rayquaza Gold Star Deoxys #107 -reverse PSA 8");
    assert.doesNotMatch(query, /★/);
    const lane = out.results[0]!.buyNow;
    assert.equal(lane.status, "live");
    assert.deepEqual(
      lane.listings.map((listing) => listing.title),
      [
        "2005 Pokemon EX Deoxys Rayquaza Gold Star 107/107 PSA 8",
        "2005 Pokemon EX Deoxys Rayquaza ★ 107/107 PSA 8",
        "2005 Pokemon EX Deoxys Rayquaza 107/107 PSA 8",
      ],
    );
  });
});

// Dec 22 follow-up: the Espeon page's click-through link carried "#16"
// but not "PSA 8", while the lane query carried both — link and lane
// disagreed. For the Espeon scope (no printing, PSA 8) the link's _nkw
// must carry exactly the lane query's words.
test("Espeon click-through _nkw carries the lane query's words", () => {
  const catalog = getCatalog();
  const espeon = toPublic(catalog, catalog.cards.find((card) => card.id === "pop5-16")!);
  const scope = { printing: null, grade: { company: "PSA", grade: "8" } };
  const laneQuery = searchQuery(espeon, scope);
  assert.equal(laneQuery, "Pokemon Espeon Gold Star POP Series 5 #16 PSA 8");
  const linkNkw = new URL(ebaySearchUrl(espeon, "bin", { company: "PSA", grade: "8" })).searchParams.get("_nkw");
  assert.equal(linkNkw, laneQuery);
  const auctionNkw = new URL(ebaySearchUrl(espeon, "auction", { company: "PSA", grade: "8" })).searchParams.get("_nkw");
  assert.equal(auctionNkw, laneQuery);
});

// Karen's Umbreon (ja-VS1-091): every live listing is titled "2001
// POKEMON JAPANESE VS 1ST EDITION #091 KAREN'S UMBREON-HOLO PSA 8". The
// old language filter dropped any title saying "Japanese" without
// "English", so both lanes came back empty on the live site while the
// scanner kept finding the PSA 8 copies. Japanese cards only exist in
// Japanese, so "Japanese" in the title is the card itself — but the
// filter still has to drop foreign prints of English cards.
//
// That was not the whole story: the query itself was poisoned. The set
// alias "Pokémon Card VS" normalized to "Poke mon Card VS" — a combining
// accent turned into a space — and no seller writes "Card", so eBay
// returned zero exact matches for the holofoil scope (the card page)
// while the null scope still found the one copy whose title happens to
// say "Card". The query must be real tokens only:
// "Pokemon Karen's Umbreon Pokemon VS #91 -reverse".
//
// That still missed a copy: the $3,499 PSA 8 is titled "#091", and eBay
// matches numbers as literal tokens — "#91" never returns it (1 result
// for "#91" vs 166 for "#091" on the live site). Sellers write both
// styles for the same card, so for a number with a leading zero the
// number leaves the query entirely and listingMatchesNumber enforces it
// client-side with zero-aware regexes:
// "Pokemon Karen's Umbreon Pokemon VS -reverse".
describe("marketFor Japanese cards", () => {
  const realFetch = globalThis.fetch;
  const queries: string[] = [];

  const PSA10_TITLE = "PSA 10 Karen's Umbreon Pokemon Card 2001 Holo VS Series 1st ED Japanese 091/141";
  const PSA8_TITLE = "2001 POKEMON JAPANESE VS 1ST EDITION #091 KAREN'S UMBREON-HOLO PSA 8";
  const PSA5_TITLE = "Pokemon VS 1st Edition Japanese Karen's Umbreon 91/141 PSA 5";

  function item(title: string, price: number, bids?: number): Record<string, unknown> {
    return {
      itemId: `v1|${Math.random().toString(36).slice(2)}|0`,
      title,
      itemWebUrl: "https://www.ebay.com/itm/117576024458",
      price: { value: String(price), currency: "USD" },
      ...(bids === undefined ? {} : { currentBidPrice: { value: String(price), currency: "USD" }, bidCount: bids }),
      condition: "Used",
      thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
      image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
      itemCreationDate: "2026-11-20T00:00:00.000Z",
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
      const q = new URL(url).searchParams.get("q") ?? "";
      queries.push(q);
      const isAuction = url.includes("buyingOptions%3A%7BAUCTION%7D") || url.includes("buyingOptions:{AUCTION}");
      const titles = q.includes("Karen")
        ? isAuction
          ? [item(PSA10_TITLE, 17700, 2), item(PSA8_TITLE, 3000, 1)]
          : [item(PSA10_TITLE, 17700), item(PSA8_TITLE, 3499), item(PSA5_TITLE, 2920.95)]
        : [item("Umbreon ex 112/115 Japanese Holo PSA 8", 3000)];
      return { ok: true, status: 200, json: async () => ({ itemSummaries: titles }) };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("keeps Japanese-titled listings for a Japanese card, in both lanes and under PSA 8", async () => {
    const catalog = getCatalog();
    const karen = toPublic(catalog, catalog.cards.find((card) => card.id === "ja-VS1-091")!);
    assert.equal(karen.language, "ja");
    const out = await marketFor([
      { card: karen, printing: null, grade: null },
      { card: karen, printing: null, grade: { company: "PSA", grade: "8" } },
    ]);
    const [all, psa8] = out.results;
    for (const result of out.results) {
      assert.equal(result.auctions.status, "live");
      assert.equal(result.buyNow.status, "live");
    }
    // The null-scope query is real tokens only — the set alias
    // "Pokémon Card VS" must not reach eBay as "Poke mon Card VS" — and
    // the number is gone: "091" has a leading zero, and no single number
    // term covers both the "#091" and "91/141" title styles.
    assert.equal(queries.find((q) => q.includes("Karen") && !q.includes("PSA")), "Pokemon Karen's Umbreon Pokemon VS");
    assert.equal(queries.find((q) => q.includes("PSA 8")), "Pokemon Karen's Umbreon Pokemon VS PSA 8");
    // All three live copies under "All"; the PSA 10 and PSA 5 titles
    // carry no PSA 8, so the PSA 8 scope keeps only the $3,499 copy.
    assert.deepEqual(
      all!.buyNow.listings.map((listing) => listing.title),
      [PSA10_TITLE, PSA8_TITLE, PSA5_TITLE],
    );
    assert.deepEqual(
      psa8!.buyNow.listings.map((listing) => listing.title),
      [PSA8_TITLE],
    );
  });

  it("sends real-token queries for Karen's Umbreon and keeps both live copies under holofoil", async () => {
    const catalog = getCatalog();
    const karen = toPublic(catalog, catalog.cards.find((card) => card.id === "ja-VS1-091")!);
    queries.length = 0;
    const out = await marketFor([
      { card: karen, printing: "holofoil", grade: null },
      { card: karen, printing: "holofoil", grade: { company: "PSA", grade: "8" } },
    ]);
    // Fresh cache keys here (the null-scope calls in the previous test
    // are cached), so these are the queries actually sent.
    assert.equal(queries.find((q) => q.includes("Karen") && q.includes("-reverse") && !q.includes("PSA")), "Pokemon Karen's Umbreon Pokemon VS -reverse");
    assert.equal(queries.find((q) => q.includes("PSA 8")), "Pokemon Karen's Umbreon Pokemon VS -reverse PSA 8");
    for (const q of queries) {
      assert.doesNotMatch(q, /Poke mon/, `set name must not split into "Poke mon": ${q}`);
      assert.doesNotMatch(q, /\bCard\b/, `set name must not require "Card": ${q}`);
    }
    const [holofoilAll, holofoilPsa8] = out.results;
    assert.deepEqual(
      holofoilAll!.buyNow.listings.map((listing) => listing.title),
      [PSA10_TITLE, PSA8_TITLE, PSA5_TITLE],
    );
    assert.deepEqual(
      holofoilPsa8!.buyNow.listings.map((listing) => listing.title),
      [PSA8_TITLE],
    );
  });

  it("still drops a Japanese-titled listing for an English card", async () => {
    const catalog = getCatalog();
    const umbreon = toPublic(catalog, catalog.cards.find((card) => card.id === "ex10-112")!);
    assert.equal(umbreon.language, "en");
    const out = await marketFor([{ card: umbreon, printing: null, grade: null }]);
    assert.equal(out.results[0]!.auctions.status, "empty");
    assert.equal(out.results[0]!.buyNow.status, "empty");
  });
});

// eBay's newlyListed sort keys on the ORIGINAL first-listed date, not
// itemCreationDate: the $3,499 Karen's Umbreon PSA 8 was first listed
// Nov 22 and relisted Dec 20, so eBay sorts it at Nov 22 and it fell off
// the All lane's 24-cap (oldest shown Dec 18) even though it is the
// newest listing by creation date. The BIN lane now re-sorts by
// itemCreationDate before the cap, so a relisted copy placed late in
// eBay's payload order still surfaces — first, newest-first. The
// auctions lane must keep eBay's endingSoonest order untouched.
describe("marketFor BIN lane re-sorts by creation date", () => {
  const realFetch = globalThis.fetch;
  const limits: string[] = [];

  const RELISTED_TITLE = "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8";
  const OLD_PSA5_TITLE = "2006 Pokemon Rayquaza ex Black Star Promo 039 PSA 5";
  const FILLER_TITLE = "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 9";

  function row(title: string, price: number, created: string, id: string): Record<string, unknown> {
    return {
      itemId: id,
      title,
      itemWebUrl: "https://www.ebay.com/itm/123456789012",
      price: { value: String(price), currency: "USD" },
      condition: "Used",
      thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
      image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
      itemCreationDate: created,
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
      const params = new URL(url).searchParams;
      limits.push(params.get("limit") ?? "");
      const isAuction = url.includes("buyingOptions%3A%7BAUCTION%7D") || url.includes("buyingOptions:{AUCTION}");
      if (isAuction) {
        // Payload order is NOT creation-date order: the auctions lane
        // must keep eBay's endingSoonest order, not re-sort by creation.
        return {
          ok: true,
          status: 200,
          json: async () => ({
            itemSummaries: [
              row("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8", 4300, "2026-12-01T00:00:00.000Z", "a1"),
              row("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 9", 5200, "2026-11-01T00:00:00.000Z", "a2"),
              row("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 10", 9000, "2026-12-10T00:00:00.000Z", "a3"),
            ],
          }),
        };
      }
      // 26 fillers first (Nov 1–26), then the genuinely old PSA 5
      // (Nov 25), then the relisted PSA 8 (Dec 20) dead last — the
      // shape eBay's newlyListed order gives for a relisted copy.
      const fillers = Array.from({ length: 26 }, (_, i) =>
        row(FILLER_TITLE, 5000 + i, `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`, `f${i}`),
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({
          itemSummaries: [...fillers, row(OLD_PSA5_TITLE, 2920.95, "2026-11-25T00:00:00.000Z", "old5"), row(RELISTED_TITLE, 3499, "2026-12-20T00:00:00.000Z", "relisted")],
        }),
      };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("surfaces a relisted copy first in the BIN lane and keeps auction order", async () => {
    const catalog = getCatalog();
    const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
    const out = await marketFor([{ card: ray, printing: null, grade: null }]);
    assert.deepEqual(limits, ["200", "200"]);
    const result = out.results[0]!;
    assert.equal(result.buyNow.status, "live");
    // The relisted copy was last in eBay's payload and would have been
    // cut by the old 24-cap; re-sorted by creation date it leads the lane.
    assert.equal(result.buyNow.listings[0]!.title, RELISTED_TITLE);
    assert.equal(result.buyNow.listings.length, 28);
    assert.ok(result.buyNow.listings.some((listing) => listing.title === OLD_PSA5_TITLE));
    const created = result.buyNow.listings.map((listing) => Date.parse(listing.listedAt ?? ""));
    assert.ok(
      created.every((time, i) => i === 0 || time <= created[i - 1]!),
      "BIN lane must be newest-first by creation date",
    );
    // Auctions keep eBay's order: the newest-created copy (Dec 10) stays last.
    assert.deepEqual(
      result.auctions.listings.map((listing) => listing.title),
      [
        "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8",
        "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 9",
        "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 10",
      ],
    );
  });
});

// The 32-cap still cut the genuinely old PSA 5: a popular card's BIN lane
// carries ~120 live copies, so a copy first listed ~Nov 25 ranks around
// #100 by creation date. The BIN cap is now 120; the auctions lane stays
// at 32 and keeps eBay's endingSoonest order.
describe("BIN lane cap is 120, auctions stay at 32", () => {
  const realFetch = globalThis.fetch;

  const FILLER_TITLE = "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 9";
  const OLD_PSA5_TITLE = "2006 Pokemon Rayquaza ex Black Star Promo 039 PSA 5";

  function row(title: string, price: number, created: string, id: string): Record<string, unknown> {
    return {
      itemId: id,
      title,
      itemWebUrl: "https://www.ebay.com/itm/123456789012",
      price: { value: String(price), currency: "USD" },
      condition: "Used",
      thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
      image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
      itemCreationDate: created,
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
      const isAuction = url.includes("buyingOptions%3A%7BAUCTION%7D") || url.includes("buyingOptions:{AUCTION}");
      if (isAuction) {
        // 40 auctions in payload order: the lane keeps eBay's order and
        // caps at 32.
        return {
          ok: true,
          status: 200,
          json: async () => ({
            itemSummaries: Array.from({ length: 40 }, (_, i) =>
              row(FILLER_TITLE, 5000 + i, "2026-12-01T00:00:00.000Z", `a${i}`),
            ),
          }),
        };
      }
      // 119 fillers newer than the old PSA 5 (Nov 25), the PSA 5 itself
      // at rank 120, and 11 older fillers that must be cut by the cap.
      const base = Date.parse("2026-12-21T12:00:00.000Z");
      const newer = Array.from({ length: 119 }, (_, i) =>
        row(FILLER_TITLE, 5000 + i, new Date(base - i * 5 * 60 * 60 * 1000).toISOString(), `n${i}`),
      );
      const older = Array.from({ length: 11 }, (_, i) =>
        row(FILLER_TITLE, 5000 + i, `2026-11-${String(24 - i).padStart(2, "0")}T00:00:00.000Z`, `o${i}`),
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({
          itemSummaries: [...newer, row(OLD_PSA5_TITLE, 2920.95, "2026-11-25T00:00:00.000Z", "old5"), ...older],
        }),
      };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  });

  it("renders the old PSA 5 at rank 120 in the BIN lane and keeps auctions at 32", async () => {
    const catalog = getCatalog();
    const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
    const out = await marketFor([{ card: ray, printing: "holo", grade: null }]);
    const result = out.results[0]!;
    assert.equal(result.buyNow.status, "live");
    assert.equal(result.buyNow.listings.length, 120);
    const ids = result.buyNow.listings.map((listing) => listing.itemId);
    assert.equal(ids[0], "n0");
    assert.equal(ids[119], "old5");
    assert.ok(!ids.some((id) => /^o\d+$/.test(id ?? "")), "fillers older than the cap must be cut");
    // Auctions keep eBay's order and the 32-cap.
    assert.equal(result.auctions.listings.length, 32);
    assert.deepEqual(
      result.auctions.listings.map((listing) => listing.itemId),
      Array.from({ length: 32 }, (_, i) => `a${i}`),
    );
  });
});

// Slice 15, spec §24: live eBay listing URLs are tagged at the source
// (searchEbayNew), so the Discord /listings embeds and the alert emails
// — which read these rows directly — carry the affiliate tag too, not
// just the feed lanes.
describe("searchEbayNew affiliate tags", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    process.env.EBAY_CLIENT_ID = "test-client-id";
    process.env.EBAY_CLIENT_SECRET = "test-client-secret";
    process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID = "123456789";
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes("/identity/v1/oauth2/token")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "test-token", expires_in: 3600 }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          itemSummaries: [
            {
              itemId: "v1|abc|0",
              title: "2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8 Near Mint",
              itemWebUrl: "https://www.ebay.com/itm/123456789012",
              price: { value: "4300", currency: "USD" },
              condition: "Used",
              itemCreationDate: "2026-11-20T00:00:00.000Z",
              itemEndDate: "2026-12-06T18:15:00.000Z",
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
    delete process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
  });

  it("tags the listing URL with the campaign id", async () => {
    const catalog = getCatalog();
    const ray = toPublic(catalog, catalog.cards.find((card) => card.id === "np-39")!);
    // Wear NM keeps this out of the earlier tests' cache key (same card,
    // same printing/grade, no wear) so the lane is fetched fresh here.
    const out = await marketFor([{ card: ray, printing: "holo", grade: { company: "PSA", grade: "8" }, wear: "NM" }]);
    const listing = out.results[0]!.auctions.listings[0]!;
    const url = new URL(listing.url);
    assert.equal(url.searchParams.get("campid"), "123456789");
    assert.equal(url.searchParams.get("mkcid"), "1");
  });
});

// Skyridge Umbreon Holo (Dec 25): the Holo view queried "Pokemon
// Umbreon Skyridge #32" and its lane showed the "32/144 PSA 9" listing.
// 32/144 is the non-holo; the Holo is H30/144 (H9 is Gengar). The lane
// must query the Holo row's own number and drop any 32/144 title.
test("the Holo lane queries H30 and drops a 32/144 listing", async () => {
  const catalog = getCatalog();
  const holo = toPublic(catalog, catalog.cards.find((card) => card.id === "ecard3-H30")!);
  assert.equal(holo.number, "H30");
  assert.equal(searchQuery(holo, {}), "Pokemon Umbreon Skyridge H30");
  assert.doesNotMatch(searchQuery(holo, {}), /32/);
  assert.equal(listingMatchesNumber("Pokemon Umbreon Skyridge 32/144 PSA 9 Mint", "H30", 144), false);
  assert.equal(listingMatchesNumber("2003 POKEMON SKYRIDGE #32 UMBREON PSA 9", "H30", 144), false);
  assert.equal(listingMatchesNumber("Pokemon Umbreon Skyridge H30 PSA 9 Mint", "H30", 144), true);

  const realFetch = globalThis.fetch;
  const queries: string[] = [];
  process.env.EBAY_CLIENT_ID = "test-client-id";
  process.env.EBAY_CLIENT_SECRET = "test-client-secret";
  const item = (title: string, price: number): Record<string, unknown> => ({
    itemId: `v1|${title.length}|0`,
    title,
    itemWebUrl: "https://www.ebay.com/itm/123456789012",
    price: { value: String(price), currency: "USD" },
    currentBidPrice: { value: String(price), currency: "USD" },
    bidCount: 9,
    condition: "Used",
    thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" }],
    image: { imageUrl: "https://i.ebayimg.com/images/g/x/123/s-l500.jpg" },
    itemCreationDate: "2026-12-20T00:00:00.000Z",
    itemEndDate: "2026-12-27T20:22:00.000Z",
  });
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.includes("/identity/v1/oauth2/token")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "test-token", expires_in: 3600 }) };
    }
    queries.push(new URL(url).searchParams.get("q") ?? "");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        itemSummaries: [
          item("Pokemon Umbreon Skyridge 32/144 PSA 9 Mint", 71),
          item("Pokemon Umbreon Skyridge H30 PSA 9 Mint", 3100),
          item("2003 POKEMON SKYRIDGE #32 UMBREON PSA 9", 1100),
        ],
      }),
    };
  }) as unknown as typeof fetch;
  try {
    const out = await marketFor([{ card: holo }]);
    assert.equal(queries.length, 2);
    for (const q of queries) {
      assert.equal(q, "Pokemon Umbreon Skyridge H30");
      assert.doesNotMatch(q, /32/);
    }
    const titles = [...out.results[0]!.auctions.listings, ...out.results[0]!.buyNow.listings].map((listing) => listing.title);
    assert.deepEqual(titles, ["Pokemon Umbreon Skyridge H30 PSA 9 Mint", "Pokemon Umbreon Skyridge H30 PSA 9 Mint"]);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.EBAY_CLIENT_ID;
    delete process.env.EBAY_CLIENT_SECRET;
  }
});
