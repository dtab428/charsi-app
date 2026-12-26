import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import { certCheckSales } from "./cert-check";
import type { StoredSaleCounts } from "./sales-ingest";
import {
  certFromTitle,
  extractSalePageFacts,
  extractSaleUrls,
  identifySaleUrl,
  logSaleSeenFromUrl,
  logSaleUrlsFromText,
  parseCardSaleUrl,
  type LogSaleSeenFn,
  type LogSaleSeenResult,
} from "./sale-url-parser";
import type { CanonicalSale } from "./sales-adapters";

const catalog = getCatalog();

/** A stub page fetch returning canned HTML, shaped like the real fetch. */
function fetchHtml(html: string, ok = true, status = 200): typeof fetch {
  return (async () => ({
    ok,
    status,
    text: async () => html,
  }) as unknown as Response) as unknown as typeof fetch;
}

const GOLDIN_HTML = `
  <html><head><title>Espeon Gold Star PSA 9 | Goldin</title></head>
  <body>
    <h1>Espeon Gold Star PSA 9</h1>
    <p>Price Realized: $1,200</p>
    <p>Lot closed Dec 12, 2026</p>
    <p>14 bids</p>
  </body></html>
`;

const EBAY_SOLD_HTML = `
  <html><head><title>Pokemon Espeon Gold Star PSA 9 | eBay</title></head>
  <body>
    <h1>Pokemon Espeon Gold Star PSA 9</h1>
    <p>Sold for US $1,500.00</p>
    <p>Sold on Dec 10, 2026</p>
    <p>22 bids</p>
  </body></html>
`;

const LIVE_LISTING_HTML = `
  <html><head><title>Pokemon Espeon Gold Star PSA 9 | eBay</title></head>
  <body>
    <h1>Pokemon Espeon Gold Star PSA 9</h1>
    <p>Buy It Now $2,000.00</p>
    <p>Time left 3d 4h</p>
  </body></html>
`;

const NO_PRICE_HTML = `
  <html><head><title>Espeon Gold Star PSA 9 | Goldin</title></head>
  <body>
    <h1>Espeon Gold Star PSA 9</h1>
    <p>Lot closed Dec 12, 2026</p>
  </body></html>
`;

const NO_DATE_HTML = `
  <html><head><title>Espeon Gold Star PSA 9 | Goldin</title></head>
  <body>
    <h1>Espeon Gold Star PSA 9</h1>
    <p>Price Realized: $1,200</p>
  </body></html>
`;

function stubStore(stored = 1): typeof import("./sales-ingest").storeCanonicalSales {
  return (async () => ({ stored, dropped: 0, perSource: {} }) as StoredSaleCounts) as unknown as typeof import("./sales-ingest").storeCanonicalSales;
}

describe("identifySaleUrl — one sale link per source (slice 3b)", () => {
  test("eBay /itm/ link, bare and with a title slug", () => {
    const bare = identifySaleUrl("https://www.ebay.com/itm/123456789012");
    assert.equal(bare.ok, true);
    assert.equal(bare.ok && bare.url.source, "ebay");
    assert.equal(bare.ok && bare.url.sourceItemId, "123456789012");
    assert.equal(bare.ok && bare.url.itemId, "ebay:123456789012");
    const slug = identifySaleUrl("https://www.ebay.com/itm/Pokemon-Espeon-Gold-Star-PSA-9/123456789012");
    assert.equal(slug.ok, true);
    assert.equal(slug.ok && slug.url.sourceItemId, "123456789012");
  });

  test("Goldin lot link", () => {
    const found = identifySaleUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123");
    assert.equal(found.ok, true);
    assert.equal(found.ok && found.url.source, "goldin");
    assert.equal(found.ok && found.url.sourceItemId, "2026-espeon-gold-star-psa-9-abc123");
    assert.equal(found.ok && found.url.itemId, "goldin:2026-espeon-gold-star-psa-9-abc123");
  });

  test("Fanatics Collect lot link", () => {
    const found = identifySaleUrl("https://fanaticscollect.com/item/espeon-gold-star-psa-9-xyz789");
    assert.equal(found.ok, true);
    assert.equal(found.ok && found.url.source, "fanatics");
    assert.equal(found.ok && found.url.sourceItemId, "espeon-gold-star-psa-9-xyz789");
  });

  test("Heritage lot link", () => {
    const found = identifySaleUrl("https://www.ha.com/itm/trading-cards/2026-pokemon-espeon-gold-star/a/12345-67890.s");
    assert.equal(found.ok, true);
    assert.equal(found.ok && found.url.source, "heritage");
    assert.equal(found.ok && found.url.sourceItemId, "12345-67890");
    assert.equal(found.ok && found.url.itemId, "heritage:12345-67890");
  });

  test("Alt auction link", () => {
    const found = identifySaleUrl("https://alt.xyz/auctions/abc-def-123");
    assert.equal(found.ok, true);
    assert.equal(found.ok && found.url.source, "alt");
    assert.equal(found.ok && found.url.sourceItemId, "abc-def-123");
  });

  test("search pages, homepages, and unknown hosts are rejected with a reason", () => {
    for (const url of [
      "https://www.ebay.com/sch/i.html?_nkw=espeon+gold+star",
      "https://goldin.co/",
      "https://goldin.co/auctions",
      "https://www.ha.com/search?query=espeon",
      "https://alt.xyz/marketplace",
      "https://example.com/item/123",
      "https://www.tcgplayer.com/product/123",
    ]) {
      const found = identifySaleUrl(url);
      assert.equal(found.ok, false, url);
      assert.ok(!found.ok && found.reason.length > 0, url);
    }
  });

  test("a bare hostname without a scheme still identifies; garbage does not", () => {
    const found = identifySaleUrl("goldin.co/item/2026-espeon-gold-star-psa-9-abc123");
    assert.equal(found.ok, true);
    assert.equal(identifySaleUrl("not a link").ok, false);
    assert.equal(identifySaleUrl("").ok, false);
  });
});

describe("extractSalePageFacts — the page is the source of truth (slice 3b)", () => {
  test("Goldin lot page: realized price, closed date, bid count, sold marker", () => {
    const facts = extractSalePageFacts(GOLDIN_HTML, "goldin");
    assert.equal(facts.title, "Espeon Gold Star PSA 9");
    assert.equal(facts.priceCents, 120000);
    assert.ok(facts.soldAt?.startsWith("2026-12-12"));
    assert.equal(facts.bidCount, 14);
    assert.equal(facts.soldEvidence, true);
  });

  test("eBay sold page: sold-for price and sold-on date", () => {
    const facts = extractSalePageFacts(EBAY_SOLD_HTML, "ebay");
    assert.equal(facts.priceCents, 150000);
    assert.ok(facts.soldAt?.startsWith("2026-12-10"));
    assert.equal(facts.bidCount, 22);
    assert.equal(facts.soldEvidence, true);
  });

  test("a live listing has no sold marker and no realized price", () => {
    const facts = extractSalePageFacts(LIVE_LISTING_HTML, "ebay");
    assert.equal(facts.soldEvidence, false);
    assert.equal(facts.priceCents, null);
    assert.equal(facts.soldAt, null);
  });

  test("JSON-LD offers price is read when the page prints no label", () => {
    const html = `<html><head><script type="application/ld+json">{"@type":"Product","name":"Espeon Gold Star PSA 9","offers":{"priceCurrency":"USD","price":850}}</script></head><body><p>Lot closed Dec 12, 2026</p></body></html>`;
    const facts = extractSalePageFacts(html, "fanatics");
    assert.equal(facts.title, "Espeon Gold Star PSA 9");
    assert.equal(facts.priceCents, 85000);
    assert.ok(facts.soldAt?.startsWith("2026-12-12"));
    assert.equal(facts.soldEvidence, true);
  });

  test("a hammer-only page yields no price — the premium is never guessed", () => {
    const html = `<html><body><h1>Espeon Gold Star PSA 9</h1><p>Winning bid: $1,000</p><p>Lot closed Dec 12, 2026</p></body></html>`;
    const facts = extractSalePageFacts(html, "goldin");
    assert.equal(facts.priceCents, null);
    assert.equal(facts.soldEvidence, true);
  });
});

describe("certFromTitle — never invents a cert (slice 3b)", () => {
  test("reads a cert number printed beside the grade", () => {
    assert.equal(certFromTitle("Espeon Gold Star PSA 9 — Cert #41085631", "PSA"), "41085631");
    assert.equal(certFromTitle("Espeon Gold Star PSA 9", "PSA"), null);
  });
});

describe("parseCardSaleUrl — parse into a canonical sale, or reject (slice 3b)", () => {
  test("Goldin page parses to Espeon Gold Star PSA 9, all-in $1,200", async () => {
    const parsed = await parseCardSaleUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml(GOLDIN_HTML),
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.parsed.cardId, "pop5-16");
    assert.equal(parsed.parsed.source, "goldin");
    assert.equal(parsed.parsed.scope, "PSA-9");
    assert.equal(parsed.parsed.sale.allInPriceCents, 120000);
    assert.ok(parsed.parsed.sale.soldAt?.startsWith("2026-12-12"));
    assert.equal(parsed.parsed.sale.source, "goldin");
    assert.equal(parsed.parsed.sale.itemId, "goldin:2026-espeon-gold-star-psa-9-abc123");
    assert.equal(parsed.parsed.sale.provenance, "collector");
    assert.equal(parsed.parsed.sale.certNumber, null);
    assert.equal(parsed.parsed.sale.certMissing, true);
    assert.equal(parsed.parsed.sale.verified, false);
  });

  test("eBay sold page parses, with the eBay sale type", async () => {
    const parsed = await parseCardSaleUrl("https://www.ebay.com/itm/123456789012", {
      catalog,
      fetchImpl: fetchHtml(EBAY_SOLD_HTML),
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.parsed.cardId, "pop5-16");
    assert.equal(parsed.parsed.sale.saleType, "sold");
    assert.equal(parsed.parsed.sale.allInPriceCents, 150000);
    assert.equal(parsed.parsed.sale.bidCount, 22);
  });

  test("Fanatics, Heritage, and Alt pages parse through the same funnel shape", async () => {
    const cases: [string, string][] = [
      ["https://fanaticscollect.com/item/espeon-gold-star-psa-9-xyz789", "fanatics"],
      ["https://www.ha.com/itm/trading-cards/2026-pokemon-espeon-gold-star/a/12345-67890.s", "heritage"],
      ["https://alt.xyz/auctions/abc-def-123", "alt"],
    ];
    for (const [url, source] of cases) {
      const parsed = await parseCardSaleUrl(url, { catalog, fetchImpl: fetchHtml(GOLDIN_HTML) });
      assert.equal(parsed.ok, true, url);
      if (!parsed.ok) continue;
      assert.equal(parsed.parsed.source, source, url);
      assert.equal(parsed.parsed.cardId, "pop5-16", url);
      assert.equal(parsed.parsed.sale.allInPriceCents, 120000, url);
    }
  });

  test("overrides are the way in when the page will not give up a price (eBay wall, Heritage sign-in)", async () => {
    let fetched = 0;
    const countingFetch = (async () => {
      fetched += 1;
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    }) as unknown as typeof fetch;
    const parsed = await parseCardSaleUrl("https://www.ebay.com/itm/123456789012", {
      catalog,
      fetchImpl: countingFetch,
      overrides: { priceCents: 150000, soldAt: "2026-12-10T00:00:00.000Z", cardId: "pop5-16", grader: "PSA", grade: "9" },
    });
    assert.equal(parsed.ok, true);
    assert.equal(fetched, 0);
    if (!parsed.ok) return;
    assert.equal(parsed.parsed.sale.allInPriceCents, 150000);
    assert.equal(parsed.parsed.sale.grader, "PSA");
    assert.equal(parsed.parsed.sale.grade, "9");
  });

  test("a live listing is rejected, never stored as a sale", async () => {
    const parsed = await parseCardSaleUrl("https://www.ebay.com/itm/123456789012", {
      catalog,
      fetchImpl: fetchHtml(LIVE_LISTING_HTML),
    });
    assert.equal(parsed.ok, false);
    assert.match(!parsed.ok ? parsed.reason : "", /completed sale|live listing/);
  });

  test("a page with no sold price is rejected", async () => {
    const parsed = await parseCardSaleUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml(NO_PRICE_HTML),
    });
    assert.equal(parsed.ok, false);
    assert.match(!parsed.ok ? parsed.reason : "", /no sold price/);
  });

  test("a page with no sale date is rejected", async () => {
    const parsed = await parseCardSaleUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml(NO_DATE_HTML),
    });
    assert.equal(parsed.ok, false);
    assert.match(!parsed.ok ? parsed.reason : "", /no sale date/);
  });

  test("an unreadable page is rejected and the caller is told to paste price + date", async () => {
    const parsed = await parseCardSaleUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml("", false, 403),
    });
    assert.equal(parsed.ok, false);
    assert.match(!parsed.ok ? parsed.reason : "", /403|paste the price/);
  });

  test("a title naming no card in the catalog is rejected", async () => {
    const html = `<html><body><h1>Zqxj Wibble Wobble 12345</h1><p>Price Realized: $100</p><p>Lot closed Dec 12, 2026</p></body></html>`;
    const parsed = await parseCardSaleUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml(html),
    });
    assert.equal(parsed.ok, false);
    assert.match(!parsed.ok ? parsed.reason : "", /identify the card/);
  });

  test("a non-sale URL is rejected before any fetch", async () => {
    let fetched = 0;
    const countingFetch = (async () => {
      fetched += 1;
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    }) as unknown as typeof fetch;
    const parsed = await parseCardSaleUrl("https://www.ebay.com/sch/i.html?_nkw=espeon", { catalog, fetchImpl: countingFetch });
    assert.equal(parsed.ok, false);
    assert.equal(fetched, 0);
  });
});

describe("logSaleSeenFromUrl — parse, cert-check, store once (slice 3b)", () => {
  test("a Goldin sale stores one row and reports the card", async () => {
    const result = await logSaleSeenFromUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml(GOLDIN_HTML),
      certDeps: { fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }) },
      store: stubStore(1),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.stored, 1);
    assert.equal(result.duplicate, false);
    assert.equal(result.source, "goldin");
    assert.equal(result.cardId, "pop5-16");
    assert.equal(result.scope, "PSA-9");
    assert.equal(result.priceCents, 120000);
  });

  test("logging the same link twice is a no-op — duplicate, stored 0", async () => {
    const result = await logSaleSeenFromUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      fetchImpl: fetchHtml(GOLDIN_HTML),
      certDeps: { fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }) },
      store: stubStore(0),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.stored, 0);
    assert.equal(result.duplicate, true);
  });

  test("a cert whose grade disagrees is thrown out, never stored", async () => {
    const result = await logSaleSeenFromUrl("https://goldin.co/item/2026-espeon-gold-star-psa-9-abc123", {
      catalog,
      overrides: { priceCents: 120000, soldAt: "2026-12-12T00:00:00.000Z", cardId: "pop5-16", grader: "PSA", grade: "9", certNumber: "41085631" },
      certDeps: {
        fetchPage: async () => ({ ok: true, status: 200, text: async () => `{"grade": "8"}` }),
      },
      store: stubStore(1),
    });
    assert.equal(result.ok, false);
    assert.match(!result.ok ? result.reason : "", /cert.*doesn't match/i);
  });

  test("a bad link is a reason, never a throw", async () => {
    const result = await logSaleSeenFromUrl("https://www.ebay.com/sch/i.html?_nkw=espeon", { catalog });
    assert.equal(result.ok, false);
    assert.ok(!result.ok && result.reason.length > 0);
  });

  test("certCheckSales keeps an uncerted sale unverified, never verified", async () => {
    const sale: CanonicalSale = {
      itemId: "goldin:test-1",
      source: "goldin",
      saleType: "AUCTION",
      hammerPriceCents: null,
      buyerPremiumCents: null,
      allInPriceCents: 120000,
      isGraded: true,
      grader: "PSA",
      grade: "9",
      conditionRaw: null,
      certNumber: null,
      certMissing: true,
      bidCount: null,
      soldAt: "2026-12-12T00:00:00.000Z",
      sourceUrl: "https://goldin.co/item/test-1",
      listingTitleRaw: "Espeon Gold Star PSA 9",
      flags: [],
      tier: null,
      venue: null,
      paymentStatus: null,
      paymentConfirmed: null,
      isEstimate: false,
      verified: false,
      provenance: "collector",
    };
    const checked = await certCheckSales([sale], { fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }) });
    assert.equal(checked.kept.length, 1);
    assert.equal(checked.kept[0]?.verified, false);
    assert.equal(checked.uncerted, 1);
  });
});

describe("extractSaleUrls + logSaleUrlsFromText — the Discord hook's scan (slice 3b)", () => {
  test("extractSaleUrls dedupes and strips trailing punctuation", () => {
    const urls = extractSaleUrls("sold! https://goldin.co/item/abc-123, and https://goldin.co/item/abc-123 again (https://www.ebay.com/itm/123456789012).");
    assert.deepEqual(urls, ["https://goldin.co/item/abc-123", "https://www.ebay.com/itm/123456789012"]);
  });

  test("only recognizable sale URLs are attempted, at most 2 per message", async () => {
    const attempted: string[] = [];
    const logFn = (async (url: string): Promise<LogSaleSeenResult> => {
      attempted.push(url);
      return { ok: true, stored: 1, dropped: 0, duplicate: false, source: "goldin", cardId: "pop5-16", printSlug: "normal", scope: "PSA-9", priceCents: 120000, soldAt: "2026-12-12T00:00:00.000Z" };
    }) as LogSaleSeenFn;
    const logged = await logSaleUrlsFromText(
      "just sold these: https://goldin.co/item/aaa-111 https://goldin.co/item/bbb-222 https://goldin.co/item/ccc-333 and https://example.com/not-a-sale",
      catalog,
      logFn,
    );
    assert.equal(attempted.length, 2);
    assert.deepEqual(attempted, ["https://goldin.co/item/aaa-111", "https://goldin.co/item/bbb-222"]);
    assert.equal(logged, 2);
  });

  test("non-sale links are skipped silently and a throwing logger never fails the message", async () => {
    const throwing = (async (): Promise<LogSaleSeenResult> => {
      throw new Error("boom");
    }) as LogSaleSeenFn;
    assert.equal(await logSaleUrlsFromText("check this out https://example.com/cats", catalog, throwing), 0);
    assert.equal(await logSaleUrlsFromText("https://goldin.co/item/aaa-111", catalog, throwing), 0);
  });
});
